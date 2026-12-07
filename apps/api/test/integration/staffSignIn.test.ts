import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { base64url, SignJWT, exportJWK, generateKeyPair } from "jose";
import { Miniflare } from "miniflare";
import { expect, it } from "vitest";

const origin = "https://ops.from-trees.com";
const custosIssuer = "https://signin.from-trees.com";
const workspaceIssuer = "https://workspace.example.com";
const configuredIssuer = "https://identity.example.com";

it("signs staff in through Custos or a workspace provider and scopes the private FTOPS API", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "synthetic" };
  const email = "existing@example.com";
  const clientSecret = "synthetic-client-secret";
  const sessionKey = base64url.encode(new Uint8Array(randomBytes(32)));
  const workspaceLink = base64url.encode(new Uint8Array(randomBytes(32)));
  const identities = { member: email };
  const settings = {
    sessionKey,
    custos: { clientSecret, identities },
    workspaces: {
      [workspaceLink]: {
        workspaceId: "team_one",
        issuer: workspaceIssuer,
        authorizationEndpoint: workspaceIssuer + "/authorize",
        tokenEndpoint: workspaceIssuer + "/token",
        jwksUri: workspaceIssuer + "/jwks",
        clientId: "team-one",
        clientSecret,
        identities,
      },
    },
  };
  const directory = mkdtempSync(join(tmpdir(), "ftops-staff-api-"));
  let api: string;
  let ui: string;
  const uiRoot = resolve("../ui");
  const env = { ...process.env, WRANGLER_SEND_METRICS: "false" };
  try {
    execFileSync(
      "../../node_modules/.bin/wrangler",
      ["deploy", "--dry-run", "--outdir", directory],
      { env }
    );
    api = readFileSync(join(directory, "production.js"), "utf8");
    execFileSync("npm", ["run", "build"], { cwd: uiRoot, env, stdio: ["ignore", "pipe", "pipe"] });
    execFileSync(
      "../../node_modules/.bin/wrangler",
      ["deploy", "--dry-run", "--outdir", directory],
      { cwd: uiRoot, env }
    );
    ui = readFileSync(join(directory, "worker.deploy.js"), "utf8");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  let tokenClaims: Record<string, unknown> = {};
  let authorization = new URL(origin);
  let tokenRequests = 0;
  const mf = new Miniflare({
    workers: [
      {
        name: "ui",
        modules: [{ type: "ESModule", path: "ui.js", contents: ui }],
        compatibilityFlags: ["nodejs_compat"],
        assets: {
          directory: join(uiRoot, "build/client"),
          binding: "ASSETS",
          routerConfig: { has_user_worker: true },
        },
        compatibilityDate: "2026-01-01",
        bindings: { FTOPS_AUTH: JSON.stringify(settings), FTOPS_REQUIRE_AUTH: "true" },
        serviceBindings: { STAFF_API: { name: "api", entrypoint: "StaffApi" } },
        outboundService: async (request) => {
          const url = new URL(request.url);
          if (url.pathname === "/jwks") return Response.json({ keys: [jwk] });
          tokenRequests += 1;
          expect(url.origin).toBe(authorization.origin);
          const form = new URLSearchParams(await request.text());
          expect(form.get("redirect_uri")).toBe(authorization.searchParams.get("redirect_uri"));
          expect(createHash("sha256").update(form.get("code_verifier")!).digest("base64url")).toBe(
            authorization.searchParams.get("code_challenge")
          );
          expect(request.headers.get("authorization")).toBe(
            "Basic " + btoa(authorization.searchParams.get("client_id") + ":" + clientSecret)
          );
          const now = Math.floor(Date.now() / 1000);
          const id_token = await new SignJWT({
            iss: url.origin,
            aud: authorization.searchParams.get("client_id")!,
            sub: "member",
            email: "verified-primary@example.com",
            email_verified: true,
            nonce: authorization.searchParams.get("nonce"),
            iat: now,
            exp: now + 300,
            auth_time: now - 60,
            ...tokenClaims,
          })
            .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
            .sign(privateKey);
          return Response.json({ id_token });
        },
      },
      {
        name: "api",
        modules: true,
        script: api,
        compatibilityDate: "2026-01-01",
        compatibilityFlags: ["nodejs_compat"],
        d1Databases: ["DB"],
        bindings: { WORKSPACE_OIDC_ENCRYPTION_KEY: sessionKey, APP_BASE_URL: origin },
        outboundService: async (request) => {
          expect(request.url).toBe(configuredIssuer + "/.well-known/openid-configuration");
          return Response.json({
            issuer: configuredIssuer,
            authorization_endpoint: configuredIssuer + "/authorize",
            token_endpoint: configuredIssuer + "/token",
            jwks_uri: configuredIssuer + "/jwks",
            code_challenge_methods_supported: ["S256"],
          });
        },
      },
    ],
  });
  try {
    const db = await mf.getD1Database("DB", "api");
    await db.exec(
      "CREATE TABLE users (workspace_id TEXT,email TEXT,workspace_admin INTEGER,system_admin INTEGER, ops_enabled INTEGER NOT NULL DEFAULT 1);"
    );
    const enrollmentMigration = readFileSync("migrations/0048_custos_staff_links.sql", "utf8");
    for (const statement of enrollmentMigration.match(/\s*CREATE TRIGGER\b[\s\S]*?END;|[^;]+;/g) ??
      []) {
      await db.prepare(statement.trim()).run();
    }
    await db
      .prepare(
        "INSERT INTO users (workspace_id,email,workspace_admin,system_admin) VALUES ('team_one', ?, 1, 1), ('team_two', ?, 0, 0)"
      )
      .bind(email, email)
      .run();
    await db.exec("CREATE TABLE workspaces (id TEXT PRIMARY KEY, name TEXT);");
    await db.exec(
      "INSERT INTO workspaces VALUES ('team_one','Team One'),('team_two','Team Two'),('unrelated','Private Company')"
    );
    const settingsMigration = readFileSync("migrations/0049_workspace_staff_sign_in.sql", "utf8");
    for (const statement of settingsMigration.split(";").filter((line) => line.trim())) {
      await db.prepare(statement.trim()).run();
    }
    await db.exec(
      "INSERT INTO workspace_staff_sign_in(workspace_id, mode, revision) VALUES('team_two', 'custos', 'test')"
    );
    const request = (path: string, init?: Parameters<Miniflare["dispatchFetch"]>[1]) =>
      mf.dispatchFetch(origin + path, { redirect: "manual", ...init });
    const cookies = (response: Awaited<ReturnType<typeof request>>, name: string) => ({
      cookie: response.headers
        .getSetCookie()
        .find((entry) => entry.startsWith(name + "="))!
        .split(";")[0],
    });
    const post = (
      path: string,
      body: Record<string, string>,
      headers: Record<string, string> = {}
    ) =>
      request(path, {
        method: "POST",
        headers: { origin, ...headers },
        body: new URLSearchParams(body),
      });
    async function follow(response: Awaited<ReturnType<typeof request>>) {
      if (response.status === 200) {
        const html = await response.text();
        expect(html).toContain('http-equiv="refresh"');
        const href = /<a [^>]*href="([^"]+)"[^>]*>Continue<\/a>/.exec(html)?.[1];
        authorization = new URL(href!.replaceAll("&amp;", "&"));
      } else {
        expect(response.status).toBe(303);
        authorization = new URL(response.headers.get("location")!);
      }
      return cookies(response, "__Host-ftops-login");
    }
    function finish(
      id: string,
      headers: Record<string, string>,
      extra: Record<string, string> = {}
    ) {
      const params = new URLSearchParams({
        code: "fixture-code",
        state: authorization.searchParams.get("state")!,
        iss: authorization.origin,
        ...extra,
      });
      return request("/auth/callback/" + id + "?" + params, { headers });
    }
    const home = await request("/tasks");
    expect(home.status).toBe(303);
    const login = await request(home.headers.get("location")!);
    const signInPage = await login.text();
    expect(signInPage).toContain("Email address");
    expect(login.headers.get("content-security-policy")).toContain("style-src 'self'");
    expect(login.headers.get("content-security-policy")).toContain("form-action 'self'");
    expect(signInPage).not.toContain("<script");
    const stylesheet = /<link rel="stylesheet" href="(\/assets\/[^"]+\.css)"/.exec(signInPage)?.[1];
    expect(stylesheet).toBeDefined();
    const css = await request(stylesheet!);
    expect(css.status).toBe(200);
    expect(css.headers.get("content-type")).toContain("text/css");
    expect((await request("/auth/screen")).status).toBe(404);
    const invalid = await post("/auth/sign-in", { email: "invalid", next: "/tasks" });
    expect(invalid.status).toBe(400);
    expect(await invalid.text()).toContain("Enter a valid email address.");
    for (const privateValue of [
      "team_one",
      "Team One",
      "Private Company",
      workspaceIssuer,
      workspaceLink,
    ]) {
      expect(signInPage).not.toContain(privateValue);
    }
    expect((await request("/auth/choose")).status).toBe(403);
    expect((await request("/auth/start/" + workspaceLink)).status).toBe(404);
    const accessHeaders = {
      "cf-access-authenticated-user-email": email,
      "x-ftops-staff-email": email,
    };
    expect((await request("/api/me", { headers: accessHeaders })).status).toBe(401);
    const native = await follow(await post("/auth/sign-in", { email, next: "/tasks" }));
    expect(authorization.origin).toBe(custosIssuer);
    expect(authorization.searchParams.get("login_hint")).toBe(email);
    expect((await finish(workspaceLink, native)).status).toBe(403);
    expect((await finish("custos", native, { state: "wrong" })).status).toBe(403);
    expect(tokenRequests).toBe(0);
    const routed = await finish("custos", native);
    expect(routed.headers.get("location")).toBe("/auth/choose");
    const chooser = cookies(routed, "__Host-ftops-choose");
    const names = await (await request("/auth/choose", { headers: chooser })).text();
    expect(names).toMatch(/<select[^>]*name="workspace"[^>]*>.*Team One.*Team Two.*<\/select>/s);
    expect(names).not.toContain("Private Company");
    expect((await post("/auth/choose", { workspace: "unrelated" }, chooser)).status).toBe(403);
    await follow(await post("/auth/choose", { workspace: "team_one" }, chooser));
    expect(authorization.origin).toBe(workspaceIssuer);
    const signed = await post("/auth/choose", { workspace: "team_two" }, chooser);
    expect(signed.status).toBe(303);
    expect(signed.headers.get("location")).toBe("/tasks?workspace=team_two");
    const nativeCookie = signed.headers
      .getSetCookie()
      .find((entry) => entry.startsWith("__Host-ftops-session="))!;
    expect(Number(/Max-Age=(\d+)/.exec(nativeCookie)?.[1])).toBeLessThanOrEqual(604740);
    const nativeHeaders = cookies(signed, "__Host-ftops-session");
    const nativeActor = await (await request("/api/me", { headers: nativeHeaders })).json();
    expect(nativeActor).toMatchObject({ email, isSystemAdmin: false, workspaceIds: ["team_two"] });
    expect((await post("/api/workspaces", {}, nativeHeaders)).status).toBe(403);

    await db.exec("UPDATE users SET system_admin=1 WHERE workspace_id='team_two'");
    expect(await (await request("/api/me", { headers: nativeHeaders })).json()).toMatchObject({
      email,
      isSystemAdmin: true,
      workspaceIds: ["team_two"],
    });
    expect((await post("/api/workspaces", {}, nativeHeaders)).status).toBe(400);

    await db.exec("UPDATE users SET ops_enabled=0 WHERE workspace_id='team_two'");
    expect((await request("/api/me", { headers: nativeHeaders })).status).toBe(403);
    await db.exec("UPDATE users SET ops_enabled=1, system_admin=0 WHERE workspace_id='team_two'");

    await db.exec("DELETE FROM workspaces WHERE id='team_two'");
    const single = await follow(await post("/auth/sign-in", { email, next: "/tasks" }));
    const workspace = await follow(await finish("custos", single));
    expect(authorization.origin).toBe(workspaceIssuer);
    expect(authorization.searchParams.get("login_hint")).toBe(email);
    expect(authorization.searchParams.get("redirect_uri")).toBe(
      origin + "/auth/callback/" + workspaceLink
    );
    tokenClaims = { iss: custosIssuer };
    expect((await finish(workspaceLink, workspace)).status).toBe(403);
    tokenClaims = {};
    const member = await finish(workspaceLink, workspace);
    expect(member.status).toBe(303);
    expect(member.headers.get("location")).toBe("/tasks?workspace=team_one");
    const headers = {
      cookie: member.headers
        .getSetCookie()
        .find((entry) => entry.startsWith("__Host-ftops-session="))!
        .split(";")[0],
      "x-ftops-staff-workspace": "team_two",
      "x-ftops-staff-email": "spoof@example.com",
      "x-ftops-staff-native": "true",
    };
    const actor = await (await request("/api/me", { headers })).json();
    expect(actor).toMatchObject({
      email,
      isSystemAdmin: false,
      workspaceIds: ["team_one"],
      workspaceAdminIds: ["team_one"],
    });
    await db.exec("INSERT INTO workspaces VALUES ('team_two','Team Two')");
    expect((await request("/api/workspaces/team_two", { headers })).status).toBe(403);
    expect((await request("/api/events", { headers })).status).toBe(403);
    expect(
      (
        await request("/api/projects", {
          method: "POST",
          headers: { ...headers, origin: "https://other.example" },
        })
      ).status
    ).toBe(403);
    await db.exec("DELETE FROM users WHERE workspace_id='team_one'");
    expect((await request("/api/me", { headers })).status).toBe(403);
    const out = await request("/auth/sign-out", {
      method: "POST",
      headers: { ...headers, origin },
    });
    expect(out.status).toBe(303);
    expect(out.headers.get("location")).toBe("/auth/signed-out");
    expect(
      out.headers
        .getSetCookie()
        .some((entry) => entry.startsWith("__Host-ftops-session=;") && entry.endsWith("Max-Age=0"))
    ).toBe(true);

    await db.exec(
      "INSERT INTO workspace_staff_sign_in(workspace_id, mode, revision) VALUES('team_two', 'custos', 'test') ON CONFLICT DO NOTHING"
    );
    const employee = "operator@example.com";
    await db
      .prepare(
        "INSERT INTO users (workspace_id,email,workspace_admin,system_admin) VALUES ('team_two', ?, 1, 0)"
      )
      .bind(employee)
      .run();
    async function nativeLogin(sub: string, verified: string, emailVerified = true) {
      tokenClaims = { sub, email: verified, email_verified: emailVerified };
      const flow = await follow(await post("/auth/sign-in", { email: verified, next: "/tasks" }));
      return finish("custos", flow);
    }
    expect((await nativeLogin("outsider", "outsider@example.com")).status).toBe(403);
    expect((await nativeLogin("rejected", employee, false)).status).toBe(403);
    expect((await nativeLogin("reserved", email)).status).toBe(403);
    const enrollment = await nativeLogin("known-staff-subject", employee);
    expect(enrollment.status).toBe(303);
    expect(enrollment.headers.get("location")).toBe("/tasks?workspace=team_two");
    expect((await nativeLogin("another-subject", employee)).status).toBe(403);
    const renamed = await nativeLogin("known-staff-subject", "another-primary@example.com");
    expect(renamed.status).toBe(303);
    const staffHeaders = cookies(renamed, "__Host-ftops-session");
    const enrolled = await (await request("/api/me", { headers: staffHeaders })).json();
    expect(enrolled).toMatchObject({
      email: employee,
      isSystemAdmin: false,
      workspaceIds: ["team_two"],
      workspaceAdminIds: ["team_two"],
    });
    await db.prepare("DELETE FROM users WHERE email = ?").bind(employee).run();
    expect((await request("/api/me", { headers: staffHeaders })).status).toBe(401);
    expect(
      await db
        .prepare("SELECT email FROM custos_staff_links WHERE subject = 'known-staff-subject'")
        .first()
    ).toBeNull();
    // A later membership with the same email cannot revive the old browser session.
    await db
      .prepare(
        "INSERT INTO users (workspace_id,email,workspace_admin,system_admin) VALUES ('team_two', ?, 0, 0)"
      )
      .bind(employee)
      .run();
    expect((await request("/api/me", { headers: staffHeaders })).status).toBe(401);

    await db.prepare("UPDATE users SET workspace_admin=1 WHERE email=?").bind(employee).run();
    const freshNative = await nativeLogin("employee-fresh", employee);
    const adminHeaders = cookies(freshNative, "__Host-ftops-session");
    const settingsPath = "/api/workspaces/team_two/staff-sign-in";
    const writeSettings = (mode: string, headers: Record<string, string>) =>
      request(settingsPath, {
        method: "PUT",
        headers: { ...headers, origin, "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          oidc: { issuer: configuredIssuer, clientId: "workspace-managed", clientSecret },
        }),
      });
    expect((await writeSettings("oidc", {})).status).toBe(401);
    const configured = await writeSettings("oidc", adminHeaders);
    expect(configured.status).toBe(200);
    const safeSettings = await configured.text();
    expect(safeSettings).not.toContain(clientSecret);
    expect(JSON.parse(safeSettings)).toMatchObject({
      mode: "oidc",
      oidc: { issuer: configuredIssuer, hasSecret: true },
    });
    expect(
      (
        await db
          .prepare(
            "SELECT configuration FROM workspace_staff_sign_in WHERE workspace_id='team_two'"
          )
          .first<{ configuration: string }>()
      )?.configuration
    ).not.toContain(clientSecret);
    expect((await request("/api/me", { headers: adminHeaders })).status).toBe(401);
    const configuredRoute = new URL(JSON.parse(safeSettings).callback).pathname.split("/").at(-1)!;
    const external = await follow(
      await post("/auth/sign-in", { email: employee, next: "/tasks?workspace=team_two" })
    );
    expect(authorization.origin).toBe(configuredIssuer);
    expect(authorization.searchParams.get("login_hint")).toBe(employee);
    tokenClaims = { sub: "company-staff", email: employee.toUpperCase(), email_verified: true };
    const externalSession = await finish(configuredRoute, external);
    expect(externalSession.headers.get("location")).toBe("/tasks?workspace=team_two");
    const externalHeaders = cookies(externalSession, "__Host-ftops-session");
    expect(await (await request("/api/me", { headers: externalHeaders })).json()).toMatchObject({
      email: employee,
      isSystemAdmin: false,
      workspaceIds: ["team_two"],
      workspaceAdminIds: ["team_two"],
    });
    expect((await request("/api/workspaces/team_one", { headers: externalHeaders })).status).toBe(
      403
    );
    expect((await writeSettings("custos", externalHeaders)).status).toBe(200);
    expect((await request("/api/me", { headers: externalHeaders })).status).toBe(401);
  } finally {
    await mf.dispose();
  }
});
