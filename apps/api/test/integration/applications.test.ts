import type { SharedCustomer } from "../../src/applications/directory";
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
const fullScopes = [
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
async function create(id: string, scopes = fullScopes) {
  const refreshToken = randomSecret(),
    codeVerifier = randomSecret();
  const context = { installationId: "installation-" + id, externalWorkspaceId: id };
  const details = {
    clientId: client.id,
    ...context,
    externalWorkspaceName: "Business " + id,
    redirectUri: client.redirectUri,
    scopes,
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

async function connect(id: string, workspaceId: string, scopes = fullScopes) {
  const attempt = await create(id, scopes);
  const exchange = await attempt.consent(workspaceId);
  const result = await privateApi("token", exchange);
  expect(result.status).toBe(200);
  const payload = (await result.json()) as {
    authorizationId: string;
    accessToken: string;
    workspaceId: string;
  };
  expect(payload.workspaceId).toBe(workspaceId);
  expect(payload).toMatchObject({ scopes });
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
      { scopes: [] },
      ...fullScopes.map((missing) => ({ scopes: fullScopes.filter((scope) => scope !== missing) })),
      { scopes: ["connection:verify", "customers:sync"] },
      { scopes: [...fullScopes, "event:delete"] },
      { scopes: ["connection:verify"] },
      { scopes: ["customers:sync"] },
      { scopes: ["customers:sync", "connection:verify"] },
      { scopes: ["connection:verify", "connection:verify"] },
      { scopes: ["connection:verify", "customers:sync", "admin"] },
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
    expect((await privateApi("token", { ...exchange, scopes: client.scopes })).status).toBe(400);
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

  it("rejects verification-only requests and codes left pending before rollout, retaining revocation for historical grants", async () => {
    const issued = await create("old-code");
    const exchange = await issued.consent("X");
    const pending = await create("old-request");
    const active = await connect("old-grant", "X");
    const oldScopes = JSON.stringify(["connection:verify"]);
    await fixture.db.batch([
      fixture.db
        .prepare("UPDATE application_requests SET scopes=? WHERE id IN (?,?)")
        .bind(oldScopes, issued.requestId, pending.requestId),
      fixture.db
        .prepare("UPDATE application_authorizations SET scopes=? WHERE id=?")
        .bind(oldScopes, active.context.authorizationId),
    ]);
    expect((await staff("x", pending.consentPath)).status).toBe(403);
    expect((await pending.approve("X")).status).toBe(403);
    expect((await privateApi("token", exchange)).status).toBe(401);
    expect((await privateApi("revoke", active.context, active.token)).status).toBe(200);
    expect((await privateApi("token", active.refresh)).status).toBe(401);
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

function sample(name: string): SharedCustomer {
  return {
    displayName: name,
    companyName: name + " Joinery",
    status: "active",
    version: 0,
    id: "",
    primaryContactId: "new:sample-contact",
    contacts: [
      {
        id: "new:sample-contact",
        displayName: name + " Example",
        email: "synthetic-" + name + "@example.test",
        phone: "+1 (555) 010-1234",
        role: "Buyer",
        status: "active",
      },
    ],
    addresses: [
      {
        id: "new:sample-address",
        addressType: "project_site",
        line1: "101 Example Place",
        line2: "Unit 3",
        city: "Sampleton",
        region: "CA",
        postalCode: "00000",
        country: "US",
        isPrimary: true,
        status: "active",
      },
    ],
  };
}

type Auth = Awaited<ReturnType<typeof connect>>;
type Result = { customer: SharedCustomer; assigned: Record<string, string> };

function directory(a: Auth, action: string, params: object) {
  return privateApi("customers", { ...a.context, action, ...params }, a.token);
}
async function directoryAdmin(id: string, workspace = "X") {
  return connect(id, workspace, fullScopes);
}

async function changes(grant: Auth, cursor: number) {
  const response = await directory(grant, "changes", { cursor });
  expect(response.status).toBe(200);
  return response.json() as Promise<{ cursor: number; ids: string[]; more: boolean }>;
}

async function currentCursor(grant: Auth) {
  let cursor = 0;
  for (;;) {
    const page = await changes(grant, cursor);
    if (!page.more) return page.cursor;
    expect(page.cursor).toBeGreaterThan(cursor);
    cursor = page.cursor;
  }
}

async function add(a: Auth, name: string) {
  const result = await directory(a, "create", {
    customer: sample(name),
    localId: name,
    operationId: name,
    confirmed: true,
  });
  expect(result.status).toBe(200);
  return ((await result.json()) as Result).customer;
}

async function local(path: string, body: object, method = "POST") {
  const req = new Request(origin + "/customers" + path, {
    method,
    headers: { Origin: origin },
    body: JSON.stringify(body),
  });
  staffIdentity.set(req, { email: "x@example.test", native: true, workspaceId: "X" });
  const response = await worker.fetch(req, fixture.env, {} as ExecutionContext);
  expect(response.ok).toBe(true);
  return response.json() as Promise<{
    customer: { id: string };
    contacts: { id: string }[];
    addresses: { id: string }[];
  }>;
}

describe("Authorized customer directory", () => {
  it("rejects incomplete grants and never expands permissions on refresh", async () => {
    const a = await connect("read-blind", "X"),
      b = await directoryAdmin("read-blind-y", "Y");
    const scopes = fullScopes;
    const legacy = { ...a.context };
    // Model a grant that predates directory support, including an unexpired access token.
    await fixture.db
      .prepare("UPDATE application_authorizations SET scopes=? WHERE id=?")
      .bind(JSON.stringify(["connection:verify"]), legacy.authorizationId)
      .run();
    expect((await privateApi("verify", legacy, a.token)).status).toBe(403);
    for (const action of ["search", "get", "batch", "changes", "create", "update"])
      expect((await directory(a, action, {})).status).toBe(403);
    expect((await privateApi("token", { ...a.refresh, scopes })).status).toBe(400);
    const refresh = (await (await privateApi("token", a.refresh)).json()) as {
      accessToken: string;
      scopes: string[];
    };
    expect(refresh.scopes).toEqual(["connection:verify"]);
    expect(
      (await directory({ ...a, token: refresh.accessToken }, "search", { q: "" })).status
    ).toBe(403);

    const pending = await create("read-blind", scopes);
    expect(await (await staff("x", pending.consentPath)).json()).toMatchObject({
      scopes,
      workspaces: [{ id: "X", name: "Workspace X" }],
    });
    expect((await pending.approve("X", "y")).status).toBe(403);
    expect(
      (
        await staff("x", "/consent", {
          requestId: pending.requestId,
          decision: "approve",
          workspaceId: "X",
          scopes: ["connection:verify"],
        })
      ).status
    ).toBe(400);
    expect(
      (await staff("x", "/consent", { requestId: pending.requestId, decision: "cancel" })).status
    ).toBe(200);
    expect((await directory(a, "search", { q: "" })).status).toBe(403);

    const renewed = await directoryAdmin("read-blind");
    expect((await directory(a, "search", { q: "" })).status).toBe(401);
    expect((await directory(renewed, "search", { q: "" })).status).toBe(200);
    expect(await (await privateApi("verify", renewed.context, renewed.token)).json()).toEqual({
      authorizationId: renewed.context.authorizationId,
      workspaceId: "X",
      workspaceName: "Workspace X",
      scopes,
    });
    expect(await (await privateApi("token", renewed.refresh)).json()).toMatchObject({ scopes });
    expect((await staff("x", "/revoke", renewed.context)).status).toBe(200);
    expect((await directory(renewed, "changes", { cursor: 0 })).status).toBe(401);
    expect((await directory(b, "changes", { cursor: 0 })).status).toBe(200);
  });

  it("deduplicates simultaneous creates and rejects changed payloads and ambiguous identities without auto-linking", async () => {
    const a = await directoryAdmin("creates");
    const body = {
      localId: "local-alpha",
      operationId: "op-alpha",
      customer: sample("alpha"),
      confirmed: false,
    };
    const r = await Promise.all([directory(a, "create", body), directory(a, "create", body)]);
    expect(r.map((x) => x.status)).toEqual([200, 200]);
    const [one, two] = await Promise.all(r.map((x) => x.json() as Promise<Result>));
    expect(one).toEqual(two);
    expect(one.customer.id).not.toBe(body.localId);
    expect(one.customer.primaryContactId).toBe(one.assigned["new:sample-contact"]);
    expect(one.customer.addresses[0].id).toBe(one.assigned["new:sample-address"]);
    expect(one.customer.addresses[0].isPrimary).toBe(true);
    expect(one.customer.version).toBeGreaterThan(1);
    expect((await directory(a, "create", { ...body, customer: sample("other") })).status).toBe(409);
    expect(
      await (
        await directory(a, "create", { ...body, operationId: "another-create-attempt" })
      ).json()
    ).toEqual(one);
    const ambiguous = { ...body, localId: "unlinked", operationId: "another-create" };
    expect(await (await directory(a, "create", ambiguous)).json()).toEqual({
      error: "possible_match",
    });
    expect(
      await fixture.db
        .prepare("SELECT count(*) n FROM customers WHERE display_name='alpha'")
        .first("n")
    ).toBe(1);
    expect((await directory(a, "create", { ...ambiguous, confirmed: true })).status).toBe(200);
  });

  it("rejects swapped A/X and B/Y grants, cursors, customers, contacts and addresses on every operation", async () => {
    const a = await directoryAdmin("isolate-a"),
      b = await directoryAdmin("isolate-b", "Y");
    const x = await add(a, "private-x"),
      y = await add(b, "private-y");
    for (const [own, foreign] of [
      [a, b],
      [b, a],
    ]) {
      for (const action of ["get", "search", "changes", "batch", "create", "update"]) {
        expect(
          (await privateApi("customers", { ...foreign.context, action }, own.token)).status
        ).toBe(401);
        expect(
          (await directory(own, action, { workspaceId: foreign.context.workspaceId })).status
        ).toBe(401);
      }
    }
    expect((await directory(a, "get", { id: y.id })).status).toBe(404);
    expect(await (await directory(a, "search", { q: y.displayName })).json()).toEqual({
      items: [],
      more: false,
    });
    expect(await (await directory(b, "batch", { ids: [x.id, y.id] })).json()).toEqual({
      items: [y],
    });
    const changes = (await (await directory(b, "changes", { cursor: 0 })).json()) as {
      ids: string[];
    };
    expect(changes.ids).not.toContain(x.id);
    for (const customer of [
      y,
      { ...x, addresses: y.addresses },
      { ...x, contacts: y.contacts, primaryContactId: y.primaryContactId },
    ]) {
      expect(
        (await directory(a, "update", { localId: "different", operationId: "bad-child", customer }))
          .status
      ).toBe(409);
    }
    expect(await (await directory(a, "get", { id: x.id })).json()).toEqual({
      customer: x,
      localId: "private-x",
    });
    const other = await directoryAdmin("also-authorized-on-X");
    expect(await (await directory(other, "get", { id: x.id })).json()).toEqual({ customer: x });
  });

  it("finds domestic phone candidates with a +1 query before duplicate review", async () => {
    const a = await directoryAdmin("phone-lookup");
    const { customer } = await local("", { workspaceId: "X", displayName: "Local phone fixture" });
    await local("/" + customer.id + "/contacts", {
      displayName: "Phone fixture",
      phone: "(415) 555-0167",
      isPrimary: true,
    });
    const international = await directory(a, "search", { q: "+44 415 555 0167" });
    expect(await international.json()).toEqual({ items: [], more: false });
    const draft = sample("phone-draft");
    draft.contacts[0].phone = "+1 415 555 0167";
    const create = await directory(a, "create", {
      localId: "phone-draft",
      operationId: "phone-attempt",
      customer: draft,
      confirmed: false,
    });
    expect(create.status).toBe(409);
    expect(await create.json()).toEqual({ error: "possible_match" });
    for (const q of ["4155550167", "+1 (415) 555-0167", "14155550167"]) {
      const result = (await (await directory(a, "search", { q })).json()) as {
        items: SharedCustomer[];
      };
      expect(
        result.items.map((row) => row.id),
        q
      ).toEqual([customer.id]);
    }
  });

  it("keeps ambiguous names separate, scoped and stable across read-only lookups", async () => {
    const a = await directoryAdmin("matching-x");
    const b = await directoryAdmin("matching-y", "Y");
    const name = "shared-fixture-label";
    const first = await local("", {
      workspaceId: "X",
      displayName: name,
      companyName: "Fixture Cedar",
    });
    const second = await local("", {
      workspaceId: "X",
      displayName: name,
      companyName: "Fixture Birch",
    });
    const foreign = await add(b, name);
    const lookup = async (q: string) =>
      ((await (await directory(a, "search", { q })).json()) as { items: SharedCustomer[] }).items;
    const matches = await lookup(name);
    expect(matches.map((row) => row.id)).toEqual([first.customer.id, second.customer.id].sort());
    expect(await lookup("fixture cedar")).toEqual([
      matches.find((row) => row.id === first.customer.id),
    ]);
    for (const row of matches) {
      const detail = (await (await directory(a, "get", { id: row.id })).json()) as Result;
      expect(detail.customer).toEqual(row);
    }
    expect((await directory(a, "get", { id: foreign.id })).status).toBe(404);
    expect(await lookup(name)).toEqual(matches);
  });

  it("captures existing staff writes and searches by name, contact, email, formatted phone and street", async () => {
    const a = await directoryAdmin("native");
    const {
      customer: { id },
    } = await local("", {
      workspaceId: "X",
      displayName: "Native Studio",
      companyName: "Topaz Fabrication",
      notes: "private CRM",
      leadSource: "private lead",
    });
    await local("/" + id + "/contacts", {
      displayName: "Synthetic Harper",
      email: "harper@example.test",
      phone: "+1 (650) 555-0199",
      role: "Reviewer",
      marketingEmailPermission: "allowed",
      isPrimary: true,
    });
    await local("/" + id + "/addresses", {
      line1: "101 Bluebell",
      addressType: "billing",
      isPrimary: true,
    });
    for (const q of [
      "native studio",
      "TOPAZ",
      "Harper",
      "harper@example.test",
      "6505550199",
      "Bluebell",
    ]) {
      const result = (await (await directory(a, "search", { q, offset: 0 })).json()) as {
        items: SharedCustomer[];
      };
      expect(result.items.map((row) => row.id)).toContain(id);
      expect(JSON.stringify(result)).not.toMatch(/private CRM|marketing|private lead|allowed/);
    }
    const before = (await (await directory(a, "get", { id })).json()) as Result;
    const diff = (await (await directory(a, "changes", { cursor: 0 })).json()) as {
      cursor: number;
      ids: string[];
    };
    expect(diff.ids).toContain(id);
    await local("/" + id, { displayName: "Renamed studio" }, "PATCH");
    const newer = (await (await directory(a, "changes", { cursor: diff.cursor })).json()) as {
      cursor: number;
      ids: string[];
    };
    expect(newer.ids).toEqual([id]);
    await local(
      "/" + id + "/contacts/" + before.customer.contacts[0].id,
      { role: "Site lead" },
      "PATCH"
    );
    await local(
      "/" + id + "/addresses/" + before.customer.addresses[0].id,
      { addressType: "billing", line1: "202 Bluebell" },
      "PATCH"
    );
    const change = (await (await directory(a, "changes", { cursor: newer.cursor })).json()) as {
      cursor: number;
      ids: string[];
    };
    expect(change.ids).toEqual([id]);
    expect(await (await directory(a, "changes", { cursor: change.cursor })).json()).toEqual({
      cursor: change.cursor,
      ids: [],
      more: false,
    });
    expect(
      (
        await directory(a, "update", {
          localId: "native",
          operationId: "stale",
          customer: before.customer,
        })
      ).status
    ).toBe(409);
    const { customer } = (await (await directory(a, "get", { id })).json()) as Result;
    expect(customer.contacts[0].role).toBe("Site lead");
    expect(customer.addresses[0].line1).toBe("202 Bluebell");
    const changed = { ...customer, status: "completed" };
    const update = { localId: "native", operationId: "native-update", customer: changed };
    const priorActivity = await fixture.db
      .prepare("SELECT count(*) n FROM customer_activities WHERE customer_id=?")
      .bind(id)
      .first("n");
    const confirmed = (await (await directory(a, "update", update)).json()) as Result;
    expect(confirmed.customer.status).toBe("completed");
    expect(
      await fixture.db
        .prepare("SELECT notes,lead_source FROM customers WHERE id=?")
        .bind(id)
        .first()
    ).toEqual({ notes: "private CRM", lead_source: "private lead" });
    expect(
      await fixture.db
        .prepare("SELECT marketing_email_permission FROM contacts WHERE customer_id=?")
        .bind(id)
        .first("marketing_email_permission")
    ).toBe("allowed");
    expect(
      await fixture.db
        .prepare("SELECT count(*) n FROM customer_activities WHERE customer_id=?")
        .bind(id)
        .first("n")
    ).toBe(priorActivity);
    expect(
      await fixture.db
        .prepare(
          "SELECT count(*) n FROM contact_marketing_events WHERE contact_id IN (SELECT id FROM contacts WHERE customer_id=?)"
        )
        .bind(id)
        .first("n")
    ).toBe(1);
    await local("/" + id, { displayName: "Later edit" }, "PATCH");
    expect(await (await directory(a, "update", update)).json()).toEqual(confirmed);
    expect(
      await fixture.db
        .prepare("SELECT display_name FROM customers WHERE id=?")
        .bind(id)
        .first("display_name")
    ).toBe("Later edit");
  });

  it("tracks native archive and restore under the same customer and child IDs", async () => {
    const a = await directoryAdmin("native-lifecycle");
    const source = await add(a, "native-lifecycle");
    const customerPath = "/" + source.id;
    const contactPath = customerPath + "/contacts/" + source.contacts[0].id;
    const addressPath = customerPath + "/addresses/" + source.addresses[0].id;
    const current = async () =>
      ((await (await directory(a, "get", { id: source.id })).json()) as Result).customer;
    await local(contactPath, {}, "DELETE");
    await local(addressPath, {}, "DELETE");
    await local(customerPath, {}, "DELETE");
    const archived = await current();
    expect(archived).toMatchObject({
      id: source.id,
      status: "archived",
      primaryContactId: null,
      contacts: [{ id: source.contacts[0].id, status: "archived" }],
      addresses: [{ id: source.addresses[0].id, status: "archived", isPrimary: false }],
    });
    await local(customerPath, { status: "active" }, "PATCH");
    await local(contactPath, { status: "active", isPrimary: true }, "PATCH");
    await local(addressPath, { status: "active" }, "PATCH");
    const restored = await current();
    expect(restored).toMatchObject({
      id: source.id,
      status: "active",
      primaryContactId: source.primaryContactId,
      contacts: [{ id: source.contacts[0].id, status: "active" }],
      addresses: [{ id: source.addresses[0].id, status: "active", isPrimary: false }],
    });
    expect(restored.version).toBeGreaterThan(archived.version);
    // Retrying an old operation after authorization rotation must acknowledge
    // the original write without reverting later staff edits.
    const renewed = await directoryAdmin("native-lifecycle");
    expect(await add(renewed, "native-lifecycle")).toEqual(source);
    expect(await (await directory(renewed, "get", { id: source.id })).json()).toEqual({
      customer: restored,
      localId: "native-lifecycle",
    });
    expect((await directory(a, "search", { q: "x".repeat(1024 * 1024) })).status).toBe(413);
  });

  it("maps independently identified children, archives and restores them and rejects unsafe writes", async () => {
    const a = await directoryAdmin("lifecycle"),
      customer = await add(a, "lifecycle");
    const update = (customer: object) =>
      directory(a, "update", { localId: "lifecycle", customer, operationId: crypto.randomUUID() });
    const original = customer.contacts[0],
      billing = customer.addresses[0];
    expect((await update({ ...customer, notes: "private" })).status).toBe(400);
    expect(
      (
        await update({
          ...customer,
          contacts: [{ ...original, marketingEmailPermission: "allowed" }],
        })
      ).status
    ).toBe(400);
    const second = { ...original, id: "new:second", role: "Secondary" };
    const next = (await (
      await update({
        ...customer,
        contacts: [original, second],
        primaryContactId: second.id,
        addresses: [
          { ...billing, isPrimary: false },
          { ...billing, id: "new:shipping", line1: "Shipping" },
        ],
      })
    ).json()) as Result;
    expect(next.customer.primaryContactId).toBe(next.assigned["new:second"]);
    expect(next.customer.contacts).toHaveLength(2);
    expect(next.customer.addresses.filter((a) => a.isPrimary).map((a) => a.line1)).toEqual([
      "Shipping",
    ]);
    const archived = (await (
      await update({
        ...next.customer,
        status: "archived",
        primaryContactId: null,
        contacts: [{ ...original, status: "archived" }],
        addresses: [{ ...billing, status: "archived", isPrimary: false }],
      })
    ).json()) as Result;
    expect(archived.customer.contacts).toHaveLength(2);
    expect(archived.customer.addresses).toHaveLength(2);
    expect(archived.customer.contacts.find((c) => c.id === original.id)?.status).toBe("archived");
    expect(archived.customer.addresses.find((a) => a.id === billing.id)?.status).toBe("archived");
    const restored = (await (
      await update({
        ...archived.customer,
        status: "active",
        primaryContactId: original.id,
        contacts: [original],
        addresses: [billing],
      })
    ).json()) as Result;
    expect(restored.customer.primaryContactId).toBe(original.id);
    expect(restored.customer.status).toBe("active");
    expect(restored.customer.addresses.filter((a) => a.isPrimary)).toEqual([billing]);
  });

  it("keeps contact edits consistent across search, get and batch after retries and stale writes", async () => {
    const auth = await directoryAdmin("contact-roundtrip");
    const created = await add(auth, "roundtrip");
    const id = created.id;
    const contact = created.contacts[0];
    const read = async () => {
      const response = await directory(auth, "get", { id });
      expect(response.status).toBe(200);
      const result = (await response.json()) as Result & { localId: string };
      expect(result.localId).toBe("roundtrip");
      return result.customer;
    };
    const checkViews = async (expected: SharedCustomer) => {
      const search = await directory(auth, "search", { q: expected.contacts[0].email, offset: 0 });
      expect(await search.json()).toEqual({ items: [expected], more: false });
      expect(await read()).toEqual(expected);
      expect(await (await directory(auth, "batch", { ids: [id] })).json()).toEqual({
        items: [expected],
      });
    };
    await checkViews(created);
    const update = {
      localId: "roundtrip",
      operationId: "edit-contact",
      customer: { ...created, contacts: [{ ...contact, email: "edited@example.test" }] },
    };
    const saved = (await (await directory(auth, "update", update)).json()) as Result;
    expect(saved.customer.version).toBeGreaterThan(created.version);
    expect(saved.customer.contacts).toEqual(update.customer.contacts);
    await checkViews(saved.customer);
    await local("/" + id + "/contacts/" + contact.id, { email: "staff@example.test" }, "PATCH");
    const current = await read();
    expect(current.version).toBeGreaterThan(saved.customer.version);
    expect(current.contacts).toEqual([{ ...contact, email: "staff@example.test" }]);
    // A retry after a lost response returns the old receipt without undoing the staff edit.
    expect(await (await directory(auth, "update", update)).json()).toEqual(saved);
    const stale = await directory(auth, "update", {
      ...update,
      operationId: "stale-contact",
      customer: saved.customer,
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toEqual({ error: "conflict" });
    await checkViews(current);
  });

  it("recovers a missed contact edit from the saved cursor after expiration, revocation and reconnect", async () => {
    const auth = await directoryAdmin("catchup");
    const { id, contacts, version } = await add(auth, "backlog");
    const cursor = await currentCursor(auth);
    await fixture.db
      .prepare("UPDATE application_access SET expires_at=0 WHERE authorization_id=?")
      .bind(auth.context.authorizationId)
      .run();
    expect((await directory(auth, "changes", { cursor })).status).toBe(401);
    const refresh = await privateApi("token", auth.refresh);
    expect(refresh.status).toBe(200);
    const renewed = {
      ...auth,
      token: ((await refresh.json()) as { accessToken: string }).accessToken,
    };
    expect(await changes(renewed, cursor)).toEqual({ cursor, ids: [], more: false });
    expect((await staff("x", "/revoke", auth.context)).status).toBe(200);
    await local("/" + id + "/contacts/" + contacts[0].id, { role: "Planner" }, "PATCH");
    expect((await directory(renewed, "batch", { ids: [id] })).status).toBe(401);
    expect((await privateApi("token", auth.refresh)).status).toBe(401);
    const replacement = await directoryAdmin("catchup");
    const page = await changes(replacement, cursor);
    expect(page.ids).toEqual([id]);
    expect(page.cursor).toBeGreaterThan(cursor);
    // Retry before committing the cursor, as a worker would after missing the batch response.
    expect(await changes(replacement, cursor)).toEqual(page);
    const batch = await directory(replacement, "batch", { ids: page.ids });
    const { items } = (await batch.json()) as { items: SharedCustomer[] };
    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(id);
    expect(items[0].version).toBeGreaterThan(version);
    expect(items[0].contacts).toEqual([{ ...contacts[0], role: "Planner" }]);
    expect(await changes(replacement, page.cursor)).toEqual({
      cursor: page.cursor,
      ids: [],
      more: false,
    });
  });

  it("serializes concurrent updates and bounds directory and change pages", async () => {
    const a = await directoryAdmin("paging"),
      c = await add(a, "concurrent");
    const replies = await Promise.all(
      ["left", "right"].map((displayName) =>
        directory(a, "update", {
          customer: { ...c, displayName },
          localId: "concurrent",
          operationId: displayName,
        })
      )
    );
    expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
    // Start after prior fixtures and the concurrent write in this workspace.
    const cursor = await currentCursor(a);
    await fixture.db
      .prepare(
        `WITH RECURSIVE pages(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM pages WHERE i<102)
 INSERT INTO customers (workspace_id,id,display_name,created_at,updated_at) SELECT 'X','page-'||i,'Synthetic page','now','now' FROM pages`
      )
      .run();
    const page = async (offset: number) =>
      (await directory(a, "search", { q: "Synthetic page", offset })).json() as Promise<{
        items: SharedCustomer[];
        more: boolean;
      }>;
    const first = await page(0),
      second = await page(15);
    expect(first.more).toBe(true);
    expect(first.items.length).toBe(15);
    expect(new Set([...first.items, ...second.items].map((c) => c.id)).size).toBe(30);
    expect(
      (await directory(a, "batch", { ids: Array.from({ length: 16 }, (_, i) => "page-" + i) }))
        .status
    ).toBe(400);
    const feed = await changes(a, cursor);
    expect(feed.more).toBe(true);
    expect(feed.ids.length).toBe(100);
    const tail = await changes(a, feed.cursor);
    expect(tail.more).toBe(false);
    expect(tail.ids.some((id) => feed.ids.includes(id))).toBe(false);
    // Drain a backlog larger than both page limits without relying on batch ordering.
    const refreshed = new Set<string>();
    for (const { ids } of [feed, tail]) {
      for (let start = 0; start < ids.length; start += 15) {
        const chunk = ids.slice(start, start + 15);
        const response = await directory(a, "batch", { ids: chunk });
        expect(response.status).toBe(200);
        const { items } = (await response.json()) as { items: SharedCustomer[] };
        expect(items.map((item) => item.id).sort()).toEqual(chunk.sort());
        for (const item of items) refreshed.add(item.id);
      }
    }
    expect(refreshed).toEqual(new Set(Array.from({ length: 102 }, (_, i) => "page-" + (i + 1))));
  });
});
