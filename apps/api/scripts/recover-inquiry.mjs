// Local-only mailbox recovery. A CC is evidence of correspondence, never proof
// that the Email Worker accepted it. No outbound jobs, no delivery API.
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { simpleParser } from "mailparser";
const digest = (v) => createHash("sha256").update(v).digest("hex");
const quote = (v) => "'" + v.replaceAll("'", "''") + "'";
const file = process.env.MAILBOX_EML;
if (process.env.CI || !file) throw Error("Use a private local MAILBOX_EML export");
const bytes = readFileSync(file);
if (!bytes.length || bytes.length > 25 * 1024 * 1024) throw Error("Unsupported source size");
const mail = await simpleParser(bytes, { skipImageLinks: true });
const sender = mail.from?.value[0]?.address?.toLowerCase();
const to = mail.to?.value;
const address = to?.[0]?.address?.toLowerCase();
if (
  to?.length !== 1 ||
  !/^reply\+[a-f0-9]{32}@ops\.fromtrees\.studio$/.test(address || "") ||
  !sender ||
  mail.from.value.length !== 1 ||
  !mail.messageId ||
  !mail.date ||
  !mail.text ||
  !mail.subject
)
  throw Error("Incomplete or ambiguous export");
const dir = mkdtempSync(join(tmpdir(), "ftops-recovery-"));
try {
  const wrangler = (...args) => {
    try {
      return execFileSync(
        "node_modules/.bin/wrangler",
        [...args, "--config", "apps/api/wrangler.toml", "--remote"],
        { stdio: ["ignore", "pipe", "pipe"] }
      );
    } catch {
      throw Error("Wrangler operation failed. Reconcile before retry.");
    }
  };
  const db = (sql) => {
    writeFileSync(join(dir, "query.sql"), sql, { mode: 0o600 });
    if (sql.startsWith("SELECT"))
      return JSON.parse(
        wrangler("d1", "execute", "ftops-db", "--json", "--command", sql).toString()
      ).at(-1).results;
    wrangler("d1", "execute", "ftops-db", "--yes", "--file", join(dir, "query.sql"));
  };
  const rows = db(`SELECT r.token,r.submission_id,r.customer_id,r.workspace_id,r.recipient
 FROM inquiry_reply_routes r JOIN website_submissions s ON s.id=r.submission_id AND s.workspace_id=r.workspace_id AND s.customer_id=r.customer_id
 JOIN customers c ON c.id=s.customer_id AND c.workspace_id=s.workspace_id
 JOIN inquiry_mail m ON m.submission_id=s.id AND m.kind='reply' AND m.state='sent'
 WHERE r.address=${quote(address)} AND lower(s.email)=${quote(sender)}
 AND lower(json_extract(m.payload,'$.to'))=lower(s.email) AND json_extract(m.payload,'$.reply_to')=r.address
 AND lower(json_extract(m.payload,'$.from'))=lower(r.recipient);`);
  const r = rows[0];
  if (
    rows.length !== 1 ||
    !mail.cc?.value?.some((v) => v.address?.toLowerCase() === r.recipient.toLowerCase())
  )
    throw Error("Route, sender or staff CC mismatch");
  const hash = digest(bytes),
    fingerprint = digest(mail.messageId);
  const id = "mailbox-" + digest(r.token + fingerprint).slice(0, 32),
    activity = "inquiry-reply-" + id;
  const key = "inquiry-reply-inbound/" + r.workspace_id + "/" + id + ".eml";
  const check = () =>
    db(
      `SELECT i.id,i.state,i.raw_key,a.id AS activity FROM inquiry_reply_receipts i LEFT JOIN customer_activities a ON a.id='inquiry-reply-'||i.id AND a.customer_id=${quote(r.customer_id)} AND a.workspace_id=${quote(r.workspace_id)} WHERE route_token=${quote(r.token)} AND fingerprint=${quote(fingerprint)};`
    )[0];
  const prior = check();
  if (prior && (prior.id !== id || prior.raw_key !== key || prior.state !== "recorded"))
    throw Error("Existing receipt requires reconciliation");
  console.log(
    JSON.stringify({
      id,
      customer: r.customer_id,
      submission: r.submission_id,
      sha256: hash,
      attachments: mail.attachments.map((a) => a.size),
      alreadyRecorded: !!prior?.activity,
      mode: process.argv[2] === "--apply" ? "apply" : "dry-run",
    })
  );
  if (process.argv[2] === "--apply") {
    if (process.env.APPROVED_SHA256 !== hash || process.env.EXPECTED_CUSTOMER !== r.customer_id)
      throw Error("Verify dry-run content and customer");
    const target = "ftops-customer-emails/" + key;
    if (!prior)
      wrangler("r2", "object", "put", target, "--file", file, "--content-type", "message/rfc822");
    wrangler("r2", "object", "get", target, "--file", join(dir, "check.eml"));
    if (digest(readFileSync(join(dir, "check.eml"))) !== hash) throw Error("Archive mismatch");
    const stamp = new Date().toISOString();
    const body = [
      "Recovered from staff mailbox CC. Original SMTP delivery to FTOPS unconfirmed.",
      "From: " + sender,
      "To: " + address,
      "Cc: " + mail.cc.text,
      "Message-ID: " + mail.messageId,
      "In-Reply-To: " + (mail.inReplyTo || ""),
      "Attachments: " + mail.attachments.map((a) => a.filename).join(", "),
      "",
      mail.text,
    ].join("\n");
    if (body.length > 20000 || body.includes("\0"))
      throw Error("Review long or invalid message before import");
    if (!prior?.activity)
      db(`INSERT INTO inquiry_reply_receipts(id,route_token,fingerprint,raw_key,envelope_from,state,created_at)
 VALUES(${[id, r.token, fingerprint, key, "", "recorded", stamp].map(quote).join(",")}) ON CONFLICT(route_token,fingerprint) DO NOTHING;
 INSERT INTO customer_activities(id,workspace_id,customer_id,activity_type,subject,body,source,external_entity_id,occurred_at,created_at)
 SELECT ${[activity, r.workspace_id, r.customer_id, "note", mail.subject, body, "inquiry_reply", r.submission_id, mail.date.toISOString(), stamp].map(quote).join(",")} WHERE EXISTS(SELECT 1 FROM inquiry_reply_receipts WHERE id=${quote(id)} AND state='recorded' AND raw_key=${quote(key)}) ON CONFLICT(id) DO NOTHING;`);
    if (check()?.activity !== activity) throw Error("Recovery not verified");
    console.log(
      "Private archive and customer activity verified. Run record-only file reconciliation after migration 0052."
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
