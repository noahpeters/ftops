import { describe, expect, it } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import {
  authenticateProducer,
  issueProducer,
  producerSettings,
  updateProducer,
  type ProducerRow,
} from "../../src/customerEvents/auth";
import { requireScope, scopes } from "../../src/customerEvents/contract";
import { route } from "../../src/lib/router";

describe("customer event credentials", () => {
  it("isolates instances, grants independent scopes and revokes without changing identity", async () => {
    const context = await createTestEnv({ env: { INTEGRATIONS_MASTER_KEY: "12".repeat(32) } });
    if (!context) throw new Error("D1 emulator required");
    const { db, env, mf } = context;
    try {
      const auth = (token: string) =>
        authenticateProducer(
          new Request("https://example.test", {
            headers: {
              authorization: "Bearer " + token,
              "X-Debug-User-Email": "admin@example.test",
            },
          }),
          env
        );
      const a = await issueProducer(env, "default", "sensor-hub", ["event:create"]);
      const b = await issueProducer(env, "ws_unknown", "sensor-hub", scopes);
      const readRow = async () => {
        const data = await db
          .prepare("SELECT * FROM integrations WHERE id=?")
          .bind(a.integrationId)
          .first<ProducerRow>();
        if (!data) throw new Error("missing integration");
        return data;
      };
      const principal = await auth(a.credential);
      expect(principal).toEqual({
        workspaceId: "default",
        integrationId: a.integrationId,
        producer: "sensor-hub",
        scopes: ["event:create"],
      });
      for (const scope of scopes.slice(1))
        expect(() => requireScope(principal, scope)).toThrow("missing_scope");
      expect((await auth(b.credential)).workspaceId).toBe("ws_unknown");
      await expect(
        auth(a.credential.replace(a.integrationId, b.integrationId))
      ).rejects.toMatchObject({ status: 401 });
      await expect(issueProducer(env, "default", "fake", ["admin"])).rejects.toMatchObject({
        status: 422,
      });
      await expect(issueProducer(env, "default", "bad name", scopes)).rejects.toMatchObject({
        status: 422,
      });
      await expect(issueProducer(env, "missing", "unknown", scopes)).rejects.toMatchObject({
        status: 404,
      });
      const origin = "http://localhost:5173";
      for (const method of ["PATCH", "DELETE", "GET"]) {
        const result = await route(
          new Request(origin + "/integrations/" + a.integrationId, {
            method,
            headers: { Origin: origin },
            body: method === "PATCH" ? JSON.stringify({ is_active: 0 }) : undefined,
          }),
          env,
          {} as ExecutionContext
        );
        expect(result.status).toBe(404);
      }
      const row = await readRow();
      const settings = await producerSettings(env, row);
      expect(settings).not.toHaveProperty("credential");
      expect(settings).not.toHaveProperty("digest");
      const rotated = await updateProducer(env, row, { action: "rotate", version: 0 });
      await expect(auth(a.credential)).rejects.toMatchObject({ status: 401 });
      await expect(
        updateProducer(env, row, { action: "enable", version: 0 })
      ).rejects.toMatchObject({ status: 409 });
      const token = rotated.credential!;
      expect(await auth(token)).toEqual(principal);
      await updateProducer(env, await readRow(), { action: "disable", version: 1 });
      await expect(auth(token)).rejects.toMatchObject({ status: 401 });
      await updateProducer(env, await readRow(), { action: "enable", version: 2 });
      await updateProducer(env, await readRow(), {
        action: "permissions",
        version: 3,
        scopes: ["attachment:read"],
      });
      expect((await auth(token)).scopes).toEqual(["attachment:read"]);
      await updateProducer(env, await readRow(), { action: "revoke", version: 4 });
      await expect(auth(token)).rejects.toMatchObject({ status: 401 });
      await expect(
        updateProducer(env, await readRow(), { action: "enable", version: 5 })
      ).rejects.toMatchObject({ status: 409 });
      expect((await auth(b.credential)).scopes).toEqual(scopes);
    } finally {
      await mf.dispose();
    }
  });
});
