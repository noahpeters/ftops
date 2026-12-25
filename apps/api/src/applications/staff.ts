import { nowISO } from "../lib/utils";
import { canAdminWorkspace, type Actor } from "../lib/access";
import { sha256Hex } from "../lib/hash";
import { json } from "../lib/http";
import { staffIdentity } from "../lib/staffIdentity";
import type { Env } from "../lib/types";
import { applicationClients, fail, payload, randomSecret, revoke, validString } from "./registry";

type Pending = {
  client_id: string;
  external_workspace_id: string;
  external_workspace_name: string;
  expected_workspace_id: string | null;
  state: string;
  scopes: string;
  expires_at: number;
};

const forbidden = () => fail("forbidden", 403);
const expired = () => fail("expired", 410);
const pending = "id=? AND code_hash IS NULL AND expires_at>unixepoch()";

async function consent(request: Request, env: Env, actor: Actor, body: Record<string, unknown>) {
  const id =
    request.method === "GET" ? new URL(request.url).searchParams.get("requestId") : body.requestId;
  if (!validString(id)) return fail();
  const row = await env.DB.prepare(
    `SELECT client_id,external_workspace_id,external_workspace_name,expected_workspace_id,
    state,scopes,expires_at FROM application_requests WHERE ${pending}`
  )
    .bind(id)
    .first<Pending>();
  if (!row) return expired();
  const client = applicationClients[row.client_id];
  if (!client) return forbidden();

  // A workspace-scoped staff session may never use a global administrator flag to
  // escape its sign-in boundary. Other workspaces require their own sign-in.
  const workspaces = (
    await env.DB.prepare(
      `SELECT w.id,w.name FROM workspaces w
    JOIN users u ON w.id=u.workspace_id
    WHERE u.email=? AND u.ops_enabled=1 AND (? IS NULL OR w.id=?) ORDER BY w.name,w.id`
    )
      .bind(actor.email, row.expected_workspace_id, row.expected_workspace_id)
      .all<{ id: string; name: string }>()
  ).results.filter((w) => actor.workspaceAdminIds.includes(w.id));
  if (!workspaces.length) return forbidden();

  if (request.method === "GET")
    return json({
      applicationName: client.name,
      externalWorkspaceName: row.external_workspace_name,
      externalWorkspaceId: row.external_workspace_id,
      scopes: JSON.parse(row.scopes),
      workspaces,
      expiresAt: new Date(row.expires_at * 1000).toISOString(),
    });
  const redirect = new URL(client.redirectUri);
  redirect.searchParams.set("state", row.state);
  if (body.decision === "cancel") {
    const result = await env.DB.prepare(`DELETE FROM application_requests WHERE ${pending}`)
      .bind(id)
      .run();
    if (!result.meta.changes) return expired();
    redirect.searchParams.set("error", "access_denied");
  } else if (body.decision === "approve") {
    if (!workspaces.some((w) => w.id === body.workspaceId)) return forbidden();
    const code = randomSecret();
    const result = await env.DB.prepare(
      `UPDATE application_requests SET workspace_id=?, authorized_by=?,authorized_at=?,
      code_hash=?,expires_at=min(expires_at,unixepoch()+90) WHERE ${pending}`
    )
      .bind(body.workspaceId, actor.email, new Date().toISOString(), await sha256Hex(code), id)
      .run();
    if (!result.meta.changes) return expired();
    redirect.searchParams.set("code", code);
  } else return fail();
  return json({ redirectUrl: redirect.href });
}

type History = { client_id: string; scopes: string };

export async function handleApplications(
  segments: string[],
  request: Request,
  env: Env,
  actor: Actor
) {
  if (!staffIdentity.has(request) || !actor.workspaceAdminIds.length) return forbidden();
  if (!["GET", "POST"].includes(request.method)) return fail();
  const body = request.method === "POST" ? await payload(request) : {};
  if (segments.length === 1 && segments[0] === "consent")
    return await consent(request, env, actor, body);
  const workspaceId =
    request.method === "GET"
      ? new URL(request.url).searchParams.get("workspaceId")
      : body.workspaceId;
  if (
    !validString(workspaceId) ||
    !actor.workspaceAdminIds.includes(workspaceId) ||
    !canAdminWorkspace(actor, workspaceId)
  )
    return forbidden();

  // This approval cannot be inferred from verification-only consent.
  if (request.method === "POST" && segments.length === 1 && segments[0] === "customer-access") {
    const { authorizationId, enabled } = body;
    if (!validString(authorizationId) || typeof enabled !== "boolean") return fail();
    const clientId = await env.DB.prepare(
      "SELECT client_id FROM application_authorizations WHERE id=? AND workspace_id=? AND status='connected'"
    )
      .bind(authorizationId, workspaceId)
      .first<string>("client_id");
    if (!clientId || !applicationClients[clientId]?.supplemental?.includes("customers:sync"))
      return forbidden();
    const result = await env.DB.prepare(
      "INSERT INTO application_directory_access (workspace_id,authorization_id,enabled,changed_at,changed_by) SELECT workspace_id,id,?,?,? FROM application_authorizations WHERE id=? AND workspace_id=? AND client_id=? AND status='connected'"
    )
      .bind(Number(enabled), nowISO(), actor.email, authorizationId, workspaceId, clientId)
      .run();
    return result.meta.changes ? json({ ok: true, customerSync: enabled }) : forbidden();
  }
  if (request.method === "GET" && !segments.length) {
    const result = await env.DB.prepare(
      `SELECT id AS authorizationId,client_id,installation_id AS installationId,
      external_workspace_id AS externalWorkspaceId,external_workspace_name AS externalWorkspaceName,scopes,status,
      authorized_at AS authorizedAt,authorized_by AS authorizedBy,last_verified_at AS lastVerifiedAt,
      last_error AS lastError,revoked_at AS revokedAt,revoked_by AS revokedBy
      FROM application_authorizations WHERE workspace_id=? ORDER BY status='connected' DESC,authorized_at DESC,id DESC`
    )
      .bind(workspaceId)
      .all<History>();
    return json({
      applications: result.results.map(({ client_id, scopes, ...row }) => ({
        ...row,
        applicationName: applicationClients[client_id]?.name ?? client_id,
        scopes: JSON.parse(scopes),
      })),
    });
  }
  if (
    request.method === "POST" &&
    segments.length === 1 &&
    segments[0] === "revoke" &&
    validString(body.authorizationId)
  ) {
    return await revoke(env, body.authorizationId, workspaceId, actor.email);
  }
  return fail();
}
