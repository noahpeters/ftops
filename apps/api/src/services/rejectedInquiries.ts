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
  await Promise.all([sendAlerts(env, site), sendFeedback(env, site)]);
}

type Site = { id: string; workspace_id: string; domain: string };

async function sendAlerts(env: Env, site: Site) {
  if (site.domain !== "from-trees.com" || !env.RESEND_API_KEY || !env.DAILY_SUMMARY_FROM_EMAIL)
    return;
  const now = Date.now();
  const due = await env.DB.prepare(
    "SELECT submission_id,evidence,alert_started FROM rejected_inquiries WHERE integration_id=? AND workspace_id=? AND alert_state='pending' AND alert_due<=? ORDER BY alert_due LIMIT 10"
  )
    .bind(site.id, site.workspace_id, now)
    .all<{ submission_id: string; evidence: string; alert_started: number | null }>();
  for (const row of due.results) {
    const key = [site.id, row.submission_id];
    const claim = await env.DB.prepare(
      "UPDATE rejected_inquiries SET alert_started=coalesce(alert_started,?), alert_due=? WHERE integration_id=? AND submission_id=? AND alert_due<=? AND alert_state='pending'"
    )
      .bind(now, now + 120000, ...key, now)
      .run();
    if (!claim.meta.changes) continue;
    // Keep retries within Resend's idempotency window.
    if (row.alert_started !== null && now - row.alert_started >= 23 * 3600000) {
      await env.DB.prepare(
        "UPDATE rejected_inquiries SET alert_state='review' WHERE integration_id=? AND submission_id=?"
      )
        .bind(...key)
        .run();
      continue;
    }
    const entry = JSON.parse(row.evidence) as Evidence & {
      name: string;
      email: string;
      phone: string;
      projectType: string;
    };
    const text = [
      "From Trees blocked a sales pitch. The form returned a cease-and-desist notice. No customer was created.",
      "Submission ID: " + row.submission_id,
      "Submitted: " + new Date(entry.at).toISOString(),
      "Form: " + entry.path,
      "Unverified sender details and message follow. Do not open links.",
      [entry.name, entry.email, entry.phone, entry.projectType, entry.message]
        .filter(Boolean)
        .join("\n")
        .replace(/\.(?=[a-z0-9])/gi, "[.]"),
    ].join("\n\n");
    try {
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(5000),
        headers: {
          authorization: "Bearer " + env.RESEND_API_KEY,
          "content-type": "application/json",
          "idempotency-key": "spam-alert-" + site.id + "-" + row.submission_id,
        },
        body: JSON.stringify({
          from: env.DAILY_SUMMARY_FROM_EMAIL,
          to: "spam-alert@fromtrees.studio",
          subject: "Blocked website inquiry — " + row.submission_id,
          text,
        }),
      });
      if (!response.ok || !(await response.json<{ id?: string }>()).id) throw Error("alert_failed");
      await env.DB.prepare(
        "UPDATE rejected_inquiries SET alert_state='sent' WHERE integration_id=? AND submission_id=?"
      )
        .bind(...key)
        .run();
    } catch {
      console.error("spam_alert_pending", { submissionId: row.submission_id });
    }
  }
}

async function sendFeedback(env: Env, site: Site) {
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
