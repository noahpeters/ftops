import type { StaffIdentity } from "./signIn";

type FetcherLike = {
  fetch: typeof fetch;
};

type ApiProxyEnv = {
  API?: FetcherLike;
  STAFF_API?: FetcherLike;
};

type AllowlistEntry = {
  methods: ReadonlySet<string>;
  pattern: RegExp;
};

const ACCESS_HEADER_KEYS = [
  "cf-access-authenticated-user-email",
  "origin",
  "x-auth-request-email",
  "x-debug-user-email",
];

const FORWARDED_HEADER_KEYS = [
  "accept",
  "content-type",
  "origin",
  "x-debug-user-email",
  "x-auth-request-email",
  "cf-access-authenticated-user-email",
];

const ALLOWLIST: AllowlistEntry[] = [
  {
    methods: new Set(["GET", "POST"]),
    pattern: /^\/inquiry-replies\/[^/]+\/(?:settings|files|templates|(?:customer|send)\/[^/]+)$/,
  },
  { methods: new Set(["GET"]), pattern: /^\/website-submissions\/[^/]+$/ },
  { methods: new Set(["GET"]), pattern: /^\/integrations\/[^/]+\/analytics$/ },
  {
    methods: new Set(["GET"]),
    pattern: /^\/configurator(?:\/(?:design|export|extension|cost-report|acquisition))?$/,
  },
  { methods: new Set(["GET"]), pattern: /^\/events$/ },
  { methods: new Set(["POST"]), pattern: /^\/events\/test$/ },
  { methods: new Set(["GET"]), pattern: /^\/plan\/preview$/ },
  { methods: new Set(["GET"]), pattern: /^\/commercial-records(?:\/[^/]+)?$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/projects$/ },
  { methods: new Set(["POST"]), pattern: /^\/projects\/from-record$/ },
  { methods: new Set(["POST"]), pattern: /^\/projects\/[^/]+\/materialize$/ },
  { methods: new Set(["GET"]), pattern: /^\/projects\/[^/]+$/ },
  { methods: new Set(["GET"]), pattern: /^\/projects\/[^/]+\/tasks$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/customers$/ },
  { methods: new Set(["GET", "PATCH", "DELETE"]), pattern: /^\/customers\/[^/]+$/ },
  {
    methods: new Set(["POST"]),
    pattern: /^\/customers\/[^/]+\/(?:contacts|addresses|opportunities)$/,
  },
  {
    methods: new Set(["GET", "PATCH", "DELETE"]),
    pattern: /^\/customers\/[^/]+\/contacts\/[^/]+$/,
  },
  { methods: new Set(["PATCH"]), pattern: /^\/customers\/[^/]+\/addresses\/[^/]+$/ },
  {
    methods: new Set(["GET", "PATCH"]),
    pattern: /^\/customers\/[^/]+\/opportunities\/[^/]+$/,
  },
  { methods: new Set(["POST"]), pattern: /^\/customers\/[^/]+\/activities$/ },
  {
    methods: new Set(["POST"]),
    pattern: /^\/customer-emails\/candidates\/[^/]+\/(?:apply|dismiss)$/,
  },
  { methods: new Set(["GET"]), pattern: /^\/customer-emails(?:\/deliveries)?$/ },
  {
    methods: new Set(["POST"]),
    pattern:
      /^\/customer-emails\/operations\/(?:inquiry|ingestion|response)\/[\w-]+\/(?:authorize|dismiss|files|recover)$/,
  },
  { methods: new Set(["POST"]), pattern: /^\/customer-emails\/ingestions\/[^/]+\/match$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/customer-emails\/(?:mailboxes|forwarders)$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/customers\/[^/]+\/qualification$/ },
  { methods: new Set(["GET"]), pattern: /^\/customers\/[^/]+\/follow-up-stream$/ },
  { methods: new Set(["POST"]), pattern: /^\/customers\/[^/]+\/files\/(?:init|complete)$/ },
  { methods: new Set(["PUT"]), pattern: /^\/customers\/[^/]+\/files\/upload$/ },
  {
    methods: new Set(["GET"]),
    pattern: /^\/customer-files\/[^/]+\/(?:download|preview|blob)$/,
  },
  { methods: new Set(["PATCH"]), pattern: /^\/customer-files\/[^/]+$/ },
  { methods: new Set(["GET"]), pattern: /^\/customers\/[^/]+\/(?:estimates|invoices)$/ },
  { methods: new Set(["GET"]), pattern: /^\/customers\/[^/]+\/quickbooks\/search$/ },
  {
    methods: new Set(["POST"]),
    pattern: /^\/customers\/[^/]+\/quickbooks\/(?:link|create|refresh|retry)$/,
  },
  { methods: new Set(["GET"]), pattern: /^\/tasks\/kanban$/ },
  { methods: new Set(["GET", "PATCH"]), pattern: /^\/tasks\/[^/]+$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/tasks\/[^/]+\/notes$/ },
  { methods: new Set(["GET"]), pattern: /^\/tasks\/[^/]+\/files$/ },
  { methods: new Set(["PUT"]), pattern: /^\/tasks\/[^/]+\/files\/upload$/ },
  { methods: new Set(["POST"]), pattern: /^\/tasks\/[^/]+\/files\/init$/ },
  { methods: new Set(["POST"]), pattern: /^\/tasks\/[^/]+\/files\/complete$/ },
  { methods: new Set(["GET"]), pattern: /^\/task-files\/[^/]+\/download$/ },
  { methods: new Set(["DELETE"]), pattern: /^\/task-files\/[^/]+$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/workspaces$/ },
  { methods: new Set(["GET", "PATCH", "DELETE"]), pattern: /^\/workspaces\/[^/]+$/ },
  { methods: new Set(["GET", "PUT"]), pattern: /^\/workspaces\/[^/]+\/staff-sign-in$/ },
  {
    methods: new Set(["GET", "PUT", "DELETE"]),
    pattern: /^\/workspaces\/[^/]+\/provisioning\/(?:cabinitron|mail)$/,
  },
  {
    methods: new Set(["GET", "PUT", "DELETE"]),
    pattern: /^\/workspaces\/[^/]+\/users\/[^/]+\/(?:cabinitron|mail)$/,
  },
  {
    methods: new Set(["GET", "POST", "DELETE"]),
    pattern: /^\/workspaces\/[^/]+\/users\/[^/]+\/custos$/,
  },
  { methods: new Set(["GET"]), pattern: /^\/workspaces\/[^/]+\/users$/ },
  { methods: new Set(["POST"]), pattern: /^\/workspaces\/[^/]+\/users$/ },
  { methods: new Set(["PATCH", "DELETE"]), pattern: /^\/workspaces\/[^/]+\/users\/[^/]+$/ },
  {
    methods: new Set(["POST"]),
    pattern: /^\/workspaces\/[^/]+\/users\/[^/]+\/daily-summary$/,
  },
  { methods: new Set(["GET", "POST"]), pattern: /^\/integrations$/ },
  { methods: new Set(["GET"]), pattern: /^\/integrations\/qbo\/(?:connect|callback|status)$/ },
  { methods: new Set(["POST"]), pattern: /^\/integrations\/qbo\/(?:disconnect|bootstrap)$/ },
  { methods: new Set(["POST"]), pattern: /^\/integrations\/[^/]+\/sync$/ },
  { methods: new Set(["GET", "PATCH", "DELETE"]), pattern: /^\/integrations\/[^/]+$/ },
  { methods: new Set(["GET", "POST"]), pattern: /^\/templates$/ },
  { methods: new Set(["GET", "PATCH", "DELETE"]), pattern: /^\/templates\/[^/]+$/ },
  { methods: new Set(["POST"]), pattern: /^\/templates\/[^/]+\/rules$/ },
  { methods: new Set(["PATCH", "DELETE"]), pattern: /^\/templates\/[^/]+\/rules\/[^/]+$/ },
  { methods: new Set(["GET"]), pattern: /^\/ingest\/requests(?:\/[^/]+)?$/ },
  { methods: new Set(["POST"]), pattern: /^\/admin\/ingest-requests\/[^/]+\/replay$/ },
  { methods: new Set(["GET"]), pattern: /^\/me$/ },
  { methods: new Set(["GET"]), pattern: /^\/preferences$/ },
  { methods: new Set(["PUT"]), pattern: /^\/preferences\/[^/]+$/ },
];

export async function handleApiProxyRequest(
  request: Request,
  env: ApiProxyEnv,
  identity?: StaffIdentity
): Promise<Response> {
  const url = new URL(request.url);
  const path = stripApiPrefix(url.pathname);
  if (!path) {
    return jsonError("not_found", 404);
  }

  if (
    identity &&
    !["GET", "HEAD"].includes(request.method) &&
    request.headers.get("origin") !== url.origin
  ) {
    return jsonError("origin_not_allowed", 403);
  }

  // Application grants must use the verified staff session, including in legacy proxy modes.
  if (!identity && /^\/integrations\/applications(?:\/|$)/.test(path))
    return jsonError("unauthorized", 401);

  if (!identity && !hasAccessHeader(request.headers)) {
    return jsonError("unauthorized", 401);
  }

  if (!isAllowed(path, request.method)) {
    return jsonError("proxy_not_allowed", 403);
  }

  const api = identity ? env.STAFF_API : env.API;
  if (!api) {
    return jsonError("api_binding_missing", 502);
  }

  const upstream = new URL(path, "http://internal");
  upstream.search = url.search;

  const headers = buildProxyHeaders(request.headers);
  if (identity) {
    for (const name of ACCESS_HEADER_KEYS) {
      if (name !== "origin") headers.delete(name);
    }
    headers.set("x-ftops-staff-email", identity.email);
    if (identity.workspaceId) headers.set("x-ftops-staff-workspace", identity.workspaceId);
    if (identity.native) headers.set("x-ftops-staff-native", "true");
  }
  const isReplyUpload =
    /^\/inquiry-replies\/[^/]+\/send\/[^/]+$/.test(path) &&
    headers.get("content-type")?.startsWith("multipart/form-data");
  // Stream reply uploads to the API so its size checks can bound memory use.
  const init = {
    method: request.method,
    headers,
    body: isReplyUpload ? request.body : await readBody(request),
    duplex: "half",
  };
  const upstreamRequest = new Request(upstream.toString(), init);

  return await api.fetch(upstreamRequest);
}

function stripApiPrefix(pathname: string) {
  if (!pathname.startsWith("/api")) {
    return null;
  }
  const trimmed = pathname.replace(/^\/api/, "");
  if (!trimmed || trimmed === "/") {
    return null;
  }
  return trimmed;
}

function hasAccessHeader(headers: Headers) {
  return ACCESS_HEADER_KEYS.some((key) => headers.get(key));
}

function isAllowed(path: string, method: string) {
  const normalizedMethod = method.toUpperCase();
  // Resolve reserved paths before the generic /integrations/:id routes.
  if (/^\/integrations\/applications(?:\/|$)/.test(path)) {
    return (
      (path === "/integrations/applications" && normalizedMethod === "GET") ||
      (path === "/integrations/applications/consent" &&
        ["GET", "POST"].includes(normalizedMethod)) ||
      (path === "/integrations/applications/customer-access" && normalizedMethod === "POST") ||
      (path === "/integrations/applications/revoke" && normalizedMethod === "POST")
    );
  }
  return ALLOWLIST.some((entry) => entry.pattern.test(path) && entry.methods.has(normalizedMethod));
}

function buildProxyHeaders(source: Headers) {
  const headers = new Headers();
  for (const key of FORWARDED_HEADER_KEYS) {
    const value = source.get(key);
    if (value) {
      headers.set(key, value);
    }
  }
  return headers;
}

async function readBody(request: Request) {
  if (request.method === "GET" || request.method === "HEAD") {
    return undefined;
  }
  return await request.arrayBuffer();
}

function jsonError(code: string, status: number) {
  return new Response(JSON.stringify({ error: code }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export type { ApiProxyEnv, FetcherLike };
