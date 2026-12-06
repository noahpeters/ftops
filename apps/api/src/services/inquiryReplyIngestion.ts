import type { Env } from "../lib/types";
import { sha256Hex } from "../lib/hash";
import { parseEmailFromR2, uploadStreamToR2, type StreamedEmail } from "./streamingMime";
import { inquiryReplyDomain, requireAuthorizedInquirySender } from "./inquirySender";

type Route = {
  token: string;
  submission_id: string;
  workspace_id: string;
  customer_id: string;
  recipient: string;
  address: string;
  payload: string;
};
type Receipt = { id: string; raw_key: string; envelope_from: string; first_send: number | null };
const normalizeEmail = (value: string) => value.trim().toLowerCase();
const maxBytes = 25 * 1024 * 1024;
export function isInquiryReplyAddress(address: string) {
  return /^reply\+[a-f0-9]{32}@/.test(normalizeEmail(address));
}
async function readMail(env: Env, key: string) {
  const temporary: string[] = [];
  try {
    return await parseEmailFromR2(env.R2_CUSTOMER_EMAILS_BUCKET, key, () => {
      const key = "inquiry-reply-parsing/" + crypto.randomUUID();
      temporary.push(key);
      return key;
    });
  } finally {
    if (temporary.length) await env.R2_CUSTOMER_EMAILS_BUCKET.delete(temporary);
  }
}
function header(mail: StreamedEmail, key: string) {
  const value = mail.headers.get(key);
  return String(value && typeof value === "object" && "value" in value ? value.value : value || "");
}
function unsafeReply(mail: StreamedEmail, route: Route, sender: string) {
  const original = JSON.parse(route.payload) as { to: string; cc?: string[] };
  const allowed = [original.to, ...(original.cc || [])].map(normalizeEmail);
  return (
    sender === normalizeEmail(route.recipient) ||
    !allowed.includes(sender) ||
    (header(mail, "auto-submitted").trim() !== "" &&
      header(mail, "auto-submitted").trim().toLowerCase() !== "no") ||
    /bulk|list|junk/i.test(header(mail, "precedence")) ||
    !!header(mail, "list-id") ||
    !!header(mail, "x-ftops-inquiry-forward") ||
    /multipart\/report/i.test(header(mail, "content-type"))
  );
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

export async function receiveInquiryReply(
  env: Env,
  input: {
    raw: ReadableStream<Uint8Array>;
    rawSize: number;
    forwardingEmail: string;
    envelopeTo: string;
  }
) {
  const address = normalizeEmail(input.envelopeTo);
  if (
    !new RegExp("^reply\\+[a-f0-9]{32}@" + inquiryReplyDomain.replaceAll(".", "\\.") + "$").test(
      address
    )
  )
    throw Error("email_mailbox_not_configured");
  const route = await findRoute(env, address);
  if (!route) {
    console.warn("inquiry_reply_unmatched");
    throw Error("email_mailbox_not_configured");
  }
  if (!Number.isInteger(input.rawSize) || input.rawSize <= 0 || input.rawSize > maxBytes)
    throw Error("email_size_invalid");
  const key = `inquiry-reply-inbound/${route.workspace_id}/${crypto.randomUUID()}.eml`;
  let size = 0;
  const bounded = input.raw.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > input.rawSize || size > maxBytes) throw Error("email_size_mismatch");
        controller.enqueue(chunk);
      },
    })
  );
  let retained = false;
  try {
    const uploaded = await uploadStreamToR2(env.R2_CUSTOMER_EMAILS_BUCKET, key, bounded, {
      httpMetadata: { contentType: "message/rfc822" },
    });
    if (uploaded.size !== input.rawSize) throw Error("email_size_mismatch");
    const mail = await readMail(env, key);
    // Stable across transport-added Received headers; scoped to one opaque route.
    const fingerprint = await sha256Hex(mail.messageId?.trim() || uploaded.sha256);
    const id = crypto.randomUUID();
    const sender = normalizeEmail(input.forwardingEmail);
    const review = unsafeReply(mail, route, sender);
    // An insert can commit even if its acknowledgement is lost. Keep the
    // original on an ambiguous database failure so a committed receipt can
    // still be processed. Only confirmed duplicates may discard this upload.
    retained = true;
    const result = await env.DB.prepare(
      `INSERT INTO inquiry_reply_receipts
      (id,route_token,fingerprint,raw_key,envelope_from,state,last_error,created_at)
      VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(route_token,fingerprint) DO NOTHING`
    )
      .bind(
        id,
        route.token,
        fingerprint,
        key,
        sender,
        review ? "needs_review" : "pending",
        review ? "sender_or_loop_review" : null,
        new Date().toISOString()
      )
      .run();
    retained = !!result.meta.changes;
    if (review) console.warn("inquiry_reply_needs_review", { receiptId: id });
    if (!retained) {
      const existing = await env.DB.prepare(
        "SELECT id,state FROM inquiry_reply_receipts WHERE route_token=? AND fingerprint=?"
      )
        .bind(route.token, fingerprint)
        .first<{ id: string; state: string }>();
      if (!existing) throw Error("reply_receipt_missing");
      return { id: existing.id, status: existing.state, duplicate: true };
    }
    return { id, status: review ? "needs_review" : "pending", duplicate: false };
  } finally {
    if (!retained) await env.R2_CUSTOMER_EMAILS_BUCKET.delete(key);
  }
}

export async function retryInquiryReplies(env: Env) {
  const jobs = await env.DB.prepare(
    "SELECT id FROM inquiry_reply_receipts WHERE state='pending' AND next_attempt<=? ORDER BY next_attempt LIMIT 20"
  )
    .bind(Date.now())
    .all<{ id: string }>();
  for (const job of jobs.results) await processInquiryReply(env, job.id);
}

export async function processInquiryReply(env: Env, id: string) {
  const now = Date.now();
  const job = await env.DB.prepare(
    `UPDATE inquiry_reply_receipts SET next_attempt=?,attempts=attempts+1
    WHERE id=? AND state='pending' AND next_attempt<=? RETURNING *`
  )
    .bind(now + 5 * 60000, id, now)
    .first<Receipt & { route_token: string }>();
  if (!job) return;
  try {
    const storedRoute = await env.DB.prepare(
      "SELECT address FROM inquiry_reply_routes WHERE token=?"
    )
      .bind(job.route_token)
      .first<{ address: string }>();
    const route = storedRoute && (await findRoute(env, storedRoute.address));
    if (!route) throw Error("reply_association_unavailable");
    const mail = await readMail(env, job.raw_key);
    if (unsafeReply(mail, route, job.envelope_from)) throw Error("sender_or_loop_review");
    // Deterministic IDs make the note/file transaction safe to replay after interruption.
    const activityId = "inquiry-reply-" + id;
    const fileId = activityId + "-mime";
    const object = await env.R2_CUSTOMER_EMAILS_BUCKET.get(job.raw_key);
    if (!object) throw Error("reply_source_missing");
    const bytes = await object.arrayBuffer();
    const fileKey = `customers/${route.workspace_id}/${route.customer_id}/${activityId}/original.eml`;
    await env.R2_TASK_FILES_BUCKET.put(fileKey, bytes, {
      httpMetadata: { contentType: "message/rfc822" },
    });
    const timestamp = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO customer_activities
        (id,workspace_id,customer_id,activity_type,subject,body,source,external_entity_id,occurred_at,created_at)
        VALUES(?,?,?,'note',?,?,'inquiry_reply',?,?,?) ON CONFLICT(id) DO NOTHING`
      ).bind(
        activityId,
        route.workspace_id,
        route.customer_id,
        (mail.subject || "Customer inquiry reply").slice(0, 240),
        `From: ${job.envelope_from}\nInquiry: ${route.submission_id}\nMessage-ID: ${(mail.messageId || "").slice(0, 1000)}\nIn-Reply-To: ${header(mail, "in-reply-to").slice(0, 2000)}\nReferences: ${header(mail, "references").slice(0, 8000)}\n\n${(mail.text || mail.html).slice(0, 200000)}\n\nComplete original message and attachments: original.eml`,
        route.submission_id,
        mail.date || timestamp,
        timestamp
      ),
      env.DB.prepare(
        `INSERT INTO customer_note_files
        (id,workspace_id,customer_id,activity_id,uploaded_by_email,original_filename,content_type,size_bytes,storage_key,created_at)
        VALUES(?,?,?,?,?,'original.eml','message/rfc822',?,?,?) ON CONFLICT(id) DO NOTHING`
      ).bind(
        fileId,
        route.workspace_id,
        route.customer_id,
        activityId,
        route.recipient,
        bytes.byteLength,
        fileKey,
        timestamp
      ),
    ]);
    // Do not replay an ambiguous send after the provider's 24-hour idempotency window.
    if (job.first_send !== null && job.first_send <= now - 23 * 3600000) {
      await env.DB.prepare(
        "UPDATE inquiry_reply_receipts SET state='needs_review',last_error='idempotency_window_expired' WHERE id=?"
      )
        .bind(id)
        .run();
      return;
    }
    await requireAuthorizedInquirySender(env, route.recipient);
    await env.DB.prepare(
      "UPDATE inquiry_reply_receipts SET first_send=coalesce(first_send,?) WHERE id=?"
    )
      .bind(Date.now(), id)
      .run();
    let binary = "";
    const data = new Uint8Array(bytes);
    for (let i = 0; i < data.length; i += 8192)
      binary += String.fromCharCode(...data.subarray(i, i + 8192));
    const threadHeaders: Record<string, string> = {
      "X-FTOPS-Inquiry-Forward": id,
      "Auto-Submitted": "auto-generated",
    };
    for (const [key, value] of [
      ["In-Reply-To", mail.messageId],
      ["References", header(mail, "references")],
    ]) {
      if (value && value.length < 900 && !/[\r\n]/.test(value)) threadHeaders[key!] = value;
    }
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.RESEND_API_KEY,
        "content-type": "application/json",
        "idempotency-key": "ftops-inquiry-forward-" + id,
      },
      body: JSON.stringify({
        from: route.recipient,
        to: route.recipient,
        reply_to: route.address,
        subject: "Customer reply to your FTOPS inquiry response",
        text:
          "A customer replied to your inquiry response. The complete original message, including attachments and threading headers, is attached.\n\n" +
          (mail.text || "").slice(0, 40000),
        headers: threadHeaders,
        attachments: [
          { filename: "original.eml", content_type: "message/rfc822", content: btoa(binary) },
        ],
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error("forward_provider_rejected");
    const receipt = (await response.json()) as { id?: string };
    if (!receipt.id) throw Error("forward_receipt_missing");
    await env.DB.prepare(
      "UPDATE inquiry_reply_receipts SET state='sent',provider_id=?,last_error=NULL WHERE id=?"
    )
      .bind(receipt.id, id)
      .run();
  } catch (error) {
    const reason =
      error instanceof Error && /^[a-z_]+$/.test(error.message)
        ? error.message
        : "reply_processing_failed";
    console.error("inquiry_reply_retry", { receiptId: id, reason });
    await env.DB.prepare("UPDATE inquiry_reply_receipts SET last_error=?,state=? WHERE id=?")
      .bind(reason, reason === "sender_or_loop_review" ? "needs_review" : "pending", id)
      .run();
  }
}
