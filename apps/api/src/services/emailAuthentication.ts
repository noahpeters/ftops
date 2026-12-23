// Read the first Authentication-Results field only. Cloudflare, as receiving MX,
// prepends its result. Searching later fields would trust sender-supplied evidence.
// See https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results
export async function requireCloudflareDmarc(bucket: R2Bucket, key: string, domain?: string) {
  const object = await bucket.get(key, { range: { offset: 0, length: 64 * 1024 } });
  if (!object) throw new Error("email_source_not_found");
  if (!hasCloudflareDmarc(await object.text(), domain))
    throw new Error("email_sender_authentication_failed");
}

export function hasCloudflareDmarc(raw: string, domain?: string) {
  const end = raw.search(/\r?\n\r?\n/);
  if (end < 0) return false;
  const lines = raw
    .slice(0, end)
    .replace(/\r?\n[ \t]+/g, " ")
    .split(/\r?\n/);
  const first = lines.find((line) => /^authentication-results:/i.test(line));
  if (!first) return false;
  // Ignore comments and quoted property values (including Cloudflare's
  // smtp.remote-ip). Separators inside either cannot introduce a DMARC clause.
  const value = first.slice(first.indexOf(":") + 1).trim();
  let quoted = false;
  let depth = 0;
  let escaped = false;
  let tokens = "";
  for (const char of value) {
    if (escaped) {
      escaped = false;
      continue;
    }
    if ((quoted || depth > 0) && char === "\\") {
      escaped = true;
      continue;
    }
    if (quoted) {
      if (char === '"') quoted = false;
      continue;
    }
    if (!depth && char === '"') {
      if (!tokens.trimEnd().endsWith("=")) return false;
      quoted = true;
      tokens += "[quoted]";
      continue;
    }
    if (char === "(") {
      depth++;
      tokens += " ";
      continue;
    }
    if (char === ")") {
      if (depth === 0) return false;
      depth--;
      continue;
    }
    if (depth > 0) continue;
    if (char === '"' || char === "\\") return false;
    tokens += char;
  }
  if (depth || escaped || quoted) return false;
  const clauses = tokens.split(";").map((part) => part.trim());
  return (
    clauses[0]?.toLowerCase() === "mx.cloudflare.net" &&
    clauses.filter((part) => /^dmarc\s*=/i.test(part)).length === 1 &&
    clauses.some(
      (part) =>
        (!domain ||
          part
            .toLowerCase()
            .split(/\s+/)
            .filter((x) => x.startsWith("header.from="))
            .join("") ===
            "header.from=" + domain) &&
        /^dmarc\s*=\s*pass(?:\s|$)/i.test(part)
    )
  );
}
