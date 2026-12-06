import { requireAuthorizedInquirySender } from "./inquirySender";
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

export async function resolveEmailRecipient(env: Env, recipient: string, sender: string) {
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
    if (sender !== c.customer_email) await authorizedStaffSender(env, c.workspace_id, sender);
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
     UNION ALL SELECT 1 FROM contacts WHERE workspace_id=? AND lower(email)=? LIMIT 1`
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
        `SELECT id,customer_id,lower(email) AS email FROM contacts WHERE workspace_id=? AND lower(email)=?`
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
    const sender = normalize(i.forwarding_email);
    await resolveEmailRecipient(
      env,
      i.conversation_id ? conversationAddress(c) : c.mailbox,
      sender
    );
    const outbound = sender !== c.customer_email;
    const staff = await env.DB.prepare(
      `SELECT DISTINCT s.email FROM email_staff_senders s
      JOIN users u ON u.workspace_id=s.workspace_id AND lower(u.email)=s.email
      JOIN email_ingestion_forwarders f ON f.workspace_id=s.workspace_id AND f.email=s.email AND f.enabled=1
      WHERE s.workspace_id=? AND s.enabled=1`
    )
      .bind(c.workspace_id)
      .all<{ email: string }>();
    const recipients = outbound
      ? [c.customer_email]
      : staff.results.map((s) => s.email).filter((e) => e !== c!.customer_email);
    if (!recipients.length && initial) return false;
    if (!recipients.length) throw new Error("email_staff_recipients_not_configured");
    const from = outbound
      ? await authorizedStaffSender(env, c.workspace_id, sender)
      : await authorizedStaffSender(env, c.workspace_id, recipients[0]);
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
        `SELECT id FROM contacts WHERE workspace_id=? AND customer_id=? AND lower(email)=? LIMIT 1`
      )
        .bind(c.workspace_id, c.customer_id, c.customer_email)
        .first<{ id: string }>();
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
    if (outbound) {
      statements.push(
        env.DB.prepare(
          `INSERT OR IGNORE INTO customer_activities
        (id,workspace_id,customer_id,activity_type,subject,body,source,occurred_at,created_by,created_at,is_human_authored)
        SELECT ?,?,?,'note',?,?,'customer_email',?,?,?,1 WHERE EXISTS (SELECT 1 FROM customer_email_route_messages WHERE id=? AND ingestion_id=?)`
        ).bind(
          activityId,
          c.workspace_id,
          c.customer_id,
          email.subject,
          `${email.text || email.html}\n\nFrom: ${from}\nTo: ${c.customer_email}\nConversation: ${c.id}\nSource ingestion: ${ingestionId}\nDelivery tracked in customer_email_deliveries.`,
          now,
          sender,
          now,
          messageId,
          ingestionId
        )
      );
      for (const [index, a] of email.attachments.entries()) {
        const key = `customers/${c.workspace_id}/${c.customer_id}/${activityId}/${ingestionId}/${index}`;
        const object = await env.R2_CUSTOMER_EMAILS_BUCKET.get(a.storageKey);
        if (!object) throw new Error("email_attachment_source_not_found");
        await env.R2_TASK_FILES_BUCKET.put(key, await object.arrayBuffer(), {
          httpMetadata: { contentType: a.mimeType },
        });
        statements.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO customer_note_files
          (id,workspace_id,customer_id,activity_id,uploaded_by_email,original_filename,content_type,size_bytes,storage_key,sha256,created_at)
          SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM customer_email_route_messages WHERE id=? AND ingestion_id=?)`
          ).bind(
            `${activityId}-${index}`,
            c.workspace_id,
            c.customer_id,
            activityId,
            sender,
            a.filename || "attachment",
            a.mimeType,
            a.size,
            key,
            a.sha256,
            now,
            messageId,
            ingestionId
          )
        );
      }
    }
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
        `UPDATE customer_email_ingestions SET conversation_id=?,customer_id=?,status=?,failure_reason=NULL,updated_at=? WHERE id=?`
      ).bind(c.id, c.customer_id, outbound ? "applied" : i.status, now, ingestionId)
    );
    await env.DB.batch(statements);
    return true;
  } catch (error) {
    await env.DB.prepare(
      `UPDATE customer_email_ingestions SET status='failed',failure_reason=?,updated_at=? WHERE id=?`
    )
      .bind(
        error instanceof Error ? error.message.slice(0, 500) : "email_routing_failed",
        new Date().toISOString(),
        ingestionId
      )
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
      WHERE id=? AND state='pending' AND next_attempt<=? RETURNING payload`
    )
      .bind(now + 60000, now, job.id, now)
      .first<{ payload: string }>();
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
        const object = await env.R2_CUSTOMER_EMAILS_BUCKET.get(a.storageKey);
        if (!object) throw new Error("attachment_unavailable");
        const bytes = new Uint8Array(await object.arrayBuffer());
        let binary = "";
        for (let p = 0; p < bytes.length; p += 8192)
          binary += String.fromCharCode(...bytes.subarray(p, p + 8192));
        encoded.push({
          filename: a.filename || "attachment",
          content: btoa(binary),
          content_type: a.mimeType,
          ...(a.contentId ? { content_id: a.contentId } : {}),
        });
      }
      await requireAuthorizedInquirySender(env, mail.from);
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
      const reason = error instanceof Error ? error.message : "email_delivery_failed";
      await env.DB.prepare(`UPDATE customer_email_deliveries SET last_error=? WHERE id=?`)
        .bind(reason, job.id)
        .run();
      console.error("customer_email_delivery_pending", { deliveryId: job.id, reason });
    }
  }
}
