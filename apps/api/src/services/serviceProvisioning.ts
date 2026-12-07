import { badRequest, json, methodNotAllowed, notFound } from "../lib/http";
import type { Env } from "../lib/types";

type Service = "mail" | "cabinitron";
type Connection = { scope_id: string; label: string };

const noStore = { "Cache-Control": "no-store" };

function provider(env: Env, service: Service) {
  return service === "mail" ? env.MAIL_PROVISIONING : env.CABINITRON_PROVISIONING;
}

function internalUrl(service: Service, path: string, workspaceId: string) {
  const url = new URL(path, `https://${service}.internal`);
  url.searchParams.set("workspace", workspaceId);
  return url;
}

async function approvedScope(env: Env, service: Service, workspaceId: string) {
  const binding = provider(env, service);
  if (!binding) return null;
  const response = await binding.fetch(internalUrl(service, "/connection", workspaceId));
  if (!response.ok) return null;
  const { scopeId, label } = (await response.json()) as { scopeId?: unknown; label?: unknown };
  if (
    typeof scopeId !== "string" ||
    !/^[-_A-Za-z0-9]{1,128}$/.test(scopeId) ||
    typeof label !== "string" ||
    !label.trim() ||
    label.length > 200
  )
    return null;
  return { scope_id: scopeId, label };
}

export async function provisioningConnection(
  request: Request,
  env: Env,
  workspaceId: string,
  service: Service
) {
  const stored = await env.DB.prepare(
    "SELECT scope_id,label FROM workspace_provisioning_integrations WHERE workspace_id=? AND service=?"
  )
    .bind(workspaceId, service)
    .first<Connection>();

  if (request.method === "GET") {
    const approved = await approvedScope(env, service, workspaceId).catch(() => null);
    return json({ connection: stored, approved }, 200, noStore);
  }
  if (request.method === "DELETE") {
    await env.DB.prepare(
      "DELETE FROM workspace_provisioning_integrations WHERE workspace_id=? AND service=?"
    )
      .bind(workspaceId, service)
      .run();
    return json({ connection: null }, 200, noStore);
  }
  if (request.method !== "PUT") return methodNotAllowed(["GET", "PUT", "DELETE"]);
  const approved = await approvedScope(env, service, workspaceId).catch(() => null);
  if (!approved)
    return json({ error: "No scope has been approved by the connected service." }, 409);
  const saved = await env.DB.prepare(
    `INSERT INTO workspace_provisioning_integrations(workspace_id,service,scope_id,label)
    VALUES (?,?,?,?) ON CONFLICT(workspace_id,service) DO UPDATE SET label=excluded.label
    WHERE workspace_provisioning_integrations.scope_id=excluded.scope_id RETURNING scope_id,label`
  )
    .bind(workspaceId, service, approved.scope_id, approved.label)
    .first<Connection>();
  return saved
    ? json({ connection: saved }, 200, noStore)
    : json(
        { error: "Disconnect the current integration before connecting a different scope." },
        409
      );
}

export async function provisionUser(
  request: Request,
  env: Env,
  workspaceId: string,
  userId: string,
  service: Service
) {
  if (!["GET", "PUT", "DELETE"].includes(request.method))
    return methodNotAllowed(["GET", "PUT", "DELETE"]);
  const target = await env.DB.prepare("SELECT email FROM users WHERE workspace_id=? AND user_id=?")
    .bind(workspaceId, userId)
    .first<{ email: string }>();
  if (!target) return notFound("User not found");
  const connection = await env.DB.prepare(
    "SELECT scope_id FROM workspace_provisioning_integrations WHERE workspace_id=? AND service=?"
  )
    .bind(workspaceId, service)
    .first<Connection>();
  const binding = provider(env, service);
  if (!connection || !binding)
    return json({ error: "Connect this service in Integrations first." }, 409);
  const approved = await approvedScope(env, service, workspaceId).catch(() => null);
  if (approved?.scope_id !== connection.scope_id)
    return json({ error: "The service no longer approves this workspace connection." }, 409);

  const url = internalUrl(
    service,
    service === "mail" ? "/assignments" : "/membership",
    workspaceId
  );
  url.searchParams.set("scope", connection.scope_id);
  url.searchParams.set("email", target.email);
  if (request.method !== "GET") {
    const body = (await request.json().catch(() => null)) as {
      mailbox?: unknown;
      role?: unknown;
    } | null;
    if (service === "mail") {
      if (typeof body?.mailbox !== "string") return badRequest("missing_mailbox");
      url.searchParams.set("mailbox", body.mailbox);
    } else if (request.method === "PUT") {
      if (body?.role !== "admin" && body?.role !== "designer") return badRequest("invalid_role");
      url.searchParams.set("role", body.role);
    }
  }
  try {
    const response = await binding.fetch(url, { method: request.method });
    return new Response(response.body, {
      status: response.status,
      headers: { "Content-Type": "application/json", ...noStore },
    });
  } catch {
    return json({ error: "The service could not confirm the request." }, 503);
  }
}
