// Only the issuer chooses the registered callback. Never read it from the page URL.
export function callbackUrl(value: string, approved: boolean) {
  const url = new URL(value);
  const result = approved ? "code" : "error";
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    !url.searchParams.get("state") ||
    !url.searchParams.get(result) ||
    (!approved && url.searchParams.get(result) !== "access_denied") ||
    Array.from(url.searchParams.keys()).length !== 2
  )
    throw Error("Invalid response");
  return url.href;
}

export function supported(scopes: string[]) {
  return scopes[0] === "connection:verify" && scopes.length === 2 && scopes[1] === "customers:sync";
}

export function permissions(scopes: string[]) {
  return scopes
    .map((scope) =>
      scope === "connection:verify"
        ? "Verify the connection"
        : scope === "customers:sync"
          ? "search, create and update customers, contacts and addresses"
          : scope
    )
    .join(", ");
}
