import type { Env } from "../lib/types";
import { sha256Hex } from "../lib/hash";
import { stableStringify } from "../lib/jsonStable";
import { attachmentIds } from "./content";
import { EventError, requireScope, type Producer } from "./contract";
import { references, validateEvent } from "./validate";

const lookup = "workspace_id=? AND integration_id=? AND producer=? AND external_key=?";
export const summary =
  "id,state,ingested_at AS ingestedAt,processed_at AS processedAt,last_error AS error,attempts";
type Receipt = { id: string; state: string; content_hash: string };
export async function recordEvent(env: Env, p: Producer, raw: unknown) {
  requireScope(p, "event:create");
  const e = validateEvent(raw, p);
  const [key, hash] = await Promise.all([sha256Hex(e.externalId), sha256Hex(stableStringify(raw))]);
  const db = env.DB;
  const { workspaceId: w, integrationId: i, producer } = p;
  const identity = [w, i, producer, key];
  const files = attachmentIds(e.blocks ?? []);
  if (files.length) requireScope(p, "attachment:upload");
  const now = Date.now(),
    id = crypto.randomUUID();
  const prepared = JSON.stringify(e);
  const statements: D1PreparedStatement[] = [];
  // Gate the insert and file claim in one D1 transaction. A concurrent replay
  // can still read the committed receipt after the original has claimed its files.
  statements.push(
    db
      .prepare(
        `INSERT INTO customer_events(
 id,workspace_id,integration_id,producer,external_key,content_hash,external_id,type,category,schema_version,
 occurred_at,ingested_at,title,summary,actor_name,label,icon,body_json,attachment_count,state,due)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'accepted',?
 WHERE (SELECT count(*) FROM event_files WHERE workspace_id=? AND integration_id=? AND state='ready'
 AND expires_at>? AND id IN (SELECT value FROM json_each(?)))=?
 AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.customers') j JOIN customers c ON c.id=json_extract(j.value,'$.id') WHERE c.workspace_id<>?)
 AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.contactIds') j WHERE NOT EXISTS(SELECT 1 FROM contacts t WHERE t.id=j.value AND t.workspace_id=?))
 AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.projectIds') j WHERE NOT EXISTS(SELECT 1 FROM projects t WHERE t.id=j.value AND t.workspace_id=?))
 AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.opportunityIds') j WHERE NOT EXISTS(SELECT 1 FROM customer_opportunities t WHERE t.id=j.value AND t.workspace_id=?))
 AND NOT EXISTS(SELECT 1 FROM json_each(?,'$.relatedEvents') j WHERE NOT EXISTS(
 SELECT 1 FROM customer_events e WHERE e.id=json_extract(j.value,'$.id') AND e.workspace_id=? AND e.integration_id=? AND e.state NOT IN ('redacted','deleted')))
 ON CONFLICT(workspace_id,integration_id,producer,external_key) DO NOTHING`
      )
      .bind(
        id,
        ...identity,
        hash,
        e.externalId,
        e.type,
        e.category ?? e.presentation?.category ?? null,
        e.schemaVersion,
        e.occurredAt,
        new Date(now).toISOString(),
        e.title,
        e.summary ?? null,
        e.actor?.name ?? null,
        e.presentation?.label ?? null,
        e.presentation?.icon ?? null,
        prepared,
        files.length,
        now,
        w,
        i,
        now,
        JSON.stringify(files),
        files.length,
        JSON.stringify({ customers: e.customers }),
        w,
        JSON.stringify({ contactIds: e.contactIds }),
        w,
        JSON.stringify({ projectIds: e.projectIds }),
        w,
        JSON.stringify({ opportunityIds: e.opportunityIds }),
        w,
        JSON.stringify({ relatedEvents: e.relatedEvents }),
        w,
        i
      )
  );
  if (files.length)
    statements.push(
      db
        .prepare(
          `UPDATE event_files SET event_id=?,state='attached'
 WHERE workspace_id=? AND integration_id=? AND id IN (SELECT value FROM json_each(?)) AND EXISTS(SELECT 1 FROM customer_events WHERE id=?)`
        )
        .bind(id, w, i, JSON.stringify(files), id)
    );
  const refs = references(e);
  if (refs.length)
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO event_refs(workspace_id,event_id,kind,target_id,relationship)
 SELECT ?,?,json_extract(value,'$.kind'),json_extract(value,'$.id'),json_extract(value,'$.relationship')
 FROM json_each(?) WHERE EXISTS(SELECT 1 FROM customer_events WHERE id=?)`
        )
        .bind(w, id, JSON.stringify(refs), id)
    );
  statements.push(
    db
      .prepare(
        "UPDATE customer_events SET duplicates=duplicates+1 WHERE " +
          lookup +
          " AND content_hash=? AND id<>?"
      )
      .bind(...identity, hash, id),
    db
      .prepare("SELECT " + summary + ",content_hash FROM customer_events WHERE " + lookup)
      .bind(...identity)
  );
  const result = await db.batch<Receipt>(statements);
  const row = result.at(-1)?.results[0];
  if (!row)
    throw new EventError(
      files.length ? "check_attachments_and_associations" : "invalid_association",
      422,
      files.length ? "blocks" : "associations"
    );
  if (row.content_hash !== hash) throw new EventError("external_id_conflict", 409, "externalId");
  const { content_hash: storedHash, ...receipt } = row;
  const duplicate = row.id !== id && storedHash === hash;
  if (!duplicate) {
    try {
      await env.EVENT_QUEUE.send({ customerReceipt: id });
    } catch {
      console.warn(JSON.stringify({ event: "customer_event_queue_unavailable", id }));
    }
  }
  return { ...receipt, duplicate };
}

export async function retrieveEvent(
  env: Env,
  p: Producer,
  id: string,
  byExternal = false,
  resultOnly = false
) {
  requireScope(p, "event:read");
  const where = byExternal ? lookup : "workspace_id=? AND integration_id=? AND producer=? AND id=?";
  const row = await env.DB.prepare(
    "SELECT " + summary + (resultOnly ? "" : ",body_json") + " FROM customer_events WHERE " + where
  )
    .bind(p.workspaceId, p.integrationId, p.producer, byExternal ? await sha256Hex(id) : id)
    .first<Receipt & { body_json?: string }>();
  if (!row) throw new EventError("event_not_found", 404);
  const { body_json: body, ...receipt } = row;
  if (resultOnly || !body) return receipt;
  const customers = await env.DB.prepare(
    "SELECT customer_id FROM event_customers WHERE workspace_id=? AND event_id=? ORDER BY customer_id"
  )
    .bind(p.workspaceId, row.id)
    .all<{ customer_id: string }>();
  return {
    ...receipt,
    producer: p.producer,
    integrationId: p.integrationId,
    event: JSON.parse(body),
    customerIds: customers.results.map((r) => r.customer_id),
  };
}
