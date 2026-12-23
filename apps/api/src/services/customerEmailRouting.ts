import {
  originalStatements,
  addresses,
  readable,
  mimeFields,
  persistFiles,
  encodeObject,
  safeReason,
  retryDelay,
} from "./correspondence";
import { requireCloudflareDmarc } from "./emailAuthentication";
import type { Env } from "../lib/types";
import { parseEmailFromR2, type StreamedEmail, type StreamedAttachment } from "./streamingMime";
import { authorizedStaffSender, validEmailAddress } from "./staffEmailSender";

type Conversation = {
  id: string;
  workspace_id: string;
  customer_id: string;
  customer_email: string;
  mailbox: string;
};
type RelayMail = {
  to?: string;
  from: string;
  subject: string;
  text: string;
  html?: string;
  reply_to: string;
  headers: Record<string, string>;
  attachments: StreamedAttachment[];
};
const normalize = (s: string) => s.trim().toLowerCase();
export function conversationAddress(c: Conversation) {
  return `reply+${c.id}@${c.mailbox.split("@")[1]}`;
}

export async function resolveEmailRecipient(
  env: Env,
  recipient: string,
  sender: string,
  archiveOnly = false
) {
  if (recipient.split("@")[0].startsWith("reply+")) {
    const token = recipient.match(/^reply\+([a-f0-9-]{36})@[^@]+$/)?.[1];
    const c = token
      ? await env.DB.prepare(
          `SELECT c.* FROM customer_email_conversations c JOIN email_ingestion_mailboxes m
       ON m.workspace_id=c.workspace_id AND m.address=c.mailbox AND m.enabled=1
       JOIN customers k ON k.workspace_id=c.workspace_id AND k.id=c.customer_id
       WHERE c.id=? AND c.enabled=1`
        )
          .bind(token)
          .first<Conversation>()
      : null;
    if (!c || conversationAddress(c) !== recipient) throw new Error("email_mailbox_not_configured");
    if (!archiveOnly && sender !== c.customer_email)
      await authorizedStaffSender(env, c.workspace_id, sender);
    return { workspace_id: c.workspace_id, conversation_id: c.id };
  }
  const mailbox = await env.DB.prepare(
    `SELECT workspace_id FROM email_ingestion_mailboxes WHERE address=? AND enabled=1`
  )
    .bind(recipient)
    .first<{ workspace_id: string }>();
  if (!mailbox) throw new Error("email_mailbox_not_configured");
  const authorized = await env.DB.prepare(
    `SELECT 1 FROM email_ingestion_forwarders WHERE workspace_id=? AND email=? AND enabled=1
     UNION ALL SELECT 1 FROM contacts WHERE workspace_id=? AND lower(email)=? AND status='active' LIMIT 1`
  )
    .bind(mailbox.workspace_id, sender, mailbox.workspace_id, sender)
    .first();
  if (!authorized) throw new Error("email_forwarder_not_authorized");
  return { ...mailbox, conversation_id: null };
}

// Called before generic extraction for routing addresses, and afterwards for newly matched mail.
export async function processCustomerEmailRouting(env: Env, ingestionId: string, initial = false) {
  const i = await env.DB.prepare(`SELECT * FROM customer_email_ingestions WHERE id=?`)
    .bind(ingestionId)
    .first<Record<string, string>>();
  if (!i || (!i.conversation_id && !initial)) return false;
  if (
    i.status === "dismissed" ||
    i.status === "needs_match" ||
    i.status === "applied" ||
    Number(i.processing_attempts) >= 8
  )
    return true;
  const recorded = await env.DB.prepare(
    `SELECT direction FROM customer_email_route_messages WHERE ingestion_id=?`
  )
    .bind(ingestionId)
    .first<{ direction: string }>();
  if (recorded) {
    // A transaction may commit even when its acknowledgement is lost. Keep a
    // committed staff reply out of generic extraction on the next queue attempt.
    if (recorded.direction === "outgoing") {
      await env.DB.prepare(
        `UPDATE customer_email_ingestions SET status='applied',failure_reason=NULL,updated_at=? WHERE id=?`
      )
        .bind(new Date().toISOString(), ingestionId)
        .run();
    }
    return true;
  }

  try {
    let email: StreamedEmail | undefined;
    let c = i.conversation_id
      ? await env.DB.prepare(
          `SELECT * FROM customer_email_conversations WHERE id=? AND workspace_id=? AND enabled=1`
        )
          .bind(i.conversation_id, i.workspace_id)
          .first<Conversation>()
      : null;
    if (initial && !i.conversation_id) {
      // Only direct customer messages are forwarded. Staff archives and Doodle keep their existing behavior.
      const contacts = await env.DB.prepare(
        `SELECT id,customer_id,lower(email) AS email FROM contacts WHERE workspace_id=? AND lower(email)=? AND status='active'`
      )
        .bind(i.workspace_id, normalize(i.forwarding_email))
        .all<{ id: string; customer_id: string; email: string }>();
      if (contacts.results.length !== 1) return false;
      const contact = contacts.results[0];
      const internal = await env.DB.prepare(
        `SELECT 1 FROM email_ingestion_forwarders WHERE workspace_id=? AND email=? AND enabled=1`
      )
        .bind(i.workspace_id, contact.email)
        .first();
      if (internal) return false;
      const configured = await env.DB.prepare(
        `SELECT 1 FROM email_staff_senders WHERE workspace_id=? AND enabled=1 LIMIT 1`
      )
        .bind(i.workspace_id)
        .first();
      if (!configured) return false;
      await requireCloudflareDmarc(env.R2_CUSTOMER_EMAILS_BUCKET, i.raw_storage_key);
      email = await parseEmailFromR2(
        env.R2_CUSTOMER_EMAILS_BUCKET,
        i.raw_storage_key,
        (_attachment, index) => `customer-email-routing/${ingestionId}/${index}`,
        true
      );
      const sourceKey = `${contact.email}/${email.messageId || i.raw_sha256}`;
      i.customer_id = contact.customer_id;
      i.contact_id = contact.id;
      await env.DB.prepare(
        `INSERT INTO customer_email_conversations (id,workspace_id,customer_id,customer_email,mailbox,source_ingestion_id,created_at,source_message_key)
        VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`
      )
        .bind(
          crypto.randomUUID(),
          i.workspace_id,
          i.customer_id,
          contact.email,
          i.envelope_to,
          ingestionId,
          new Date().toISOString(),
          sourceKey
        )
        .run();
      c = await env.DB.prepare(
        `SELECT * FROM customer_email_conversations WHERE workspace_id=? AND customer_id=? AND source_message_key=?`
      )
        .bind(i.workspace_id, contact.customer_id, sourceKey)
        .first<Conversation>();
    }
    if (!c) throw new Error("email_conversation_not_found");
    let sender = normalize(i.forwarding_email);
    if (i.conversation_id) {
      email = await parseEmailFromR2(
        env.R2_CUSTOMER_EMAILS_BUCKET,
        i.raw_storage_key,
        (_, index) => "customer-email-routing/" + ingestionId + "/" + index,
        true
      );
      const headerSender = addresses(email.from)[0];
      await env.DB.prepare(
        "UPDATE customer_email_ingestions SET parsed_at=?,original_sender_email=?,subject=?,preview=? WHERE id=?"
      )
        .bind(
          new Date().toISOString(),
          headerSender || null,
          email.subject.slice(0, 500),
          readable(email).slice(0, 6000),
          ingestionId
        )
        .run();
      if (headerSender === c.customer_email && sender !== headerSender) {
        await requireCloudflareDmarc(
          env.R2_CUSTOMER_EMAILS_BUCKET,
          i.raw_storage_key,
          headerSender.split("@")[1]
        );
        sender = headerSender;
      }
    }
    await resolveEmailRecipient(
      env,
      i.conversation_id ? conversationAddress(c) : c.mailbox,
      sender
    );
    const outbound = sender !== c.customer_email;
    const staff = await env.DB.prepare(
      `SELECT DISTINCT s.email FROM email_staff_senders s
      JOIN users u ON u.workspace_id=s.workspace_id AND lower(u.email)=s.email AND u.ops_enabled=1
      JOIN email_ingestion_forwarders f ON f.workspace_id=s.workspace_id AND f.email=s.email AND f.enabled=1
      WHERE s.workspace_id=? AND s.enabled=1`
    )
      .bind(c.workspace_id)
      .all<{ email: string }>();
    const recipients = outbound
      ? [c.customer_email]
      : staff.results.map((s) => s.email).filter((e) => e !== c!.customer_email);
    if (!recipients.length && initial) return false;

    const from = outbound
      ? await authorizedStaffSender(env, c.workspace_id, sender)
      : recipients.length
        ? await authorizedStaffSender(env, c.workspace_id, recipients[0])
        : "";
    if (
      !validEmailAddress(c.customer_email) ||
      c.customer_email.split("@")[1] === c.mailbox.split("@")[1]
    )
      throw new Error("email_routing_loop");
    await requireCloudflareDmarc(env.R2_CUSTOMER_EMAILS_BUCKET, i.raw_storage_key);
    email ??= await parseEmailFromR2(
      env.R2_CUSTOMER_EMAILS_BUCKET,
      i.raw_storage_key,
      (_attachment, index) => `customer-email-routing/${ingestionId}/${index}`,
      true
    );
    if (
      !singleSender(email.from, sender) ||
      email.headers.has("x-ftops-relay") ||
      email.headers.has("x-ftops-inquiry-forward") ||
      email.headers.has("list-id") ||
      (email.headers.has("auto-submitted") && email.headers.get("auto-submitted") !== "no")
    )
      throw new Error("email_routing_loop_or_sender_mismatch");
    const messageKey = `${sender}/${email.messageId || i.raw_sha256}`;
    const messageId = c.id + "/" + (await digest(messageKey));
    if (
      await env.DB.prepare(`SELECT 1 FROM customer_email_route_messages WHERE id=?`)
        .bind(messageId)
        .first()
    ) {
      await env.DB.prepare(
        `UPDATE customer_email_ingestions SET status='applied',failure_reason=NULL,updated_at=? WHERE id=?`
      )
        .bind(new Date().toISOString(), ingestionId)
        .run();
      return true;
    }
    // Note/file IDs appear as individual URL path segments in the customer UI.
    const activityId = "email-reply-" + messageId.replace("/", "-");
    const now = new Date().toISOString();
    if (!outbound) {
      const contact = await env.DB.prepare(
        `SELECT id FROM contacts WHERE workspace_id=? AND customer_id=? AND lower(email)=? AND status='active' GROUP BY customer_id HAVING count(*)=1`
      )
        .bind(c.workspace_id, c.customer_id, c.customer_email)
        .first<{ id: string }>();
      i.contact_id = contact?.id || "";
      await env.DB.prepare(
        `UPDATE customer_email_ingestions SET customer_id=?,contact_id=? WHERE id=?`
      )
        .bind(c.customer_id, contact?.id || null, ingestionId)
        .run();
    }
    const payload = {
      from,
      subject: email.subject.replace(/[\r\n]/g, " "),
      text: email.text,
      ...(email.html ? { html: email.html } : {}),
      reply_to: conversationAddress(c),
      headers: threadingHeaders(email, messageId, c, outbound),
      attachments: email.attachments,
    };
    const statements = [
      env.DB.prepare(
        `INSERT OR IGNORE INTO customer_email_route_messages
      (id,conversation_id,ingestion_id,message_key,direction,payload,actor,created_at) VALUES (?,?,?,?,?,?,?,?)`
      ).bind(
        messageId,
        c.id,
        ingestionId,
        messageKey,
        outbound ? "outgoing" : "incoming",
        JSON.stringify(payload),
        sender,
        now
      ),
    ];
    const original = {
      ...mimeFields(email),
      id: activityId,
      workspace: c.workspace_id,
      customer: c.customer_id,
      conversation: c.id,
      contact: i.contact_id || null,
      ingestion: ingestionId,
      source: "customer_email" as const,
      direction: outbound ? ("outgoing" as const) : ("incoming" as const),
      date: email.date || i.received_at,
      rawKey: i.raw_storage_key,
      ...(outbound ? { sender: from, to: [c.customer_email], cc: [], actor: sender } : {}),
    };
    statements.push(...originalStatements(env, original));
    for (const recipient of recipients) {
      if (!validEmailAddress(recipient) || recipient === conversationAddress(c))
        throw new Error("email_routing_loop");
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO customer_email_deliveries (id,message_id,recipient,payload) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM customer_email_route_messages WHERE id=? AND ingestion_id=?)`
        ).bind(
          messageId + "/" + recipient,
          messageId,
          recipient,
          JSON.stringify({ ...payload, to: recipient }),
          messageId,
          ingestionId
        )
      );
    }
    statements.push(
      env.DB.prepare(
        `UPDATE customer_email_ingestions SET parsed_at=coalesce(parsed_at,?),authorized_at=?,conversation_id=?,customer_id=?,status=?,failure_reason=NULL,updated_at=? WHERE id=?`
      ).bind(now, now, c.id, c.customer_id, outbound ? "applied" : i.status, now, ingestionId)
    );
    await env.DB.batch(statements);
    await persistFiles(env, activityId);
    if (!recipients.length)
      await env.DB.prepare(
        "UPDATE customer_email_ingestions SET routing_error='email_staff_recipients_not_configured' WHERE id=?"
      )
        .bind(ingestionId)
        .run();
    return true;
  } catch (error) {
    await env.DB.prepare(
      `UPDATE customer_email_ingestions SET status='failed',processing_attempts=processing_attempts+1,failure_reason=?,updated_at=? WHERE id=?`
    )
      .bind(safeReason(error, "email_routing_failed"), new Date().toISOString(), ingestionId)
      .run();
    throw error;
  }
}

function singleSender(value: unknown, sender: string) {
  const addresses = (value as { value?: { address?: string }[] })?.value;
  return addresses?.length === 1 && normalize(addresses[0].address || "") === sender;
}
async function digest(value: string) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function threadingHeaders(email: StreamedEmail, id: string, c: Conversation, outbound: boolean) {
  const clean = (value: unknown) =>
    (Array.isArray(value) ? value.join(" ") : String(value || ""))
      .match(/<[^<>\s]+>/g)
      ?.slice(-30)
      .join(" ") || "";
  return {
    "Message-ID": `<${id.replace("/", ".")}@${c.mailbox.split("@")[1]}>`,
    ...(email.messageId ? { "In-Reply-To": clean(email.messageId) } : {}),
    ...(email.messageId
      ? { References: clean([email.headers.get("references"), email.messageId].flat()) }
      : {}),
    "X-FTOPS-Relay": "1",
    "Auto-Submitted": outbound ? "no" : "auto-generated",
  };
}

export async function retryCustomerEmailDeliveries(env: Env) {
  const now = Date.now();
  await env.DB.prepare(
    `UPDATE customer_email_deliveries SET state='needs_review',last_error='idempotency_window_expired'
    WHERE state='pending' AND first_attempt<=? AND next_attempt<=?`
  )
    .bind(now - 23 * 3600000, now)
    .run();
  const jobs = await env.DB.prepare(
    `SELECT id FROM customer_email_deliveries WHERE state='pending' AND next_attempt<=? LIMIT 30`
  )
    .bind(now)
    .all<{ id: string }>();
  for (const job of jobs.results) {
    const row = await env.DB.prepare(
      `UPDATE customer_email_deliveries SET next_attempt=?,first_attempt=coalesce(first_attempt,?),attempts=attempts+1
      WHERE id=? AND state='pending' AND next_attempt<=? RETURNING payload,attempts`
    )
      .bind(now + 60000, now, job.id, now)
      .first<{ payload: string; attempts: number }>();
    if (!row) continue;
    try {
      const { attachments, ...mail } = JSON.parse(row.payload) as RelayMail & { to: string };
      // Revalidate revoked send-as grants and disabled routes before delivery.
      const owner = await env.DB.prepare(
        `SELECT c.*,m.actor,m.direction FROM customer_email_deliveries d
        JOIN customer_email_route_messages m ON m.id=d.message_id JOIN customer_email_conversations c ON c.id=m.conversation_id
        WHERE d.id=? AND c.enabled=1`
      )
        .bind(job.id)
        .first<Conversation & { actor: string; direction: string }>();
      if (!owner) throw new Error("email_route_disabled");
      await resolveEmailRecipient(
        env,
        conversationAddress(owner),
        owner.direction === "outgoing" ? owner.actor : mail.to
      );
      if (
        owner.direction === "outgoing" &&
        (await authorizedStaffSender(env, owner.workspace_id, owner.actor)) !== mail.from
      )
        throw new Error("email_sender_grant_changed");
      if (owner.direction === "incoming") {
        const senders = await env.DB.prepare(
          `SELECT email FROM email_staff_senders WHERE workspace_id=? AND from_address=? AND enabled=1`
        )
          .bind(owner.workspace_id, mail.from)
          .all<{ email: string }>();
        let authorized = false;
        for (const sender of senders.results) {
          try {
            await authorizedStaffSender(env, owner.workspace_id, sender.email);
            authorized = true;
            break;
          } catch {
            /* Try another remaining grant for this From address. */
          }
        }
        if (!authorized) throw new Error("email_staff_sender_not_authorized");
      }
      const encoded = [];
      for (const a of attachments) {
        encoded.push({
          filename: a.filename || "attachment",
          content: await encodeObject(env.R2_CUSTOMER_EMAILS_BUCKET, a.storageKey),
          content_type: a.mimeType,
          ...(a.contentId ? { content_id: a.contentId } : {}),
        });
      }
      const response = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          authorization: `Bearer ${env.RESEND_API_KEY}`,
          "content-type": "application/json",
          "idempotency-key": `ftops-relay-${await digest(job.id)}`,
        },
        body: JSON.stringify({ ...mail, attachments: encoded }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`email_provider_${response.status}`);
      const receipt = (await response.json()) as { id?: string };
      if (!receipt.id) throw new Error("email_receipt_missing");
      await env.DB.prepare(
        `UPDATE customer_email_deliveries SET state='sent',provider_id=?,last_error=NULL WHERE id=?`
      )
        .bind(receipt.id, job.id)
        .run();
    } catch (error) {
      const reason = safeReason(error, "email_delivery_failed");
      await env.DB.prepare(
        `UPDATE customer_email_deliveries SET last_error=?,next_attempt=?,state=? WHERE id=? AND state='pending' AND attempts=?`
      )
        .bind(
          reason,
          Date.now() + retryDelay(row.attempts),
          row.attempts >= 8 ? "needs_review" : "pending",
          job.id,
          row.attempts
        )
        .run();
      console.error("customer_email_delivery_pending", {
        messageId: job.id.split("/").slice(0, 2).join("/"),
        reason,
      });
    }
  }
}
