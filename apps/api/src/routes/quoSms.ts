import { canAccessWorkspace, canAdminWorkspace, type Actor } from "../lib/access";
import { badRequest, forbidden, json, methodNotAllowed } from "../lib/http";
import type { Env } from "../lib/types";
import { isTrustedMutationOrigin } from "../lib/security";
import { nowISO } from "../lib/utils";
import { normalizePhone } from "../services/quo";
import {
  ingestSms,
  quoSmsRequest,
  validateSmsMapping,
  type SmsMapping,
  type SmsMessage,
} from "../services/quoSms";

async function readBody(request: Request): Promise<Record<string, unknown>> {
  try {
    const body = await request.json();
    return body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
function string(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}
function errorCode(error: unknown) {
  return error instanceof Error && /^quo_[a-z0-9_]+$/.test(error.message)
    ? error.message
    : "quo_request_failed";
}

export async function handleSmsMappings(request: Request, env: Env, actor: Actor, url: URL) {
  const workspaceId = url.searchParams.get("workspaceId") || "";
  if (!workspaceId) return badRequest("missing_workspace_id");
  if (!canAdminWorkspace(actor, workspaceId)) return forbidden("forbidden");
  if (request.method === "GET") {
    const rows = await env.DB.prepare(
      `SELECT u.user_id,u.name,u.email,m.integration_id,m.quo_user_id,m.phone_number_id FROM users u LEFT JOIN quo_sms_mappings m ON m.workspace_id=u.workspace_id AND m.user_id=u.user_id WHERE u.workspace_id=? ORDER BY u.name`
    )
      .bind(workspaceId)
      .all();
    return json(rows.results || []);
  }
  if (!["PUT", "DELETE"].includes(request.method))
    return methodNotAllowed(["GET", "PUT", "DELETE"]);
  if (!isTrustedMutationOrigin(request)) return forbidden("csrf_origin_invalid");
  const body = await readBody(request);
  const userId = string(body.userId);
  if (!userId) return badRequest("missing_user_id");
  if (request.method === "DELETE") {
    await env.DB.prepare(`DELETE FROM quo_sms_mappings WHERE workspace_id=? AND user_id=?`)
      .bind(workspaceId, userId)
      .run();
    return json({ ok: true });
  }
  const mapping: SmsMapping = {
    workspace_id: workspaceId,
    user_id: userId,
    integration_id: string(body.integrationId),
    quo_user_id: string(body.quoUserId),
    phone_number_id: string(body.phoneNumberId),
  };
  try {
    await validateSmsMapping(env, mapping);
  } catch (error) {
    return badRequest(errorCode(error));
  }
  await env.DB.prepare(
    `INSERT INTO quo_sms_mappings(workspace_id,user_id,integration_id,quo_user_id,phone_number_id,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(workspace_id,user_id) DO UPDATE SET integration_id=excluded.integration_id,quo_user_id=excluded.quo_user_id,phone_number_id=excluded.phone_number_id,updated_at=excluded.updated_at`
  )
    .bind(
      workspaceId,
      userId,
      mapping.integration_id,
      mapping.quo_user_id,
      mapping.phone_number_id,
      nowISO()
    )
    .run();
  return json({ ok: true });
}
export async function handleCustomerSms(
  request: Request,
  env: Env,
  actor: Actor,
  workspaceId: string,
  customerId: string
) {
  if (!canAccessWorkspace(actor, workspaceId)) return forbidden("forbidden");
  if (
    !(await env.DB.prepare(`SELECT id FROM customers WHERE id=? AND workspace_id=?`)
      .bind(customerId, workspaceId)
      .first())
  )
    return badRequest("invalid_sms_customer");
  if (!["GET", "POST", "PUT"].includes(request.method))
    return methodNotAllowed(["GET", "POST", "PUT"]);
  if (request.method !== "GET" && !isTrustedMutationOrigin(request))
    return forbidden("csrf_origin_invalid");
  const mappings = await env.DB.prepare(
    `SELECT m.* FROM users u LEFT JOIN quo_sms_mappings m ON u.workspace_id=m.workspace_id AND u.user_id=m.user_id WHERE u.workspace_id=? AND u.email=?`
  )
    .bind(workspaceId, actor.email)
    .all<SmsMapping>();
  const mapping = mappings.results?.length === 1 ? mappings.results[0] : null;
  const contacts = await env.DB.prepare(
    `SELECT id,display_name,phone FROM contacts WHERE workspace_id=? AND customer_id=? AND status='active' AND phone IS NOT NULL`
  )
    .bind(workspaceId, customerId)
    .all<{ id: string; display_name: string; phone: string }>();
  if (request.method === "GET") {
    let sender: string | null = null;
    let error: string | null = null;
    try {
      if (!mapping?.integration_id) throw new Error("quo_mapping_missing_or_ambiguous");
      sender = (await validateSmsMapping(env, mapping)).number;
    } catch (e) {
      error = errorCode(e);
    }
    const consent = await env.DB.prepare(
      `SELECT phone,status FROM sms_consent WHERE workspace_id=?`
    )
      .bind(workspaceId)
      .all<{ phone: string; status: string }>();
    return json({
      sender,
      error,
      contacts: (contacts.results || []).map((c) => ({
        ...c,
        phone: normalizePhone(c.phone),
        consent:
          consent.results?.find((row) => row.phone === normalizePhone(c.phone))?.status ||
          "unknown",
      })),
    });
  }
  const body = await readBody(request);
  const contact = (contacts.results || []).find((c) => c.id === string(body.contactId));
  const phone = normalizePhone(contact?.phone ?? null);
  if (!contact || !phone) return badRequest("invalid_sms_contact");
  if (request.method === "PUT") {
    const status = string(body.status);
    const evidence = string(body.evidence);
    if (!["consented", "opted_out"].includes(status) || !evidence || evidence.length > 1000)
      return badRequest("sms_consent_evidence_required");
    // STOP suppression cannot be accidentally removed by checking a consent box.
    const previous = await env.DB.prepare(
      `SELECT status FROM sms_consent WHERE workspace_id=? AND phone=?`
    )
      .bind(workspaceId, phone)
      .first<{ status: string }>();
    if (previous?.status === "opted_out" && status === "consented")
      return badRequest("sms_opt_out_requires_review");
    const saved = await env.DB.prepare(
      `INSERT INTO sms_consent(workspace_id,phone,status,evidence,updated_by,updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT(workspace_id,phone) DO UPDATE SET status=excluded.status,evidence=excluded.evidence,updated_by=excluded.updated_by,updated_at=excluded.updated_at WHERE sms_consent.status<>'opted_out' OR excluded.status='opted_out'`
    )
      .bind(workspaceId, phone, status, evidence, actor.email, nowISO())
      .run();
    if (!saved.meta.changes) return badRequest("sms_opt_out_requires_review");
    return json({ ok: true });
  }
  if (["from", "userId", "phoneNumberId", "quoUserId", "integrationId"].some((key) => key in body))
    return badRequest("sms_sender_override_forbidden");
  const content = string(body.content);
  const requestId = string(body.requestId);
  if (!content || content.length > 1600 || !/^[a-zA-Z0-9_-]{16,100}$/.test(requestId))
    return badRequest("invalid_sms_request");
  if (!mapping?.integration_id) return badRequest("quo_mapping_missing_or_ambiguous");
  let validated: Awaited<ReturnType<typeof validateSmsMapping>>;
  try {
    validated = await validateSmsMapping(env, mapping);
  } catch (error) {
    return badRequest(errorCode(error));
  }
  // NANP shares +1; require both US/Canada permission rather than guessing a country.
  const regions = phone.startsWith("+1") ? ["US", "CA"] : ["Intl"];
  if (regions.some((region) => validated.messaging[region] !== "unrestricted"))
    return badRequest("quo_number_messaging_restricted");
  const consent = await env.DB.prepare(
    `SELECT status FROM sms_consent WHERE workspace_id=? AND phone=?`
  )
    .bind(workspaceId, phone)
    .first<{ status: string }>();
  if (consent?.status !== "consented") return badRequest("sms_consent_required_or_opted_out");
  const claimed = await env.DB.prepare(
    `INSERT OR IGNORE INTO quo_sms_sends(workspace_id,request_id,customer_id,user_id,contact_id,content,state,created_at) VALUES (?,?,?,?,?,?,'sending',?)`
  )
    .bind(workspaceId, requestId, customerId, mapping.user_id, contact.id, content, nowISO())
    .run();
  if (!claimed.meta.changes) {
    const previous = await env.DB.prepare(
      `SELECT customer_id,user_id,contact_id,content,state,message_id,error FROM quo_sms_sends WHERE workspace_id=? AND request_id=?`
    )
      .bind(workspaceId, requestId)
      .first<{
        customer_id: string;
        user_id: string;
        contact_id: string;
        content: string;
        state: string;
        message_id: string;
        error: string;
      }>();
    if (
      !previous ||
      previous.customer_id !== customerId ||
      previous.user_id !== mapping.user_id ||
      previous.contact_id !== contact.id ||
      previous.content !== content
    )
      return json({ error: "sms_request_id_conflict" }, 409);
    return json(
      {
        state: previous.state,
        messageId: previous.message_id,
        error: previous.error,
        warning: previous.error,
      },
      previous.state === "accepted" ? 200 : 409
    );
  }
  try {
    const current = await env.DB.prepare(
      `SELECT m.user_id FROM quo_sms_mappings m JOIN integrations i ON i.id=m.integration_id AND i.workspace_id=m.workspace_id JOIN users u ON u.workspace_id=m.workspace_id AND u.user_id=m.user_id WHERE m.workspace_id=? AND m.user_id=? AND m.integration_id=? AND m.quo_user_id=? AND m.phone_number_id=? AND i.is_active=1 AND i.provider='quo' AND i.environment='production' AND u.email=?`
    )
      .bind(
        workspaceId,
        mapping.user_id,
        mapping.integration_id,
        mapping.quo_user_id,
        mapping.phone_number_id,
        actor.email
      )
      .first();
    if (!current) throw new Error("quo_mapping_revoked");
    // Recheck consent after remote permission validation and immediately before sending.
    const allowed = await env.DB.prepare(
      `SELECT status FROM sms_consent WHERE workspace_id=? AND phone=?`
    )
      .bind(workspaceId, phone)
      .first<{ status: string }>();
    if (allowed?.status !== "consented") throw new Error("quo_sms_opted_out");
    const response = await quoSmsRequest(validated.config, "/messages", {
      content,
      from: mapping.phone_number_id,
      to: [phone],
      userId: mapping.quo_user_id,
    });
    const message = response.data as SmsMessage;
    if (!message?.id) throw new Error("quo_send_response_invalid");
    // Keep the provider's actual attribution. A mismatch is visible, never relabelled.
    const attributionError =
      message.userId !== mapping.quo_user_id ||
      message.phoneNumberId !== mapping.phone_number_id ||
      message.from !== validated.number
        ? "quo_attribution_mismatch"
        : null;
    await env.DB.prepare(
      `UPDATE quo_sms_sends SET state='accepted',message_id=?,error=? WHERE workspace_id=? AND request_id=?`
    )
      .bind(message.id, attributionError, workspaceId, requestId)
      .run();
    await ingestSms(env, workspaceId, mapping.integration_id, message, customerId);
    return json(
      {
        state: "accepted",
        messageId: message.id,
        status: message.status,
        warning: attributionError,
      },
      202
    );
  } catch (error) {
    const code = errorCode(error);
    // Never automatically resend ambiguous network failures or a persistence failure after acceptance.
    await env.DB.prepare(
      `UPDATE quo_sms_sends SET state=CASE WHEN message_id IS NOT NULL THEN 'accepted' WHEN ?=1 THEN 'failed' ELSE 'unknown' END,error=? WHERE workspace_id=? AND request_id=?`
    )
      .bind(
        /^quo_http_4[0-9][0-9]$/.test(code) ||
          ["quo_sms_opted_out", "quo_mapping_revoked"].includes(code)
          ? 1
          : 0,
        code,
        workspaceId,
        requestId
      )
      .run();
    return json(
      {
        error: code,
        detail:
          "Check Quo and synchronized notes before trying again; this request will not be resent.",
      },
      502
    );
  }
}
