import type { Env } from "../lib/types";
import { websiteAcquisitionIntegration } from "../lib/websiteAcquisitionIntegration";

type Evidence = {
  id: string;
  at: number;
  path: string;
  notice: string;
  message: string;
  meta?: { fbc?: string; fbp?: string; source?: string; agent?: string };
};

function eventFor(row: Evidence) {
  const m = row.meta;
  if (!m || !m.agent || typeof m.agent !== "string" || m.agent.length > 1024) return null;
  const fbc =
    typeof m.fbc === "string" && /^fb\.\d+\.\d{13}\.[A-Za-z0-9_.-]{1,2000}$/.test(m.fbc)
      ? m.fbc
      : undefined;
  const fbp = typeof m.fbp === "string" && /^fb\.\d+\.\d{13}\.\d+$/.test(m.fbp) ? m.fbp : undefined;
  if (!fbc && !(fbp && /^(meta|facebook|fb|ig|instagram)$/i.test(m.source || ""))) return null;
  return JSON.stringify({
    event_name: "UnqualifiedLead",
    event_id: "rejected-" + row.id,
    event_time: Math.floor(row.at / 1000),
    action_source: "website",
    event_source_url: "https://from-trees.com" + row.path,
    user_data: { fbc, fbp, client_user_agent: m.agent },
  });
}

// Service binding only. Never route a rejection through customer intake.
export async function recordRejection(request: Request, env: Env, ctx: ExecutionContext) {
  const site = await websiteAcquisitionIntegration(env);
  if (!site?.is_active) return new Response(null, { status: 503 });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 98304) return new Response(null, { status: 413 });
  const row = parseEvidence(raw);
  if (
    !row ||
    typeof row.id !== "string" ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id) ||
    !Number.isSafeInteger(row.at) ||
    row.at <= 0 ||
    row.at > Date.now() + 60000 ||
    typeof row.path !== "string" ||
    !/^\/(contact|inquire\/[a-z-]+(?:\/contact)?)\/?$/.test(row.path) ||
    row.notice !== "cease-v1" ||
    typeof row.message !== "string" ||
    !row.message ||
    row.message.length > 10000
  )
    return new Response(null, { status: 400 });
  const event = eventFor(row);
  await env.DB.prepare(
    "INSERT INTO rejected_inquiries(integration_id,workspace_id,submission_id,rejected_at,evidence,meta_event,meta_state) VALUES(?,?,?,?,?,?,?) ON CONFLICT(integration_id,submission_id) DO NOTHING"
  )
    .bind(site.id, site.workspace_id, row.id, row.at, raw, event, event ? "pending" : "skipped")
    .run();
  if (event)
    ctx.waitUntil(retryRejections(env).catch(() => console.error("rejection_delivery_failed")));
  return Response.json({ logged: row.id });
}

function parseEvidence(raw: string): Evidence | null {
  try {
    return JSON.parse(raw) as Evidence;
  } catch {
    return null;
  }
}

export async function retryRejections(env: Env) {
  const site = await websiteAcquisitionIntegration(env);
  if (!site?.is_active) return;
  const now = Date.now();
  const rows = await env.DB.prepare(
    "SELECT submission_id,meta_event,attempts,rejected_at FROM rejected_inquiries WHERE integration_id=? AND workspace_id=? AND meta_state IN ('pending','sending') AND next_attempt<=? ORDER BY next_attempt LIMIT 10"
  )
    .bind(site.id, site.workspace_id, now)
    .all<{ submission_id: string; meta_event: string; attempts: number; rejected_at: number }>();
  for (const row of rows.results) {
    const key = [site.id, row.submission_id, row.attempts];
    const claim = await env.DB.prepare(
      "UPDATE rejected_inquiries SET meta_state='sending', next_attempt=?,attempts=attempts+1 WHERE integration_id=? AND submission_id=? AND attempts=? AND meta_state IN ('pending','sending') AND next_attempt<=?"
    )
      .bind(Date.now() + 60000, ...key, now)
      .run();
    if (!claim.meta.changes) continue;
    let error: string | null = "missing_configuration";
    if (now - row.rejected_at >= 7 * 86400000) error = "expired";
    else if (env.META_CAPI_TOKEN && env.META_DATASET_ID && /^\d+$/.test(env.META_DATASET_ID)) {
      try {
        const result = await fetch(
          "https://graph.facebook.com/v25.0/" + env.META_DATASET_ID + "/events",
          {
            method: "POST",
            headers: {
              Authorization: "Bearer " + env.META_CAPI_TOKEN,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ data: [JSON.parse(row.meta_event)] }),
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          }
        );
        error = !result.ok
          ? "http_" + result.status
          : (await result.json<{ events_received?: number }>()).events_received === 1
            ? null
            : "missing_receipt";
      } catch {
        error = "network_or_invalid_response";
      }
    }
    await env.DB.prepare(
      "UPDATE rejected_inquiries SET meta_state=?,last_error=?,next_attempt=? WHERE integration_id=? AND submission_id=? AND attempts=? AND meta_state='sending'"
    )
      .bind(
        error === null ? "sent" : error === "expired" ? "review" : "pending",
        error,
        Date.now() + Math.min(3600000, 60000 * 2 ** Math.min(row.attempts, 6)),
        site.id,
        row.submission_id,
        row.attempts + 1
      )
      .run();
  }
}
