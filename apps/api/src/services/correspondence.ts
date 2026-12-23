import type { Env } from "../lib/types";
import type { StreamedAttachment, StreamedEmail } from "./streamingMime";
import { uploadStreamToR2 } from "./streamingMime";
import { Buffer } from "node:buffer";

export function safeReason(error: unknown, fallback = "email_processing_failed") {
  return error instanceof Error && /^[a-z_0-9]{1,80}$/.test(error.message)
    ? error.message
    : fallback;
}
export function retryDelay(n: number) {
  return Math.min(3600000, 60000 * 2 ** Math.min(6, Math.max(0, n - 1)));
}
export function addresses(field: unknown) {
  return ((field as { value?: { address?: string }[] })?.value || [])
    .map((v) => v.address?.trim().toLowerCase() || "")
    .filter(Boolean);
}
export function header(mail: StreamedEmail, key: string) {
  const v = mail.headers.get(key);
  return String(
    v && typeof v === "object" && "value" in v ? v.value : Array.isArray(v) ? v.join(" ") : v || ""
  );
}
export function readable(mail: StreamedEmail) {
  return (
    mail.text ||
    mail.html
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>|<\/p>/gi, "\n")
      .replace(/<[^>]*>/g, "")
      .replaceAll("&nbsp;", " ")
      .replaceAll("&amp;", "&")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
  );
}
export async function archive(
  env: Env,
  key: string,
  input: {
    raw: ReadableStream<Uint8Array>;
    rawSize: number;
    forwardingEmail: string;
    envelopeTo: string;
  }
) {
  const { rawSize, forwardingEmail, envelopeTo } = input;
  if (!Number.isInteger(rawSize) || rawSize <= 0 || rawSize > 25 * 1024 * 1024)
    throw Error("email_size_invalid");
  let size = 0;
  const stream = input.raw.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, c) {
        size += chunk.length;
        if (size > rawSize) throw Error("email_size_mismatch");
        c.enqueue(chunk);
      },
    })
  );
  const result = await uploadStreamToR2(env.R2_CUSTOMER_EMAILS_BUCKET, key, stream, {
    httpMetadata: { contentType: "message/rfc822" },
    customMetadata: { forwardingEmail, envelopeTo },
  });
  if (result.size !== rawSize || result.object.size !== rawSize) throw Error("email_size_mismatch");
  return result;
}

type FilePart = Pick<
  StreamedAttachment,
  "storageKey" | "filename" | "mimeType" | "size" | "contentId"
> & { sha256?: string; original?: boolean };
export type Original = {
  id: string;
  workspace: string;
  customer: string;
  contact?: string | null;
  submission?: string | null;
  conversation?: string | null;
  ingestion?: string | null;
  source: "customer_email" | "inquiry_reply" | "inquiry_response";
  direction: "incoming" | "outgoing" | "forwarded";
  sender: string;
  to: string[];
  cc: string[];
  subject: string;
  text: string;
  date: string;
  messageId?: string | null;
  inReplyTo?: string;
  references?: string;
  rawKey?: string;
  files: FilePart[];
  actor?: string;
};
export function mimeFields(mail: StreamedEmail) {
  return {
    sender: addresses(mail.from)[0] || "",
    to: addresses(mail.to),
    cc: addresses(mail.cc),
    subject: mail.subject,
    text: readable(mail),
    messageId: mail.messageId,
    inReplyTo: header(mail, "in-reply-to"),
    references: header(mail, "references"),
    files: mail.attachments,
  };
}
export function originalStatements(env: Env, m: Original) {
  const now = new Date().toISOString();
  const body =
    [
      `From: ${m.sender}`,
      `To: ${m.to.join(", ")}`,
      m.cc.length ? `Cc: ${m.cc.join(", ")}` : "",
      m.conversation ? "Conversation: " + m.conversation : "",
      m.ingestion ? "Source ingestion: " + m.ingestion : "",
    ]
      .filter(Boolean)
      .join("\n") +
    "\n\n" +
    m.text;
  return [
    env.DB.prepare(
      `INSERT INTO customer_activities(id,workspace_id,customer_id,activity_type,subject,body,source,external_entity_id,occurred_at,created_by,created_at,is_human_authored)
 SELECT ?,?,?,'note',?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM customers WHERE workspace_id=? AND id=?) ON CONFLICT(id) DO NOTHING`
    ).bind(
      m.id,
      m.workspace,
      m.customer,
      m.subject.slice(0, 500),
      body.length > 220000
        ? body.slice(0, 220000) + "\n[Long message truncated. Complete source archived.]"
        : body,
      m.source,
      m.submission || m.ingestion || null,
      m.date,
      m.actor || null,
      now,
      m.direction === "outgoing" ? 1 : 0,
      m.workspace,
      m.customer
    ),
    env.DB.prepare(
      `INSERT INTO email_correspondence(activity_id,workspace_id,customer_id,contact_id,submission_id,conversation_id,ingestion_id,direction,sender,recipients,message_id,in_reply_to,refs,raw_key,recorded_at,files,file_state)
 SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM customer_activities WHERE id=? AND workspace_id=? AND customer_id=? AND source=?) ON CONFLICT(activity_id) DO NOTHING`
    ).bind(
      m.id,
      m.workspace,
      m.customer,
      m.contact || null,
      m.submission || null,
      m.conversation || null,
      m.ingestion || null,
      m.direction,
      m.sender,
      JSON.stringify({ to: m.to, cc: m.cc }),
      m.messageId || null,
      m.inReplyTo || null,
      m.references || null,
      m.rawKey || null,
      now,
      JSON.stringify(m.files),
      m.files.length ? "pending" : "complete",
      m.id,
      m.workspace,
      m.customer,
      m.source
    ),
  ];
}
export async function recordOriginal(env: Env, m: Original) {
  await env.DB.batch(originalStatements(env, m));
  const exists = await env.DB.prepare(
    "SELECT 1 FROM email_correspondence WHERE activity_id=? AND workspace_id=? AND customer_id=?"
  )
    .bind(m.id, m.workspace, m.customer)
    .first();
  if (!exists) throw Error("email_association_unavailable");
  await persistFiles(env, m.id);
}
export async function persistFiles(env: Env, id: string) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `UPDATE email_correspondence SET file_attempts=file_attempts+1,file_due=? WHERE activity_id=? AND file_state='pending' AND file_due<=? RETURNING *`
  )
    .bind(now + 300000, id, now)
    .first<{
      files: string;
      workspace_id: string;
      customer_id: string;
      sender: string;
      file_attempts: number;
    }>();
  if (!row) return;
  try {
    for (const [index, f] of (JSON.parse(row.files) as FilePart[]).entries()) {
      const fileId = id + "-" + (f.original ? "mime" : index);
      const key = `email-protected/customers/${row.workspace_id}/${row.customer_id}/${id}/${fileId}`;
      const object = await env.R2_CUSTOMER_EMAILS_BUCKET.get(f.storageKey);
      if (!object) throw Error("email_attachment_source_not_found");
      await copyObject(env.R2_CUSTOMER_EMAILS_BUCKET, key, object, f.mimeType);
      await env.DB.prepare(
        `INSERT INTO customer_note_files(id,workspace_id,customer_id,activity_id,uploaded_by_email,original_filename,content_type,size_bytes,storage_key,sha256,created_at,content_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`
      )
        .bind(
          fileId,
          row.workspace_id,
          row.customer_id,
          id,
          row.sender,
          (f.filename || "attachment").replace(/[\\/\r\n]/g, "_"),
          f.mimeType,
          object.size ?? f.size,
          key,
          f.sha256 || null,
          new Date().toISOString(),
          f.contentId || null
        )
        .run();
    }
    await env.DB.prepare(
      "UPDATE email_correspondence SET file_state='complete',file_error=NULL WHERE activity_id=?"
    )
      .bind(id)
      .run();
  } catch (error) {
    const reason = safeReason(error, "attachment_copy_failed");
    await env.DB.prepare(
      "UPDATE email_correspondence SET file_state=?,file_error=?,file_due=? WHERE activity_id=? AND file_state='pending'"
    )
      .bind(
        row.file_attempts >= 8 ? "failed" : "pending",
        reason,
        now + retryDelay(row.file_attempts),
        id
      )
      .run();
    console.warn("email_attachment_retry", { activityId: id, reason });
  }
}
export async function retryFiles(env: Env) {
  const due = await env.DB.prepare(
    "SELECT activity_id FROM email_correspondence WHERE file_state='pending' AND file_due<=? ORDER BY file_due LIMIT 10"
  )
    .bind(Date.now())
    .all<{ activity_id: string }>();
  for (const r of due.results) await persistFiles(env, r.activity_id);
}
// Resend requires base64 in JSON. Encode one object at a time without a second binary string.
export async function encodeObject(bucket: R2Bucket, key: string) {
  const object = await bucket.get(key);
  if (!object) throw Error("attachment_unavailable");
  return Buffer.from(await object.arrayBuffer()).toString("base64");
}

export async function copyObject(
  bucket: R2Bucket,
  key: string,
  object: R2ObjectBody,
  type: string
) {
  const options = { httpMetadata: { contentType: type } };
  if (!object.size || object.size <= 1024 * 1024)
    await bucket.put(key, await object.arrayBuffer(), options);
  else await uploadStreamToR2(bucket, key, object.body, options);
}

// Both inserts have a unique deduplication key. A timeout can mean the
// transaction committed, so replay the same statement with the same raw key.
export async function insertReceipt(statement: D1PreparedStatement, id: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await statement.run();
    } catch (error) {
      if (attempt === 2) {
        console.error("email_receipt_unconfirmed", { receiptId: id });
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 100 * 4 ** attempt));
    }
  }
}
