import { sha256Hex } from "../lib/hash";
import { json } from "../lib/http";
import { stableStringify } from "../lib/jsonStable";
import type { Env } from "../lib/types";
import { nowISO } from "../lib/utils";
import type { DirectoryScope, SharedCustomer } from "./directory";
import { accessSql, phoneDigits, projection, versionSql } from "./directoryProjection";
import { fail } from "./registry";

// The duplicate check belongs in the same D1 transaction as the creation.
// A candidate only triggers staff review. Nothing here picks a matching ID.
const candidates = `EXISTS (
  SELECT 1 FROM customers c WHERE c.workspace_id=? AND (
    lower(trim(c.display_name))=lower(trim(?)) OR
    (nullif(trim(c.company_name),'') IS NOT NULL AND lower(trim(c.company_name))=lower(trim(?))) OR
    EXISTS (SELECT 1 FROM contacts p,json_each(?) n
      WHERE p.customer_id=c.id AND p.workspace_id=c.workspace_id AND (
        lower(trim(p.display_name))=lower(trim(n.value->>'$.displayName')) OR
        (nullif(trim(p.email),'') IS NOT NULL AND lower(trim(p.email))=lower(trim(n.value->>'$.email'))) OR
        (length(n.value->>'$.digits')>=7 AND substr(${phoneDigits},-10)=substr(n.value->>'$.digits',-10))
      ))
  )
)`;

const contextSql =
  "workspace_id=? AND client_id=? AND installation_id=? AND external_workspace_id=?";
const childMembership = (table: "contacts" | "customer_addresses") => `
  NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS
   (SELECT 1 FROM ${table} t WHERE t.workspace_id=c.workspace_id AND t.customer_id=c.id AND t.id=j.value))`;

const guard = "EXISTS(SELECT 1 FROM application_directory_writes WHERE id=?)";

export async function writeDirectory(
  env: Env,
  scope: DirectoryScope,
  profile: SharedCustomer,
  localId: string,
  operationId: string,
  create: boolean,
  confirmed: boolean
) {
  const { workspaceId, authorizationId, clientId, installationId, externalWorkspaceId } = scope;
  const context = [workspaceId, clientId, installationId, externalWorkspaceId];
  const kind = create ? "create" : "update";
  const fingerprint = await sha256Hex(stableStringify({ kind, localId, profile }));
  const now = nowISO(),
    claimId = crypto.randomUUID(),
    id = create ? crypto.randomUUID() : profile.id;
  const assigned: Record<string, string> = {};
  const assign = (key: string) =>
    key.startsWith("new:") ? (assigned[key] = crypto.randomUUID()) : key;
  const contacts = profile.contacts.map((row) => ({ ...row, id: assign(row.id) }));
  const addresses = profile.addresses.map((row) => ({ ...row, id: assign(row.id) }));
  const primary =
    profile.primaryContactId === null
      ? null
      : profile.primaryContactId.startsWith("new:")
        ? assigned[profile.primaryContactId]
        : profile.primaryContactId;
  const childIds = (rows: { id: string }[]) =>
    JSON.stringify(rows.map((r) => r.id).filter((k) => !k.startsWith("new:")));
  const candidateInputs = [
    workspaceId,
    profile.displayName,
    profile.companyName,
    JSON.stringify(profile.contacts.map((c) => ({ ...c, digits: c.phone.replace(/\D/g, "") }))),
  ];
  const condition = create
    ? confirmed
      ? "1"
      : "NOT " + candidates
    : `EXISTS (SELECT 1 FROM customers c WHERE c.workspace_id=? AND c.id=? AND ${versionSql}=?
      AND ${childMembership("contacts")} AND ${childMembership("customer_addresses")})`;
  const inputs = create
    ? confirmed
      ? []
      : candidateInputs
    : [workspaceId, id, profile.version, childIds(profile.contacts), childIds(profile.addresses)];
  const statements = [
    // Claim the operation just once. A concurrent writer can neither reuse the
    // random claim ID nor change this version between the guard and child writes.
    env.DB.prepare(
      `INSERT INTO application_directory_writes
     (id,workspace_id,client_id,installation_id,external_workspace_id,authorization_id,operation_id,
       local_id,customer_id,kind,fingerprint,written_at)
     SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE
      EXISTS (SELECT 1 FROM application_authorizations WHERE id=? AND ${contextSql} AND status='connected')
      AND (${accessSql})=1
      AND NOT EXISTS(SELECT 1 FROM application_directory_writes WHERE ${contextSql} AND local_id=? AND customer_id<>?)
      AND ${condition}
     ON CONFLICT DO NOTHING`
    ).bind(
      claimId,
      ...context,
      authorizationId,
      operationId,
      localId,
      id,
      kind,
      fingerprint,
      now,
      authorizationId,
      ...context,
      workspaceId,
      authorizationId,
      ...context,
      localId,
      id,
      ...inputs
    ),
    create
      ? env.DB.prepare(
          `INSERT INTO customers
     (workspace_id,id,display_name,company_name,status,primary_contact_id,archived_at,created_at,updated_at)
     SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard}`
        ).bind(
          workspaceId,
          id,
          profile.displayName,
          profile.companyName || null,
          profile.status,
          primary,
          profile.status === "archived" ? now : null,
          now,
          now,
          claimId
        )
      : env.DB.prepare(
          `UPDATE customers SET display_name=?,company_name=?,status=?,primary_contact_id=?,
     archived_at=CASE WHEN ?='archived' THEN coalesce(archived_at,?) ELSE NULL END,updated_at=?
     WHERE workspace_id=? AND id=? AND ${guard}`
        ).bind(
          profile.displayName,
          profile.companyName || null,
          profile.status,
          primary,
          profile.status,
          now,
          now,
          workspaceId,
          id,
          claimId
        ),
    env.DB.prepare(
      `UPDATE contacts SET is_primary=0 WHERE workspace_id=? AND customer_id=? AND is_primary=1 AND id IS NOT ? AND ${guard}`
    ).bind(workspaceId, id, primary, claimId),
    env.DB.prepare(
      `INSERT INTO contacts
      (id,workspace_id,customer_id,display_name,email,phone,role,status,is_primary,created_at,updated_at,archived_at)
      SELECT value->>'$.id',?,?,value->>'$.displayName',nullif(value->>'$.email',''),nullif(value->>'$.phone',''),
        nullif(value->>'$.role',''),value->>'$.status',(value->>'$.id') IS ?,?,?,iif(value->>'$.status'='archived',?,NULL)
      FROM json_each(?) WHERE ${guard}
      ON CONFLICT(id) DO UPDATE SET display_name=excluded.display_name,email=excluded.email,phone=excluded.phone,
        role=excluded.role,status=excluded.status,is_primary=excluded.is_primary,
        updated_at=excluded.updated_at,archived_at=iif(excluded.status='archived',coalesce(contacts.archived_at,excluded.archived_at),NULL)
      WHERE contacts.workspace_id=excluded.workspace_id AND contacts.customer_id=excluded.customer_id`
    ).bind(workspaceId, id, primary, now, now, now, JSON.stringify(contacts), claimId),
    env.DB.prepare(
      `UPDATE customer_addresses SET is_primary=0 WHERE workspace_id=? AND customer_id=? AND is_primary=1
      AND EXISTS(SELECT 1 FROM json_each(?) WHERE value->>'$.addressType'=address_type AND value->>'$.id'<>customer_addresses.id)
      AND ${guard}`
    ).bind(
      workspaceId,
      id,
      JSON.stringify(addresses.filter((a) => a.isPrimary && a.status === "active")),
      claimId
    ),
    env.DB.prepare(
      `INSERT INTO customer_addresses
     (id,workspace_id,customer_id,address_type,line1,line2,city,region,postal_code,country,is_primary,created_at,updated_at,archived_at)
     SELECT value->>'$.id',?,?,value->>'$.addressType',nullif(value->>'$.line1',''),nullif(value->>'$.line2',''),
       nullif(value->>'$.city',''),nullif(value->>'$.region',''),nullif(value->>'$.postalCode',''),nullif(value->>'$.country',''),
       iif(value->>'$.status'='archived',0,value->>'$.isPrimary'),?,?,iif(value->>'$.status'='archived',?,NULL)
     FROM json_each(?) WHERE ${guard}
     ON CONFLICT(id) DO UPDATE SET address_type=excluded.address_type,line1=excluded.line1,line2=excluded.line2,
       city=excluded.city,region=excluded.region,postal_code=excluded.postal_code,country=excluded.country,
       is_primary=excluded.is_primary,updated_at=excluded.updated_at,
       archived_at=iif(excluded.archived_at IS NULL,NULL,coalesce(customer_addresses.archived_at,excluded.archived_at))
     WHERE customer_addresses.workspace_id=excluded.workspace_id AND customer_addresses.customer_id=excluded.customer_id`
    ).bind(workspaceId, id, now, now, now, JSON.stringify(addresses), claimId),
    env.DB.prepare(
      `UPDATE application_directory_writes SET result=(
     SELECT json_object('customer',${projection},'assigned',json(?)) FROM customers c WHERE c.workspace_id=? AND c.id=?)
     WHERE id=?`
    ).bind(JSON.stringify(assigned), workspaceId, id, claimId),
    env.DB.prepare(
      `SELECT fingerprint,result FROM application_directory_writes WHERE ${contextSql}
     AND EXISTS (SELECT 1 FROM application_authorizations WHERE id=? AND ${contextSql} AND status='connected')
     AND (${accessSql})=1
     AND (operation_id=? OR (?='create' AND kind='create' AND local_id=?))
     ORDER BY operation_id=? DESC LIMIT 1`
    ).bind(
      ...context,
      authorizationId,
      ...context,
      workspaceId,
      authorizationId,
      operationId,
      kind,
      localId,
      operationId
    ),
  ];
  const batch = await env.DB.batch(statements);
  const prior = batch.at(-1)?.results[0] as { fingerprint: string; result: string } | undefined;
  if (prior?.fingerprint === fingerprint && prior.result) return json(JSON.parse(prior.result));
  if (!prior && create && !confirmed) return fail("possible_match", 409);
  return fail("conflict", 409);
}
