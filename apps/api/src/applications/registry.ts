import { json } from "../lib/http";
import type { Env } from "../lib/types";

export type Client = {
  id: string;
  name: string;
  redirectUri: string;
  scopes: string[];
};

// Keep consent explicit. New event API permissions require a deliberate change
// here and a new grant before the binding can exercise them.
export const applicationScopes = [
  "connection:verify",
  "customers:sync",
  "event:create",
  "event:read",
  "customer:lookup",
  "customer:associate",
  "attachment:upload",
  "attachment:read",
  "event:correct",
];
// Each client presents one exact permission set at consent. Partial grants
// cannot be requested or redeemed, including requests pending during rollout.
export function allowedScopes(client: Client, scopes: unknown): scopes is string[] {
  return (
    Array.isArray(scopes) &&
    scopes.length === client.scopes.length &&
    scopes.every((scope, i) => scope === client.scopes[i])
  );
}

// Each client has a dedicated authenticated channel. Never dispatch by a submitted clientId.
export const applicationClients: Record<string, Client> = {
  cabinitron: {
    id: "cabinitron",
    name: "Cabinitron",
    redirectUri: "https://cabinitron.com/api/applications/callback",
    scopes: applicationScopes,
  },
};

export const fail = (error = "invalid_request", status = 400) => json({ error }, status);
export const invalidGrant = () => fail("invalid_grant", 401);
export const validString = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 256;

export async function payload(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return {};
  return body as Record<string, unknown>;
}

export function randomSecret() {
  return encode(crypto.getRandomValues(new Uint8Array(32)));
}

function encode(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export async function challenge(secret: string) {
  return encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret)))
  );
}

// Cancel unexchanged codes as well, so a stale callback cannot undo a revocation.
export async function revoke(env: Env, id: string, workspaceId: string, principal: string) {
  const [, update] = await env.DB.batch([
    env.DB.prepare(
      `DELETE FROM application_requests AS r WHERE EXISTS (
      SELECT 1 FROM application_authorizations AS a
      WHERE a.id=? AND a.workspace_id=? AND a.status='connected'
      AND a.client_id=r.client_id AND a.installation_id=r.installation_id)`
    ).bind(id, workspaceId),
    env.DB.prepare(
      `UPDATE application_authorizations SET status='revoked', refresh_challenge=NULL,
      revoked_at=?, revoked_by=? WHERE id=? AND workspace_id=? AND status='connected'`
    ).bind(new Date().toISOString(), principal, id, workspaceId),
  ]);
  return update.meta.changes ? json({ ok: true }) : fail("revoked", 401);
}
