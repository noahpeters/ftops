import { buildUrl, fetchJson } from "@/lib/api";

export type WorkspaceUser = {
  workspace_id: string;
  user_id: string;
  name: string;
  email: string;
  ops_enabled: number | boolean;
  workspace_admin: number | boolean;
  system_admin: number | boolean;
};

export async function listUsers(workspaceId: string) {
  return await fetchJson<WorkspaceUser[]>(buildUrl(`/workspaces/${workspaceId}/users`));
}

export async function createUser(
  workspaceId: string,
  payload: {
    name: string;
    email: string;
    ops_enabled?: boolean;
    workspace_admin?: boolean;
    system_admin?: boolean;
  }
) {
  return await fetchJson<WorkspaceUser>(buildUrl(`/workspaces/${workspaceId}/users`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function updateUser(
  workspaceId: string,
  userId: string,
  payload: {
    name?: string;
    email?: string;
    ops_enabled?: boolean;
    workspace_admin?: boolean;
    system_admin?: boolean;
  }
) {
  return await fetchJson<WorkspaceUser>(buildUrl(`/workspaces/${workspaceId}/users/${userId}`), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export async function deleteUser(workspaceId: string, userId: string) {
  return await fetchJson<{ ok: boolean }>(buildUrl(`/workspaces/${workspaceId}/users/${userId}`), {
    method: "DELETE",
  });
}

export async function sendDailySummary(workspaceId: string, userId: string) {
  return await fetchJson<{
    ok: boolean;
    date: string;
    timezone: string;
    taskCount: number;
    customerCount: number;
  }>(buildUrl(`/workspaces/${workspaceId}/users/${userId}/daily-summary`), {
    method: "POST",
  });
}

export type ManagedService = "mail" | "cabinitron";
type Scope = { scope_id: string; label: string };
export type ServiceConnection = { connection: Scope | null; approved: Scope | null };

export function workspaceConnection(workspaceId: string, service: ManagedService, method = "GET") {
  return fetchJson<ServiceConnection>(
    buildUrl(`/workspaces/${workspaceId}/provisioning/${service}`),
    {
      method,
    }
  );
}

export type CustosAccess = {
  state: "none" | "invited" | "expired" | "setup_required" | "active" | "existing" | "revoked";
  link?: string;
};
export type PersonalMailbox = {
  address: string;
  state: "unclaimed" | "active" | "revoked" | "conflict";
};
export type CabinitronAccess = { role: "admin" | "designer" | "owner" | null };

export function serviceAccess<T>(
  workspaceId: string,
  userId: string,
  service: ManagedService | "custos",
  method = "GET",
  body?: object
) {
  return fetchJson<T>(buildUrl(`/workspaces/${workspaceId}/users/${userId}/${service}`), {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
}
