import { base64url, createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from "jose";

const origin = "https://ops.from-trees.com";
const issuer = "https://signin.from-trees.com";
const week = 604800;
const flowCookie = "__Host-ftops-login";
const sessionCookie = "__Host-ftops-session";
const now = () => Math.floor(Date.now() / 1000);
const utf8 = (value: string) => new TextEncoder().encode(value);
const random = () => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
const own = <T>(object: Record<string, T>, key: string) =>
  Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined;

type Provider = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
  clientId: string;
  clientSecret: string;
  identities: Record<string, string>;
};
type WorkspaceProvider = Provider & { label: string };
type AuthConfig = {
  sessionKey: string;
  custos: Pick<Provider, "clientSecret" | "identities">;
  workspaces?: Record<string, WorkspaceProvider>;
};
export type StaffIdentity = { email: string; workspaceId?: string };

function config(raw: string): AuthConfig {
  return JSON.parse(raw) as AuthConfig;
}

function provider(settings: AuthConfig, workspaceId: string) {
  if (workspaceId === "") {
    return {
      ...settings.custos,
      issuer,
      clientId: "ftops-web",
      authorizationEndpoint: issuer + "/authorize",
      tokenEndpoint: issuer + "/token",
      jwksUri: issuer + "/jwks",
    };
  }
  return own(settings.workspaces ?? {}, workspaceId);
}

function https(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw Error();
  return url;
}

function mapping(provider: Provider, subject: string) {
  const email = own(provider.identities, subject);
  return typeof email === "string" && /^[^@\s,]+@[^@\s,]+$/.test(email) ? email : undefined;
}

function cookie(request: Request, name: string) {
  const matches = (request.headers.get("cookie") ?? "")
    .split(";")
    .map((value) => value.trim())
    .filter((value) => value.startsWith(name + "="));
  return matches.length === 1 && matches[0].length < 4096 ? matches[0].slice(name.length + 1) : "";
}

function setCookie(name: string, value: string, age: number) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${age}`;
}

async function key(settings: AuthConfig, purpose: string) {
  const bytes = new Uint8Array(base64url.decode(settings.sessionKey));
  if (bytes.length !== 32) throw Error();
  const material = await crypto.subtle.importKey("raw", bytes, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: utf8(origin), info: utf8(purpose) },
      material,
      256
    )
  );
}

async function seal(
  settings: AuthConfig,
  name: string,
  data: Record<string, unknown>,
  exp: number
) {
  const encrypted = await new EncryptJWT(data)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setExpirationTime(exp)
    .encrypt(await key(settings, name));
  return setCookie(name, encrypted, Math.max(0, exp - now()));
}

async function open(request: Request, settings: AuthConfig, name: string) {
  const token = cookie(request, name);
  if (!token) return null;
  return (
    await jwtDecrypt(token, await key(settings, name), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
      requiredClaims: ["exp"],
    })
  ).payload;
}

export async function staffIdentity(request: Request, raw: string): Promise<StaffIdentity | null> {
  try {
    const settings = config(raw);
    const session = await open(request, settings, sessionCookie);
    if (!session || typeof session.workspace !== "string" || !session.sub) return null;
    const rp = provider(settings, session.workspace);
    if (!rp || rp.issuer !== session.iss || rp.clientId !== session.client) return null;
    const email = mapping(rp, session.sub);
    return email && email === session.localEmail
      ? { email, workspaceId: session.workspace || undefined }
      : null;
  } catch {
    return null;
  }
}

function redirect(location: string, ...cookies: string[]) {
  const headers = new Headers({ Location: location, "Referrer-Policy": "no-referrer" });
  for (const entry of cookies) headers.append("Set-Cookie", entry);
  return new Response(null, { status: 303, headers });
}

function escape(value: string) {
  return value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[char];
  });
}

function page(title: string, content: string, status = 200) {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · FTOPS</title><main><h1>${title}</h1>${content}</main></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy":
          "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        "Referrer-Policy": "same-origin",
      },
    }
  );
}

function returnPath(value: string | null) {
  if (
    !value ||
    value.length > 1000 ||
    !value.startsWith("/") ||
    value.startsWith("//") ||
    value.includes("\\")
  )
    return "/";
  const url = new URL(value, origin);
  return url.origin === origin && !/^\/(?:auth|api)(?:\/|$)/.test(url.pathname)
    ? url.pathname + url.search
    : "/";
}

function callback(workspace: string) {
  return `${origin}/auth/callback/${workspace || "custos"}`;
}

export async function signIn(request: Request, raw: string) {
  const url = new URL(request.url);
  const path = url.pathname;
  try {
    const settings = config(raw);
    if (path === "/auth/sign-out") {
      if (request.method === "POST" && request.headers.get("origin") === origin) {
        return redirect(
          "/auth/signed-out",
          setCookie(sessionCookie, "", 0),
          setCookie(flowCookie, "", 0)
        );
      }
      if (request.method === "GET")
        return page("Sign out of FTOPS", '<form method="post"><button>Sign out</button></form>');
      return page("Sign-out denied", '<a href="/">Return to FTOPS</a>', 403);
    }
    if (request.method !== "GET") return new Response(null, { status: 405 });
    if (path === "/auth/signed-out")
      return page("Signed out of FTOPS", '<a href="/auth/sign-in?fresh=1">Sign in</a>');
    if (path === "/auth/sign-in") {
      const query = new URLSearchParams({ next: returnPath(url.searchParams.get("next")) });
      if (url.searchParams.get("fresh") === "1") query.set("fresh", "1");
      const options = Object.entries(settings.workspaces ?? {}).map(
        ([id, item]) =>
          `<li><a href="/auth/start/${encodeURIComponent(id)}?${escape(String(query))}">${escape(item.label)}</a></li>`
      );
      return page(
        "Sign in to FTOPS",
        `<ul><li><a href="/auth/start/custos?${escape(String(query))}">Sign in with Custos</a></li>${options.join("")}</ul>`
      );
    }
    const match = /^\/auth\/(start|callback)\/([A-Za-z0-9_-]{1,128})$/.exec(path);
    if (!match) return new Response(null, { status: 404 });
    const [, step, id] = match;
    const workspace = id === "custos" ? "" : id;
    const rp = provider(settings, workspace);
    if (!rp || !rp.clientId || !rp.clientSecret) throw Error();
    https(rp.issuer);
    const redirectUri = callback(workspace);
    if (step === "start") {
      const state = random(),
        nonce = random(),
        verifier = random();
      const challenge = base64url.encode(
        new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(verifier)))
      );
      const authorization = https(rp.authorizationEndpoint);
      const params = new URLSearchParams({
        client_id: rp.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        scope: "openid email",
        state,
        nonce,
        code_challenge: challenge,
        code_challenge_method: "S256",
        max_age: String(week),
        ...(url.searchParams.get("fresh") === "1" ? { prompt: "login" } : {}),
      });
      params.forEach((value, name) => authorization.searchParams.set(name, value));
      const login = await seal(
        settings,
        flowCookie,
        {
          state,
          nonce,
          verifier,
          workspace,
          issuer: rp.issuer,
          client: rp.clientId,
          next: returnPath(url.searchParams.get("next")),
        },
        now() + 600
      );
      return redirect(authorization.href, login);
    }

    const flow = await open(request, settings, flowCookie);
    const args = url.searchParams;
    const code = args.get("code");
    if (
      !flow ||
      flow.workspace !== workspace ||
      flow.issuer !== rp.issuer ||
      flow.client !== rp.clientId ||
      args.has("error") ||
      !code ||
      code.length > 2048 ||
      args.get("state") !== flow.state ||
      ["code", "state"].some((name) => args.getAll(name).length !== 1) ||
      args.getAll("iss").length > 1 ||
      (args.has("iss") ? args.get("iss") !== rp.issuer : !workspace) ||
      typeof flow.verifier !== "string" ||
      typeof flow.next !== "string"
    )
      throw Error();
    const result = await fetch(https(rp.tokenEndpoint), {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
      headers: {
        Authorization:
          "Basic " +
          btoa(encodeURIComponent(rp.clientId) + ":" + encodeURIComponent(rp.clientSecret)),
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: flow.verifier,
      }),
    });
    if (!result.ok) throw Error();
    const { id_token } = (await result.json()) as { id_token?: string };
    if (!id_token || id_token.length > 8192) throw Error();
    const keys = createRemoteJWKSet(https(rp.jwksUri), { timeoutDuration: 5000 });
    const { payload } = await jwtVerify(id_token, keys, {
      issuer: rp.issuer,
      audience: rp.clientId,
      algorithms: ["RS256"],
      maxTokenAge: 300,
      requiredClaims: ["sub", "iat", "exp", "nonce", "email", "email_verified", "auth_time"],
    });
    const authTime = payload.auth_time;
    if (
      !payload.sub ||
      payload.aud !== rp.clientId ||
      payload.nonce !== flow.nonce ||
      typeof payload.email !== "string" ||
      !payload.email ||
      payload.email_verified !== true ||
      typeof authTime !== "number" ||
      !Number.isSafeInteger(authTime) ||
      authTime > now() ||
      authTime + week <= now()
    )
      throw Error();
    const localEmail = mapping(rp, payload.sub);
    if (!localEmail) throw Error();
    const session = await seal(
      settings,
      sessionCookie,
      {
        sub: payload.sub,
        iss: rp.issuer,
        client: rp.clientId,
        workspace,
        localEmail,
      },
      authTime + week
    );
    return redirect(returnPath(flow.next), session, setCookie(flowCookie, "", 0));
  } catch {
    const denied = page("Sign-in denied", '<a href="/auth/sign-in">Try again</a>', 403);
    denied.headers.append("Set-Cookie", setCookie(flowCookie, "", 0));
    return denied;
  }
}
