import type { Env } from "../lib/types";
import { decryptSecrets } from "../lib/crypto/secrets";
import { nowISO } from "../lib/utils";
import { normalizePhone } from "./quo";

export type SmsMapping = {
  workspace_id: string;
  user_id: string;
  integration_id: string;
  quo_user_id: string;
  phone_number_id: string;
};
export type SmsMessage = {
  id: string;
  direction: string;
  text?: string | null;
  createdAt: string;
  updatedAt?: string;
  from?: string;
  to?: string[];
  userId?: string;
  phoneNumberId?: string;
  conversationId?: string;
  status?: string;
  media?: Array<{ url?: string; type?: string }>;
};
export type QuoConfig = { apiKey: string; baseUrl: string };
export async function smsConfig(
  env: Env,
  workspaceId: string,
  integrationId: string
): Promise<QuoConfig> {
  const row = await env.DB.prepare(
    `SELECT secrets_key_id,secrets_ciphertext FROM integrations WHERE id=? AND workspace_id=? AND provider='quo' AND environment='production' AND is_active=1`
  )
    .bind(integrationId, workspaceId)
    .first<{ secrets_key_id: string; secrets_ciphertext: string }>();
  if (!row) throw new Error("quo_integration_unavailable");
  const secrets = JSON.parse(await decryptSecrets(env, row.secrets_key_id, row.secrets_ciphertext));
  if (typeof secrets.apiKey !== "string" || !secrets.apiKey)
    throw new Error("quo_api_key_not_configured");
  return {
    apiKey: secrets.apiKey,
    baseUrl: (env.QUO_API_BASE_URL || "https://api.quo.com/v1").replace(/\/$/, ""),
  };
}
export async function quoSmsRequest(config: QuoConfig, path: string, body?: unknown) {
  const response = await fetch(`${config.baseUrl}${path}`, {
    signal: AbortSignal.timeout(15000),
    method: body ? "POST" : "GET",
    headers: { Authorization: config.apiKey, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new Error(`quo_http_${response.status}`);
  return (await response.json()) as { data: unknown; nextPageToken?: string | null };
}
export async function validateSmsMapping(env: Env, mapping: SmsMapping) {
  if (!/^US\S+$/.test(mapping.quo_user_id) || !/^PN\S+$/.test(mapping.phone_number_id))
    throw new Error("quo_mapping_invalid");
  const member = await env.DB.prepare(
    `SELECT user_id FROM users WHERE workspace_id=? AND user_id=?`
  )
    .bind(mapping.workspace_id, mapping.user_id)
    .first();
  if (!member) throw new Error("quo_workspace_user_missing");
  const config = await smsConfig(env, mapping.workspace_id, mapping.integration_id);
  let pageToken: string | null = null;
  let found = false;
  for (let page = 0; page < 100; page++) {
    const query = new URLSearchParams({ maxResults: "50" });
    if (pageToken) query.set("pageToken", pageToken);
    const users = await quoSmsRequest(config, `/users?${query}`);
    if (!Array.isArray(users.data)) throw new Error("quo_workspace_users_invalid");
    if (users.data.some((user) => user?.id === mapping.quo_user_id)) {
      found = true;
      break;
    }
    pageToken = users.nextPageToken || null;
    if (!pageToken) break;
  }
  if (!found) throw new Error("quo_workspace_user_unauthorized");
  const response = await quoSmsRequest(config, "/phone-numbers");
  const number = (
    response.data as Array<{
      id: string;
      number?: string;
      users?: Array<{ id?: string }>;
      restrictions?: { messaging?: Record<string, string> };
    }>
  ).find((n) => n.id === mapping.phone_number_id);
  if (
    !number ||
    !number.users?.some((user) => user.id === mapping.quo_user_id) ||
    !normalizePhone(number.number ?? null)
  )
    throw new Error("quo_number_membership_invalid");
  const messaging = number.restrictions?.messaging;
  if (!messaging || !Object.values(messaging).some((value) => value === "unrestricted"))
    throw new Error("quo_number_messaging_restricted");
  return { config, number: normalizePhone(number.number ?? null)!, messaging };
}
export function messageActivityId(integrationId: string, messageId: string) {
  return `quo-sms:${integrationId}:${messageId}`;
}
// Used by send responses, verified webhooks and the existing scheduled reconciliation.
export async function ingestSms(
  env: Env,
  workspaceId: string,
  integrationId: string,
  message: SmsMessage,
  customerId?: string
) {
  if (
    !message.id ||
    !["incoming", "outgoing"].includes(message.direction) ||
    !Number.isFinite(Date.parse(message.createdAt))
  )
    throw new Error("quo_message_invalid");
  if (
    !(await env.DB.prepare(
      `SELECT id FROM integrations WHERE id=? AND workspace_id=? AND provider='quo'`
    )
      .bind(integrationId, workspaceId)
      .first())
  )
    throw new Error("quo_message_integration_invalid");
  const external =
    message.direction === "incoming"
      ? normalizePhone(message.from ?? null)
      : message.to?.length === 1
        ? normalizePhone(message.to[0])
        : null;
  const now = nowISO();
  if (
    external &&
    message.direction === "incoming" &&
    /^(stop|stopall|unsubscribe|cancel|end|quit|revoke|optout)[.!\s]*$/i.test(
      message.text?.trim() || ""
    )
  ) {
    await env.DB.prepare(
      `INSERT INTO sms_consent(workspace_id,phone,status,evidence,updated_by,updated_at) VALUES (?,?,'opted_out',?,'quo',?) ON CONFLICT(workspace_id,phone) DO UPDATE SET status='opted_out',evidence=excluded.evidence,updated_by='quo',updated_at=excluded.updated_at`
    )
      .bind(workspaceId, external, `Quo STOP message ${message.id}`, now)
      .run();
  }
  if (!customerId && external) {
    const contacts = await env.DB.prepare(
      `SELECT customer_id,phone FROM contacts WHERE workspace_id=? AND phone IS NOT NULL`
    )
      .bind(workspaceId)
      .all<{ customer_id: string; phone: string }>();
    const matches = [
      ...new Set(
        (contacts.results || [])
          .filter((c) => normalizePhone(c.phone) === external)
          .map((c) => c.customer_id)
      ),
    ];
    if (matches.length === 1) customerId = matches[0];
  }
  // A known send/earlier ingestion keeps its original customer even if contacts change.
  const existing = await env.DB.prepare(
    `SELECT customer_id,activity_id FROM quo_sms_messages WHERE integration_id=? AND message_id=? AND workspace_id=?`
  )
    .bind(integrationId, message.id, workspaceId)
    .first<{ customer_id: string | null; activity_id: string | null }>();
  customerId = existing?.customer_id || customerId;
  if (
    customerId &&
    !(await env.DB.prepare(`SELECT id FROM customers WHERE id=? AND workspace_id=?`)
      .bind(customerId, workspaceId)
      .first())
  )
    throw new Error("quo_customer_workspace_invalid");
  const legacy = customerId
    ? await env.DB.prepare(
        `SELECT a.id FROM customer_activities a JOIN quo_message_ingestions i ON i.activity_id=a.id AND i.integration_id=? WHERE a.workspace_id=? AND a.customer_id=? AND a.source='quo' AND a.external_entity_id=? AND a.id LIKE 'quo-message:%' LIMIT 1`
      )
        .bind(integrationId, workspaceId, customerId, message.id)
        .first<{ id: string }>()
    : null;
  const activityId = customerId
    ? existing?.activity_id || legacy?.id || messageActivityId(integrationId, message.id)
    : null;
  const updatedAt =
    message.updatedAt && Number.isFinite(Date.parse(message.updatedAt))
      ? message.updatedAt
      : message.createdAt;
  await env.DB.prepare(
    `INSERT INTO quo_sms_messages(integration_id,message_id,workspace_id,customer_id,activity_id,direction,sender,recipients_json,quo_user_id,phone_number_id,conversation_id,status,text,media_json,message_created_at,message_updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(integration_id,message_id) DO UPDATE SET customer_id=COALESCE(quo_sms_messages.customer_id,excluded.customer_id),activity_id=COALESCE(quo_sms_messages.activity_id,excluded.activity_id),sender=COALESCE(excluded.sender,quo_sms_messages.sender),recipients_json=CASE WHEN excluded.recipients_json='[]' THEN quo_sms_messages.recipients_json ELSE excluded.recipients_json END,quo_user_id=COALESCE(excluded.quo_user_id,quo_sms_messages.quo_user_id),phone_number_id=COALESCE(excluded.phone_number_id,quo_sms_messages.phone_number_id),conversation_id=COALESCE(excluded.conversation_id,quo_sms_messages.conversation_id),text=COALESCE(excluded.text,quo_sms_messages.text),media_json=CASE WHEN excluded.media_json='[]' THEN quo_sms_messages.media_json ELSE excluded.media_json END,status=CASE WHEN julianday(excluded.message_updated_at)>=julianday(quo_sms_messages.message_updated_at) AND NOT (quo_sms_messages.status IN ('delivered','failed','undelivered') AND excluded.status IN ('queued','sent')) THEN COALESCE(excluded.status,quo_sms_messages.status) ELSE quo_sms_messages.status END,message_updated_at=CASE WHEN julianday(excluded.message_updated_at)>julianday(quo_sms_messages.message_updated_at) THEN excluded.message_updated_at ELSE quo_sms_messages.message_updated_at END`
  )
    .bind(
      integrationId,
      message.id,
      workspaceId,
      customerId || null,
      activityId,
      message.direction,
      message.from || null,
      JSON.stringify(message.to || []),
      message.userId || null,
      message.phoneNumberId || null,
      message.conversationId || null,
      message.status || null,
      message.text ?? null,
      JSON.stringify(message.media || []),
      message.createdAt,
      updatedAt
    )
    .run();
  if (!activityId || !customerId) return false;
  const stored = await env.DB.prepare(
    `SELECT * FROM quo_sms_messages WHERE integration_id=? AND message_id=?`
  )
    .bind(integrationId, message.id)
    .first<{
      sender: string;
      recipients_json: string;
      quo_user_id: string;
      status: string;
      conversation_id: string;
      text: string;
      media_json: string;
      message_updated_at: string;
      message_created_at: string;
      direction: string;
    }>();
  const body = [
    stored?.text,
    ...(JSON.parse(stored?.media_json || "[]") as Array<{ url?: string }>).map(
      (m) => `Attachment: ${m.url || ""}`
    ),
    `From: ${stored?.sender || "unknown"}. To: ${JSON.parse(stored?.recipients_json || "[]").join(", ") || "unknown"}.`,
    `Quo user: ${stored?.quo_user_id || "not supplied by provider"}. Status: ${stored?.status || "unknown"}.`,
    `Quo message ID: ${message.id}.`,
    `Quo conversation ID: ${stored?.conversation_id || "unknown"}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const result = await env.DB.prepare(
    `INSERT INTO customer_activities(id,workspace_id,customer_id,activity_type,subject,body,source,external_entity_id,occurred_at,created_at,is_human_authored) VALUES (?,?,?,'note',?,?,'quo',?,?,?,0) ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE customer_activities.workspace_id=excluded.workspace_id AND customer_activities.customer_id=excluded.customer_id AND EXISTS (SELECT 1 FROM quo_sms_messages WHERE integration_id=? AND message_id=? AND status IS ? AND message_updated_at=?)`
  )
    .bind(
      activityId,
      workspaceId,
      customerId,
      `Quo ${stored?.direction || message.direction} text`,
      body,
      message.id,
      stored?.message_created_at || message.createdAt,
      now,
      integrationId,
      message.id,
      stored?.status ?? null,
      stored?.message_updated_at || updatedAt
    )
    .run();
  return result.meta.changes === 1;
}
export async function processQuoSmsWebhook(
  env: Env,
  args: { workspaceId: string; integrationId: string | null; body: unknown }
) {
  const body = args.body as { type?: string; data?: { object?: SmsMessage } };
  if (!body?.type?.startsWith("message.")) return false;
  if (!args.integrationId) throw new Error("quo_message_integration_missing");
  const integration = await env.DB.prepare(
    `SELECT id FROM integrations WHERE id=? AND workspace_id=? AND provider='quo'`
  )
    .bind(args.integrationId, args.workspaceId)
    .first();
  if (!integration || !body.data?.object) throw new Error("quo_message_integration_invalid");
  const message = { ...body.data.object };
  if (body.type === "message.delivered") message.status = "delivered";
  if (body.type === "message.failed") message.status = "failed";
  await ingestSms(env, args.workspaceId, args.integrationId, message);
  return true;
}
