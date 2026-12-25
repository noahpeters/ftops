import { directoryOperation, directoryPayload } from "./directory";
import { accessSql } from "./directoryProjection";
import { sha256Hex } from "../lib/hash";
import { json } from "../lib/http";
import { noStore } from "../lib/security";
import type { Env } from "../lib/types";
import {
  challenge,
  type Client,
  fail,
  invalidGrant,
  payload,
  randomSecret,
  revoke,
  validString,
} from "./registry";

type Body = Record<string, unknown>;
const secret = (s: unknown): s is string => typeof s === "string" && /^[a-zA-Z0-9_-]{43}$/.test(s);
const accessSeconds = 300;

async function push(env: Env, client: Client, body: Body) {
  const {
    clientId,
    externalWorkspaceName,
    redirectUri,
    scopes,
    state,
    codeChallenge,
    refreshChallenge,
    expectedWorkspaceId,
  } = body;
  if (
    clientId !== client.id ||
    redirectUri !== client.redirectUri ||
    !validString(externalWorkspaceName) ||
    !secret(state) ||
    !secret(codeChallenge) ||
    !secret(refreshChallenge) ||
    codeChallenge === refreshChallenge ||
    !Array.isArray(scopes) ||
    scopes.length !== 1 ||
    scopes[0] !== "connection:verify" ||
    !client.scopes.includes(scopes[0]) ||
    (expectedWorkspaceId != null && !validString(expectedWorkspaceId))
  )
    return fail();

  // The first successful grant pins the installation even after revocation or a lost response.
  // Compute that pin within the insert so a racing exchange cannot change the selected tenant.
  const requestId = randomSecret();
  const [, result] = await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM application_requests WHERE id IN (SELECT id FROM application_requests WHERE expires_at <= unixepoch() LIMIT 100)"
    ),
    env.DB.prepare(
      `INSERT INTO application_requests
      (id,client_id,installation_id,external_workspace_id,external_workspace_name,expected_workspace_id,scopes,state,code_challenge,refresh_challenge,expires_at)
      SELECT ?,?,?,?, ?,coalesce((SELECT workspace_id FROM application_authorizations
        WHERE client_id=? AND installation_id=? LIMIT 1),?),?,?,?,?,unixepoch()+600
      WHERE NOT EXISTS (SELECT 1 FROM application_authorizations WHERE client_id=? AND installation_id=?
        AND (external_workspace_id<>? OR (? IS NOT NULL AND workspace_id<>?)))
      ON CONFLICT(client_id,installation_id) DO UPDATE SET
        id=excluded.id,external_workspace_name=excluded.external_workspace_name,expected_workspace_id=excluded.expected_workspace_id,
        state=excluded.state,code_challenge=excluded.code_challenge,refresh_challenge=excluded.refresh_challenge,
        scopes=excluded.scopes,expires_at=excluded.expires_at,code_hash=NULL,workspace_id=NULL,authorized_by=NULL,authorized_at=NULL
        WHERE application_requests.external_workspace_id=excluded.external_workspace_id`
    ).bind(
      requestId,
      client.id,
      body.installationId,
      body.externalWorkspaceId,
      externalWorkspaceName,
      client.id,
      body.installationId,
      expectedWorkspaceId ?? null,
      JSON.stringify(scopes),
      state,
      codeChallenge,
      refreshChallenge,
      client.id,
      body.installationId,
      body.externalWorkspaceId,
      expectedWorkspaceId ?? null,
      expectedWorkspaceId ?? null
    ),
  ]);
  return result.meta.changes ? json({ requestId }) : fail("conflict", 409);
}

async function exchange(env: Env, client: Client, body: Body) {
  if (!secret(body.code) || !secret(body.codeVerifier) || body.redirectUri !== client.redirectUri)
    return invalidGrant();
  const proof = [
    client.id,
    body.installationId,
    body.externalWorkspaceId,
    await sha256Hex(body.code),
    await challenge(body.codeVerifier),
  ];
  const valid = `client_id=? AND installation_id=? AND external_workspace_id=? AND code_hash=? AND code_challenge=? AND expires_at>?`;
  proof.push(Math.floor(Date.now() / 1000));
  const id = crypto.randomUUID();

  // D1 batches are atomic. Only one exchange can consume the code. The same predicate
  // on every statement also preserves the prior grant on invalid/replayed callbacks.
  const [, insert] = await env.DB.batch([
    env.DB.prepare(
      `UPDATE application_authorizations SET status='superseded',refresh_challenge=NULL
      WHERE client_id=? AND installation_id=? AND status='connected' AND EXISTS
      (SELECT 1 FROM application_requests WHERE ${valid})`
    ).bind(client.id, body.installationId, ...proof),
    env.DB.prepare(
      `INSERT INTO application_authorizations(id,client_id,installation_id,external_workspace_id,
      external_workspace_name,workspace_id,scopes,status,authorized_by,authorized_at,refresh_challenge)
      SELECT ?,client_id,installation_id,external_workspace_id,external_workspace_name,workspace_id,
        scopes,'connected',authorized_by,authorized_at,refresh_challenge FROM application_requests WHERE ${valid}`
    ).bind(id, ...proof),
    env.DB.prepare(`DELETE FROM application_requests WHERE ${valid}`).bind(...proof),
  ]);
  if (!insert.meta.changes) return invalidGrant();
  return await issue(env, client, id);
}

type Grant = { id: string; workspace_id: string; name: string; scopes: string; status: string };
const fields = `SELECT a.id,a.workspace_id,w.name,a.scopes,a.status FROM application_authorizations a JOIN workspaces w ON w.id=a.workspace_id`;

function identity(grant: Grant) {
  return {
    authorizationId: grant.id,
    workspaceId: grant.workspace_id,
    workspaceName: grant.name,
    scopes: JSON.parse(grant.scopes),
  };
}

async function issue(env: Env, client: Client, id: string) {
  const accessToken = randomSecret();
  const [, insert, , result] = await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM application_access WHERE token_hash IN (SELECT token_hash FROM application_access WHERE expires_at<=unixepoch() LIMIT 100)"
    ),
    env.DB.prepare(
      `INSERT INTO application_access(token_hash,authorization_id,expires_at)
      SELECT ?,id,unixepoch()+? FROM application_authorizations WHERE id=? AND client_id=? AND status='connected'`
    ).bind(await sha256Hex(accessToken), accessSeconds, id, client.id),
    verified(env, id),
    env.DB.prepare(`${fields} WHERE a.id=? AND a.client_id=?`).bind(id, client.id),
  ]);
  if (!insert.meta.changes) return fail("revoked", 401);
  return json({ ...identity(result.results[0] as Grant), accessToken, expiresIn: accessSeconds });
}

function verified(env: Env, id: string) {
  return env.DB.prepare(
    `UPDATE application_authorizations SET last_verified_at=?,last_error=NULL
    WHERE id=? AND status='connected'`
  ).bind(new Date().toISOString(), id);
}

async function authenticated(
  env: Env,
  client: Client,
  operation: string,
  body: Body,
  request: Request
) {
  if (!validString(body.authorizationId) || !validString(body.workspaceId)) return invalidGrant();
  const context = [
    body.authorizationId,
    client.id,
    body.installationId,
    body.externalWorkspaceId,
    body.workspaceId,
  ];
  const where =
    "a.id=? AND a.client_id=? AND a.installation_id=? AND a.external_workspace_id=? AND a.workspace_id=?";
  const grant = await env.DB.prepare(`${fields} WHERE ${where}`)
    .bind(...context)
    .first<Grant>();
  if (!grant) return invalidGrant();
  if (grant.status !== "connected") return fail("revoked", 401);
  if (
    !client.scopes.includes("connection:verify") ||
    !identity(grant).scopes.includes("connection:verify")
  )
    return fail("forbidden", 403);

  if (operation === "token") {
    if (body.grantType !== "refresh_token" || !secret(body.refreshToken)) return invalidGrant();
    const valid = await env.DB.prepare(
      `SELECT 1 FROM application_authorizations a WHERE ${where}
      AND a.status='connected' AND a.refresh_challenge=?`
    )
      .bind(...context, await challenge(body.refreshToken))
      .first();
    if (!valid) return invalidGrant();
    return await issue(env, client, grant.id);
  }
  const token = request.headers.get("authorization")?.match(/^Bearer ([\w-]{43})$/i)?.[1];
  if (!token) return invalidGrant();
  const match = await env.DB.prepare(
    `SELECT expires_at>unixepoch() AS valid FROM application_access
    WHERE authorization_id=? AND token_hash=?`
  )
    .bind(grant.id, await sha256Hex(token))
    .first<{ valid: number }>();
  if (!match) return invalidGrant();
  if (!match.valid) {
    await env.DB.prepare(
      "UPDATE application_authorizations SET last_error='expired' WHERE id=? AND status='connected'"
    )
      .bind(grant.id)
      .run();
    return fail("expired", 401);
  }
  if (operation === "revoke") return await revoke(env, grant.id, grant.workspace_id, client.id);
  const customerSync = Boolean(
    client.supplemental?.includes("customers:sync") &&
    (await env.DB.prepare(accessSql).bind(grant.workspace_id, grant.id).first<number>("enabled"))
  );
  if (operation === "customers") {
    if (!customerSync) return fail("forbidden", 403);
    if (!validString(body.installationId) || !validString(body.externalWorkspaceId))
      return invalidGrant();
    return await directoryOperation(
      env,
      {
        authorizationId: grant.id,
        workspaceId: grant.workspace_id,
        clientId: client.id,
        externalWorkspaceId: body.externalWorkspaceId,
        installationId: body.installationId,
      },
      body
    );
  }
  const result = await verified(env, grant.id).run();
  return result.meta.changes ? json({ ...identity(grant), customerSync }) : fail("revoked", 401);
}

async function dispatch(request: Request, env: Env, client: Client) {
  const url = new URL(request.url);
  const operation = url.pathname.match(/^\/v1\/(requests|token|verify|revoke|customers)$/)?.[1];
  if (request.method !== "POST" || !operation || url.search) return fail();
  const body = operation === "customers" ? await directoryPayload(request) : await payload(request);
  if (!body) return fail("too_large", 413);
  if (
    !validString(body.installationId) ||
    !validString(body.externalWorkspaceId) ||
    (body.clientId !== undefined && body.clientId !== client.id)
  )
    return fail();
  // The client cannot attach an extra workspace or permissions to the code exchange.
  const only = (...fields: string[]) =>
    Object.keys(body).every((key) =>
      ["clientId", "installationId", "externalWorkspaceId", ...fields].includes(key)
    );
  if (operation === "requests") {
    if (
      !only(
        "externalWorkspaceName",
        "redirectUri",
        "scopes",
        "state",
        "codeChallenge",
        "refreshChallenge",
        "expectedWorkspaceId"
      )
    )
      return fail();
    return await push(env, client, body);
  }
  if (operation === "token" && body.grantType === "authorization_code") {
    if (!only("grantType", "code", "redirectUri", "codeVerifier")) return fail();
    return await exchange(env, client, body);
  }
  if (
    operation !== "customers" &&
    !only(
      "workspaceId",
      "authorizationId",
      ...(operation === "token" ? ["grantType", "refreshToken"] : [])
    )
  )
    return fail();

  return await authenticated(env, client, operation, body, request);
}

export async function applicationApi(request: Request, env: Env, client: Client) {
  try {
    return noStore(await dispatch(request, env, client));
  } catch {
    console.error(
      JSON.stringify({
        event: "application_request_failed",
        client: client.id,
        error: "unavailable",
      })
    );
    return noStore(fail("unavailable", 503));
  }
}
