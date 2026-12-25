import type { Env } from "../lib/types";
import { EventError, type CustomerRef, type EventInput } from "./contract";
import { cleanupAttachments } from "./files";

const maxAttempts = 8;
type Job = {
  id: string;
  workspace_id: string;
  integration_id: string;
  body_json: string;
  attempts: number;
  revision: number;
};
export async function resolveCustomers(
  env: Env,
  workspace: string,
  integration: string,
  customers: CustomerRef[]
) {
  if (!customers.length) return [];
  const rows = await env.DB.prepare(
    `WITH requested AS (
 SELECT key,json_extract(value,'$.id') canonical,json_extract(value,'$.externalId') external,
 COALESCE(json_extract(value,'$.integrationId'),?) source FROM json_each(?))
 SELECT c.id,c.display_name FROM requested r
 LEFT JOIN event_customer_aliases a ON a.workspace_id=? AND a.old_id=r.canonical
 LEFT JOIN external_entities m ON m.workspace_id=? AND m.integration_id=r.source AND m.external_id=r.external
 AND m.entity_type='customer' AND m.local_entity_type='customer' AND m.sync_status='linked'
 AND EXISTS (SELECT 1 FROM integrations i WHERE i.id=r.source AND i.workspace_id=m.workspace_id AND i.is_active=1)
 JOIN customers c ON c.workspace_id=? AND c.id=COALESCE(a.customer_id,r.canonical,m.local_entity_id)
 ORDER BY r.key`
  )
    .bind(integration, JSON.stringify(customers), workspace, workspace, workspace)
    .all<{ id: string; display_name: string }>();
  return rows.results;
}

export async function validateMembership(env: Env, w: string, ids: string[], body: EventInput) {
  const result = await env.DB.prepare(
    `WITH members AS (SELECT id FROM customers WHERE workspace_id=? AND id IN (SELECT value FROM json_each(?)))
 SELECT (SELECT count(*) FROM members)=? AND
 NOT EXISTS(SELECT value FROM json_each(?) EXCEPT SELECT id FROM contacts WHERE workspace_id=? AND customer_id IN members) AND
 NOT EXISTS(SELECT value FROM json_each(?) EXCEPT SELECT id FROM customer_opportunities WHERE workspace_id=? AND customer_id IN members) AS ok`
  )
    .bind(
      w,
      JSON.stringify(ids),
      ids.length,
      JSON.stringify(body.contactIds ?? []),
      w,
      JSON.stringify(body.opportunityIds ?? []),
      w
    )
    .first<number>("ok");
  if (!result) throw new EventError("invalid_customer_association", 422, "customers");
}

// Lease expiration and explicit failures share the same budget. The revision fences
// stale workers even if an administrator has already restarted or erased a job.
export async function processReceipt(env: Env, id: string, now = Date.now()) {
  const db = env.DB;
  const job = await db
    .prepare(
      `UPDATE customer_events SET state='pending',attempts=attempts+1,due=?,revision=revision+1
 WHERE id=? AND state IN ('accepted','pending','retryable') AND due<=?
 RETURNING id,workspace_id,integration_id,attempts,revision,body_json`
    )
    .bind(now + 120000, id, now)
    .first<Job>();
  if (!job) return;
  const { workspace_id: w, revision } = job;
  try {
    if (job.attempts > maxAttempts) throw new EventError("lease_exhausted");
    const body = JSON.parse(job.body_json) as EventInput;
    const refs = body.customers ?? [];
    const customers = await resolveCustomers(env, w, job.integration_id, refs);
    if (!refs.length || customers.length !== refs.length) {
      await db
        .prepare(
          "UPDATE customer_events SET state='unresolved',last_error='customer_unresolved' WHERE id=? AND revision=?"
        )
        .bind(id, revision)
        .run();
      return;
    }
    const ids = [...new Set(customers.map((c) => c.id))];
    await validateMembership(env, w, ids, body);
    await db.batch([
      db
        .prepare(
          `INSERT INTO event_customers(workspace_id,event_id,customer_id,occurred_at)
 SELECT workspace_id,e.id,j.value,occurred_at FROM customer_events e,json_each(?) j WHERE e.id=? AND e.revision=? AND e.state='pending'`
        )
        .bind(JSON.stringify(ids), id, revision),
      db
        .prepare(
          "UPDATE customer_events SET state='processed',processed_at=?,last_error=NULL WHERE id=? AND revision=? AND state='pending'"
        )
        .bind(new Date().toISOString(), id, revision),
    ]);
  } catch (error) {
    const failed = error instanceof EventError || job.attempts >= maxAttempts;
    const code = error instanceof EventError ? error.code : "processing_error";
    await db
      .prepare(
        "UPDATE customer_events SET state=?,last_error=?,due=? WHERE id=? AND revision=? AND state='pending'"
      )
      .bind(
        failed ? "failed" : "retryable",
        code,
        now + 60000 * 2 ** (job.attempts - 1),
        id,
        revision
      )
      .run();
    console.warn(
      JSON.stringify({ event: "customer_event_processing", id, code, attempt: job.attempts })
    );
  }
}

export async function recoverEvents(env: Env) {
  const { results } = await env.DB.prepare(
    "SELECT id FROM customer_events WHERE state IN ('accepted','pending','retryable') AND due<=? ORDER BY due,id LIMIT 25"
  )
    .bind(Date.now())
    .all<{ id: string }>();
  for (const row of results)
    await processReceipt(env, row.id).catch(() =>
      console.warn(JSON.stringify({ event: "receipt_recovery_failed", id: row.id }))
    );
}
export async function maintainEvents(env: Env) {
  await env.DB.prepare(
    "DELETE FROM event_failures WHERE id IN (SELECT id FROM event_failures WHERE created_at<? LIMIT 1000)"
  )
    .bind(new Date(Date.now() - 30 * 86400000).toISOString())
    .run();
  await cleanupAttachments(env);
}

export async function administerEvent(
  env: Env,
  w: string,
  id: string,
  actor: string,
  action: "retry" | "associate" | "redact" | "delete",
  customerIds?: string[],
  expectedRevision?: number
) {
  const db = env.DB;
  const current = await db
    .prepare("SELECT revision,state,body_json FROM customer_events WHERE workspace_id=? AND id=?")
    .bind(w, id)
    .first<{ revision: number; state: string; body_json: string }>();
  if (!current) throw new EventError("event_not_found", 404);
  if (expectedRevision !== undefined && expectedRevision !== current.revision)
    throw new EventError("refresh_event", 409);
  if (current.state === "deleted" || (current.state === "redacted" && action !== "delete"))
    throw new EventError("event_removed", 410);
  const ids = [...new Set(customerIds ?? [])];
  if (action === "associate") {
    if (!ids.length || ids.length > 32 || ids.some((v) => typeof v !== "string"))
      throw new EventError("invalid_customer_ids");
    await validateMembership(env, w, ids, JSON.parse(current.body_json));
  } else if (action === "retry") {
    if (!["failed", "unresolved", "retryable", "accepted", "pending"].includes(current.state))
      throw new EventError("already_processed", 409);
  } else if (action !== "redact" && action !== "delete") throw new EventError("invalid_action");
  const audit = crypto.randomUUID(),
    time = new Date().toISOString();
  const statements = [
    db
      .prepare(
        `INSERT INTO event_audit(id,workspace_id,event_id,actor,action,created_at,before_ids,after_ids)
 SELECT ?,workspace_id,id,?,?,?,(SELECT json_group_array(customer_id) FROM event_customers WHERE event_id=e.id AND workspace_id=e.workspace_id),?
 FROM customer_events e WHERE workspace_id=? AND id=? AND revision=? AND state=?`
      )
      .bind(
        audit,
        actor,
        action,
        time,
        JSON.stringify(ids),
        w,
        id,
        current.revision,
        current.state
      ),
  ];
  const guard = " AND EXISTS(SELECT 1 FROM event_audit WHERE id=?)";
  function update(sql: string, ...values: unknown[]) {
    statements.push(db.prepare(sql + guard).bind(...values, audit));
  }
  if (action === "retry") {
    update(
      "UPDATE customer_events SET state='accepted',revision=revision+1,due=0,attempts=0,last_error=NULL WHERE id=?",
      id
    );
  } else {
    update("DELETE FROM event_customers WHERE workspace_id=? AND event_id=?", w, id);
    if (action === "associate") {
      update(
        `INSERT INTO event_customers(workspace_id,event_id,customer_id,occurred_at)
 SELECT e.workspace_id,e.id,j.value,e.occurred_at FROM customer_events e,json_each(?) j WHERE e.id=?`,
        JSON.stringify(ids),
        id
      );
      update(
        "UPDATE customer_events SET state='processed',revision=revision+1,processed_at=COALESCE(processed_at,?),last_error=NULL WHERE id=?",
        time,
        id
      );
    } else {
      update(
        "UPDATE event_files SET state='deleting',event_id=NULL WHERE workspace_id=? AND event_id=?",
        w,
        id
      );
      update(
        "DELETE FROM event_refs WHERE workspace_id=? AND (event_id=? OR (kind='event' AND target_id=?))",
        w,
        id,
        id
      );
      update(
        `UPDATE customer_events SET state=?,revision=revision+1,title='Removed',summary=NULL,body_json=NULL,external_id=NULL,
 actor_name=NULL,label=NULL,icon=NULL,type='history.removed',category=NULL,attachment_count=0,last_error=NULL WHERE id=?`,
        action === "delete" ? "deleted" : "redacted",
        id
      );
      if (action === "delete")
        update(
          "UPDATE event_audit SET before_ids=NULL,after_ids=NULL WHERE workspace_id=? AND event_id=?",
          w,
          id
        );
    }
  }
  const [result] = await db.batch(statements);
  if (!result.meta.changes) throw new EventError("refresh_event", 409);
  if (action === "retry") await processReceipt(env, id);
}
