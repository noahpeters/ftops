import { describe, expect, it, vi } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import { route } from "../../src/lib/router";
import type { ExecutionContext } from "@cloudflare/workers-types";

const MASTER_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

async function requestJson(env: unknown, method: string, path: string, body?: unknown) {
  const headers = new Headers(body ? { "content-type": "application/json" } : undefined);
  headers.set("x-debug-user-email", "admin@example.com");
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
    headers.set("origin", "https://ops.from-trees.com");
  }

  return route(
    new Request(`http://localhost${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    }),
    env as never,
    {} as ExecutionContext
  );
}

describe("workspaces integration", () => {
  it("create workspace", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;

    const response = await requestJson(env, "POST", "/workspaces", {
      slug: "alpha",
      name: "Alpha",
    });
    expect(response.status).toBe(201);
    const workspace = (await response.json()) as { slug: string };
    expect(workspace.slug).toBe("alpha");

    await mf.dispose();
  });

  it("update workspace", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;

    const create = await requestJson(env, "POST", "/workspaces", {
      slug: "beta",
      name: "Beta",
    });
    const created = (await create.json()) as { id: string };

    const updated = await requestJson(env, "PATCH", `/workspaces/${created.id}`, {
      name: "Beta Updated",
      slug: "beta-updated",
    });
    const payload = (await updated.json()) as { name: string; slug: string };
    expect(payload.name).toBe("Beta Updated");
    expect(payload.slug).toBe("beta-updated");

    await mf.dispose();
  });

  it("delete blocked for default workspace", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;

    const response = await requestJson(env, "DELETE", "/workspaces/default");
    expect(response.status).toBe(400);

    await mf.dispose();
  });

  it("delete blocked when workspace not empty", async () => {
    const context = await createTestEnv({
      env: {
        INTEGRATIONS_MASTER_KEY: MASTER_KEY,
        INTEGRATIONS_KEY_ID: "v1",
      },
    });
    if (!context) return;
    const { env, mf } = context;

    const workspaceResponse = await requestJson(env, "POST", "/workspaces", {
      slug: "gamma",
      name: "Gamma",
    });
    const workspace = (await workspaceResponse.json()) as { id: string };

    const integrationResponse = await requestJson(env, "POST", "/integrations", {
      workspaceId: workspace.id,
      provider: "shopify",
      environment: "production",
      externalAccountId: "gamma.myshopify.com",
      secrets: { webhookSecret: "shp" },
    });
    expect(integrationResponse.status).toBe(201);

    const response = await requestJson(env, "DELETE", `/workspaces/${workspace.id}`);
    expect(response.status).toBe(409);
    const payload = (await response.json()) as { counts: { integrations: number } };
    expect(payload.counts.integrations).toBeGreaterThan(0);

    await mf.dispose();
  });

  it("delete succeeds when empty", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;

    const workspaceResponse = await requestJson(env, "POST", "/workspaces", {
      slug: "delta",
      name: "Delta",
    });
    const workspace = (await workspaceResponse.json()) as { id: string };

    const response = await requestJson(env, "DELETE", `/workspaces/${workspace.id}`);
    expect(response.status).toBe(200);

    await mf.dispose();
  });

  it("lets workspace admins manually send a user's daily summary", async () => {
    const context = await createTestEnv({
      env: {
        RESEND_API_KEY: "test-key",
        DAILY_SUMMARY_FROM_EMAIL: "notifications@fromtrees.studio",
      },
    });
    if (!context) return;
    const { env, db, mf } = context;
    await db
      .prepare(
        `INSERT INTO users (workspace_id,user_id,name,email,workspace_admin,system_admin)
         VALUES ('default','admin','Admin','admin@example.com',1,0),
                ('default','recipient','Recipient','recipient@example.com',0,0)`
      )
      .run();
    const fetchMock = vi.fn(async () => Response.json({ id: "manual-email" }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const response = await requestJson(
        env,
        "POST",
        "/workspaces/default/users/recipient/daily-summary"
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        taskCount: 0,
        customerCount: 0,
        providerMessageId: "manual-email",
      });
      expect(fetchMock).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
      await mf.dispose();
    }
  });
  it("uses only the approved business and rejects a changed or disconnected scope", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, db, mf } = context;
    const start = "/workspaces/default";
    try {
      await db
        .prepare(
          `INSERT INTO users (workspace_id,user_id,name,email,workspace_admin)
        VALUES ('default','admin','Admin','admin@example.com',1),
               ('default','worker','Worker','worker@example.com',0)`
        )
        .run();
      let approved = "business-a";
      const service = vi.fn(async (input: URL, init?: RequestInit) => {
        expect(input.searchParams.get("workspace")).toBe("default");
        if (input.pathname === "/connection") {
          return Response.json({ scopeId: approved, label: "Approved business" });
        }
        expect(input.pathname).toBe("/membership");
        expect(input.searchParams.get("scope")).toBe("business-a");
        expect(input.searchParams.get("email")).toBe("worker@example.com");
        expect(input.searchParams.get("role")).toBe("designer");
        expect(init?.method).toBe("PUT");
        return Response.json({ role: "designer" });
      });
      const bindings = { ...env, CABINITRON_PROVISIONING: { fetch: service } };
      expect(
        (
          await requestJson(bindings, "PUT", start + "/users/worker/cabinitron", {
            role: "designer",
          })
        ).status
      ).toBe(409);
      expect(
        (
          await requestJson(bindings, "PUT", start + "/provisioning/cabinitron", {
            business: "unauthorized",
          })
        ).status
      ).toBe(200);
      expect(
        (
          await requestJson(bindings, "PUT", start + "/users/worker/cabinitron", {
            role: "designer",
            email: "attacker@example.com",
            business: "unauthorized",
          })
        ).status
      ).toBe(200);
      approved = "business-b";
      expect((await requestJson(bindings, "PUT", start + "/provisioning/cabinitron")).status).toBe(
        409
      );
      expect(
        (
          await requestJson(bindings, "PUT", start + "/users/worker/cabinitron", {
            role: "designer",
          })
        ).status
      ).toBe(409);
      expect(
        (await requestJson(bindings, "DELETE", start + "/provisioning/cabinitron")).status
      ).toBe(200);
    } finally {
      await mf.dispose();
    }
  });
  it("requires the selected user's personal work mailbox before issuing a Custos invitation", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, db, mf } = context;
    const base = "/workspaces/default";
    const address = "employee@from-trees.com";
    try {
      await db
        .prepare(
          `INSERT INTO users(workspace_id,user_id,name,email,workspace_admin)
        VALUES ('default','admin','Admin','admin@example.com',1), ('default','employee','Employee',?,0)`
        )
        .bind(address)
        .run();
      let active = false;
      const mail = vi.fn(async (url: URL, init?: RequestInit) => {
        if (url.pathname === "/connection")
          return Response.json({ scopeId: "default", label: "Mail" });
        expect(url.pathname).toBe("/personal");
        expect(url.searchParams.get("workspace")).toBe("default");
        expect(url.searchParams.get("user")).toBe("employee");
        expect(url.searchParams.get("email")).toBe(address);
        expect(url.searchParams.has("mailbox")).toBe(false);
        if (init?.method === "PUT") active = true;
        return Response.json({ address, state: active ? "active" : "unclaimed" });
      });
      const custos = vi.fn(async (url: URL, init?: RequestInit) => {
        expect(url.searchParams.get("workspace")).toBe("default");
        expect(url.searchParams.get("email")).toBe(address);
        expect(init?.method).toBe("POST");
        return Response.json({ state: "invited" }, { status: 201 });
      });
      const bindings = {
        ...env,
        MAIL_PROVISIONING: { fetch: mail },
        CUSTOS_PROVISIONING: { fetch: custos },
        STAFF_PROVISIONING_WORKSPACE_ID: "default",
      };
      expect((await requestJson(bindings, "PUT", base + "/provisioning/mail")).status).toBe(200);
      expect((await requestJson(bindings, "POST", base + "/users/employee/custos")).status).toBe(
        409
      );
      expect(custos).not.toHaveBeenCalled();
      expect(
        (
          await requestJson(bindings, "PUT", base + "/users/employee/mail", {
            mailbox: "unmatched@from-trees.com",
            email: "other@from-trees.com",
          })
        ).status
      ).toBe(200);
      expect((await requestJson(bindings, "POST", base + "/users/employee/custos")).status).toBe(
        201
      );
      expect(custos).toHaveBeenCalledOnce();
    } finally {
      await mf.dispose();
    }
  });
});
