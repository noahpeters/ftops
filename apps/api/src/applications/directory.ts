import { phoneDigits, projection } from "./directoryProjection";
import { ADDRESS_TYPES, CONTACT_STATUSES, STATUSES, isValidEmail } from "../lib/customerFields";
import { json } from "../lib/http";
import type { Env } from "../lib/types";
import { fail, validString } from "./registry";
import { writeDirectory } from "./directoryWrite";

type Body = Record<string, unknown>;

// A service binding can stream a request without a Content-Length header.
// Stop reading at the same limit in both cases.
export async function directoryPayload(request: Request): Promise<Body | null> {
  const limit = 1024 * 1024;
  if (Number(request.headers.get("Content-Length")) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let raw = "",
    bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) {
        await reader.cancel();
        return null;
      }
      raw += decoder.decode(chunk.value, { stream: true });
    }
    const parsed: unknown = JSON.parse(raw + decoder.decode());
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Body) : {};
  } catch {
    return {};
  }
}
export type DirectoryScope = {
  clientId: string;
  installationId: string;
  externalWorkspaceId: string;
  authorizationId: string;
  workspaceId: string;
};

export type SharedCustomer = {
  id: string;
  version: number;
  displayName: string;
  companyName: string;
  status: string;
  primaryContactId: string | null;
  contacts: {
    id: string;
    displayName: string;
    email: string;
    phone: string;
    role: string;
    status: string;
  }[];
  addresses: {
    id: string;
    addressType: string;
    line1: string;
    line2: string;
    city: string;
    region: string;
    postalCode: string;
    country: string;
    isPrimary: boolean;
    status: string;
  }[];
};

function shape(value: unknown, keys: string[]): value is Body {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).every((key) => keys.includes(key)) &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}
function text(value: unknown, limit = 256): value is string {
  return typeof value === "string" && value.length <= limit && !value.includes("\u0000");
}
function validProfile(value: unknown, create: boolean): value is SharedCustomer {
  if (
    !shape(value, [
      "id",
      "version",
      "displayName",
      "companyName",
      "status",
      "primaryContactId",
      "contacts",
      "addresses",
    ]) ||
    !(create
      ? value.id === "" && value.version === 0
      : validString(value.id) &&
        Number.isSafeInteger(value.version) &&
        Number(value.version) > 0) ||
    !validString(value.displayName) ||
    !text(value.displayName, 160) ||
    !text(value.companyName, 160) ||
    !text(value.status) ||
    !STATUSES.includes(value.status) ||
    !Array.isArray(value.contacts) ||
    !Array.isArray(value.addresses) ||
    value.contacts.length > 100 ||
    value.addresses.length > 100
  )
    return false;
  const ids = new Set<string>();
  function child(key: unknown) {
    if (
      !validString(key) ||
      !text(key) ||
      ids.has(key) ||
      (create && !key.startsWith("new:")) ||
      key === "new:"
    )
      return false;
    ids.add(key);
    return true;
  }
  let hasPrimary = value.primaryContactId === null;
  for (const c of value.contacts) {
    if (
      !shape(c, ["id", "displayName", "email", "phone", "role", "status"]) ||
      !child(c.id) ||
      !validString(c.displayName) ||
      !text(c.displayName, 160) ||
      !text(c.email, 254) ||
      (c.email && !isValidEmail(c.email)) ||
      !text(c.phone, 80) ||
      !text(c.role, 160) ||
      !text(c.status) ||
      !CONTACT_STATUSES.includes(c.status)
    )
      return false;
    if (c.id === value.primaryContactId && c.status === "active") hasPrimary = true;
  }
  const primary = new Set<string>();
  for (const a of value.addresses) {
    if (
      !shape(a, [
        "id",
        "addressType",
        "line1",
        "line2",
        "city",
        "region",
        "postalCode",
        "country",
        "isPrimary",
        "status",
      ]) ||
      !child(a.id) ||
      !text(a.addressType) ||
      !ADDRESS_TYPES.includes(a.addressType) ||
      ![a.line1, a.line2, a.city, a.region, a.postalCode, a.country].every((field) =>
        text(field, 512)
      ) ||
      typeof a.isPrimary !== "boolean" ||
      !text(a.status) ||
      !["active", "archived"].includes(a.status)
    )
      return false;
    if (a.isPrimary && a.status === "active") {
      if (primary.has(a.addressType)) return false;
      primary.add(a.addressType);
    }
  }
  return hasPrimary;
}

async function profiles(env: Env, workspace: string, ids: string[]) {
  if (!ids.length) return [];
  const result = await env.DB.prepare(
    `SELECT ${projection} profile FROM customers c
    WHERE c.workspace_id=? AND c.id IN (SELECT value FROM json_each(?)) ORDER BY c.display_name COLLATE NOCASE,c.id`
  )
    .bind(workspace, JSON.stringify(ids))
    .all<{ profile: string }>();
  return result.results.map(({ profile }) => JSON.parse(profile) as SharedCustomer);
}

async function search(env: Env, workspace: string, q: string, offset: number) {
  const digits = /^[+\d().\s-]+$/.test(q) ? q.replace(/\D/g, "") : "";
  // A full +1 query can trigger duplicate review against a domestic number.
  // Match the exact ten digits too, without shortening other international queries.
  const domestic = /^1[0-9]{10}$/.test(digits) ? digits.slice(1) : null;
  const rows = await env.DB.prepare(
    `WITH query AS (SELECT lower(?) term,? digits,? domestic)
   SELECT c.id FROM customers c,query WHERE c.workspace_id=? AND (
   instr(lower(c.display_name),term)>0 OR instr(lower(c.company_name),term)>0
   OR EXISTS(SELECT 1 FROM contacts p WHERE p.workspace_id=c.workspace_id AND p.customer_id=c.id AND
     (instr(lower(p.display_name),term)>0 OR instr(lower(p.email),term)>0
     OR instr(lower(p.phone),term)>0 OR (digits!='' AND instr(${phoneDigits},digits)>0)
     OR (domestic IS NOT NULL AND ${phoneDigits}=domestic)))
   OR EXISTS(SELECT 1 FROM customer_addresses a WHERE a.workspace_id=c.workspace_id AND a.customer_id=c.id AND a.archived_at IS NULL
     AND instr(lower(coalesce(a.line1,'')||' '||coalesce(a.line2,'')||' '||coalesce(a.city,'')||' '||coalesce(a.region,'')||' '||coalesce(a.postal_code,'')||' '||coalesce(a.country,'')),term)>0))
   ORDER BY c.display_name COLLATE NOCASE,c.id LIMIT 16 OFFSET ?`
  )
    .bind(q, digits, domestic, workspace, offset)
    .all<{ id: string }>();
  const ids = rows.results.slice(0, 15).map((row) => row.id);
  return json({ items: await profiles(env, workspace, ids), more: rows.results.length > 15 });
}

export async function directoryOperation(env: Env, scope: DirectoryScope, body: Body) {
  const allowed = (...fields: string[]) =>
    Object.keys(body).every((k) =>
      [
        "installationId",
        "workspaceId",
        "authorizationId",
        "externalWorkspaceId",
        "action",
        "clientId",
        ...fields,
      ].includes(k)
    );
  const workspace = scope.workspaceId;
  if (body.action === "search" && allowed("q", "offset") && text(body.q)) {
    const offset = body.offset ?? 0;
    if (!Number.isSafeInteger(offset) || Number(offset) < 0) return fail();
    return await search(env, workspace, body.q.trim(), Number(offset));
  }
  if (body.action === "get" && allowed("id") && validString(body.id)) {
    // A create may commit before its caller receives the assigned IDs. Only
    // that installation may recognize the pending local record during import.
    const row = await env.DB.prepare(
      `SELECT ${projection} profile, w.local_id FROM customers c
       LEFT JOIN application_directory_writes w ON w.workspace_id=c.workspace_id AND w.customer_id=c.id
       AND w.client_id=? AND w.installation_id=? AND w.external_workspace_id=? AND w.kind='create'
       WHERE c.workspace_id=? AND c.id=?`
    )
      .bind(scope.clientId, scope.installationId, scope.externalWorkspaceId, workspace, body.id)
      .first<{ profile: string; local_id: string | null }>();
    return row
      ? json({ customer: JSON.parse(row.profile), localId: row.local_id ?? undefined })
      : fail("not_found", 404);
  }
  if (
    body.action === "batch" &&
    allowed("ids") &&
    Array.isArray(body.ids) &&
    body.ids.length <= 15 &&
    body.ids.every(validString)
  ) {
    return json({ items: await profiles(env, workspace, body.ids) });
  }
  if (
    body.action === "changes" &&
    allowed("cursor") &&
    Number.isSafeInteger(body.cursor) &&
    Number(body.cursor) >= 0
  ) {
    const rows = await env.DB.prepare(
      "SELECT sequence,customer_id FROM directory_revisions WHERE workspace_id=? AND sequence>? ORDER BY sequence LIMIT 101"
    )
      .bind(workspace, body.cursor)
      .all<{ sequence: number; customer_id: string }>();
    const page = rows.results.slice(0, 100);
    return json({
      ids: page.map((row) => row.customer_id),
      cursor: page.at(-1)?.sequence ?? body.cursor,
      more: rows.results.length > 100,
    });
  }
  const create = body.action === "create";
  if (
    (create || body.action === "update") &&
    allowed("localId", "operationId", "customer", ...(create ? ["confirmed"] : [])) &&
    (!create || typeof body.confirmed === "boolean") &&
    validString(body.localId) &&
    text(body.localId) &&
    validString(body.operationId) &&
    text(body.operationId) &&
    validProfile(body.customer, create)
  ) {
    return await writeDirectory(
      env,
      scope,
      body.customer,
      body.localId,
      body.operationId,
      create,
      body.confirmed === true
    );
  }
  return fail();
}
