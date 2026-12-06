import { base64url, createRemoteJWKSet, EncryptJWT, jwtDecrypt, jwtVerify } from "jose";

const origin = "https://ops.from-trees.com";
const issuer = "https://signin.from-trees.com";
const week = 604800;
const flowCookie = "__Host-ftops-login";
const chooseCookie = "__Host-ftops-choose";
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
type WorkspaceProvider = Provider & { workspaceId: string };
type AuthConfig = {
  sessionKey: string;
  custos: Pick<Provider, "clientSecret"> & { identities?: Record<string, string> };
  workspaces?: Record<string, WorkspaceProvider>;
};
export type StaffIdentity = { email: string; workspaceId?: string; native?: boolean };
type StaffApi = { fetch: typeof fetch };
type Membership = { id: string; name: string };
type Discovery = {
  email: string;
  subject: string;
  authTime: number;
  next: string;
};
type OAuthFlow = {
  state: string;
  nonce: string;
  verifier: string;
  routeId: string;
  issuer: string;
  client: string;
  next: string;
  workspace: string | null;
  localEmail?: string;
};

function config(raw: string): AuthConfig {
  return JSON.parse(raw) as AuthConfig;
}

function provider(
  settings: AuthConfig,
  routeId: string
): (Provider & { workspaceId?: string }) | undefined {
  if (routeId === "custos") {
    return {
      ...settings.custos,
      identities: settings.custos.identities ?? {},
      issuer,
      clientId: "ftops-web",
      authorizationEndpoint: issuer + "/authorize",
      tokenEndpoint: issuer + "/token",
      jwksUri: issuer + "/jwks",
    };
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(routeId)) return undefined;
  const workspace = own(settings.workspaces ?? {}, routeId);
  return workspace?.workspaceId ? workspace : undefined;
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

export async function staffIdentity(
  request: Request,
  raw: string,
  api?: StaffApi
): Promise<StaffIdentity | null> {
  try {
    const settings = config(raw);
    const session = await open(request, settings, sessionCookie);
    if (
      !session ||
      typeof session.routeId !== "string" ||
      typeof session.workspace !== "string" ||
      !session.sub
    )
      return null;
    const rp = provider(settings, session.routeId);
    if (
      !rp ||
      rp.issuer !== session.iss ||
      rp.clientId !== session.client ||
      routeForWorkspace(settings, session.workspace) !== session.routeId
    )
      return null;
    const email =
      session.routeId === "custos"
        ? await custosEmail(settings, session.sub, api)
        : mapping(rp, session.sub);
    return email && email === session.localEmail
      ? { email, workspaceId: session.workspace, native: session.routeId === "custos" }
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

function page(title: string, content: string, status = 200, head = "") {
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} · FTOPS</title>${head}<main><h1>${title}</h1>${content}</main></html>`,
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

function callback(routeId: string) {
  return `${origin}/auth/callback/${routeId}`;
}

function routeForWorkspace(settings: AuthConfig, id: string) {
  const configured = Object.entries(settings.workspaces ?? {}).filter(
    ([, item]) => item.workspaceId === id
  );
  if (configured.length === 0) return "custos";
  const [route] = configured[0];
  if (configured.length !== 1 || route === "custos" || !provider(settings, route)) throw Error();
  return route;
}

function mailbox(value: unknown): value is string {
  return (
    typeof value === "string" && value.length <= 254 && /^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(value)
  );
}

async function custosEmail(
  settings: AuthConfig,
  subject: string,
  api?: StaffApi,
  verifiedEmail?: string
) {
  const manual = mapping(provider(settings, "custos")!, subject);
  if (manual) return manual;
  const reserved = Object.values(settings.custos.identities ?? {});
  const allowed = (email: string) =>
    !reserved.some((value) => value.toLowerCase() === email.toLowerCase());
  if (verifiedEmail && !allowed(verifiedEmail)) return undefined;
  const headers = new Headers({ "x-ftops-custos-subject": subject });
  if (verifiedEmail) headers.set("x-ftops-staff-email", verifiedEmail);
  const result = await api?.fetch(
    new Request("http://internal/auth/custos-link", {
      method: verifiedEmail ? "POST" : "GET",
      headers,
    })
  );
  if (!result?.ok) return undefined;
  const { email } = (await result.json()) as { email?: string };
  return mailbox(email) && allowed(email) ? email : undefined;
}

async function memberships(api: StaffApi | undefined, email: string) {
  const response = await api?.fetch(
    new Request("http://internal/auth/memberships", {
      headers: { "x-ftops-staff-email": email },
    })
  );
  if (!response?.ok) throw Error();
  return (await response.json()) as Membership[];
}

function signInPage(next: string, status = 200) {
  return page(
    "Sign in to FTOPS",
    `<form method="post" action="/auth/sign-in"><input type="hidden" name="next" value="${escape(next)}"><label>Email address <input name="email" type="email" autocomplete="email" required></label> <button>Continue</button></form>`,
    status
  );
}

async function begin(
  settings: AuthConfig,
  routeId: string,
  email: string,
  next: string,
  localEmail?: string,
  fromForm = false
) {
  const rp = provider(settings, routeId);
  if (!rp?.clientId || !rp.clientSecret) throw Error();
  https(rp.issuer);
  const state = random(),
    nonce = random(),
    verifier = random();
  const challenge = base64url.encode(
    new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(verifier)))
  );
  const authorization = https(rp.authorizationEndpoint);
  const params = new URLSearchParams({
    client_id: rp.clientId,
    redirect_uri: callback(routeId),
    response_type: "code",
    scope: "openid email",
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    max_age: String(week),
    login_hint: email,
    ...(routeId === "custos" ? { prompt: "login" } : {}),
  });
  params.forEach((value, name) => authorization.searchParams.set(name, value));
  const flow: OAuthFlow = {
    state,
    nonce,
    verifier,
    routeId,
    issuer: rp.issuer,
    client: rp.clientId,
    workspace: rp.workspaceId ?? null,
    next,
    localEmail,
  };
  const login = await seal(settings, flowCookie, flow, now() + 600);
  const clearedChoice = setCookie(chooseCookie, "", 0);
  if (!fromForm) return redirect(authorization.href, login, clearedChoice);
  // Navigate from a new document so form-action 'self' still protects the form in Chromium.
  const target = escape(authorization.href);
  const response = page(
    "Continue signing in",
    `<a href="${target}">Continue</a>`,
    200,
    `<meta http-equiv="refresh" content="0;url=${target}">`
  );
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.append("Set-Cookie", login);
  response.headers.append("Set-Cookie", clearedChoice);
  return response;
}

async function finish(settings: AuthConfig, flow: OAuthFlow, args: URLSearchParams) {
  const rp = provider(settings, flow.routeId);
  const code = args.get("code");
  if (
    !rp ||
    flow.issuer !== rp.issuer ||
    flow.client !== rp.clientId ||
    flow.workspace !== (rp.workspaceId ?? null) ||
    args.has("error") ||
    !code ||
    code.length > 2048 ||
    args.get("state") !== flow.state ||
    ["code", "state"].some((name) => args.getAll(name).length !== 1) ||
    args.getAll("iss").length > 1 ||
    (args.has("iss") ? args.get("iss") !== rp.issuer : flow.routeId === "custos")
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
      redirect_uri: callback(flow.routeId),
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
    !mailbox(payload.email) ||
    payload.email_verified !== true ||
    typeof authTime !== "number" ||
    !Number.isSafeInteger(authTime) ||
    authTime > now() ||
    authTime + week <= now()
  )
    throw Error();
  return {
    subject: payload.sub,
    email: payload.email,
    localEmail: mapping(rp, payload.sub),
    authTime,
  };
}

async function complete(
  settings: AuthConfig,
  routeId: string,
  workspace: string,
  subject: string,
  localEmail: string,
  authTime: number,
  next: string,
  api?: StaffApi
) {
  const rp = provider(settings, routeId);
  if (!rp || routeForWorkspace(settings, workspace) !== routeId || authTime + week <= now())
    throw Error();
  const currentEmail =
    routeId === "custos" ? await custosEmail(settings, subject, api) : mapping(rp, subject);
  if (currentEmail !== localEmail) throw Error();
  const session = await seal(
    settings,
    sessionCookie,
    {
      sub: subject,
      iss: rp.issuer,
      client: rp.clientId,
      routeId,
      workspace,
      localEmail,
    },
    authTime + week
  );
  const destination = new URL(returnPath(next), origin);
  destination.searchParams.set("workspace", workspace);
  return redirect(
    destination.pathname + destination.search,
    session,
    setCookie(flowCookie, "", 0),
    setCookie(chooseCookie, "", 0)
  );
}

async function select(
  settings: AuthConfig,
  routing: Discovery,
  workspace: Membership,
  api?: StaffApi,
  fromForm = false
) {
  const routeId = routeForWorkspace(settings, workspace.id);
  if (routeId === "custos") {
    return await complete(
      settings,
      routeId,
      workspace.id,
      routing.subject,
      routing.email,
      routing.authTime,
      routing.next,
      api
    );
  }
  return await begin(settings, routeId, routing.email, routing.next, routing.email, fromForm);
}

export async function signIn(request: Request, raw: string, api?: StaffApi) {
  const url = new URL(request.url);
  const path = url.pathname;
  try {
    const settings = config(raw);
    if (request.method === "POST" && request.headers.get("origin") !== origin) {
      return page("Request denied", '<a href="/auth/sign-in">Return to sign-in</a>', 403);
    }
    if (path === "/auth/sign-out" && request.method === "POST") {
      return redirect(
        "/auth/signed-out",
        setCookie(sessionCookie, "", 0),
        setCookie(flowCookie, "", 0),
        setCookie(chooseCookie, "", 0)
      );
    }
    if (path === "/auth/sign-out" && request.method === "GET") {
      return page("Sign out of FTOPS", '<form method="post"><button>Sign out</button></form>');
    }
    if (path === "/auth/signed-out" && request.method === "GET") {
      return page("Signed out of FTOPS", '<a href="/auth/sign-in">Sign in</a>');
    }
    if (path === "/auth/sign-in") {
      if (request.method === "GET") return signInPage(returnPath(url.searchParams.get("next")));
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const body = await request.formData();
      const email = body.get("email")?.toString().trim();
      const next = returnPath(body.get("next")?.toString() ?? null);
      if (!mailbox(email)) return signInPage(next, 400);
      return await begin(settings, "custos", email, next, undefined, true);
    }
    if (path === "/auth/choose") {
      const routing = (await open(request, settings, chooseCookie)) as Discovery | null;
      if (!routing || !mailbox(routing.email)) throw Error();
      const options = await memberships(api, routing.email);
      if (request.method === "POST") {
        const workspaceId = (await request.formData()).get("workspace");
        const member = options.find((workspace) => workspace.id === workspaceId);
        if (!member) throw Error();
        return await select(settings, routing, member, api, true);
      }
      if (request.method !== "GET") return new Response(null, { status: 405 });
      if (!options.length) throw Error();
      if (options.length === 1) return await select(settings, routing, options[0], api);
      const buttons = options
        .map(
          (workspace) =>
            `<li><button name="workspace" value="${escape(workspace.id)}">${escape(workspace.name)}</button></li>`
        )
        .join("");
      return page("Choose a workspace", `<form method="post"><ul>${buttons}</ul></form>`);
    }
    const match = /^\/auth\/callback\/(custos|[A-Za-z0-9_-]{43})$/.exec(path);
    if (!match) return new Response(null, { status: 404 });
    if (request.method !== "GET") return new Response(null, { status: 405 });
    const flow = (await open(request, settings, flowCookie)) as OAuthFlow | null;
    if (!flow || flow.routeId !== match[1]) throw Error();
    const identity = await finish(settings, flow, url.searchParams);
    if (flow.routeId !== "custos") {
      if (!flow.workspace || !identity.localEmail || identity.localEmail !== flow.localEmail)
        throw Error();
      if (!(await memberships(api, identity.localEmail)).some((row) => row.id === flow.workspace))
        throw Error();
      return await complete(
        settings,
        flow.routeId,
        flow.workspace,
        identity.subject,
        identity.localEmail,
        identity.authTime,
        flow.next
      );
    }
    const email = await custosEmail(settings, identity.subject, api, identity.email);
    if (!email) throw Error();
    const routing = {
      email,
      subject: identity.subject,
      authTime: identity.authTime,
      next: flow.next,
    };
    const options = await memberships(api, routing.email);
    if (!options.length) throw Error();
    if (options.length === 1) return await select(settings, routing, options[0], api);
    return redirect(
      "/auth/choose",
      await seal(settings, chooseCookie, routing, now() + 600),
      setCookie(flowCookie, "", 0)
    );
  } catch {
    const denied = page("Sign-in denied", '<a href="/auth/sign-in">Try again</a>', 403);
    denied.headers.append("Set-Cookie", setCookie(flowCookie, "", 0));
    denied.headers.append("Set-Cookie", setCookie(chooseCookie, "", 0));
    return denied;
  }
}
