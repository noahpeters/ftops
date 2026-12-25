import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const code = await build({
  stdin: {
    contents:
      'export * from "./src/features/integrations/applicationProtocol"; export * from "./src/worker/apiProxy"',
    resolveDir: process.cwd(),
  },
  platform: "node",
  bundle: true,
  format: "esm",
  write: false,
});
const { callbackUrl, supported, permissions, handleApiProxyRequest } = await import(
  "data:text/javascript;base64," + Buffer.from(code.outputFiles[0].contents).toString("base64")
);

test("consent requires the full customer connection and validates callbacks", () => {
  assert.ok(!supported(["connection:verify"]));
  const full = [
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
  assert.ok(supported(full));
  assert.ok(!supported(["connection:verify", "customers:sync"]));
  for (const scope of full) assert.ok(!supported(full.filter((s) => s !== scope)));
  assert.ok(!supported([...full, "staff:admin"]));
  assert.match(permissions(full), /Publish customer events/);
  assert.match(permissions(full), /Upload event attachments/);
  assert.match(permissions(full), /retract this application/);
  assert.ok(!supported(["customers:sync"]));
  assert.ok(!supported(["connection:verify", "customers:sync", "admin"]));
  assert.equal(permissions(["connection:verify"]), "Verify the connection");
  assert.match(permissions(["connection:verify", "customers:sync"]), /create and update customers/);
  assert.ok(!supported(["connection:verify", "unrequested"]));
  assert.ok(!supported([]));
  const callback = "https://external.example.test/return?state=s";
  assert.equal(callbackUrl(callback + "&code=demo", true), callback + "&code=demo");
  assert.equal(
    callbackUrl(callback + "&error=access_denied", false),
    callback + "&error=access_denied"
  );
  for (const invalid of [
    callback,
    callback + "&code=demo&access_token=demo",
    callback + "&error=access_denied",
    callback + "&code=test#token",
    "javascript:alert(1)?state=s&code=test",
    "http://example.test?state=s&code=test",
    "https://example.test?code=demo",
  ])
    assert.throws(() => callbackUrl(invalid, true));
});

test("only the verified staff binding can dispatch grant requests, without spoofed headers or cross-origin mutations", async () => {
  const origin = "https://ops.example.test";
  const identity = { email: "admin@example.test", workspaceId: "X" };
  const forwarded = [];
  const env = {
    STAFF_API: {
      fetch: async (request) => {
        forwarded.push(request);
        return Response.json({ ok: true });
      },
    },
  };
  const request = (path, method = "GET", source = origin) =>
    new Request(origin + "/api/integrations/applications" + path, {
      method,
      headers: {
        origin: source,
        "x-debug-user-email": "spoof@example.test",
        "x-ftops-staff-workspace": "Y",
      },
    });
  assert.equal((await handleApiProxyRequest(request(""), env)).status, 401);
  assert.equal(
    (
      await handleApiProxyRequest(
        request("/consent", "POST", "https://other.example.test"),
        env,
        identity
      )
    ).status,
    403
  );
  for (const [path, method] of [
    ["/customer-access", "POST"],
    ["/revoke", "GET"],
    ["", "DELETE"],
    ["", "PATCH"],
    ["/sync", "POST"],
    ["/token", "POST"],
  ])
    assert.equal((await handleApiProxyRequest(request(path, method), env, identity)).status, 403);
  assert.equal(forwarded.length, 0);
  for (const [path, method] of [
    ["?workspaceId=X", "GET"],
    ["/consent?requestId=test", "GET"],
    ["/consent", "POST"],
    ["/revoke", "POST"],
  ]) {
    const response = await handleApiProxyRequest(request(path, method), env, identity);
    assert.equal(response.status, 200);
    const sent = forwarded.at(-1);
    assert.equal(sent.url, "http://internal/integrations/applications" + path);
    assert.equal(sent.headers.get("x-ftops-staff-email"), identity.email);
    assert.equal(sent.headers.get("x-ftops-staff-workspace"), "X");
    assert.equal(sent.headers.get("x-debug-user-email"), null);
  }
});
