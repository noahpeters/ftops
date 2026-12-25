import { staffAttachment } from "../customerEvents/files";
import type { EventInput } from "../customerEvents/contract";
import { badRequest, json, methodNotAllowed, notFound } from "../lib/http";
import type { Env } from "../lib/types";
import { inquiryDetailsText } from "../services/inquiryMail";

// Reuse the profile's legacy projection for a single disclosure, even beyond its first 100 records.
export async function legacyActivities(
  env: Env,
  workspace: string,
  customer: string,
  activity?: string
) {
  const rows = await env.DB.prepare(
    `SELECT a.*, e.direction,e.message_id,e.in_reply_to,e.file_state,e.submission_id,e.conversation_id, s.fields_json AS inquiry_fields_json
       FROM customer_activities a
       LEFT JOIN email_correspondence e ON e.activity_id=a.id AND e.customer_id=a.customer_id AND e.workspace_id=a.workspace_id
       LEFT JOIN website_submissions s ON a.activity_type='website_submission' AND a.source='website'
         AND s.id=a.external_entity_id AND s.workspace_id=a.workspace_id AND s.customer_id=a.customer_id
       WHERE a.workspace_id=? AND a.customer_id=? ${activity ? "AND a.id=?" : ""}
       ORDER BY a.occurred_at DESC, a.rowid DESC LIMIT 100`
  )
    .bind(workspace, customer, ...(activity ? [activity] : []))
    .all<Record<string, unknown> & { inquiry_fields_json: string | null }>();
  return rows.results.map(({ inquiry_fields_json, ...row }) =>
    inquiry_fields_json
      ? { ...row, activity_type: "note", body: inquiryDetailsText(JSON.parse(inquiry_fields_json)) }
      : row
  );
}

const membership = `FROM event_customers c JOIN customer_events e
  ON e.workspace_id=c.workspace_id AND e.id=c.event_id AND e.state='processed'`;
const time = "COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',a.occurred_at),a.occurred_at)";
const legacyFiles = `SELECT COUNT(*) FROM customer_note_files f
 WHERE f.workspace_id=a.workspace_id AND f.customer_id=a.customer_id AND f.activity_id=a.id AND f.deprecated_at IS NULL`;
const references = `FROM event_refs r WHERE r.workspace_id=e.workspace_id AND r.event_id=e.id`;

type Row = { kind: "activity" | "event"; id: string; occurredAt: string };
type Cursor = [string, string, Row["kind"]];

function parseCursor(raw: string): Cursor | null {
  try {
    const parts = JSON.parse(raw);
    if (
      Array.isArray(parts) &&
      parts.length === 3 &&
      parts.every((v) => typeof v === "string") &&
      (parts[2] === "activity" || parts[2] === "event")
    )
      return [parts[0], parts[1], parts[2]];
  } catch {
    /* Invalid cursor */
  }
  return null;
}

function branch(
  kind: Row["kind"],
  workspace: string,
  customer: string,
  params: URLSearchParams,
  cursor: Cursor | null,
  limit: number
) {
  const legacy = kind === "activity";
  const key = legacy ? "a" : "c";
  const occurred = legacy ? time : "c.occurred_at";
  const id = legacy ? "a.id" : "c.event_id";
  const filters = [`${key}.workspace_id=? AND ${key}.customer_id=?`];
  const values: (string | number)[] = [workspace, customer];
  function filter(sql: string, ...args: string[]) {
    filters.push(sql);
    values.push(...args);
  }
  if (cursor) filter(`(${occurred},${id},'${kind}') < (?,?,?)`, ...cursor);
  const get = (key: string) => params.get(key)?.trim();
  const search = get("search"),
    category = get("category"),
    type = get("type"),
    source = get("source"),
    project = get("projectId"),
    contact = get("contactId"),
    from = get("from"),
    before = get("before");
  if (from) filter(`${occurred} >= ?`, new Date(from).toISOString());
  if (before) filter(`${occurred} < ?`, new Date(before).toISOString());
  if (source) filter(legacy ? "a.source=?" : "e.producer=?", source);
  if (type) filter(legacy ? "a.activity_type=?" : "e.type=?", type);
  if (category) filter(legacy ? "0" : "e.category=?", ...(legacy ? [] : [category]));
  if (get("attachments") === "1")
    filter(legacy ? `(${legacyFiles}) > 0` : "e.attachment_count > 0");
  if (search) {
    const columns = legacy
      ? ["a.subject", "a.source", "a.activity_type", "a.created_by", "a.body"]
      : ["e.title", "e.summary", "e.producer", "e.type", "e.actor_name", "e.label", "e.category"];
    filter(
      "(" + columns.map((col) => `instr(lower(${col}), lower(?))>0`).join(" OR ") + ")",
      ...columns.map(() => search)
    );
  }
  if (contact) {
    if (legacy) {
      // Never infer contact membership from a name, email or phone string.
      const tables = ["email_correspondence", "quo_call_ingestions", "quo_message_ingestions"];
      const links = tables.map(
        (t) =>
          `EXISTS(SELECT 1 FROM ${t} d WHERE d.workspace_id=a.workspace_id AND d.customer_id=a.customer_id AND d.contact_id=? AND d.activity_id=a.id)`
      );
      links.push(
        `(a.source='website' AND EXISTS(SELECT 1 FROM website_submissions s WHERE s.workspace_id=a.workspace_id AND s.customer_id=a.customer_id AND s.contact_id=? AND s.id=a.external_entity_id))`
      );
      filter("(" + links.join(" OR ") + ")", ...links.map(() => contact));
    } else filter(`EXISTS(SELECT 1 ${references} AND r.kind='contact' AND r.target_id=?)`, contact);
  }
  if (project)
    filter(
      legacy ? "0" : `EXISTS(SELECT 1 ${references} AND r.kind='project' AND r.target_id=?)`,
      ...(legacy ? [] : [project])
    );
  const columns = legacy
    ? `a.subject title, NULL summary,a.activity_type type,a.source source,a.created_by actor,NULL category,
     (SELECT d.direction FROM email_correspondence d WHERE d.activity_id=a.id AND d.workspace_id=a.workspace_id AND d.customer_id=a.customer_id) label,NULL icon,
     (${legacyFiles}) attachmentCount, NULL relations, NULL amendedBy
     FROM customer_activities a`
    : `e.title,e.summary,e.type,e.producer source,e.actor_name actor,e.category,e.label,e.icon,e.attachment_count attachmentCount,
     (SELECT group_concat(DISTINCT r.relationship) ${references} AND r.kind='event') relations,
     (SELECT group_concat(DISTINCT r.relationship) FROM event_refs r
       JOIN event_customers m ON m.event_id=r.event_id AND m.workspace_id=r.workspace_id AND m.customer_id=c.customer_id
       JOIN customer_events h ON h.id=r.event_id AND h.workspace_id=r.workspace_id AND h.state='processed'
       WHERE r.workspace_id=e.workspace_id AND r.kind='event' AND r.target_id=e.id) amendedBy
     ${membership}`;
  return {
    sql: `SELECT * FROM (SELECT '${kind}' kind, ${id} id, ${occurred} occurredAt,${columns}
      WHERE ${filters.join(" AND ")} ORDER BY occurredAt DESC, id DESC LIMIT ?)`,
    values: [...values, limit + 1],
  };
}

// Only called by handleCustomers after staff authentication and workspace membership checks.
export async function handleHistory(
  request: Request,
  env: Env,
  workspace: string,
  customer: string,
  tail: string[]
) {
  if (request.method !== "GET") return methodNotAllowed(["GET"]);
  if (tail.length === 3 && tail[0] === "files" && (tail[2] === "preview" || tail[2] === "blob"))
    return await staffAttachment(env, workspace, customer, tail[1], tail[2]);
  if (tail.length) return notFound("Unknown history route");
  const params = new URL(request.url).searchParams;
  if (params.get("projects") === "1") {
    const result = await env.DB.prepare(
      `SELECT DISTINCT p.id,p.title ${membership}
      JOIN event_refs r ON r.workspace_id=e.workspace_id AND r.event_id=e.id AND r.kind='project'
      JOIN projects p ON p.workspace_id=e.workspace_id AND p.id=r.target_id
      WHERE c.workspace_id=? AND c.customer_id=? ORDER BY p.title,p.id`
    )
      .bind(workspace, customer)
      .all();
    return json(result.results, 200, { "cache-control": "private, no-store" });
  }
  const id = params.get("id");
  if (id) {
    if (params.get("kind") === "activity") {
      const [activity] = await legacyActivities(env, workspace, customer, id);
      return activity
        ? json({ activity }, 200, { "cache-control": "private, no-store" })
        : notFound("Activity unavailable");
    }
    if (params.get("kind") !== "event") return badRequest("invalid_kind");
    const event = await env.DB.prepare(
      `SELECT e.body_json ${membership} WHERE c.workspace_id=? AND c.customer_id=? AND c.event_id=?`
    )
      .bind(workspace, customer, id)
      .first<{ body_json: string }>();
    if (!event) return notFound("Event unavailable");
    const { blocks = [] } = JSON.parse(event.body_json) as EventInput;
    const [files, related] = await env.DB.batch([
      env.DB.prepare(
        `SELECT id,original_filename,content_type,size_bytes,sha256 FROM event_files
         WHERE workspace_id=? AND event_id=? AND state='attached'`
      ).bind(workspace, id),
      env.DB.prepare(
        `SELECT e.id,e.title,r.relationship, r.event_id=? AS outgoing ${membership}
         JOIN event_refs r ON r.workspace_id=c.workspace_id AND r.kind='event' AND
           ((r.event_id=? AND r.target_id=e.id) OR (r.target_id=? AND r.event_id=e.id))
         WHERE c.workspace_id=? AND c.customer_id=?`
      ).bind(id, id, id, workspace, customer),
    ]);
    return json({ blocks, files: files.results, related: related.results }, 200, {
      "cache-control": "private, no-store",
    });
  }
  const limit = Number(params.get("limit") ?? 25);
  const cursor = parseCursor(params.get("cursor") ?? "");
  if (params.has("cursor") && !cursor) return badRequest("invalid_cursor");
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return badRequest("invalid_limit");
  for (const key of ["from", "before"]) {
    if (params.has(key) && !Number.isFinite(Date.parse(params.get(key)!)))
      return badRequest("invalid_date");
  }
  const legacy = branch("activity", workspace, customer, params, cursor, limit);
  const events = branch("event", workspace, customer, params, cursor, limit);
  const rows = await env.DB.prepare(
    `${legacy.sql} UNION ALL ${events.sql}
    ORDER BY occurredAt DESC,id DESC,kind DESC LIMIT ?`
  )
    .bind(...legacy.values, ...events.values, limit + 1)
    .all<Row>();
  const items = rows.results.slice(0, limit);
  const last = items.at(-1);
  const nextCursor =
    rows.results.length > limit && last
      ? JSON.stringify([last.occurredAt, last.id, last.kind])
      : null;
  return json({ items, nextCursor }, 200, { "cache-control": "private, no-store" });
}
