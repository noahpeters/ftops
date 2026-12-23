// Routing state-machine tests with real SQLite and a MIME-parser boundary stub.
// Run: node --test test/standalone/customerEmailRouting.test.mjs (from apps/api).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { build } = require(process.env.FTOPS_ESBUILD_PATH || "esbuild");
const root = resolve(import.meta.dirname, "../..");
const temp = mkdtempSync(join(tmpdir(), "ftops-routing-test-"));
await build({
  entryPoints: [
    join(root, "src/services/customerEmailRouting.ts"),
    join(root, "src/services/emailAuthentication.ts"),
    join(root, "src/services/correspondence.ts"),
  ],
  bundle: true,
  platform: "node",
  format: "esm",
  outdir: temp,
  plugins: [
    {
      name: "mime-boundary",
      setup(b) {
        b.onResolve({ filter: /^\.\/streamingMime$/ }, () => ({
          path: "mime",
          namespace: "fixture",
        }));
        b.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents: `export async function uploadStreamToR2(){} export async function parseEmailFromR2(bucket,key) { return bucket.fixtures.get(key); }`,
          loader: "js",
        }));
      },
    },
  ],
});
const {
  processCustomerEmailRouting: processMail,
  retryCustomerEmailDeliveries: deliver,
  resolveEmailRecipient: resolveRecipient,
} = await import(pathToFileURL(join(temp, "customerEmailRouting.js")));
const { retryFiles } = await import(pathToFileURL(join(temp, "correspondence.js")));
const { hasCloudflareDmarc } = await import(pathToFileURL(join(temp, "emailAuthentication.js")));
process.on("exit", () => rmSync(temp, { recursive: true, force: true }));

function setup() {
  const sql = new DatabaseSync(":memory:");
  for (const name of readdirSync(join(root, "migrations"))
    .filter((x) => x.endsWith(".sql"))
    .sort())
    sql.exec(readFileSync(join(root, "migrations", name), "utf8"));
  const db = {
    prepare(query) {
      const stmt = sql.prepare(query);
      let params = [];
      return {
        bind(...p) {
          params = p;
          return this;
        },
        async first() {
          return stmt.get(...params) || null;
        },
        async all() {
          return { results: stmt.all(...params) };
        },
        async run() {
          return { meta: stmt.run(...params) };
        },
      };
    },
    async batch(stmts) {
      sql.exec("BEGIN");
      try {
        const result = [];
        for (const stmt of stmts) result.push(await stmt.run());
        sql.exec("COMMIT");
        return result;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  function bucket() {
    const objects = new Map();
    return {
      objects,
      fixtures: new Map(),
      async put(k, v) {
        objects.set(k, v);
      },
      async get(k) {
        if (!objects.has(k)) return null;
        const v = objects.get(k);
        return {
          body: v,
          async text() {
            return typeof v === "string" ? v : new TextDecoder().decode(v);
          },
          async arrayBuffer() {
            return typeof v === "string" ? new TextEncoder().encode(v).buffer : v;
          },
        };
      },
    };
  }
  const env = {
    DB: db,
    R2_CUSTOMER_EMAILS_BUCKET: bucket(),
    R2_TASK_FILES_BUCKET: bucket(),
    RESEND_API_KEY: "test-only",
  };
  for (const w of ["one", "two"]) {
    sql
      .prepare("INSERT INTO workspaces(id,name,created_at,updated_at) VALUES(?,?,?,?)")
      .run(w, w, "now", "now");
    sql
      .prepare("INSERT INTO email_ingestion_mailboxes VALUES(?,?,?,1,NULL,'now','now')")
      .run(w, w, `notes@${w}.example.com`);
    for (const s of ["alice", "bob"]) {
      const email = `${s}@${w}.staff.com`;
      sql
        .prepare("INSERT INTO users(workspace_id,user_id,name,email) VALUES(?,?,?,?)")
        .run(w, s, s, email);
      sql
        .prepare("INSERT INTO email_ingestion_forwarders VALUES(?,?,?,1,NULL,'now','now')")
        .run(w + s, w, email);
      sql.prepare("INSERT INTO email_staff_senders VALUES(?,?,?,1)").run(w, email, email);
    }
    for (const k of ["customer-a", "customer-b"]) {
      sql
        .prepare(
          "INSERT INTO customers(id,workspace_id,display_name,status,created_at,updated_at) VALUES(?,?,?,'lead','now','now')"
        )
        .run(w + k, w, k);
      sql
        .prepare(
          "INSERT INTO contacts(id,workspace_id,customer_id,display_name,email,is_primary,created_at,updated_at,status) VALUES(?,?,?,?,?,1,'now','now','active')"
        )
        .run(w + k, w, w + k, k, `${k}@client.com`);
    }
  }
  return {
    sql,
    env,
    async receive(
      id,
      workspace,
      sender,
      {
        conversation = null,
        customer = "customer-a",
        messageId = `<${id}@client.com>`,
        text = "A project update",
        attachments = [],
        headers = [],
        html = "",
        authentication = "Authentication-Results: mx.cloudflare.net; dmarc=pass",
      } = {}
    ) {
      const key = "raw/" + id;
      env.R2_CUSTOMER_EMAILS_BUCKET.objects.set(
        key,
        `${authentication}\r\nFrom: ${sender}\r\n\r\n${text}`
      );
      env.R2_CUSTOMER_EMAILS_BUCKET.fixtures.set(key, {
        subject: "Project",
        messageId,
        date: null,
        from: { value: [{ address: sender }] },
        text,
        html,
        headers: new Map(headers),
        attachments,
        nestedEmails: [],
      });
      sql
        .prepare(
          `INSERT INTO customer_email_ingestions(id,workspace_id,forwarding_email,envelope_to,raw_storage_key,raw_sha256,raw_size_bytes,status,received_at,created_at,updated_at,conversation_id,customer_id,contact_id,original_sender_email)
      VALUES(?,?,?,?,?,?,1,'queued','now','now','now',?,?,?,?)`
        )
        .run(
          id,
          workspace,
          sender,
          conversation
            ? `reply+${conversation}@${workspace}.example.com`
            : `notes@${workspace}.example.com`,
          key,
          id,
          conversation,
          workspace + customer,
          workspace + customer,
          sender
        );
      await processMail(env, id, !conversation);
      return sql
        .prepare("SELECT * FROM customer_email_conversations WHERE source_ingestion_id=?")
        .get(id);
    },
  };
}
function count(sql, table) {
  return sql.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
}
function fixtureAttachment(env, key = "file") {
  env.R2_CUSTOMER_EMAILS_BUCKET.objects.set(key, new TextEncoder().encode("drawing").buffer);
  return {
    storageKey: key,
    filename: "drawing.pdf",
    mimeType: "application/pdf",
    size: 7,
    sha256: "abc",
    contentId: "drawing",
  };
}

test("forwards two customers in two workspaces to the correct staff, with monitored Reply-To", async () => {
  const { env, sql, receive } = setup();
  for (const w of ["one", "two"])
    for (const customer of ["customer-a", "customer-b"]) {
      const c = await receive(w + customer, w, `${customer}@client.com`, { customer });
      const jobs = sql
        .prepare(
          "SELECT d.* FROM customer_email_deliveries d JOIN customer_email_route_messages m ON m.id=d.message_id WHERE m.conversation_id=?"
        )
        .all(c.id);
      assert.equal(jobs.length, 2);
      assert.deepEqual(jobs.map((j) => j.recipient).sort(), [
        `alice@${w}.staff.com`,
        `bob@${w}.staff.com`,
      ]);
      for (const job of jobs)
        assert.equal(JSON.parse(job.payload).reply_to, `reply+${c.id}@${w}.example.com`);
    }
  assert.equal(count(sql, "customer_email_deliveries"), 8);
  sql.close();
});

test("both staff can reply; destinations ignore client headers; notes, attachments and threading are preserved", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  const a = fixtureAttachment(env);
  for (const s of ["alice", "bob"])
    await receive(s, "one", `${s}@one.staff.com`, {
      conversation: c.id,
      text: "Confirmed",
      html: "<b>Confirmed</b>",
      attachments: [a],
      headers: [
        ["references", "<original@client.com>"],
        ["to", "attacker@evil.com"],
      ],
    });
  const notes = sql.prepare("SELECT * FROM customer_activities WHERE created_by IS NOT NULL").all();
  assert.equal(notes.length, 2);
  for (const n of notes) {
    assert.equal(n.customer_id, "onecustomer-a");
    assert.match(n.body, /Confirmed/);
  }
  assert.equal(count(sql, "customer_note_files"), 2);
  const jobs = sql
    .prepare(
      "SELECT payload FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
    )
    .all();
  assert.equal(jobs.length, 2);
  for (const { payload } of jobs) {
    const p = JSON.parse(payload);
    assert.equal(p.to, "customer-a@client.com");
    assert.equal(p.reply_to, `reply+${c.id}@one.example.com`);
    assert.match(p.from, /@one.staff.com$/);
    assert.equal(p.html, "<b>Confirmed</b>");
    assert.equal(p.attachments[0].contentId, "drawing");
    assert.match(p.headers.References, /<original@client.com>/);
    assert.ok(p.headers["In-Reply-To"]);
  }
  await receive("customer-followup", "one", "customer-a@client.com", { conversation: c.id });
  assert.equal(count(sql, "customer_email_conversations"), 1);
  assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 2);
  assert.equal(count(sql, "customer_email_deliveries"), 6);
  sql.close();
});

test("rejects guessed tokens, changed domains, unauthorized staff and other customers", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  for (const [to, from] of [
    [`reply+${crypto.randomUUID()}@one.example.com`, `alice@one.staff.com`],
    [`reply+${c.id}@two.example.com`, `alice@one.staff.com`],
    [`reply+${c.id}@one.example.com`, `alice@two.staff.com`],
    [`reply+${c.id}@one.example.com`, `customer-b@client.com`],
    [`reply+../bad@one.example.com`, `alice@one.staff.com`],
  ])
    await assert.rejects(resolveRecipient(env, to, from));
  sql.prepare("UPDATE email_staff_senders SET enabled=0 WHERE email='alice@one.staff.com'").run();
  await assert.rejects(
    resolveRecipient(env, `reply+${c.id}@one.example.com`, "alice@one.staff.com")
  );
  assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 0);
  sql.close();
});

test("repeated events and redelivery with the same Message-ID create one note and one customer delivery", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  await receive("reply", "one", "alice@one.staff.com", {
    conversation: c.id,
    messageId: "<reply@staff.com>",
  });
  await processMail(env, "reply");
  await receive("duplicate", "one", "alice@one.staff.com", {
    conversation: c.id,
    messageId: "<reply@staff.com>",
    text: "Different raw envelope",
  });
  assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 1);
  assert.equal(
    sql
      .prepare(
        "SELECT count(*) AS n FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
      )
      .get().n,
    1
  );
  sql.close();
});

test("provider failure retries immutable payload and idempotency key without duplicate notes", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  await receive("reply", "one", "alice@one.staff.com", {
    conversation: c.id,
    attachments: [fixtureAttachment(env)],
  });
  sql
    .prepare("UPDATE customer_email_deliveries SET state='sent' WHERE recipient LIKE '%staff.com'")
    .run();
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    if (_url.startsWith("https://api.resend.com/domains/")) {
      const domain = _url.split("/").pop() + ".staff.com";
      return Response.json({
        name: domain,
        status: "verified",
        capabilities: { sending: "enabled" },
        records: [
          { record: "DKIM", status: "verified" },
          { record: "SPF", status: "verified" },
        ],
      });
    }
    calls.push(options);
    return calls.length === 1
      ? new Response("", { status: 503 })
      : Response.json({ id: "receipt" });
  };
  try {
    await deliver(env);
    const job = sql
      .prepare("SELECT * FROM customer_email_deliveries WHERE recipient='customer-a@client.com'")
      .get();
    assert.equal(job.state, "pending");
    assert.equal(job.last_error, "email_provider_503");
    sql.prepare("UPDATE customer_email_deliveries SET next_attempt=0 WHERE state='pending'").run();
    await deliver(env);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].headers["idempotency-key"], calls[1].headers["idempotency-key"]);
    assert.equal(calls[0].body, calls[1].body);
    assert.equal(JSON.parse(calls[1].body).attachments[0].content, btoa("drawing"));
    assert.equal(
      sql
        .prepare(
          "SELECT state FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
        )
        .get().state,
      "sent"
    );
    assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 1);
  } finally {
    globalThis.fetch = originalFetch;
    sql.close();
  }
});

test("expired ambiguity is held for review and revoked staff cannot send queued replies", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  await receive("reply", "one", "alice@one.staff.com", { conversation: c.id });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("unexpected delivery");
  };
  try {
    sql
      .prepare(
        "UPDATE customer_email_deliveries SET first_attempt=? WHERE recipient LIKE '%staff.com'"
      )
      .run(Date.now() - 24 * 3600000);
    sql.prepare("DELETE FROM users WHERE workspace_id='one' AND user_id='alice'").run();
    await deliver(env);
    assert.equal(
      sql
        .prepare("SELECT count(*) AS n FROM customer_email_deliveries WHERE state='needs_review'")
        .get().n,
      2
    );
    assert.equal(
      sql
        .prepare(
          "SELECT last_error FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
        )
        .get().last_error,
      "email_staff_sender_not_authorized"
    );
  } finally {
    globalThis.fetch = originalFetch;
    sql.close();
  }
});

test("rejects loops and absent or forged authentication evidence before notes or customer delivery", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  await assert.rejects(
    receive("loop", "one", "alice@one.staff.com", {
      conversation: c.id,
      headers: [["x-ftops-relay", "1"]],
    }),
    /email_routing_loop/
  );
  await assert.rejects(
    receive("auto", "one", "alice@one.staff.com", {
      conversation: c.id,
      headers: [["auto-submitted", "auto-replied"]],
    }),
    /email_routing_loop/
  );
  await assert.rejects(
    receive("forged", "one", "alice@one.staff.com", {
      conversation: c.id,
      authentication:
        "Authentication-Results: other; dmarc=fail\r\nAuthentication-Results: mx.cloudflare.net; dmarc=pass",
    }),
    /email_sender_authentication_failed/
  );
  assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 0);
  assert.equal(count(sql, "customer_email_deliveries"), 2);
  sql.close();
});

test("missing attachment leaves a durable note and retries independently", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  const attachment = fixtureAttachment(env);
  const bytes = env.R2_CUSTOMER_EMAILS_BUCKET.objects.get(attachment.storageKey);
  env.R2_CUSTOMER_EMAILS_BUCKET.objects.delete(attachment.storageKey);
  await receive("reply", "one", "alice@one.staff.com", {
    conversation: c.id,
    attachments: [attachment],
  });
  assert.equal(count(sql, "customer_activities"), 2);
  assert.equal(count(sql, "customer_note_files"), 0);
  assert.equal(
    count(
      sql,
      "email_correspondence WHERE file_state='pending' AND file_error='email_attachment_source_not_found'"
    ),
    1
  );
  env.R2_CUSTOMER_EMAILS_BUCKET.objects.set(attachment.storageKey, bytes);
  sql.exec("UPDATE email_correspondence SET file_due=0");
  await retryFiles(env);
  await processMail(env, "reply");
  await processMail(env, "reply");
  assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 1);
  assert.equal(count(sql, "customer_note_files"), 1);
  assert.equal(count(sql, "customer_email_deliveries"), 3);
  sql.close();
});

test("authentication parser uses the first field and handles folding and comments safely", () => {
  const raw = (v) => v + "\r\nFrom: alice@example.com\r\n\r\nBody";
  assert.ok(
    hasCloudflareDmarc(
      raw(
        "Authentication-Results: mx.cloudflare.net;\r\n dmarc=pass (aligned) header.from=example.com"
      )
    )
  );
  for (const field of [
    "Authentication-Results: mx.cloudflare.net; dmarc=fail (dmarc=pass)",
    "Authentication-Results: mx.cloudflare.net; spf=pass",
    'Authentication-Results: mx.cloudflare.net; reason=";dmarc=pass"',
    "Authentication-Results: other; dmarc=pass\r\nAuthentication-Results: mx.cloudflare.net; dmarc=pass",
    "Authentication-Results: mx.cloudflare.net; dmarc=pass (unterminated",
    "Authentication-Results: mx.cloudflare.net; dmarc=pass; dmarc=fail",
  ])
    assert.equal(hasCloudflareDmarc(raw(field)), false, field);
});

test("staff replies use the provider-authorized From grant rather than the login address", async () => {
  const { env, sql, receive } = setup();
  sql
    .prepare(
      "UPDATE email_staff_senders SET from_address='authorized@example.com' WHERE workspace_id='one' AND email='alice@one.staff.com'"
    )
    .run();
  const c = await receive("original", "one", "customer-a@client.com");
  await receive("reply", "one", "alice@one.staff.com", { conversation: c.id });
  const job = sql
    .prepare(
      "SELECT payload FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
    )
    .get();
  assert.equal(JSON.parse(job.payload).from, "authorized@example.com");
  assert.match(
    sql.prepare("SELECT body FROM customer_activities WHERE created_by IS NOT NULL").get().body,
    /From: authorized@example.com/
  );
  sql.close();
});

test("overlapping delivery workers claim each pending recipient only once", async () => {
  const { env, sql, receive } = setup();
  await receive("original", "one", "customer-a@client.com");
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    if (_url.startsWith("https://api.resend.com/domains/")) {
      const domain = _url.split("/").pop() + ".staff.com";
      return Response.json({
        name: domain,
        status: "verified",
        capabilities: { sending: "enabled" },
        records: [
          { record: "DKIM", status: "verified" },
          { record: "SPF", status: "verified" },
        ],
      });
    }
    calls.push(JSON.parse(options.body).to);
    return Response.json({ id: "receipt" });
  };
  try {
    await Promise.all([deliver(env), deliver(env)]);
    assert.deepEqual(calls.sort(), ["alice@one.staff.com", "bob@one.staff.com"]);
    assert.equal(
      sql.prepare("SELECT count(*) AS n FROM customer_email_deliveries WHERE state='sent'").get().n,
      2
    );
  } finally {
    globalThis.fetch = originalFetch;
    sql.close();
  }
});

test("note transaction failures recover once, including a lost commit acknowledgement", async () => {
  for (const phase of ["before", "rollback", "committed"]) {
    const committed = phase === "committed";
    const { env, sql, receive } = setup();
    const c = await receive("original", "one", "customer-a@client.com");
    const batch = env.DB.batch;
    env.DB.batch = async (statements) => {
      if (committed) await batch(statements);
      if (phase === "rollback")
        await batch([
          ...statements,
          {
            async run() {
              throw new Error("transaction_response_lost");
            },
          },
        ]);
      throw new Error("transaction_response_lost");
    };
    await assert.rejects(
      receive("reply", "one", "alice@one.staff.com", { conversation: c.id }),
      /transaction_response_lost/
    );
    assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), committed ? 1 : 0);
    assert.equal(
      sql.prepare("SELECT status FROM customer_email_ingestions WHERE id='reply'").get().status,
      "failed"
    );
    env.DB.batch = batch;
    await processMail(env, "reply");
    await processMail(env, "reply");
    assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 1);
    assert.equal(
      sql.prepare("SELECT status FROM customer_email_ingestions WHERE id='reply'").get().status,
      "applied"
    );
    assert.equal(
      sql
        .prepare(
          "SELECT count(*) AS n FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
        )
        .get().n,
      1
    );
    sql.close();
  }
});

test("provider acceptance followed by receipt persistence failure reuses the provider idempotency key", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  await receive("reply", "one", "alice@one.staff.com", { conversation: c.id });
  sql
    .prepare("UPDATE customer_email_deliveries SET state='sent' WHERE recipient LIKE '%staff.com'")
    .run();
  const prepare = env.DB.prepare;
  let failReceipt = true;
  env.DB.prepare = (query) => {
    const stmt = prepare(query);
    if (query.includes("SET state='sent'")) {
      const run = stmt.run;
      stmt.run = async () => {
        if (failReceipt) {
          failReceipt = false;
          throw new Error("receipt_write_unavailable");
        }
        return run();
      };
    }
    return stmt;
  };
  const originalFetch = globalThis.fetch;
  const accepted = new Set();
  const calls = [];
  globalThis.fetch = async (_url, options) => {
    if (_url.startsWith("https://api.resend.com/domains/")) {
      const domain = _url.split("/").pop() + ".staff.com";
      return Response.json({
        name: domain,
        status: "verified",
        capabilities: { sending: "enabled" },
        records: [
          { record: "DKIM", status: "verified" },
          { record: "SPF", status: "verified" },
        ],
      });
    }
    const key = options.headers["idempotency-key"];
    accepted.add(key);
    calls.push(options);
    return Response.json({ id: "one-provider-receipt" });
  };
  try {
    await deliver(env);
    assert.equal(
      sql.prepare("SELECT last_error FROM customer_email_deliveries WHERE state='pending'").get()
        .last_error,
      "receipt_write_unavailable"
    );
    sql.prepare("UPDATE customer_email_deliveries SET next_attempt=0 WHERE state='pending'").run();
    await deliver(env);
    assert.equal(calls.length, 2);
    assert.equal(accepted.size, 1);
    assert.equal(calls[0].body, calls[1].body);
    assert.equal(
      sql
        .prepare(
          "SELECT state,provider_id FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
        )
        .get().provider_id,
      "one-provider-receipt"
    );
    assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 1);
  } finally {
    globalThis.fetch = originalFetch;
    sql.close();
  }
});

test("a staff reply without optional ancestry still routes and concurrent processing creates one note", async () => {
  const { env, sql, receive } = setup();
  const c = await receive("original", "one", "customer-a@client.com");
  const batch = env.DB.batch;
  env.DB.batch = async () => {
    throw new Error("temporarily_unavailable");
  };
  await assert.rejects(
    receive("reply", "one", "alice@one.staff.com", { conversation: c.id, messageId: "" })
  );
  env.DB.batch = batch;
  // Serialize transactions as D1 does while allowing the route work to overlap.
  let pending = Promise.resolve();
  env.DB.batch = (statements) => {
    const result = pending.then(() => batch(statements));
    pending = result.catch(() => {});
    return result;
  };
  await Promise.all([processMail(env, "reply"), processMail(env, "reply")]);
  assert.equal(count(sql, "customer_activities WHERE created_by IS NOT NULL"), 1);
  const jobs = sql
    .prepare(
      "SELECT payload FROM customer_email_deliveries WHERE recipient='customer-a@client.com'"
    )
    .all();
  assert.equal(jobs.length, 1);
  const headers = JSON.parse(jobs[0].payload).headers;
  assert.equal(headers["In-Reply-To"], undefined);
  assert.equal(headers["Auto-Submitted"], "no");
  assert.ok(headers["Message-ID"]);
  sql.close();
});
