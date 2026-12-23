import type { Env } from "../lib/types";
import { canAdminWorkspace, type Actor } from "../lib/access";
import { badRequest, forbidden, json, notFound } from "../lib/http";
import { parseEmailFromR2 } from "./streamingMime";
import { recordOriginal, mimeFields, persistFiles } from "./correspondence";
import { recordInquiryResponse } from "./inquiryMail";
import { sha256Hex } from "../lib/hash";

export async function emailOperations(
  env: Env,
  workspace: string,
  status: string | null,
  admin: boolean,
  offset: number
) {
  const rows = await env.DB.prepare(
    `WITH receipts AS (
 SELECT 'ingestion' kind,i.id,i.workspace_id,i.forwarding_email,i.original_sender_email,i.original_sender_name,i.contact_id,
 coalesce(i.customer_id,v.customer_id) customer_id,i.subject,i.status,coalesce(i.failure_reason,i.routing_error) failure_reason,i.received_at,i.processed_at,i.updated_at,i.conversation_id,NULL submission_id,
 i.processing_attempts attempts,i.extraction_state,i.parsed_at,i.authorized_at,CASE WHEN ?2=1 THEN i.preview END preview,
 (SELECT json_group_array(json_object('state',d.state,'attempts',d.attempts,'error',d.last_error,'provider_id',d.provider_id,'next_attempt',d.next_attempt))
 FROM customer_email_deliveries d JOIN customer_email_route_messages m ON d.message_id=m.id WHERE m.ingestion_id=i.id) deliveries,
 (SELECT count(*) FROM customer_email_note_candidates n WHERE n.ingestion_id=i.id) candidate_count,
 (SELECT count(*) FROM customer_email_note_candidates n WHERE n.ingestion_id=i.id AND n.status='pending') pending_candidate_count,
 (SELECT count(*) FROM customer_email_note_candidates n WHERE n.ingestion_id=i.id AND n.status='applied') applied_candidate_count,
 (SELECT count(*) FROM customer_email_messages m WHERE m.ingestion_id=i.id) message_count
 FROM customer_email_ingestions i LEFT JOIN customer_email_conversations v ON v.id=i.conversation_id AND v.workspace_id=i.workspace_id WHERE i.workspace_id=?1
 UNION ALL
 SELECT 'inquiry',i.id,r.workspace_id,i.envelope_from,i.header_sender,NULL,NULL,r.customer_id,coalesce(i.subject,original.subject),i.state,i.last_error,i.created_at,i.parsed_at,coalesce(i.notified_at,i.reviewed_at,i.parsed_at,i.created_at),NULL,r.submission_id,i.attempts,NULL,i.parsed_at,i.authorized_at,CASE WHEN ?2=1 THEN i.preview END,
 json_array(json_object('state',coalesce(i.notification_state,CASE WHEN i.state='sent' THEN 'sent' WHEN i.state='recorded' THEN 'suppressed' ELSE 'not_started' END),'provider_id',i.provider_id,'attempts',i.attempts,'next_attempt',i.next_attempt,'error',i.last_error)),0,0,0,1
 FROM inquiry_reply_receipts i JOIN inquiry_reply_routes r ON r.token=i.route_token LEFT JOIN customer_activities original ON original.id='inquiry-reply-'||i.id AND original.workspace_id=r.workspace_id AND original.customer_id=r.customer_id WHERE r.workspace_id=?1
 UNION ALL
 SELECT 'response',s.id,s.workspace_id,m.actor,m.actor,NULL,s.contact_id,s.customer_id,json_extract(m.payload,'$.subject'),m.state,m.recording_error,
 strftime('%Y-%m-%dT%H:%M:%fZ',m.first_attempt/1000,'unixepoch'),NULL,s.received_at,NULL,s.id,m.recording_attempts,NULL,NULL,NULL,NULL,
 json_array(json_object('state',m.state,'provider_id',m.provider_id,'next_attempt',m.next_attempt)),0,0,0,1
 FROM inquiry_mail m JOIN website_submissions s ON s.id=m.submission_id WHERE s.workspace_id=?1 AND m.kind='reply' AND m.state<>'fixture'
 ), detail AS (
 SELECT i.*,c.display_name customer_display_name,t.display_name contact_display_name,e.activity_id,e.recorded_at,e.file_state,e.file_error,e.file_attempts,
 coalesce(json_array_length(e.files),(SELECT count(*) FROM customer_email_attachments a WHERE a.ingestion_id=i.id AND a.workspace_id=i.workspace_id)) attachment_count,
 CAST((julianday(e.recorded_at)-julianday(i.received_at))*86400000 AS INTEGER) recording_ms,
 CASE WHEN i.status IN ('processing','queued','pending') THEN CAST((julianday('now')-julianday(i.received_at))*86400 AS INTEGER) END age_seconds
 FROM receipts i LEFT JOIN customers c ON c.id=i.customer_id AND c.workspace_id=i.workspace_id LEFT JOIN contacts t ON t.id=i.contact_id AND t.workspace_id=i.workspace_id
 LEFT JOIN email_correspondence e ON e.workspace_id=i.workspace_id AND e.customer_id=i.customer_id AND
 (CASE i.kind WHEN 'ingestion' THEN e.ingestion_id=i.id WHEN 'inquiry' THEN e.activity_id='inquiry-reply-'||i.id ELSE e.activity_id='inquiry-response-'||i.id END)
 )
 SELECT * FROM detail WHERE ?3 IS NULL OR status=?3 OR (?3='attention' AND (status IN ('failed','needs_review','needs_match') OR failure_reason IS NOT NULL OR file_error IS NOT NULL OR age_seconds>=600 OR EXISTS(SELECT 1 FROM json_each(deliveries) WHERE json_extract(value,'$.state')='needs_review' OR json_extract(value,'$.error') IS NOT NULL))) OR (?3='recorded' AND recorded_at IS NOT NULL)
 ORDER BY received_at DESC,id LIMIT 100 OFFSET ?4`
  )
    .bind(workspace, admin ? 1 : 0, status, offset)
    .all<{ deliveries: string }>();
  return json(
    rows.results.map((r) => ({ ...r, deliveries: JSON.parse(r.deliveries), can_review: admin }))
  );
}

export async function operateEmail(
  env: Env,
  actor: Actor,
  kind: string,
  id: string,
  action: string,
  request: Request
) {
  const body = (await request.json().catch(() => null)) as {
    workspaceId?: string;
    apply?: boolean;
  } | null;
  const workspace = body?.workspaceId;
  if (!workspace || !canAdminWorkspace(actor, workspace)) return forbidden("forbidden");
  if (action === "files") {
    const update = await env.DB.prepare(
      "UPDATE email_correspondence SET file_due=0,file_state='pending',file_attempts=0 WHERE activity_id=? AND workspace_id=? AND file_error IS NOT NULL AND file_state!='complete'"
    )
      .bind(id, workspace)
      .run();
    if (!update.meta.changes) return badRequest("files_not_retryable");
    await persistFiles(env, id);
    return json({ retried: true });
  }
  const now = new Date().toISOString();
  if (kind === "inquiry" && ["authorize", "dismiss"].includes(action)) {
    const result = await env.DB.prepare(
      `UPDATE inquiry_reply_receipts SET state=?,reviewed_at=?,reviewed_by=?,next_attempt=0,notification_state='suppressed',last_error=NULL
 WHERE id=? AND state='needs_review' AND first_send IS NULL AND notification IS NULL AND route_token IN (SELECT token FROM inquiry_reply_routes WHERE workspace_id=?)
 AND NOT EXISTS(SELECT 1 FROM customer_activities WHERE id='inquiry-reply-'||?)`
    )
      .bind(action === "dismiss" ? "dismissed" : "pending", now, actor.email, id, workspace, id)
      .run();
    if (!result.meta.changes) return badRequest("review_not_available");
    return json({ queued: action === "authorize" });
  }
  if (kind === "ingestion" && action === "authorize") {
    // Review may release a held conversation into history only, never into relay.
    const row = await env.DB.prepare(
      "SELECT i.raw_storage_key,i.received_at,i.conversation_id,c.customer_id FROM customer_email_ingestions i JOIN customer_email_conversations c ON c.workspace_id=i.workspace_id AND c.id=i.conversation_id AND c.enabled=1 JOIN customers k ON k.workspace_id=c.workspace_id AND k.id=c.customer_id WHERE i.id=? AND i.workspace_id=? AND i.status='failed' AND i.failure_reason IN ('email_staff_sender_not_authorized','email_sender_authentication_failed','email_routing_loop_or_sender_mismatch') AND NOT EXISTS(SELECT 1 FROM customer_email_route_messages WHERE ingestion_id=i.id)"
    )
      .bind(id, workspace)
      .first<{
        raw_storage_key: string;
        received_at: string;
        conversation_id: string;
        customer_id: string;
      }>();
    if (!row) return badRequest("review_not_available");
    const mail = await parseEmailFromR2(
      env.R2_CUSTOMER_EMAILS_BUCKET,
      row.raw_storage_key,
      (_, n) => "email-review/" + id + "/" + n,
      true
    );
    await recordOriginal(env, {
      ...mimeFields(mail),
      id: "email-reviewed-" + id,
      workspace,
      customer: row.customer_id,
      ingestion: id,
      conversation: row.conversation_id,
      rawKey: row.raw_storage_key,
      date: mail.date || row.received_at,
      direction: "incoming",
      source: "customer_email",
    });
    await env.DB.prepare(
      "UPDATE customer_email_ingestions SET customer_id=?,status='applied',authorized_at=?,reviewed_at=?,reviewed_by=?,failure_reason=NULL WHERE id=? AND workspace_id=?"
    )
      .bind(row.customer_id, now, now, actor.email, id, workspace)
      .run();
    return json({ recorded: true });
  }
  if (kind === "ingestion" && action === "dismiss") {
    const result = await env.DB.prepare(
      "UPDATE customer_email_ingestions SET status='dismissed',failure_reason=NULL,reviewed_by=?,reviewed_at=?,updated_at=? WHERE id=? AND workspace_id=? AND status IN ('failed','needs_match') AND NOT EXISTS(SELECT 1 FROM customer_email_route_messages WHERE ingestion_id=?)"
    )
      .bind(actor.email, now, now, id, workspace, id)
      .run();
    return result.meta.changes ? json({ dismissed: true }) : badRequest("review_not_available");
  }
  if (action !== "recover") return notFound("Route not found");
  // Single-record dry run by default. Never call event processing or a delivery function.
  if (kind === "response") {
    const r = await env.DB.prepare(
      `SELECT s.customer_id FROM inquiry_mail m JOIN website_submissions s ON s.id=m.submission_id JOIN customers c ON c.id=s.customer_id AND c.workspace_id=s.workspace_id WHERE m.kind='reply' AND m.state='sent' AND m.submission_id=? AND s.workspace_id=? AND lower(s.email)=lower(json_extract(m.payload,'$.to')) AND m.first_attempt IS NOT NULL`
    )
      .bind(id, workspace)
      .first();
    if (!r) return badRequest("association_unverified");
    if (body?.apply !== true) return json({ dryRun: true, ...r });
    await env.DB.prepare(
      "UPDATE inquiry_mail SET recording_due=0 WHERE submission_id=? AND kind='reply' AND state='sent'"
    )
      .bind(id)
      .run();
    await recordInquiryResponse(env, id);
    const saved = await env.DB.prepare(
      "SELECT activity_id,file_state FROM email_correspondence WHERE activity_id=? AND workspace_id=?"
    )
      .bind("inquiry-response-" + id, workspace)
      .first();
    return saved ? json(saved) : badRequest("recording_failed");
  }
  const row = await env.DB.prepare(
    kind === "inquiry"
      ? `SELECT r.customer_id,r.submission_id,r.recipient staff,s.email destination,i.raw_key,i.created_at received_at,NULL contact_id,NULL raw_sha256,NULL conversation_id FROM inquiry_reply_receipts i JOIN inquiry_reply_routes r ON r.token=i.route_token JOIN website_submissions s ON s.id=r.submission_id AND s.customer_id=r.customer_id AND s.workspace_id=r.workspace_id JOIN customer_activities a ON a.id='inquiry-reply-'||i.id AND a.workspace_id=r.workspace_id AND a.customer_id=r.customer_id WHERE i.id=? AND r.workspace_id=? AND i.state IN ('sent','recorded')`
      : `SELECT i.customer_id,NULL submission_id, f.email staff,t.email destination,i.raw_storage_key raw_key,i.received_at,i.contact_id,i.raw_sha256,i.conversation_id FROM customer_email_ingestions i JOIN customers c ON c.id=i.customer_id AND c.workspace_id=i.workspace_id LEFT JOIN email_ingestion_forwarders f ON f.workspace_id=i.workspace_id AND f.email=i.forwarding_email LEFT JOIN contacts t ON t.workspace_id=i.workspace_id AND t.customer_id=i.customer_id AND t.id=i.contact_id WHERE i.id=? AND i.workspace_id=? AND i.status IN ('applied','ready','dismissed') AND i.envelope_to NOT LIKE 'doodle@%' AND i.conversation_id IS NULL AND NOT EXISTS(SELECT 1 FROM customer_email_messages m WHERE m.ingestion_id=i.id AND (m.customer_id!=i.customer_id OR m.workspace_id!=i.workspace_id))`
  )
    .bind(id, workspace)
    .first<{
      raw_key: string;
      customer_id: string;
      submission_id: string | null;
      contact_id: string | null;
      received_at: string;
      raw_sha256: string;
      staff: string | null;
      destination: string | null;
    }>();
  if (!row || !["inquiry", "ingestion"].includes(kind)) return badRequest("association_unverified");
  const o = await env.R2_CUSTOMER_EMAILS_BUCKET.head(row.raw_key);
  if (!o) return badRequest("archive_missing");
  if (body?.apply !== true)
    return json({ dryRun: true, customerId: row.customer_id, size: o.size });
  const mail = await parseEmailFromR2(
    env.R2_CUSTOMER_EMAILS_BUCKET,
    row.raw_key,
    (_, n) => "email-recovery/" + kind + "/" + id + "/" + n,
    true
  );
  const fields = mimeFields(mail);
  const inquiry = kind === "inquiry";
  const staffCopy = fields.sender === row.staff?.toLowerCase();
  const outbound =
    staffCopy && row.destination && fields.to.includes(row.destination.toLowerCase());
  const activityId = inquiry
    ? "inquiry-reply-" + id
    : "email-original-" +
      (await sha256Hex(
        JSON.stringify([
          workspace,
          row.customer_id,
          fields.sender,
          mail.messageId || row.raw_sha256,
        ])
      ));
  await recordOriginal(env, {
    ...fields,
    id: activityId,
    workspace,
    customer: row.customer_id,
    contact: row.contact_id,
    submission: row.submission_id,
    ingestion: inquiry ? null : id,
    rawKey: row.raw_key,
    date: mail.date || row.received_at,
    direction: outbound ? "outgoing" : staffCopy ? "forwarded" : "incoming",
    source: inquiry ? "inquiry_reply" : "customer_email",
    files: inquiry
      ? [
          {
            filename: "original.eml",
            storageKey: row.raw_key,
            size: o.size,
            mimeType: "message/rfc822",
            original: true,
          },
          ...fields.files,
        ]
      : fields.files,
  });
  return json({ activityId });
}
