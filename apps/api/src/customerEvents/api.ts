import type { Env } from "../lib/types";
import { authenticateProducer } from "./auth";
import { EventError, requireScope, type Producer } from "./contract";
import { handleAttachments } from "./files";
import { recordEvent, retrieveEvent } from "./ledger";
import { resolveCustomers } from "./processing";
import { fields, text, customerRef } from "./validate";
import { readJson } from "./request";

function failure(error: unknown) {
  const e = error instanceof EventError ? error : new EventError("service_unavailable", 503);
  return {
    status: e.status,
    state: e.status >= 500 ? "retryable" : "rejected",
    error: e.code,
    field: e.field,
  };
}

async function report(env: Env, p: Producer, kind: string, code: string) {
  const id = crypto.randomUUID();
  console.warn(
    JSON.stringify({
      event: "customer_event_error",
      id,
      integrationId: p.integrationId,
      kind,
      code,
    })
  );
  await env.DB.prepare(
    "INSERT INTO event_failures(id,workspace_id,integration_id,kind,code,created_at) VALUES(?,?,?,?,?,?)"
  )
    .bind(id, p.workspaceId, p.integrationId, kind, code, new Date().toISOString())
    .run()
    .catch(() => undefined);
}

export async function handleProducerApi(path: string[], request: Request, env: Env) {
  let producer: Producer | undefined;
  const [version, resource, id, ...rest] = path;
  const kind = resource === "attachments" ? "attachment" : "ingestion";
  try {
    const p = (producer = await authenticateProducer(request, env));
    if (version !== "v1" || new URL(request.url).search) throw new EventError("invalid_route", 404);
    if (resource === "attachments") {
      const result = await handleAttachments(path.slice(2), request, env, p);
      if (!result.ok) await report(env, p, kind, "attachment_http_" + result.status);
      return result;
    }
    if (rest.length) throw new EventError("invalid_route", 404);
    if (request.method === "POST") {
      if (resource === "events" && !id) {
        const result = await recordEvent(env, p, await readJson(request, 524288));
        return Response.json(result, { status: result.duplicate ? 200 : 202 });
      }
      if (resource === "batch" && !id) {
        requireScope(p, "event:create");
        const { events } = fields(await readJson(request, 4194304), ["events"]);
        if (!Array.isArray(events) || !events.length || events.length > 25)
          throw new EventError("invalid_batch_size", 422, "events");
        const results = [];
        for (const [index, item] of events.entries()) {
          try {
            const result = await recordEvent(env, p, item);
            results.push({ index, status: result.duplicate ? 200 : 202, ...result });
          } catch (error) {
            const info = failure(error);
            await report(env, p, kind, info.error);
            results.push({ index, ...info });
          }
        }
        return Response.json({ results });
      }
      if (resource === "lookup" && !id) {
        const row = fields(await readJson(request, 4096), ["externalId"]);
        return Response.json(await retrieveEvent(env, p, text(row.externalId, "externalId"), true));
      }
      if (resource === "customers" && id === "lookup") {
        requireScope(p, "customer:lookup");
        const ref = customerRef(await readJson(request, 4096));
        const [customer] = await resolveCustomers(env, p.workspaceId, p.integrationId, [ref]);
        if (!customer) throw new EventError("customer_not_found", 404);
        return Response.json({ id: customer.id, name: customer.display_name });
      }
    }
    if (request.method === "GET") {
      if ((resource === "events" || resource === "results") && id)
        return Response.json(await retrieveEvent(env, p, id, false, resource === "results"));
      if (resource === "health" && !id) {
        requireScope(p, "event:read");
        const args = [p.workspaceId, p.integrationId];
        const [states, errors] = await env.DB.batch([
          env.DB.prepare(
            "SELECT state,count(*) total,max(ingested_at) lastIngestion,sum(duplicates) duplicates FROM customer_events WHERE workspace_id=? AND integration_id=? GROUP BY state"
          ).bind(...args),
          env.DB.prepare(
            "SELECT id,kind,code,created_at FROM event_failures WHERE workspace_id=? AND integration_id=? ORDER BY created_at DESC LIMIT 20"
          ).bind(...args),
        ]);
        return Response.json({ states: states.results, errors: errors.results });
      }
    }
    throw new EventError("invalid_route", 404);
  } catch (error) {
    const info = failure(error);
    if (producer) await report(env, producer, kind, info.error);
    return Response.json(info, { status: info.status });
  }
}
