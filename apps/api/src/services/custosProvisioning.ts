import { provisionUser } from "./serviceProvisioning";
import { forbidden, json, methodNotAllowed, notFound } from "../lib/http";
import type { Env } from "../lib/types";

export async function manageCustosAccess(
  request: Request,
  env: Env,
  workspaceId: string,
  userId: string,
  actorEmail: string
) {
  if (workspaceId !== env.STAFF_PROVISIONING_WORKSPACE_ID || !env.CUSTOS_PROVISIONING)
    return json({ error: "custos_provisioning_unavailable" }, 503);
  if (!["GET", "POST", "DELETE"].includes(request.method))
    return methodNotAllowed(["GET", "POST", "DELETE"]);
  const target = await env.DB.prepare("SELECT email FROM users WHERE workspace_id=? AND user_id=?")
    .bind(workspaceId, userId)
    .first<{ email: string }>();
  if (!target) return notFound("User not found");
  if (request.method === "DELETE" && target.email.toLowerCase() === actorEmail.toLowerCase())
    return forbidden("cannot_revoke_own_access");
  if (request.method === "POST") {
    const mailbox = await provisionUser(
      new Request(request.url, { method: "GET" }),
      env,
      workspaceId,
      userId,
      "mail"
    );
    const current = mailbox.ok
      ? ((await mailbox.json().catch(() => null)) as { address?: string; state?: string } | null)
      : null;
    if (current?.state !== "active" || current.address !== target.email.toLowerCase())
      return json(
        { error: "Provision this user's personal mailbox before issuing a setup link." },
        409
      );
  }
  const url = new URL("https://custos.internal/invitations");
  url.searchParams.set("email", target.email);
  url.searchParams.set("workspace", workspaceId);
  const response = await env.CUSTOS_PROVISIONING.fetch(url, { method: request.method });
  return new Response(response.body, {
    status: response.status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
