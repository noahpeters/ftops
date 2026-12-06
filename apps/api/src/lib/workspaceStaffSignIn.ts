import { configureOidcProvider, publicOidcProvider, readOidcProvider } from "./workspaceOidcConfig";
import type { Env } from "./types";

type Mode = "custos" | "oidc" | "disabled";
type Row = { mode: Mode; revision: string; configuration: string | null };

export async function workspaceRouteId(workspace: string) {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(workspace))
  );
  return btoa(String.fromCharCode(...hash))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function stored(env: Env, workspace: string) {
  return await env.DB.prepare(
    "SELECT mode,revision,configuration FROM workspace_staff_sign_in WHERE workspace_id=?"
  )
    .bind(workspace)
    .first<Row>();
}

export async function staffProviderForWorkspace(env: Env, workspace: string) {
  const row = await stored(env, workspace);
  if (!row || row.mode !== "oidc") return row && { mode: row.mode, revision: row.revision };
  if (!row.configuration) return { mode: "disabled" };
  const provider = await readOidcProvider(
    row.configuration,
    workspace,
    env.WORKSPACE_OIDC_ENCRYPTION_KEY
  );
  return {
    mode: row.mode,
    revision: row.revision,
    routeId: await workspaceRouteId(workspace),
    provider,
  };
}

export async function staffSignInSettings(env: Env, workspace: string, request: Request) {
  const previous = await stored(env, workspace);
  const available = { oidc: !!env.WORKSPACE_OIDC_ENCRYPTION_KEY };
  const origin = env.APP_BASE_URL ?? "https://ops.from-trees.com";
  const callback = new URL("/auth/callback/" + (await workspaceRouteId(workspace)), origin).href;
  const settings = (row: Row | null) => ({
    mode: row?.mode ?? "disabled",
    oidc: publicOidcProvider(row?.configuration),
    callback,
    available,
  });
  const headers = { "Cache-Control": "no-store" };
  if (request.method === "GET") return Response.json(settings(previous), { headers });
  if (request.method !== "PUT") return new Response(null, { status: 405, headers });
  const input = (await request.json().catch(() => null)) as {
    mode?: unknown;
    oidc?: Record<string, unknown>;
  } | null;
  const mode = input?.mode;
  if (mode !== "custos" && mode !== "oidc" && mode !== "disabled")
    return Response.json({ error: "Choose a workspace sign-in method" }, { status: 400, headers });
  let configuration = previous?.configuration ?? null;
  if (mode === "oidc") {
    try {
      configuration = await configureOidcProvider(
        workspace,
        input?.oidc ?? {},
        configuration,
        env.WORKSPACE_OIDC_ENCRYPTION_KEY,
        (value): value is string =>
          typeof value === "string" && /^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(value)
      );
    } catch {
      return Response.json(
        { error: "Check the issuer, OIDC client credentials, and subject mappings" },
        { status: 422, headers }
      );
    }
  }
  const revision = crypto.randomUUID();
  await env.DB.prepare(
    "INSERT INTO workspace_staff_sign_in(workspace_id,mode,revision,configuration) VALUES(?,?,?,?) ON CONFLICT(workspace_id) DO UPDATE SET mode=excluded.mode, revision=excluded.revision, configuration=excluded.configuration"
  )
    .bind(workspace, mode, revision, configuration)
    .run();
  return Response.json(settings({ mode, revision, configuration }), { headers });
}
