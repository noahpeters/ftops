import { readJson } from "./request";
import { json, methodNotAllowed, notFound } from "../lib/http";
import type { Env } from "../lib/types";
import { canPreviewInline, streamProtectedFile } from "../routes/customerFiles";
import { EventError, type Producer, requireScope } from "./contract";

const MAX_BYTES = 100 * 1024 * 1024;
const LIFETIME_MS = 24 * 60 * 60 * 1000;
type FileRow = {
  id: string;
  original_filename: string;
  content_type: string;
  storage_key: string;
  size_bytes: number;
  sha256: string;
  state: "staged" | "ready" | "attached" | "deleting";
  expires_at: number;
};

async function stage(env: Env, request: Request, p: Producer) {
  const raw = await readJson(request, 4096);
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new EventError("invalid_attachment_metadata", 422);
  const body = raw as Record<string, unknown>;
  if (
    Object.keys(body).some((k) => !["filename", "contentType", "sizeBytes", "sha256"].includes(k))
  )
    throw new EventError("unexpected_upload_field");
  const { filename, contentType, sizeBytes, sha256 } = body;
  if (
    typeof filename !== "string" ||
    !filename.trim() ||
    filename.length > 255 ||
    /[/\\\p{Cc}\p{Cs}\u202a-\u202e\u2066-\u2069]/u.test(filename)
  )
    throw new EventError("invalid_filename", 422, "filename");
  if (
    typeof contentType !== "string" ||
    !/^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i.test(contentType)
  )
    throw new EventError("invalid_content_type", 422, "contentType");
  if (
    typeof sizeBytes !== "number" ||
    !Number.isSafeInteger(sizeBytes) ||
    sizeBytes < 1 ||
    sizeBytes > MAX_BYTES
  )
    throw new EventError("invalid_size", 422, "sizeBytes");
  if (typeof sha256 !== "string" || !/^[a-f0-9]{64}$/i.test(sha256))
    throw new EventError("invalid_sha256", 422, "sha256");
  const id = crypto.randomUUID();
  const expiresAt = Date.now() + LIFETIME_MS;
  await env.DB.prepare(
    `INSERT INTO event_files
    (id,workspace_id,integration_id,state,expires_at,original_filename,content_type,size_bytes,sha256,storage_key)
    VALUES(?,?,?,'staged',?,?,?,?,?,?)`
  )
    .bind(
      id,
      p.workspaceId,
      p.integrationId,
      expiresAt,
      filename,
      contentType.toLowerCase(),
      sizeBytes,
      sha256.toLowerCase(),
      "event-files/" + id
    )
    .run();
  return json({ id, state: "staged", expiresAt }, 201);
}

async function put(env: Env, request: Request, file: FileRow) {
  if (file.state !== "staged") throw new EventError("attachment_finalized", 409);
  if (!request.body || request.headers.get("content-length") !== String(file.size_bytes))
    throw new EventError("content_length_mismatch", 422, "Content-Length");
  // The runtime knows the original stream length. Pass it through unchanged
  // and require R2 to verify the digest before making any bytes visible.
  try {
    await env.R2_CUSTOMER_EMAILS_BUCKET.put(file.storage_key, request.body, {
      sha256: file.sha256,
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: file.content_type },
    });
  } catch (error) {
    if (error instanceof Error && /checksum|BadDigest|digest mismatch/i.test(error.message))
      throw new EventError("checksum_mismatch", 422, "sha256");
    throw new EventError("storage_unavailable", 503);
  }
  // Expiration or redaction could have won a race with a slow body.
  const retained = await env.DB.prepare(
    "SELECT 1 FROM event_files WHERE id=? AND state!='deleting'"
  )
    .bind(file.id)
    .first();
  if (!retained) {
    await env.R2_CUSTOMER_EMAILS_BUCKET.delete(file.storage_key);
    throw new EventError("attachment_expired", 410);
  }
  return json({ id: file.id, state: "uploaded" });
}

// Never route SVG, HTML or a misleading extension through the preview endpoint.
// The signature check is a format guard, not a malware scanner.
function matchesSignature(mime: string, header: ArrayBuffer) {
  const bytes = String.fromCharCode(...new Uint8Array(header));
  switch (mime) {
    case "application/pdf":
      return bytes.startsWith("%PDF-");
    case "image/jpeg":
      return bytes.startsWith("\xff\xd8\xff");
    case "image/png":
      return bytes.startsWith("\x89PNG\r\n\x1a\n");
    case "image/gif":
      return bytes.startsWith("GIF87a") || bytes.startsWith("GIF89a");
    case "image/webp":
      return bytes.startsWith("RIFF") && bytes.slice(8, 12) === "WEBP";
    case "image/avif":
      return bytes.slice(4, 8) === "ftyp" && (bytes.includes("avif") || bytes.includes("avis"));
    default:
      return false;
  }
}

function objectHasBody(object: R2Object): object is R2ObjectBody {
  return "body" in object;
}

async function finalize(env: Env, file: FileRow) {
  if (file.state !== "staged") return json({ id: file.id, state: file.state });
  const bucket = env.R2_CUSTOMER_EMAILS_BUCKET;
  const object = canPreviewInline(file)
    ? await bucket.get(file.storage_key, {
        range: { offset: 0, length: Math.min(file.size_bytes, 64) },
      })
    : await bucket.head(file.storage_key);
  if (!object) throw new EventError("upload_required", 409);
  if (object.size !== file.size_bytes || object.checksums.toJSON().sha256 !== file.sha256)
    throw new EventError("attachment_integrity_mismatch", 422);
  if (objectHasBody(object) && !matchesSignature(file.content_type, await object.arrayBuffer()))
    throw new EventError("attachment_type_mismatch", 422, "contentType");
  const finalized = await env.DB.prepare(
    `UPDATE event_files SET state=CASE WHEN state='staged' THEN 'ready' ELSE state END
    WHERE id=? AND state!='deleting' AND (expires_at>? OR state='attached') RETURNING id,state`
  )
    .bind(file.id, Date.now())
    .first();
  if (!finalized) throw new EventError("attachment_expired", 410);
  return json(finalized);
}

async function download(
  env: Env,
  workspaceId: string,
  id: string,
  action: string,
  owner: { integrationId: string } | { customerId: string }
) {
  if (action !== "blob" && action !== "preview") return notFound("attachment_not_found");
  const staff = "customerId" in owner;
  const file = await env.DB.prepare(
    `SELECT f.* FROM event_files f
    JOIN customer_events e ON e.id=f.event_id AND e.workspace_id=f.workspace_id AND e.integration_id=f.integration_id
    JOIN event_customers c ON c.event_id=e.id AND c.workspace_id=e.workspace_id
    JOIN customers cust ON cust.id=c.customer_id AND cust.workspace_id=c.workspace_id
    WHERE f.id=? AND f.workspace_id=? AND e.state='processed' AND f.state='attached'
      AND ${staff ? "c.customer_id" : "f.integration_id"}=? LIMIT 1`
  )
    .bind(id, workspaceId, staff ? owner.customerId : owner.integrationId)
    .first<FileRow>();
  if (!file) return notFound("attachment_not_found");
  if (action === "preview" && !canPreviewInline(file))
    return json({ error: "preview_unsupported" }, 422);
  return await streamProtectedFile(
    env.R2_CUSTOMER_EMAILS_BUCKET,
    file,
    action === "preview" ? "inline" : "attachment"
  );
}

// Called only after the staff history handler authorizes the workspace.
export async function staffAttachment(
  env: Env,
  workspaceId: string,
  customerId: string,
  id: string,
  action: string
) {
  return await download(env, workspaceId, id, action, { customerId });
}

export async function handleAttachments(
  segments: string[],
  request: Request,
  env: Env,
  p: Producer
): Promise<Response> {
  const [id, action] = segments;
  if (request.method === "GET") {
    requireScope(p, "attachment:read");
    if (segments.length !== 2) return notFound("attachment_not_found");
    return await download(env, p.workspaceId, id, action, { integrationId: p.integrationId });
  }
  requireScope(p, "attachment:upload");
  if (!segments.length && request.method === "POST") return await stage(env, request, p);
  const uploading = segments.length === 1 && request.method === "PUT";
  if (!uploading && !(segments.length === 2 && action === "finalize" && request.method === "POST"))
    return methodNotAllowed(["POST", "PUT", "GET"]);
  const file = await env.DB.prepare(
    "SELECT * FROM event_files WHERE id=? AND workspace_id=? AND integration_id=? AND state!='deleting'"
  )
    .bind(id, p.workspaceId, p.integrationId)
    .first<FileRow>();
  if (!file) throw new EventError("attachment_not_found", 404);
  if (file.state !== "attached" && file.expires_at <= Date.now())
    throw new EventError("attachment_expired", 410);
  return uploading ? await put(env, request, file) : await finalize(env, file);
}

export async function cleanupAttachments(env: Env) {
  // Claim before touching R2. A failed delete retains the tombstone and
  // cannot race event acceptance, which only claims non-expired ready rows.
  const { results } = await env.DB.prepare(
    `UPDATE event_files SET state='deleting' WHERE id IN (
      SELECT id FROM event_files WHERE state='deleting' OR (state IN ('staged','ready') AND expires_at<=?)
      ORDER BY expires_at LIMIT 50
    ) RETURNING id,storage_key`
  )
    .bind(Date.now())
    .all<{ id: string; storage_key: string }>();
  if (!results.length) return;
  await env.R2_CUSTOMER_EMAILS_BUCKET.delete(results.map((file) => file.storage_key));
  await env.DB.prepare(
    `DELETE FROM event_files WHERE state='deleting' AND id IN (SELECT value FROM json_each(?))`
  )
    .bind(JSON.stringify(results.map((file) => file.id)))
    .run();
}
