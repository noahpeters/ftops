import { badRequest, forbidden, json, methodNotAllowed, notFound } from "../lib/http";
import type { Env } from "../lib/types";
import { nowISO } from "../lib/utils";
import { canAccessWorkspace, canAdminWorkspace, requireActor } from "../lib/access";
import { staffSignInSettings } from "../lib/workspaceStaffSignIn";
import { provisionUser, provisioningConnection } from "../services/serviceProvisioning";
import { manageCustosAccess } from "../services/custosProvisioning";
import { sendDailySummaryForUser } from "../services/dailySummary";

const SLUG_REGEX = /^[a-z0-9-]{3,40}$/;

export async function handleWorkspaces(
  segments: string[],
  request: Request,
  env: Env,
  _ctx: ExecutionContext,
  _url: URL
) {
  const actorResult = await requireActor(env, request);
  if (!actorResult.ok) {
    return actorResult.response;
  }
  const { actor } = actorResult;

  if (segments.length === 0) {
    if (request.method === "GET") {
      if (actor.isSystemAdmin) {
        const result = await env.DB.prepare(
          "SELECT id, slug, name, created_at, updated_at FROM workspaces ORDER BY created_at ASC"
        ).all();
        return json(result.results ?? []);
      }

      if (actor.workspaceIds.length === 0) {
        return json([]);
      }

      const placeholders = actor.workspaceIds.map(() => "?").join(", ");
      const result = await env.DB.prepare(
        `SELECT id, slug, name, created_at, updated_at
         FROM workspaces
         WHERE id IN (${placeholders})
         ORDER BY created_at ASC`
      )
        .bind(...actor.workspaceIds)
        .all();
      return json(result.results ?? []);
    }

    if (request.method === "POST") {
      if (!actor.isSystemAdmin) {
        return forbidden("forbidden");
      }
      let body: { slug?: string; name?: string } = {};
      try {
        body = (await request.json()) as { slug?: string; name?: string };
      } catch {
        body = {};
      }

      const slug = body.slug?.trim();
      const name = body.name?.trim();
      if (!slug || !name) {
        return badRequest("missing_slug_or_name");
      }
      if (!SLUG_REGEX.test(slug)) {
        return badRequest("invalid_slug");
      }

      const existing = await env.DB.prepare("SELECT id FROM workspaces WHERE slug = ? LIMIT 1")
        .bind(slug)
        .first();
      if (existing) {
        return badRequest("workspace_slug_exists");
      }

      const id = crypto.randomUUID();
      const now = nowISO();
      await env.DB.prepare(
        `INSERT INTO workspaces (id, slug, name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`
      )
        .bind(id, slug, name, now, now)
        .run();

      const workspace = await env.DB.prepare(
        "SELECT id, slug, name, created_at, updated_at FROM workspaces WHERE id = ?"
      )
        .bind(id)
        .first();
      return json(workspace, 201);
    }

    return methodNotAllowed(["GET", "POST"]);
  }

  if (!canAccessWorkspace(actor, segments[0])) return forbidden("forbidden");
  if (segments.length === 2 && segments[1] === "staff-sign-in") {
    const workspace = segments[0];
    if (!canAdminWorkspace(actor, workspace)) return forbidden("forbidden");
    return await staffSignInSettings(env, workspace, request);
  }

  if (segments.length === 1 && request.method === "GET") {
    const workspace = await env.DB.prepare(
      "SELECT id, slug, name, created_at, updated_at FROM workspaces WHERE id = ?"
    )
      .bind(segments[0])
      .first();
    if (!workspace) {
      return notFound("Workspace not found");
    }
    return json(workspace);
  }

  if (segments.length === 2 && segments[1] === "users") {
    const workspaceId = segments[0];
    const workspace = await env.DB.prepare("SELECT id FROM workspaces WHERE id = ?")
      .bind(workspaceId)
      .first();
    if (!workspace) {
      return notFound("Workspace not found");
    }

    if (request.method === "GET") {
      const result = await env.DB.prepare(
        `SELECT workspace_id, user_id, name, email, workspace_admin, system_admin, ops_enabled
         FROM users
         WHERE workspace_id = ?
         ORDER BY name ASC, email ASC`
      )
        .bind(workspaceId)
        .all();

      return json(result.results ?? []);
    }

    if (request.method === "POST") {
      if (!canAdminWorkspace(actor, workspaceId)) {
        return forbidden("forbidden");
      }
      let body: {
        name?: string;
        email?: string;
        ops_enabled?: boolean;
        workspace_admin?: boolean;
        system_admin?: boolean;
      } = {};
      try {
        body = (await request.json()) as {
          name?: string;
          email?: string;
          ops_enabled?: boolean;
          workspace_admin?: boolean;
          system_admin?: boolean;
        };
      } catch {
        body = {};
      }

      const name = typeof body.name === "string" ? body.name.trim() : "";
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      if (!name || email.length > 254 || !/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(email)) {
        return badRequest("missing_name_or_email");
      }
      if (body.ops_enabled !== undefined && typeof body.ops_enabled !== "boolean")
        return badRequest("invalid_ops_access");
      if (body.system_admin && !actor.isSystemAdmin) {
        return forbidden("forbidden");
      }

      const user = await env.DB.prepare(
        `INSERT INTO users
          (workspace_id, user_id, name, email, workspace_admin, system_admin, ops_enabled)
         SELECT ?, ?, ?, ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM users WHERE workspace_id=? AND email=? COLLATE NOCASE)
         RETURNING workspace_id,user_id,name,email,workspace_admin,system_admin,ops_enabled`
      )
        .bind(
          workspaceId,
          crypto.randomUUID(),
          name,
          email,
          body.workspace_admin ? 1 : 0,
          body.system_admin ? 1 : 0,
          body.ops_enabled === false ? 0 : 1,
          workspaceId,
          email
        )
        .first();
      if (!user) return json({ error: "user_exists" }, 409);

      return json(user, 201);
    }

    return methodNotAllowed(["GET", "POST"]);
  }

  if (segments.length === 3 && segments[1] === "users") {
    const workspaceId = segments[0];
    const userId = segments[2];
    const workspace = await env.DB.prepare("SELECT id FROM workspaces WHERE id = ?")
      .bind(workspaceId)
      .first();
    if (!workspace) {
      return notFound("Workspace not found");
    }

    if (!canAdminWorkspace(actor, workspaceId)) return forbidden("forbidden");
    const target = await env.DB.prepare(
      "SELECT email,system_admin FROM users WHERE workspace_id=? AND user_id=?"
    )
      .bind(workspaceId, userId)
      .first<{ email: string; system_admin: number }>();
    if (!target) return notFound("User not found");
    if (target.system_admin && !actor.isSystemAdmin && target.email !== actor.email)
      return forbidden("forbidden");

    if (request.method === "PATCH") {
      let body: {
        name?: string;
        email?: string;
        ops_enabled?: boolean;
        workspace_admin?: boolean;
        system_admin?: boolean;
      } = {};
      try {
        body = (await request.json()) as {
          name?: string;
          email?: string;
          ops_enabled?: boolean;
          workspace_admin?: boolean;
          system_admin?: boolean;
        };
      } catch {
        body = {};
      }

      const updates: string[] = [];
      const bindings: unknown[] = [];

      if (body.name !== undefined) {
        const name = body.name.trim();
        if (!name) {
          return badRequest("missing_name");
        }
        updates.push("name = ?");
        bindings.push(name);
      }

      if (body.email !== undefined) {
        const email = body.email.trim();
        if (!email) {
          return badRequest("missing_email");
        }
        updates.push("email = ?");
        bindings.push(email);
      }

      if (body.ops_enabled !== undefined) {
        if (typeof body.ops_enabled !== "boolean") return badRequest("invalid_ops_access");
        if (!body.ops_enabled && target.email.toLowerCase() === actor.email.toLowerCase())
          return badRequest("cannot_revoke_own_access");
        updates.push("ops_enabled = ?");
        bindings.push(body.ops_enabled ? 1 : 0);
      }

      if (body.workspace_admin !== undefined) {
        updates.push("workspace_admin = ?");
        bindings.push(body.workspace_admin ? 1 : 0);
      }

      if (body.system_admin !== undefined) {
        if (!actor.isSystemAdmin) {
          return forbidden("forbidden");
        }
        updates.push("system_admin = ?");
        bindings.push(body.system_admin ? 1 : 0);
      }

      if (updates.length === 0) {
        return badRequest("no_updates");
      }

      bindings.push(workspaceId, userId);

      await env.DB.prepare(
        `UPDATE users
         SET ${updates.join(", ")}
         WHERE workspace_id = ? AND user_id = ?`
      )
        .bind(...bindings)
        .run();

      const user = await env.DB.prepare(
        `SELECT workspace_id, user_id, name, email, workspace_admin, system_admin, ops_enabled
         FROM users
         WHERE workspace_id = ? AND user_id = ?`
      )
        .bind(workspaceId, userId)
        .first();

      if (!user) {
        return notFound("User not found");
      }

      return json(user);
    }

    if (request.method === "DELETE") {
      if (target.email.toLowerCase() === actor.email.toLowerCase())
        return badRequest("cannot_revoke_own_access");
      const result = await env.DB.prepare(
        "DELETE FROM users WHERE workspace_id = ? AND user_id = ?"
      )
        .bind(workspaceId, userId)
        .run();

      if (!result.success) {
        return notFound("User not found");
      }

      return json({ ok: true });
    }

    return methodNotAllowed(["PATCH", "DELETE"]);
  }

  if (
    segments.length === 3 &&
    segments[1] === "provisioning" &&
    (segments[2] === "mail" || segments[2] === "cabinitron")
  ) {
    if (!canAdminWorkspace(actor, segments[0])) return forbidden("forbidden");
    return await provisioningConnection(request, env, segments[0], segments[2]);
  }

  if (
    segments.length === 4 &&
    segments[1] === "users" &&
    (segments[3] === "mail" || segments[3] === "cabinitron")
  ) {
    if (!canAdminWorkspace(actor, segments[0])) return forbidden("forbidden");
    return await provisionUser(request, env, segments[0], segments[2], segments[3]);
  }

  if (segments.length === 4 && segments[1] === "users" && segments[3] === "custos") {
    const [workspaceId, , userId] = segments;
    if (!canAdminWorkspace(actor, workspaceId)) return forbidden("forbidden");
    return await manageCustosAccess(request, env, workspaceId, userId, actor.email);
  }

  if (segments.length === 4 && segments[1] === "users" && segments[3] === "daily-summary") {
    const workspaceId = segments[0];
    const userId = segments[2];
    if (request.method !== "POST") return methodNotAllowed(["POST"]);
    if (!canAdminWorkspace(actor, workspaceId)) return forbidden("forbidden");
    const summary = await sendDailySummaryForUser(env, workspaceId, userId);
    if (!summary) return notFound("User not found");
    return json({ ok: true, ...summary });
  }

  if (segments.length === 1 && request.method === "PATCH") {
    const workspaceId = segments[0];
    if (!canAdminWorkspace(actor, workspaceId)) {
      return forbidden("forbidden");
    }
    let body: { slug?: string; name?: string } = {};
    try {
      body = (await request.json()) as { slug?: string; name?: string };
    } catch {
      body = {};
    }

    const updates: string[] = [];
    const bindings: unknown[] = [];

    if (body.slug !== undefined) {
      const slug = body.slug.trim();
      if (!SLUG_REGEX.test(slug)) {
        return badRequest("invalid_slug");
      }
      const existing = await env.DB.prepare(
        "SELECT id FROM workspaces WHERE slug = ? AND id != ? LIMIT 1"
      )
        .bind(slug, workspaceId)
        .first();
      if (existing) {
        return badRequest("workspace_slug_exists");
      }
      updates.push("slug = ?");
      bindings.push(slug);
    }

    if (body.name !== undefined) {
      updates.push("name = ?");
      bindings.push(body.name.trim());
    }

    if (updates.length === 0) {
      return badRequest("no_updates");
    }

    updates.push("updated_at = ?");
    bindings.push(nowISO());
    bindings.push(workspaceId);

    await env.DB.prepare(`UPDATE workspaces SET ${updates.join(", ")} WHERE id = ?`)
      .bind(...bindings)
      .run();

    const workspace = await env.DB.prepare(
      "SELECT id, slug, name, created_at, updated_at FROM workspaces WHERE id = ?"
    )
      .bind(workspaceId)
      .first();

    if (!workspace) {
      return notFound("Workspace not found");
    }

    return json(workspace);
  }

  if (segments.length === 1 && request.method === "DELETE") {
    const workspaceId = segments[0];
    if (!canAdminWorkspace(actor, workspaceId)) {
      return forbidden("forbidden");
    }
    const workspace = await env.DB.prepare("SELECT id, slug FROM workspaces WHERE id = ?")
      .bind(workspaceId)
      .first<{ id: string; slug: string | null }>();
    if (!workspace) {
      return notFound("Workspace not found");
    }

    if (
      workspace.slug === "default" ||
      workspace.id === "ws_default" ||
      workspace.id === "default"
    ) {
      return badRequest("cannot_delete_default_workspace");
    }

    const counts = await getWorkspaceDependencyCounts(env, workspaceId);
    const hasDeps = Object.values(counts).some((count) => count > 0);
    if (hasDeps) {
      return json({ ok: false, error: "workspace_not_empty", counts }, 409);
    }

    await env.DB.prepare("DELETE FROM workspaces WHERE id = ?").bind(workspaceId).run();

    return json({ ok: true });
  }

  return notFound("Route not found");
}

async function getWorkspaceDependencyCounts(env: Env, workspaceId: string) {
  const tables = [
    { table: "integrations", key: "integrations" },
    { table: "projects", key: "projects" },
    { table: "tasks", key: "tasks" },
    { table: "commercial_records", key: "commercial_records" },
    { table: "raw_events", key: "raw_events" },
  ] as const;

  const counts: Record<string, number> = {};
  for (const entry of tables) {
    counts[entry.key] = await safeCount(env, entry.table, workspaceId);
  }
  return counts;
}

async function safeCount(env: Env, table: string, workspaceId: string) {
  try {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) as count FROM ${table} WHERE workspace_id = ?`
    )
      .bind(workspaceId)
      .first<{ count: number }>();
    return row?.count ?? 0;
  } catch {
    return 0;
  }
}
