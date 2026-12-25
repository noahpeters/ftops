import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ExecutionContext } from "@cloudflare/workers-types";
import { applicationApi } from "../../src/applications/issuer";
import { applicationClients, challenge, randomSecret } from "../../src/applications/registry";
import { staffIdentity } from "../../src/lib/staffIdentity";
import worker from "../../src/index";
import { createTestEnv } from "../helpers/miniflare";

const client = applicationClients.cabinitron;
const origin = "https://ops.from-trees.com";
let fixture: NonNullable<Awaited<ReturnType<typeof createTestEnv>>>;
beforeAll(async () => {
  const test = await createTestEnv();
  if (!test) throw Error("Local D1 required");
  fixture = test;
  await test.db
    .prepare(
      "INSERT INTO workspaces(id,name,created_at,updated_at) VALUES ('X','Workspace X','now','now'),('Y','Workspace Y','now','now')"
    )
    .run();
  await test.db
    .prepare(
      `INSERT INTO users(workspace_id,user_id,name,email,workspace_admin) VALUES
    ('X','x','Admin','x@example.test',1),('Y','y','Admin','y@example.test',1),
    ('Y','z','Member','x@example.test',0),('Y','m','Member','m@example.test',0)`
    )
    .run();
});
afterAll(async () => await fixture?.mf.dispose());

function privateApi(op: string, body: object, token?: string) {
  return applicationApi(
    new Request("https://application.internal/v1/" + op, {
      method: "POST",
      headers: token ? { Authorization: "Bearer " + token } : {},
      body: JSON.stringify(body),
    }),
    fixture.env,
    client
  );
}
function staff(user: string, path: string, body?: object, site = origin) {
  const req = new Request(origin + "/integrations/applications" + path, {
    headers: { Origin: site, "x-debug-user-email": "x@example.test" },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
  });
  if (user) staffIdentity.set(req, { email: user + "@example.test", native: true });
  return worker.fetch(req, fixture.env, {} as ExecutionContext);
}
async function create(id: string) {
  const refreshToken = randomSecret(),
    codeVerifier = randomSecret();
  const context = { installationId: "installation-" + id, externalWorkspaceId: id };
  const details = {
    clientId: client.id,
    ...context,
    externalWorkspaceName: "Business " + id,
    redirectUri: client.redirectUri,
    scopes: client.scopes,
    state: randomSecret(),
    codeChallenge: await challenge(codeVerifier),
    refreshChallenge: await challenge(refreshToken),
  };
  const response = await privateApi("requests", details);
  expect(response.status).toBe(200);
  const { requestId } = (await response.json()) as { requestId: string };
  const consentPath = "/consent?requestId=" + requestId;
  const approve = (workspaceId: string, user = workspaceId.toLowerCase()) =>
    staff(user, "/consent", { decision: "approve", workspaceId, requestId });
  async function consent(workspaceId: string) {
    const approved = await approve(workspaceId);
    expect(approved.status).toBe(200);
    const url = new URL(((await approved.json()) as { redirectUrl: string }).redirectUrl);
    expect(url.origin + url.pathname).toBe(client.redirectUri);
    expect(url.searchParams.get("state")).toBe(details.state);
    return {
      ...context,
      grantType: "authorization_code",
      code: url.searchParams.get("code"),
      codeVerifier,
      redirectUri: client.redirectUri,
    };
  }
  return { context, requestId, details, approve, consentPath, consent, refreshToken };
}

async function connect(id: string, workspaceId: string) {
  const attempt = await create(id);
  const exchange = await attempt.consent(workspaceId);
  const result = await privateApi("token", exchange);
  expect(result.status).toBe(200);
  const payload = (await result.json()) as {
    authorizationId: string;
    accessToken: string;
    workspaceId: string;
  };
  expect(payload.workspaceId).toBe(workspaceId);
  const context = { ...attempt.context, workspaceId, authorizationId: payload.authorizationId };
  return {
    ...attempt,
    context,
    token: payload.accessToken,
    refresh: { ...context, refreshToken: attempt.refreshToken, grantType: "refresh_token" },
  };
}

describe("Private workspace authorization", () => {
  it("restricts staff consent to authenticated administrators, trusted origins and current membership", async () => {
    const a = await create("membership");
    expect((await staff("", a.consentPath)).status).toBe(403);
    expect((await staff("m", a.consentPath)).status).toBe(403);
    expect(await (await staff("x", a.consentPath)).json()).toMatchObject({
      workspaces: [{ id: "X", name: "Workspace X" }],
    });
    expect((await a.approve("Y", "x")).status).toBe(403);
    const cancel = { requestId: a.requestId, decision: "cancel" };
    expect((await staff("x", "/consent", cancel, "https://example.com")).status).toBe(403);
    expect(await (await staff("x", "/consent", cancel)).json()).toMatchObject({
      redirectUrl: expect.stringContaining("error=access_denied"),
    });
    expect((await a.approve("X")).status).toBe(410);
    expect(
      (
        await worker.fetch(
          new Request(origin + "/v1/requests", { method: "POST" }),
          fixture.env,
          {} as ExecutionContext
        )
      ).status
    ).toBe(404);
  });

  it("rejects client impersonation, scope upgrades, wrong redirects and expired requests", async () => {
    const a = await create("unsafe");
    for (const extra of [
      { clientId: "another" },
      { scopes: ["customers:read"] },
      { redirectUri: client.redirectUri + "/other" },
    ]) {
      expect((await privateApi("requests", { ...a.details, ...extra })).status).toBe(400);
    }
    await fixture.db
      .prepare("UPDATE application_requests SET expires_at=0 WHERE id=?")
      .bind(a.requestId)
      .run();
    expect((await a.approve("X")).status).toBe(410);
  });

  it("consumes a single current consent code under concurrent exchange and verifies PKCE and tenant", async () => {
    const stale = await create("concurrent");
    const a = await create("concurrent");
    expect((await stale.approve("X")).status).toBe(410);
    const exchange = await a.consent("X");
    expect((await a.approve("X")).status).toBe(410);
    for (const extra of [
      { externalWorkspaceId: "B" },
      { installationId: "other" },
      { codeVerifier: randomSecret() },
      { redirectUri: "https://example.com" },
    ]) {
      expect((await privateApi("token", { ...exchange, ...extra })).status).toBe(401);
    }
    expect((await privateApi("token", { ...exchange, workspaceId: "Y" })).status).toBe(400);
    const responses = await Promise.all([
      privateApi("token", exchange),
      privateApi("token", exchange),
    ]);
    expect(responses.map((x) => x.status).sort()).toEqual([200, 401]);
    expect((await privateApi("token", exchange)).status).toBe(401);
  });

  it("isolates A/X and B/Y, limits history, expires access and refreshes concurrently without staff sessions", async () => {
    const a = await connect("A", "X"),
      b = await connect("B", "Y");
    for (const [own, other] of [
      [a, b],
      [b, a],
    ]) {
      expect((await privateApi("verify", own.context, own.token)).status).toBe(200);
      expect((await privateApi("verify", other.context, own.token)).status).toBe(401);
      expect(
        (
          await privateApi(
            "verify",
            { ...own.context, workspaceId: other.context.workspaceId },
            own.token
          )
        ).status
      ).toBe(401);
      expect((await privateApi("revoke", other.context, own.token)).status).toBe(401);
      expect(
        (await privateApi("token", { ...other.refresh, refreshToken: own.refreshToken })).status
      ).toBe(401);
    }
    expect((await staff("x", "?workspaceId=Y")).status).toBe(403);
    expect((await staff("x", "/revoke", b.context)).status).toBe(403);
    await fixture.db
      .prepare("UPDATE application_access SET expires_at=0 WHERE authorization_id=?")
      .bind(a.context.authorizationId)
      .run();
    expect(await (await privateApi("verify", a.context, a.token)).json()).toEqual({
      error: "expired",
    });
    const list = await (await staff("x", "?workspaceId=X")).text();
    expect(list).toContain(a.context.authorizationId);
    expect(list).not.toContain(b.context.authorizationId);
    expect(list).not.toContain(a.details.refreshChallenge);
    expect(list).toContain('"lastError":"expired"');
    const refresh = await Promise.all([
      privateApi("token", a.refresh),
      privateApi("token", a.refresh),
    ]);
    for (const response of refresh) {
      const data = (await response.json()) as { accessToken: string };
      expect(response.status).toBe(200);
      expect((await privateApi("verify", a.context, data.accessToken)).status).toBe(200);
    }
    const pending = await (await create("A")).consent("X");
    expect((await staff("x", "/revoke", a.context)).status).toBe(200);
    expect((await privateApi("token", pending)).status).toBe(401);
    expect((await privateApi("token", a.refresh)).status).toBe(401);
    expect((await privateApi("verify", b.context, b.token)).status).toBe(200);
    expect((await privateApi("revoke", b.context, b.token)).status).toBe(200);
    expect((await privateApi("verify", b.context, b.token)).status).toBe(401);
  });

  it("rejects expired authorization codes before granting access", async () => {
    const attempt = await create("expired-code");
    const exchange = await attempt.consent("X");
    await fixture.db
      .prepare("UPDATE application_requests SET expires_at=0 WHERE id=?")
      .bind(attempt.requestId)
      .run();
    expect((await privateApi("token", exchange)).status).toBe(401);
  });

  it("pins workspace even after lost exchange response and rotates proofs on explicit reconnect", async () => {
    const prior = await connect("reconnect", "X");
    const retry = await create("reconnect");
    expect((await retry.approve("Y")).status).toBe(403);
    expect(
      (await privateApi("requests", { ...retry.details, expectedWorkspaceId: "Y" })).status
    ).toBe(409);
    const replacement = await connect("reconnect", "X");
    expect((await privateApi("verify", prior.context, prior.token)).status).toBe(401);
    expect((await privateApi("token", prior.refresh)).status).toBe(401);
    expect(
      (await privateApi("token", { ...replacement.refresh, refreshToken: prior.refreshToken }))
        .status
    ).toBe(401);
    expect((await privateApi("verify", replacement.context, replacement.token)).status).toBe(200);
  });
});
