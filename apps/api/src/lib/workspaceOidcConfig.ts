const bytes = new TextEncoder();
const decode = new TextDecoder();
const algorithms = [
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
  "ES256",
  "ES384",
  "ES512",
  "EdDSA",
];

export type WorkspaceProvider = {
  issuer: string;
  authorize: string;
  token: string;
  jwks: string;
  clientId: string;
  clientSecret: string;
  method?: "client_secret_basic" | "client_secret_post";
  algorithms?: string[];
  accounts?: Record<string, string>;
};

type StoredProvider = Omit<WorkspaceProvider, "clientSecret"> & {
  iv: string;
  encrypted: string;
};

export function publicOidcProvider(raw: string | null | undefined) {
  if (!raw) return null;
  const stored = JSON.parse(raw) as StoredProvider;
  return {
    issuer: stored.issuer,
    clientId: stored.clientId,
    accounts: stored.accounts ?? {},
    hasSecret: true,
  };
}

function publicUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) throw Error("Invalid OIDC URL");
  const url = new URL(value);
  const host = url.hostname;
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    !host.includes(".") ||
    host.includes(":") ||
    /^\d+(?:\.\d+){3}$/.test(host) ||
    /\.(?:localhost|local|internal|test|invalid|example|onion)$/.test(host)
  )
    throw Error("Use a public HTTPS OIDC URL");
  return url;
}

async function encryptionKey(encoded: string | undefined) {
  if (!encoded || !/^[A-Za-z0-9_-]{43}$/.test(encoded))
    throw Error("Workspace OIDC credential encryption is not configured");
  return await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), (c) =>
      c.charCodeAt(0)
    ),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"]
  );
}

export async function readOidcProvider(
  raw: string,
  workspace: string,
  key: string | undefined
): Promise<WorkspaceProvider> {
  const { iv, encrypted, ...config } = JSON.parse(raw) as StoredProvider;
  const data = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: Uint8Array.from(atob(iv), (c) => c.charCodeAt(0)),
      additionalData: bytes.encode(workspace),
    },
    await encryptionKey(key),
    Uint8Array.from(atob(encrypted), (c) => c.charCodeAt(0))
  );
  return { ...config, clientSecret: decode.decode(data) };
}

export async function configureOidcProvider(
  workspace: string,
  input: {
    issuer?: unknown;
    clientId?: unknown;
    clientSecret?: unknown;
    accounts?: unknown;
  },
  previous: string | null | undefined,
  key: string | undefined,
  validEmail: (value: unknown) => value is string
) {
  const issuer = publicUrl(input.issuer);
  if (issuer.search) throw Error("The issuer URL cannot have a query string");
  const issuerId = typeof input.issuer === "string" ? input.issuer.trim() : "";
  const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
  if (!clientId || clientId.length > 256) throw Error("Enter the OIDC client ID");
  let secret = typeof input.clientSecret === "string" ? input.clientSecret : "";
  const saved = publicOidcProvider(previous);
  if (!secret && previous && saved?.issuer === issuerId && saved.clientId === clientId)
    secret = (await readOidcProvider(previous, workspace, key)).clientSecret;
  if (!secret || secret.length > 4096) throw Error("Enter the OIDC client secret");
  const accounts = input.accounts ?? {};
  if (
    typeof accounts !== "object" ||
    accounts === null ||
    Array.isArray(accounts) ||
    Object.entries(accounts).length > 100 ||
    Object.entries(accounts).some(([sub, email]) => !sub || sub.length > 255 || !validEmail(email))
  )
    throw Error("Map each provider subject to an existing staff email");
  const response = await fetch(issuerId.replace(/\/$/, "") + "/.well-known/openid-configuration", {
    redirect: "manual",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw Error("Could not read OIDC discovery metadata");
  const metadata = (await response.json()) as Record<string, unknown>;
  if (metadata.issuer !== issuerId) throw Error("The discovery issuer does not exactly match");
  const pkce = metadata.code_challenge_methods_supported;
  if (Array.isArray(pkce) && !pkce.includes("S256"))
    throw Error("The provider must support PKCE S256");
  const allowed = Array.isArray(metadata.id_token_signing_alg_values_supported)
    ? algorithms.filter((alg) =>
        (metadata.id_token_signing_alg_values_supported as unknown[]).includes(alg)
      )
    : ["RS256"];
  if (!allowed.length)
    throw Error("The provider must sign ID tokens with a supported public-key algorithm");
  const methods = metadata.token_endpoint_auth_methods_supported;
  const method =
    !Array.isArray(methods) || methods.includes("client_secret_basic")
      ? "client_secret_basic"
      : methods.includes("client_secret_post")
        ? "client_secret_post"
        : null;
  if (!method) throw Error("The provider must support client secret authentication");
  const config = {
    issuer: issuerId,
    clientId,
    accounts: Object.fromEntries(
      Object.entries(accounts).map(([sub, email]) => [sub, String(email).trim().toLowerCase()])
    ),
    method,
    algorithms: allowed,
    authorize: publicUrl(metadata.authorization_endpoint).href,
    token: publicUrl(metadata.token_endpoint).href,
    jwks: publicUrl(metadata.jwks_uri).href,
  };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: bytes.encode(workspace) },
    await encryptionKey(key),
    bytes.encode(secret)
  );
  return JSON.stringify({
    ...config,
    iv: btoa(String.fromCharCode(...iv)),
    encrypted: btoa(String.fromCharCode(...new Uint8Array(encrypted))),
  });
}
