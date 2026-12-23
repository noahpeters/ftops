// Run from the repository root. Never print real customer rows or tokens in CI.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
const workspace = "ftops-routing-probe";
const customer = workspace + "-customer";
const timestamp = new Date().toISOString();
const query = (sql) =>
  JSON.parse(
    execFileSync(
      "node_modules/.bin/wrangler",
      [
        "d1",
        "execute",
        "ftops-db",
        "--config",
        "apps/api/wrangler.toml",
        "--remote",
        "--json",
        "--command",
        sql,
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ),
  ).at(-1).results;
const mode = process.argv[2];
if (mode === "prepare") {
  if (process.env.CI) throw Error("Run locally with isolated test identities");
  const sender = process.env.PROBE_SENDER;
  const staff = process.env.PROBE_STAFF_ALIAS;
  if (
    !/^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(sender || "") ||
    !/^[a-z0-9._-]+\+ftops-probe@fromtrees\.studio$/.test(staff || "") ||
    sender === staff
  )
    throw Error("Set PROBE_SENDER and a controlled +ftops-probe staff alias");
  const token = randomUUID().replaceAll("-", "");
  const id = "probe-" + randomUUID();
  const address = "reply+" + token + "@ops.fromtrees.studio";
  const payload = JSON.stringify({
    to: sender,
    from: staff,
    reply_to: address,
    subject: "Routing probe",
    text: "Synthetic test fixture",
  });
  query(`INSERT OR IGNORE INTO workspaces(id,name,created_at,updated_at) VALUES('${workspace}','FTOPS routing probe','${timestamp}','${timestamp}');
 INSERT OR IGNORE INTO customers(id,workspace_id,display_name,status,created_at,updated_at) VALUES('${customer}','${workspace}','Synthetic routing probe','archived','${timestamp}','${timestamp}');
 INSERT INTO website_submissions(id,workspace_id,integration_id,external_event_id,email,fields_json,raw_payload,received_at,customer_id,reconciliation_status)
 SELECT '${id}','${workspace}','routing-probe','${id}','${sender}','{}','{}','${timestamp}','${customer}','linked'
 FROM customers c JOIN workspaces w ON w.id=c.workspace_id WHERE w.id='${workspace}' AND w.name='FTOPS routing probe' AND c.id='${customer}' AND c.status='archived';
 INSERT INTO inquiry_reply_routes(token,submission_id,workspace_id,customer_id,recipient,address,created_at)
 VALUES('${token}','${id}','${workspace}','${customer}','${staff}','${address}','${timestamp}');
 INSERT INTO inquiry_mail(submission_id,kind,payload,state) VALUES('${id}','reply','${payload}','fixture');`);
  console.log(JSON.stringify({ id, address }));
} else if (mode === "check") {
  const id = process.argv[3];
  if (!/^probe-[a-f0-9-]{36}$/.test(id)) throw Error("Provide probe ID");
  const rows =
    query(`SELECT i.state,i.attempts,i.last_error,i.provider_id IS NOT NULL provider_ack,i.created_at,
 a.id IS NOT NULL recorded,count(f.id) files, max(f.original_filename='routing-proof.txt') proof
 FROM inquiry_reply_routes r JOIN inquiry_reply_receipts i ON i.route_token=r.token
 LEFT JOIN customer_activities a ON a.id='inquiry-reply-'||i.id AND a.workspace_id=r.workspace_id AND a.customer_id=r.customer_id
 LEFT JOIN customer_note_files f ON f.activity_id=a.id AND f.workspace_id=r.workspace_id AND f.customer_id=r.customer_id
 WHERE r.workspace_id='${workspace}' AND r.customer_id='${customer}' AND r.submission_id='${id}' GROUP BY i.id`);
  console.log(JSON.stringify(rows));
  if (
    rows.length !== 1 ||
    !rows[0].recorded ||
    !rows[0].proof ||
    !rows[0].provider_ack ||
    rows[0].state !== "sent"
  )
    throw Error("Unverified tokenized routing or incomplete recording");
} else throw Error("Use prepare or check");
