import { canAdminWorkspace, type Actor } from "../lib/access";
import { badRequest, forbidden, json, methodNotAllowed, notFound } from "../lib/http";
import type { Env } from "../lib/types";
import { issueProducer, producerSettings, updateProducer, type ProducerRow } from "./auth";
import { EventError } from "./contract";
import { readJson } from "./request";
import { administerEvent } from "./processing";

const pageSize = 25;

async function overview(env: Env, workspace: string, after: string) {
  // A single grouped query per workspace page. No payloads or per-integration D1 calls.
  const rows = await env.DB.prepare(
    `
    WITH page AS (
      SELECT * FROM integrations WHERE workspace_id=? AND provider='event_producer'
      AND id>? ORDER BY id LIMIT ?
    ), events AS (
      SELECT integration_id,count(*) accepted,
        count(*) FILTER(WHERE state='processed') processed,
        count(*) FILTER(WHERE state IN ('accepted','pending')) pending,
        count(*) FILTER(WHERE state='unresolved') unresolved,
        count(*) FILTER(WHERE state IN ('retryable','failed')) failed,
        sum(duplicates) duplicates,max(ingested_at) last_ingestion,
        round(avg(max(0,(julianday(processed_at)-julianday(ingested_at))*86400000))) latency_ms
      FROM customer_events WHERE workspace_id=? AND integration_id IN (SELECT id FROM page)
      GROUP BY integration_id
    ), errors AS (
      SELECT integration_id,
        count(*) FILTER(WHERE kind='attachment') attachment_failures,
        count(*) FILTER(WHERE kind='ingestion') ingestion_failures
      FROM event_failures WHERE workspace_id=? AND integration_id IN (SELECT id FROM page)
        AND created_at>=strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')
      GROUP BY integration_id
    )
    SELECT page.*,events.accepted,events.processed,events.pending,events.failed,events.unresolved,
       events.duplicates,events.last_ingestion,events.latency_ms,errors.attachment_failures,errors.ingestion_failures
    FROM page LEFT JOIN events ON events.integration_id=page.id
    LEFT JOIN errors ON errors.integration_id=page.id ORDER BY page.id
  `
  )
    .bind(workspace, after, pageSize + 1, workspace, workspace)
    .all<
      ProducerRow & {
        accepted: number | null;
        processed: number | null;
        pending: number | null;
        failed: number | null;
        unresolved: number | null;
        duplicates: number | null;
        last_ingestion: string | null;
        latency_ms: number | null;
        attachment_failures: number | null;
        ingestion_failures: number | null;
      }
    >();
  const items = await Promise.all(
    rows.results.slice(0, pageSize).map(async (row) => ({
      ...(await producerSettings(env, row)),
      accepted: row.accepted ?? 0,
      processed: row.processed ?? 0,
      pending: row.pending ?? 0,
      failed: row.failed ?? 0,
      unresolved: row.unresolved ?? 0,
      duplicates: row.duplicates ?? 0,
      lastIngestion: row.last_ingestion,
      latencyMs: row.latency_ms,
      attachmentFailures: row.attachment_failures ?? 0,
      ingestionFailures: row.ingestion_failures ?? 0,
    }))
  );
  return json({ items, next: rows.results.length > pageSize ? items.at(-1)?.integrationId : null });
}

type Summary = { id: string; ingested_at: string; requested: string | null };

async function queuePage(env: Env, workspace: string, id: string, params: URLSearchParams) {
  const view = params.get("view") ?? "attention";
  if (!["all", "attention", "unresolved"].includes(view)) return badRequest("invalid_view");
  const before = params.get("before");
  const filter =
    view === "attention"
      ? "AND state IN ('accepted','pending','failed','retryable','unresolved')"
      : view === "unresolved"
        ? "AND state='unresolved'"
        : "";
  const page = env.DB.prepare(
    `
    SELECT id,external_id,title,type,ingested_at,state,attempts,last_error,revision,
      CASE WHEN state='unresolved' THEN json_extract(body_json,'$.customers') END requested
    FROM customer_events WHERE workspace_id=? AND integration_id=? ${filter}
    ${before ? "AND (ingested_at,id)<(SELECT ingested_at,id FROM customer_events WHERE workspace_id=? AND integration_id=? AND id=?)" : ""}
    ORDER BY ingested_at DESC,id DESC LIMIT ?`
  ).bind(workspace, id, ...(before ? [workspace, id, before] : []), pageSize + 1);
  const errors = env.DB.prepare(
    `
    SELECT id,kind,code,created_at FROM event_failures WHERE workspace_id=? AND integration_id=?
    ORDER BY created_at DESC,id DESC LIMIT 10`
  ).bind(workspace, id);
  const [events, failures] = await env.DB.batch([page, errors]);
  const rows = (events.results as Summary[]).slice(0, pageSize);
  const memberships = rows.length
    ? (
        await env.DB.prepare(
          `
    SELECT m.event_id,c.id,c.display_name FROM event_customers m
    JOIN customers c ON m.customer_id=c.id AND c.workspace_id=m.workspace_id
    WHERE m.workspace_id=? AND m.event_id IN (${rows.map(() => "?").join(",")})
    ORDER BY c.display_name,c.id`
        )
          .bind(workspace, ...rows.map((row) => row.id))
          .all<{ event_id: string; id: string; display_name: string }>()
      ).results
    : [];
  const items = rows.map((row) => ({
    ...row,
    requested: row.requested ? JSON.parse(row.requested) : [],
    customers: memberships
      .filter((m) => m.event_id === row.id)
      .map((m) => ({ id: m.id, name: m.display_name })),
  }));
  return json({
    items,
    failures: failures.results,
    next: events.results.length > pageSize ? rows.at(-1)?.id : null,
  });
}

async function payload(request: Request) {
  const data: unknown = await readJson(request, 65536);
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw new EventError("invalid_request", 400);
  return data as Record<string, unknown>;
}

export async function manageProducers(
  path: string[],
  request: Request,
  env: Env,
  url: URL,
  actor: Actor
) {
  const workspace = url.searchParams.get("workspaceId")?.trim();
  if (!workspace) return badRequest("missing_workspace_id");
  if (!canAdminWorkspace(actor, workspace)) return forbidden("forbidden");
  try {
    if (!path.length) {
      if (request.method === "GET")
        return await overview(env, workspace, url.searchParams.get("after") ?? "");
      if (request.method !== "POST") return methodNotAllowed(["GET", "POST"]);
      const body = await payload(request);
      if (typeof body.producer !== "string" || !Array.isArray(body.scopes))
        return badRequest("missing_producer_or_scopes");
      return json(await issueProducer(env, workspace, body.producer, body.scopes), 201, {
        "Cache-Control": "no-store",
      });
    }
    const [id, resource, eventId] = path;
    const row = await env.DB.prepare(
      "SELECT * FROM integrations WHERE workspace_id=? AND id=? AND provider='event_producer'"
    )
      .bind(workspace, id)
      .first<ProducerRow>();
    if (!row) return notFound("producer_not_found");
    if (path.length === 1) {
      if (request.method !== "PATCH") return methodNotAllowed(["PATCH"]);
      return json(await updateProducer(env, row, await payload(request)), 200, {
        "Cache-Control": "no-store",
      });
    }
    if (resource !== "events" || path.length > 3) return notFound("Route not found");
    if (!eventId) {
      if (request.method !== "GET") return methodNotAllowed(["GET"]);
      return await queuePage(env, workspace, id, url.searchParams);
    }
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    const { action, customerIds, revision } = await payload(request);
    if (action !== "retry" && action !== "associate" && action !== "redact" && action !== "delete")
      return badRequest("invalid_action");
    if (
      action === "associate" &&
      (!Array.isArray(customerIds) ||
        !customerIds.length ||
        customerIds.length > 32 ||
        new Set(customerIds).size !== customerIds.length ||
        customerIds.some((id) => typeof id !== "string" || !id.trim()))
    )
      return badRequest("invalid_customer_ids");
    const event = await env.DB.prepare(
      "SELECT revision FROM customer_events WHERE workspace_id=? AND integration_id=? AND id=?"
    )
      .bind(workspace, id, eventId)
      .first<{ revision: number }>();
    if (!event) return notFound("event_not_found");
    if (event.revision !== revision) return json({ error: "refresh_event" }, 409);
    await administerEvent(
      env,
      workspace,
      eventId,
      actor.email,
      action,
      action === "associate" ? (customerIds as string[]) : undefined,
      event.revision
    );
    return json({ ok: true });
  } catch (error) {
    if (error instanceof EventError)
      return json({ error: error.code, field: error.field }, error.status);
    throw error;
  }
}
