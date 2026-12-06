import type { Env } from "../lib/types";

export const inquiryReplyDomain = "ops.fromtrees.studio";
export const validEmail = (email: string) =>
  email.length <= 254 &&
  /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) &&
  !Array.from(email).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });

// Map exact domains to provider IDs, then check live provider authorization.
// Configuration alone never authorizes a sender. Fail closed for scoped keys
// that cannot read domain verification, outages, and disabled/revoked domains.
export async function requireAuthorizedInquirySender(env: Env, email: string) {
  if (!validEmail(email) || !env.RESEND_API_KEY) throw Error("sender_not_authorized");
  const domain = email.split("@")[1].toLowerCase();
  let ids: Record<string, string>;
  try {
    ids = JSON.parse(env.INQUIRY_SENDER_DOMAIN_IDS || "{}");
  } catch {
    throw Error("sender_not_authorized");
  }
  const id = ids?.[domain];
  if (typeof id !== "string" || !/^[a-zA-Z0-9-]+$/.test(id)) throw Error("sender_not_authorized");
  const response = await fetch("https://api.resend.com/domains/" + id, {
    headers: { authorization: "Bearer " + env.RESEND_API_KEY },
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw Error("sender_verification_unavailable");
  const verified = (await response.json()) as {
    name?: string;
    status?: string;
    capabilities?: { sending?: string };
    records?: { record: string; status: string }[];
  };
  if (
    verified.name?.toLowerCase() !== domain ||
    verified.status !== "verified" ||
    verified.capabilities?.sending !== "enabled" ||
    !verified.records?.some((r) => r.record === "DKIM" && r.status === "verified") ||
    !verified.records?.some((r) => r.record === "SPF" && r.status === "verified")
  )
    throw Error("sender_not_authorized");
}
