import type { AuthPage } from "../types/authScreen";
import {
  base64url,
  createRemoteJWKSet,
  customFetch,
  EncryptJWT,
  jwtDecrypt,
  jwtVerify,
} from "jose";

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
  method?: "client_secret_basic" | "client_secret_post";
  algorithms?: string[];
  revision?: string;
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
  revision?: string;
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

type WorkspaceSignIn = {
  mode: "custos" | "oidc" | "disabled";
  revision?: string;
  routeId?: string;
  provider?: {
    issuer: string;
    authorize: string;
    token: string;
    jwks: string;
    clientId: string;
    clientSecret: string;
    accounts?: Record<string, string>;
    method?: Provider["method"];
    algorithms?: string[];
  };
};
async function configuredWorkspace(api: StaffApi | undefined, workspace: string) {
  if (!api) return null;
  const response = await api.fetch(
    new Request("http://internal/auth/workspace-provider?" + new URLSearchParams({ workspace }))
  );
  if (!response.ok) throw Error();
  return (await response.json()) as WorkspaceSignIn | null;
}

async function resolveProvider(
  settings: AuthConfig,
  routeId: string,
  workspace?: string | null,
  api?: StaffApi
) {
  if (workspace) {
    const data = await configuredWorkspace(api, workspace);
    if (data) {
      if (data.mode === "custos" && routeId === "custos")
        return { ...provider(settings, routeId)!, revision: data.revision };
      if (data.mode === "oidc" && data.routeId === routeId && data.provider) {
        const p = data.provider;
        return {
          issuer: p.issuer,
          authorizationEndpoint: p.authorize,
          tokenEndpoint: p.token,
          jwksUri: p.jwks,
          clientId: p.clientId,
          clientSecret: p.clientSecret,
          identities: p.accounts ?? {},
          method: p.method,
          algorithms: p.algorithms,
          revision: data.revision,
          workspaceId: workspace,
        };
      }
      return undefined;
    }
  }
  return provider(settings, routeId);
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
      typeof session.localEmail !== "string" ||
      !session.sub
    )
      return null;
    const rp = await resolveProvider(settings, session.routeId, session.workspace, api);
    if (
      !rp ||
      rp.issuer !== session.iss ||
      rp.clientId !== session.client ||
      (rp.revision ?? null) !== (session.revision ?? null) ||
      (await routeForWorkspace(settings, session.workspace, api)) !== session.routeId
    )
      return null;
    const email =
      session.routeId === "custos"
        ? await custosEmail(settings, session.sub, api)
        : (mapping(rp, session.sub) ?? (rp.revision ? session.localEmail : undefined));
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

async function routeForWorkspace(settings: AuthConfig, id: string, api?: StaffApi) {
  const data = await configuredWorkspace(api, id);
  if (data) {
    if (data.mode === "custos") return "custos";
    if (data.mode === "oidc" && data.routeId) return data.routeId;
    return undefined;
  }
  const configured = Object.entries(settings.workspaces ?? {}).filter(
    ([, item]) => item.workspaceId === id
  );
  if (configured.length === 0) return undefined;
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

async function begin(
  settings: AuthConfig,
  routeId: string,
  email: string,
  next: string,
  localEmail?: string,
  fromForm = false,
  workspace?: string,
  api?: StaffApi
): Promise<Response | AuthPage> {
  const rp = await resolveProvider(settings, routeId, workspace, api);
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
    workspace: workspace ?? rp.workspaceId ?? null,
    revision: rp.revision,
    next,
    localEmail,
  };
  const login = await seal(settings, flowCookie, flow, now() + 600);
  const clearedChoice = setCookie(chooseCookie, "", 0);
  if (!fromForm) return redirect(authorization.href, login, clearedChoice);
  // Navigate from a new document so form-action 'self' still protects the form in Chromium.
  return {
    screen: { kind: "handoff", target: authorization.href },
    cookies: [login, clearedChoice],
  };
}

async function finish(
  settings: AuthConfig,
  flow: OAuthFlow,
  args: URLSearchParams,
  api?: StaffApi
) {
  const rp = await resolveProvider(settings, flow.routeId, flow.workspace, api);
  const code = args.get("code");
  if (
    !rp ||
    flow.issuer !== rp.issuer ||
    flow.client !== rp.clientId ||
    (flow.routeId !== "custos" && flow.workspace !== (rp.workspaceId ?? null)) ||
    flow.revision !== rp.revision ||
    args.has("error") ||
    !code ||
    code.length > 2048 ||
    args.get("state") !== flow.state ||
    ["code", "state"].some((name) => args.getAll(name).length !== 1) ||
    args.getAll("iss").length > 1 ||
    (args.has("iss") ? args.get("iss") !== rp.issuer : flow.routeId === "custos")
  )
    throw Error();
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: callback(flow.routeId),
    code_verifier: flow.verifier,
  });
  const headers = new Headers();
  if (rp.method === "client_secret_post") {
    form.set("client_id", rp.clientId);
    form.set("client_secret", rp.clientSecret);
  } else {
    headers.set(
      "Authorization",
      "Basic " + btoa(encodeURIComponent(rp.clientId) + ":" + encodeURIComponent(rp.clientSecret))
    );
  }
  const result = await fetch(https(rp.tokenEndpoint), {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
    headers,
    body: form,
  });
  if (!result.ok) throw Error();
  const { id_token } = (await result.json()) as { id_token?: string };
  if (!id_token || id_token.length > 8192) throw Error();
  const keys = createRemoteJWKSet(https(rp.jwksUri), {
    timeoutDuration: 5000,
    [customFetch]: (url, init) => fetch(url, { ...init, redirect: "manual" }),
  });
  const { payload } = await jwtVerify(id_token, keys, {
    issuer: rp.issuer,
    audience: rp.clientId,
    algorithms: rp.algorithms ?? ["RS256"],
    maxTokenAge: 300,
    requiredClaims: ["sub", "iat", "exp", "nonce", "auth_time"],
  });
  const authTime = payload.auth_time;
  if (
    !payload.sub ||
    (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== rp.clientId) ||
    (payload.azp !== undefined && payload.azp !== rp.clientId) ||
    payload.nonce !== flow.nonce ||
    typeof authTime !== "number" ||
    !Number.isSafeInteger(authTime) ||
    authTime > now() ||
    authTime + week <= now()
  )
    throw Error();
  return {
    subject: payload.sub,
    email:
      mailbox(payload.email) && payload.email_verified === true
        ? payload.email.toLowerCase()
        : undefined,
    localEmail:
      mapping(rp, payload.sub) ??
      (rp.revision && mailbox(payload.email) && payload.email_verified === true
        ? payload.email.toLowerCase()
        : undefined),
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
  api?: StaffApi,
  expectedRevision?: string | null
) {
  const rp = await resolveProvider(settings, routeId, workspace, api);
  if (
    !rp ||
    (await routeForWorkspace(settings, workspace, api)) !== routeId ||
    authTime + week <= now() ||
    (expectedRevision !== undefined && (rp.revision ?? null) !== expectedRevision)
  )
    throw Error();
  const currentEmail =
    routeId === "custos"
      ? await custosEmail(settings, subject, api)
      : (mapping(rp, subject) ?? (rp.revision ? localEmail : undefined));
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
      revision: rp.revision,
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
  const routeId = await routeForWorkspace(settings, workspace.id, api);
  if (!routeId) throw Error();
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
  return await begin(
    settings,
    routeId,
    routing.email,
    routing.next,
    routing.email,
    fromForm,
    workspace.id,
    api
  );
}

export async function signIn(
  request: Request,
  raw: string,
  api?: StaffApi
): Promise<Response | AuthPage> {
  const url = new URL(request.url);
  const path = url.pathname;
  try {
    const settings = config(raw);
    if (request.method === "POST" && request.headers.get("origin") !== origin) {
      return { screen: { kind: "denied" }, status: 403 };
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
      return { screen: { kind: "sign-out" } };
    }
    if (path === "/auth/signed-out" && request.method === "GET") {
      return { screen: { kind: "signed-out" } };
    }
    if (path === "/auth/sign-in") {
      if (request.method === "GET") {
        return { screen: { kind: "sign-in", next: returnPath(url.searchParams.get("next")) } };
      }
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const body = await request.formData();
      const email = body.get("email")?.toString().trim();
      const next = returnPath(body.get("next")?.toString() ?? null);
      if (!mailbox(email)) return { screen: { kind: "sign-in", next, invalid: true }, status: 400 };
      const workspace = new URL(next, origin).searchParams.get("workspace");
      if (workspace) {
        const route = await routeForWorkspace(settings, workspace, api);
        if (!route) throw Error();
        return await begin(settings, route, email, next, email.toLowerCase(), true, workspace, api);
      }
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
      return { screen: { kind: "choose", options } };
    }
    const match = /^\/auth\/callback\/(custos|[A-Za-z0-9_-]{43})$/.exec(path);
    if (!match) return new Response(null, { status: 404 });
    if (request.method !== "GET") return new Response(null, { status: 405 });
    const flow = (await open(request, settings, flowCookie)) as OAuthFlow | null;
    if (!flow || flow.routeId !== match[1]) throw Error();
    const identity = await finish(settings, flow, url.searchParams, api);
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
        flow.next,
        api,
        flow.revision ?? null
      );
    }
    if (!identity.email) throw Error();
    const email = await custosEmail(settings, identity.subject, api, identity.email);
    if (!email) throw Error();
    const routing = {
      email,
      subject: identity.subject,
      authTime: identity.authTime,
      next: flow.next,
    };
    const available = await memberships(api, routing.email);
    const allowed = await Promise.all(
      available.map((row) => routeForWorkspace(settings, row.id, api))
    );
    const options = available.filter(
      (row, index) => allowed[index] && (!flow.workspace || flow.workspace === row.id)
    );
    if (!options.length) throw Error();
    if (options.length === 1) return await select(settings, routing, options[0], api);
    return redirect(
      "/auth/choose",
      await seal(settings, chooseCookie, routing, now() + 600),
      setCookie(flowCookie, "", 0)
    );
  } catch {
    return {
      screen: { kind: "denied" },
      status: 403,
      cookies: [setCookie(flowCookie, "", 0), setCookie(chooseCookie, "", 0)],
    };
  }
}
