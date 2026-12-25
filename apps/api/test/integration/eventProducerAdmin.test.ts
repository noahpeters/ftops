import { expect, it } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import { authenticateProducer, issueProducer } from "../../src/customerEvents/auth";
import { recordEvent } from "../../src/customerEvents/ledger";
import { processReceipt } from "../../src/customerEvents/processing";
import { route } from "../../src/lib/router";
import { handleApiProxyRequest } from "../../../ui/src/worker/apiProxy";

it("restricts workspace administration, reports receipt health and audits staff corrections", async () => {
  const context = await createTestEnv({ env: { INTEGRATIONS_MASTER_KEY: "23".repeat(32) } });
  if (!context) throw new Error("D1 emulator required");
  const { db, env, mf } = context;
  const origin = "http://localhost:5173";
  const admin = "owner@example.test";
  function request(
    suffix = "",
    body?: unknown,
    method = body ? "POST" : "GET",
    user = admin,
    workspace = "default",
    from = origin
  ) {
    const [path, query] = suffix.split("?");
    return route(
      new Request(
        origin +
          "/integrations/event-producers" +
          path +
          "?workspaceId=" +
          workspace +
          "&" +
          (query || ""),
        {
          method,
          headers: { "X-Debug-User-Email": user, Origin: from, "Content-Type": "application/json" },
          body: body ? JSON.stringify(body) : undefined,
        }
      ),
      env,
      {} as ExecutionContext
    );
  }
  try {
    await db.batch([
      db
        .prepare(
          "INSERT INTO users(workspace_id,user_id,name,email,workspace_admin) VALUES('default','a','Owner',?,1),('default','b','Staff','staff@example.test',0)"
        )
        .bind(admin),
      db.prepare(
        "INSERT INTO customers(id,workspace_id,display_name,status,created_at,updated_at) VALUES('target','default','Pickup','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),('other','ws_unknown','Out of scope','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
      ),
    ]);
    const setup = {
      producer: "dispatch",
      scopes: ["event:create", "customer:associate", "customer:lookup"],
    };
    expect((await request("", setup, "POST", "staff@example.test")).status).toBe(403);
    expect((await request("", undefined, "GET", admin, "ws_unknown")).status).toBe(403);
    expect(
      (await request("", setup, "POST", admin, "default", "https://other.example.test")).status
    ).toBe(403);
    expect((await request("", { ...setup, producer: "x".repeat(65536) })).status).toBe(413);
    const created = await request("", setup);
    expect(created.status).toBe(201);
    expect(created.headers.get("Cache-Control")).toBe("no-store");
    const { credential, integrationId } = (await created.json()) as {
      credential: string;
      integrationId: string;
    };
    const producer = await authenticateProducer(
      new Request(origin, { headers: { authorization: "Bearer " + credential } }),
      env
    );
    const foreign = await issueProducer(env, "ws_unknown", "dispatch", setup.scopes);
    expect(
      (await request("/" + foreign.integrationId, { action: "disable", version: 0 }, "PATCH"))
        .status
    ).toBe(404);
    const event = {
      type: "dispatch.drop.saved",
      schemaVersion: 2,
      externalId: "unknown-001",
      title: "Parcel accepted",
      occurredAt: "2026-12-01T00:00:00Z",
      customers: [{ externalId: "pending-map" }],
      metadata: { code: "sensitive-test-only" },
    };
    const receipt = await recordEvent(env, producer, event);
    await processReceipt(env, receipt.id);
    await recordEvent(env, producer, event);
    await db
      .prepare(
        "INSERT INTO event_failures VALUES ('bad','default',?,'attachment','hash_mismatch',?)"
      )
      .bind(integrationId, new Date().toISOString())
      .run();
    const stats = await (await request()).json();
    expect(stats).toMatchObject({
      items: [
        {
          integrationId,
          producer: "dispatch",
          accepted: 1,
          processed: 0,
          unresolved: 1,
          attachmentFailures: 1,
          duplicates: 1,
          latencyMs: null,
        },
      ],
    });
    expect(JSON.stringify(stats)).not.toContain("credential");
    expect(JSON.stringify(stats)).not.toContain("digest");
    const path = "/" + integrationId + "/events";
    const action = path + "/" + receipt.id;
    const page = await (await request(path)).json();
    expect(JSON.stringify(page)).not.toContain("sensitive-test-only");
    expect(page).toMatchObject({
      items: [{ id: receipt.id, state: "unresolved", requested: event.customers, revision: 1 }],
      failures: [{ code: "hash_mismatch" }],
    });
    expect((await request(action, { action: "retry", revision: 1 })).status).toBe(200);
    expect(
      (await request(action, { action: "associate", customerIds: ["other"], revision: 3 })).status
    ).toBe(422);
    expect(
      (await request(action, { action: "associate", customerIds: ["target"], revision: 3 })).status
    ).toBe(200);
    expect(await (await request(path)).json()).toMatchObject({ items: [] });
    expect(await (await request(path + "?view=all")).json()).toMatchObject({
      items: [{ state: "processed", customers: [{ id: "target", name: "Pickup" }] }],
    });
    expect(await (await request()).json()).toMatchObject({
      items: [{ processed: 1, latencyMs: expect.any(Number) }],
    });
    expect((await request(action, { action: "redact", revision: 3 })).status).toBe(409);
    expect((await request(action, { action: "redact", revision: 4 })).status).toBe(200);
    expect((await request(action, { action: "delete", revision: 5 })).status).toBe(200);
    expect(
      await db
        .prepare("SELECT COUNT(*) FROM event_audit WHERE actor=? AND before_ids IS NULL")
        .bind(admin)
        .first("COUNT(*)")
    ).toBe(4);
    expect(
      (await request("/" + integrationId, { action: "revoke", version: 0 }, "PATCH")).status
    ).toBe(200);
    const proxy = await handleApiProxyRequest(
      new Request(origin + "/api/integrations/event-producers" + action, {
        method: "POST",
        headers: { Origin: origin },
      }),
      {
        STAFF_API: { fetch: async () => Response.json({ ok: true }) },
      },
      { email: admin, workspaceId: "default" }
    );
    expect(proxy.status).toBe(200);
  } finally {
    await mf.dispose();
  }
});
