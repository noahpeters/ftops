import { simpleParser } from "mailparser";
import type { Env } from "../lib/types";
import { sha256Hex } from "../lib/hash";
import { parseEmailFromR2, type StreamedEmail } from "./streamingMime";
import { inquiryReplyDomain, validEmail } from "./inquirySender";
import { hasCloudflareDmarc } from "./emailAuthentication";
import {
  archive,
  insertReceipt,
  addresses,
  header,
  mimeFields,
  readable,
  recordOriginal,
  retryDelay,
  safeReason,
  encodeObject,
} from "./correspondence";

type Route = {
  token: string;
  submission_id: string;
  workspace_id: string;
  customer_id: string;
  recipient: string;
  address: string;
  payload: string;
};
type Receipt = {
  id: string;
  raw_key: string;
  route_token: string;
  envelope_from: string;
  first_send: number | null;
  attempts: number;
  notification: string | null;
  notification_state: string | null;
  reviewed_by: string | null;
  created_at: string;
};
export function isInquiryReplyAddress(address: string) {
  return /^reply\+[a-f0-9]{32}@/.test(address.trim().toLowerCase());
}
async function findRoute(env: Env, address: string) {
  return await env.DB.prepare(
    `SELECT r.*,m.payload FROM inquiry_reply_routes r
 JOIN website_submissions s ON s.id=r.submission_id AND s.workspace_id=r.workspace_id AND s.customer_id=r.customer_id
 JOIN customers c ON c.id=r.customer_id AND c.workspace_id=r.workspace_id
 JOIN inquiry_mail m ON m.submission_id=r.submission_id AND m.kind='reply'
 WHERE r.address=?`
  )
    .bind(address)
    .first<Route>();
}
async function rawHeaders(env: Env, key: string) {
  const o = await env.R2_CUSTOMER_EMAILS_BUCKET.get(key, { range: { offset: 0, length: 65536 } });
  if (!o) throw Error("reply_source_missing");
  const text = await o.text(),
    end = text.search(/\r?\n\r?\n/);
  return end < 0 ? "" : text.slice(0, end).replace(/\r?\n[ \t]+/g, " ") + "\r\n\r\n";
}
export async function receiveInquiryReply(
  env: Env,
  input: {
    raw: ReadableStream<Uint8Array>;
    rawSize: number;
    forwardingEmail: string;
    envelopeTo: string;
  }
) {
  const address = input.envelopeTo.trim().toLowerCase();
  if (
    !isInquiryReplyAddress(address) ||
    address.split("@").slice(1).join("@") !== inquiryReplyDomain
  )
    throw Error("email_mailbox_not_configured");
  const route = await findRoute(env, address);
  if (!route) throw Error("email_mailbox_not_configured");
  const id = crypto.randomUUID(),
    key = `inquiry-reply-inbound/${route.workspace_id}/${id}.eml`;
  const uploaded = await archive(env, key, input);
  const raw = await rawHeaders(env, key);
  const messageId = raw.match(/^message-id:\s*(<[^<>\s]+>)/im)?.[1];
  // Retain legacy fingerprints for authenticated deliveries. A forged Message-ID
  // must never consume the key of a later authenticated reply.
  const hdr = raw ? await simpleParser(raw).catch(() => null) : null;
  const addressFrom = hdr?.from?.value[0]?.address?.toLowerCase();
  const original = JSON.parse(route.payload) as { to: string; cc?: string[] };
  const known =
    addressFrom &&
    [original.to, ...(original.cc || [])].some((x) => x.toLowerCase() === addressFrom);
  const verified =
    addressFrom &&
    raw.match(/^from:/gim)?.length === 1 &&
    hdr?.from?.value.length === 1 &&
    hasCloudflareDmarc(raw, addressFrom.split("@")[1]);
  const fingerprint = await sha256Hex(
    messageId && verified ? (known ? messageId : addressFrom + "/" + messageId) : uploaded.sha256
  );
  const result = await insertReceipt(
    env.DB.prepare(
      `INSERT INTO inquiry_reply_receipts(id,route_token,fingerprint,raw_key,envelope_from,created_at) VALUES(?,?,?,?,?,?) ON CONFLICT(route_token,fingerprint) DO NOTHING`
    ).bind(
      id,
      route.token,
      fingerprint,
      key,
      input.forwardingEmail.trim().toLowerCase(),
      new Date().toISOString()
    ),
    id
  );
  if (result.meta.changes) return { id, status: "pending", duplicate: false };
  const existing = await env.DB.prepare(
    "SELECT id,state,raw_key FROM inquiry_reply_receipts WHERE route_token=? AND fingerprint=?"
  )
    .bind(route.token, fingerprint)
    .first<{ id: string; state: string; raw_key: string }>();
  if (!existing) throw Error("reply_receipt_missing");
  if (existing.raw_key !== key) await env.R2_CUSTOMER_EMAILS_BUCKET.delete(key);
  return { id: existing.id, status: existing.state, duplicate: existing.id !== id };
}

async function authorize(env: Env, r: Route, mail: StreamedEmail, raw: string) {
  const [sender, ...extra] = addresses(mail.from);
  const original = JSON.parse(r.payload) as { to: string; cc?: string[] };
  const allowed = [original.to, ...(original.cc || [])].map((v) => v.trim().toLowerCase());
  if (
    !sender ||
    !validEmail(sender) ||
    extra.length ||
    raw.match(/^from:/gim)?.length !== 1 ||
    !["", "no"].includes(header(mail, "auto-submitted").trim().toLowerCase()) ||
    /bulk|list|junk/i.test(header(mail, "precedence")) ||
    ["list-id", "x-ftops-relay", "x-ftops-inquiry-forward"].some((k) => mail.headers.has(k)) ||
    /multipart\/report/i.test(header(mail, "content-type"))
  )
    return { reason: "sender_or_loop_review" };
  if (!hasCloudflareDmarc(raw, sender.split("@")[1]))
    return { reason: "email_sender_authentication_failed" };
  // Staff may reply-all directly to the customer and CC the opaque route.
  // This archives a copy only. Never relay it or send a notification back.
  if (sender === r.recipient.toLowerCase()) {
    const member = await env.DB.prepare(
      "SELECT 1 FROM users WHERE workspace_id=? AND lower(email)=? AND ops_enabled=1 LIMIT 1"
    )
      .bind(r.workspace_id, sender)
      .first();
    if (
      !member ||
      !addresses(mail.to).includes(original.to.toLowerCase()) ||
      !addresses(mail.cc).includes(r.address.toLowerCase())
    )
      return { reason: "sender_or_loop_review" };
    return { reason: null, staff: true, contact: null };
  }
  const contacts = await env.DB.prepare(
    "SELECT id FROM contacts WHERE workspace_id=? AND customer_id=? AND lower(email)=? AND status='active' LIMIT 2"
  )
    .bind(r.workspace_id, r.customer_id, sender)
    .all<{ id: string }>();
  const contact = contacts.results.length === 1 ? contacts.results[0].id : null;
  if (!allowed.includes(sender) && !contacts.results.length)
    return { reason: "unrecognized_sender" };
  return { contact, reason: null };
}
function notification(mail: StreamedEmail, route: Route, id: string) {
  const headers: Record<string, string> = {
    "X-FTOPS-Inquiry-Forward": id,
    "Auto-Submitted": "auto-generated",
  };
  for (const [k, value] of [
    ["In-Reply-To", mail.messageId],
    ["References", header(mail, "references")],
  ]) {
    if (value && value.length < 900 && !/[\r\n]/.test(value)) headers[k!] = value;
  }
  return JSON.stringify({
    from: route.recipient,
    to: route.recipient,
    reply_to: route.address,
    subject: "Customer reply to your FTOPS inquiry response",
    text:
      "A customer replied to your inquiry response. The complete original message, including attachments and threading headers, is attached.\n\n" +
      (mail.text || "").slice(0, 40000),
    headers,
  });
}
export async function retryInquiryReplies(env: Env) {
  const rows = await env.DB.prepare(
    "SELECT id FROM inquiry_reply_receipts WHERE state='pending' AND next_attempt<=? ORDER BY next_attempt LIMIT 20"
  )
    .bind(Date.now())
    .all<{ id: string }>();
  for (const r of rows.results) await processInquiryReply(env, r.id);
}
export async function processInquiryReply(env: Env, id: string) {
  const now = Date.now();
  const job = await env.DB.prepare(
    "UPDATE inquiry_reply_receipts SET next_attempt=?,attempts=attempts+1 WHERE id=? AND state='pending' AND next_attempt<=? RETURNING *"
  )
    .bind(now + 300000, id, now)
    .first<Receipt>();
  if (!job) return;
  let sending = !!job.notification;
  try {
    const route = await findRoute(env, "reply+" + job.route_token + "@" + inquiryReplyDomain);
    if (!route) throw Error("reply_association_unavailable");
    let payload = job.notification;
    if (!payload) {
      const raw = await rawHeaders(env, job.raw_key);
      const mail = await parseEmailFromR2(
        env.R2_CUSTOMER_EMAILS_BUCKET,
        job.raw_key,
        (_, n) => `inquiry-reply-parts/${id}/${n}`,
        true
      );
      const auth = await authorize(env, route, mail, raw);
      const stamp = new Date().toISOString();
      const reason = job.reviewed_by ? null : auth.reason;
      await env.DB.prepare(
        "UPDATE inquiry_reply_receipts SET parsed_at=?,header_sender=?,subject=?,preview=?,authorized_at=?,state=?,last_error=? WHERE id=? AND state='pending'"
      )
        .bind(
          stamp,
          addresses(mail.from)[0] || null,
          mail.subject.slice(0, 500),
          readable(mail).slice(0, 6000),
          reason ? null : stamp,
          reason ? "needs_review" : "pending",
          reason,
          id
        )
        .run();
      if (reason) {
        console.warn("inquiry_reply_review", { receiptId: id, reason });
        return;
      }
      const original = await env.R2_CUSTOMER_EMAILS_BUCKET.head(job.raw_key);
      if (!original) throw Error("reply_source_missing");
      await recordOriginal(env, {
        ...mimeFields(mail),
        id: "inquiry-reply-" + id,
        workspace: route.workspace_id,
        customer: route.customer_id,
        submission: route.submission_id,
        contact: auth.contact,
        source: "inquiry_reply",
        direction: auth.staff ? "outgoing" : "incoming",
        actor: auth.staff ? route.recipient : undefined,
        date: mail.date || job.created_at,
        rawKey: job.raw_key,
        files: [
          {
            storageKey: job.raw_key,
            original: true,
            filename: "original.eml",
            mimeType: "message/rfc822",
            size: original.size,
          },
          ...mail.attachments,
        ],
      });
      console.info("inquiry_reply_recorded", {
        receiptId: id,
        elapsedMs: Date.now() - Date.parse(job.created_at),
      });
      if (auth.staff || job.reviewed_by || job.notification_state === "suppressed") {
        await env.DB.prepare(
          "UPDATE inquiry_reply_receipts SET state='recorded',notification_state='suppressed',last_error=NULL WHERE id=? AND state='pending'"
        )
          .bind(id)
          .run();
        return;
      }
      payload = notification(mail, route, id);
      await env.DB.prepare(
        "UPDATE inquiry_reply_receipts SET notification=?,notification_state='pending',last_error=NULL WHERE id=? AND state='pending'"
      )
        .bind(payload, id)
        .run();
      sending = true;
    }
    if (job.first_send !== null && job.first_send <= Date.now() - 23 * 3600000)
      throw Error("idempotency_window_expired");
    const content = await encodeObject(env.R2_CUSTOMER_EMAILS_BUCKET, job.raw_key);
    const claim = await env.DB.prepare(
      "UPDATE inquiry_reply_receipts SET first_send=coalesce(first_send,?) WHERE id=? AND state='pending' AND attempts=? AND notification_state='pending' AND (first_send IS NULL OR first_send>?)"
    )
      .bind(Date.now(), id, job.attempts, Date.now() - 23 * 3600000)
      .run();
    if (!claim.meta.changes) return;
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.RESEND_API_KEY,
        "content-type": "application/json",
        "idempotency-key": "ftops-inquiry-forward-" + id,
      },
      body: JSON.stringify({
        ...JSON.parse(payload),
        attachments: [{ filename: "original.eml", content_type: "message/rfc822", content }],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error("forward_provider_" + response.status);
    const receipt = (await response.json()) as { id?: string };
    if (!receipt.id) throw Error("forward_receipt_missing");
    await env.DB.prepare(
      "UPDATE inquiry_reply_receipts SET state='sent',notification_state='sent',notified_at=?,provider_id=?,last_error=NULL WHERE id=?"
    )
      .bind(new Date().toISOString(), receipt.id, id)
      .run();
  } catch (error) {
    const reason = safeReason(error, "reply_processing_failed");
    const terminal = job.attempts >= 8 || reason === "idempotency_window_expired";
    console.warn("inquiry_reply_retry", { receiptId: id, reason, attempt: job.attempts });
    await env.DB.prepare(
      "UPDATE inquiry_reply_receipts SET last_error=?,state=?,next_attempt=?,notification_state=coalesce(?,notification_state) WHERE id=? AND state='pending' AND attempts=?"
    )
      .bind(
        reason,
        terminal ? "needs_review" : "pending",
        Date.now() + retryDelay(job.attempts),
        sending && terminal ? "needs_review" : null,
        id,
        job.attempts
      )
      .run();
  }
}
