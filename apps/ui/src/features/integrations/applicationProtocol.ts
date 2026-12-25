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

const workspacePermissions = [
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

export function supported(scopes: string[]) {
  return (
    scopes.length === workspacePermissions.length &&
    scopes.every((value, index) => value === workspacePermissions[index])
  );
}

const labels: Record<string, string> = {
  "connection:verify": "Verify the connection",
  "customers:sync": "Search, create and update customers, contacts and addresses",
  "event:create": "Publish customer events",
  "event:read": "Read this application's events and receipts",
  "customer:lookup": "Look up customer identities",
  "customer:associate": "Associate events with customers",
  "attachment:upload": "Upload event attachments",
  "attachment:read": "Read this application's attachments",
  "event:correct": "Correct, supersede or retract this application's events",
};

export function permissions(scopes: string[]) {
  return scopes.map((scope) => labels[scope] ?? scope).join(" · ");
}
