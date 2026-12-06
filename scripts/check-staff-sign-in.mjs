import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

const ui = "https://ops.from-trees.com";
const issuer = "https://signin.from-trees.com";
const request = (url, options) =>
  fetch(url, {
    ...options,
    redirect: "manual",
    signal: AbortSignal.timeout(12000),
  });

async function checkStaged() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token } =
    process.env;
  assert.match(account ?? "", /^[a-f0-9]{32}$/);
  assert.ok(token);
  const bindings = await request(
    `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/ftops-ui/secrets`,
    {
      headers: { Authorization: "Bearer " + token },
    },
  );
  assert.ok(bindings.ok, "Could not verify the staged FTOPS Worker secret");
  const { result } = await bindings.json();
  assert.ok(
    result?.some((entry) => entry.name === "FTOPS_AUTH"),
    "Stage FTOPS_AUTH before deploying the staff UI",
  );

  const callback = ui + "/auth/callback/custos";
  const params = new URLSearchParams({
    client_id: "ftops-web",
    redirect_uri: callback,
    response_type: "code",
    scope: "openid email",
    prompt: "none",
    state: randomBytes(32).toString("base64url"),
    code_challenge: randomBytes(32).toString("base64url"),
    code_challenge_method: "S256",
  });
  const response = await request(issuer + "/authorize?" + params);
  assert.equal(
    response.status,
    303,
    "Register ftops-web and its callback in Custos before deploying",
  );
  const target = new URL(response.headers.get("location"));
  assert.equal(target.origin + target.pathname, callback);
  assert.equal(target.searchParams.get("iss"), issuer);
  assert.equal(target.searchParams.get("state"), params.get("state"));
  assert.equal(target.searchParams.get("error"), "login_required");
  params.set("prompt", "login");
  params.set("login_hint", "ftops-preflight@example.test");
  const hinted = await request(issuer + "/authorize?" + params);
  assert.equal(hinted.status, 200);
  assert.match(
    await hinted.text(),
    /value="ftops-preflight@example\.test"/,
    "Release Custos email prefill support before deploying FTOPS",
  );
}

async function checkPublic() {
  const login = await request(ui + "/");
  assert.equal(login.status, 303);
  assert.ok(login.headers.get("location")?.startsWith("/auth/sign-in?"));
  const auth = await request(ui + "/auth/sign-in", {
    method: "POST",
    headers: { Origin: ui },
    body: new URLSearchParams({ email: "ftops-preflight@example.test" }),
  });
  assert.equal(auth.status, 200);
  const handoff = /<a [^>]*href="([^"]+)"[^>]*>Continue<\/a>/.exec(await auth.text());
  assert.ok(handoff);
  const authorize = new URL(handoff[1].replaceAll("&amp;", "&"));
  assert.equal(authorize.origin + authorize.pathname, issuer + "/authorize");
  assert.equal(authorize.searchParams.get("client_id"), "ftops-web");
  assert.equal(
    authorize.searchParams.get("login_hint"),
    "ftops-preflight@example.test",
  );
  assert.equal((await request(ui + "/api/me")).status, 401);
  assert.equal((await request(ui + "/legal/privacy")).status, 200);
}

if (process.argv[2] === "staged") await checkStaged();
else if (process.argv[2] === "public") {
  for (let i = 0; ; i++) {
    try {
      await checkPublic();
      break;
    } catch (error) {
      if (i === 23) throw error;
      await delay(5000);
    }
  }
} else throw Error("Expected staged or public");
