// Run: node scripts/check-inquiry-routing.cjs
// Uses real SQLite and production routing/sender/delivery code; mocks MIME and provider IO.
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { readFileSync, readdirSync, mkdtempSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
let esbuild;
try { esbuild = require('esbuild'); }
catch { esbuild = require('/usr/local/lib/node_modules/wrangler/node_modules/esbuild'); }

class Bucket {
  data = new Map();
  async put(key, value) { this.data.set(key, Buffer.from(value)); }
  async get(key) {
    const data = this.data.get(key);
    return data ? { arrayBuffer: async () => Uint8Array.from(data).buffer } : null;
  }
  async delete(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) this.data.delete(key); }
}
function d1(sqlite) {
  return {
    prepare(sql) {
      let args = [];
      const statement = {
        bind(...values) { args = values; return statement; },
        async first(column) { const row = sqlite.prepare(sql).get(...args); return row ? (column ? row[column] : { ...row }) : null; },
        async all() { return { results: sqlite.prepare(sql).all(...args).map(r => ({ ...r })) }; },
        async run() { return { meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }; },
      };
      return statement;
    },
    async batch(statements) {
      sqlite.exec('BEGIN');
      try { const results = []; for (const s of statements) results.push(await s.run()); sqlite.exec('COMMIT'); return results; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
}
async function main() {
  const temporary = mkdtempSync(join(tmpdir(), 'inquiry-check-'));
  try {
    await esbuild.build({ stdin: { contents: `export * from './apps/api/src/services/inquiryReplyIngestion';
      export * from './apps/api/src/services/inquirySender'; export * from './apps/api/src/services/inquiryMail'; export * from './apps/api/src/routes/inquiryReplies';
      export { handleCustomerEmails } from './apps/api/src/routes/customerEmails';
      export { default as emailWorker } from './apps/email/src/index';`, resolveDir: process.cwd() },
      bundle: true, platform: 'node', format: 'cjs', outfile: join(temporary, 'routing.cjs'),
      plugins: [{ name: 'mime-io-seam', setup(build) {
        build.onResolve({ filter: /\/streamingMime$/ }, () => ({ path: resolve('scripts/test-support/inquiry-mime-stub.cjs') }));
        // Unrelated candidate-note handlers import Luxon. Fail if reply ingestion uses it.
        build.onResolve({ filter: /^luxon$/ }, () => ({ path: 'unused-luxon', namespace: 'test' }));
        build.onLoad({ filter: /.*/, namespace: 'test' }, () => ({ contents: `export const DateTime = new Proxy({}, {get() {throw Error('unexpected_luxon_usage')}});` }));
      } }],
    });
    const api = require(join(temporary, 'routing.cjs'));
    const sqlite = new DatabaseSync(':memory:');
    for (const file of readdirSync('apps/api/migrations').filter(f => f.endsWith('.sql')).sort()) {
      sqlite.exec(readFileSync(join('apps/api/migrations', file), 'utf8'));
    }
    console.log('PASS: all migrations apply to SQLite');
    const env = { DB: d1(sqlite), R2_CUSTOMER_EMAILS_BUCKET: new Bucket(), R2_TASK_FILES_BUCKET: new Bucket(), RESEND_API_KEY: 'test', INQUIRY_SENDER_DOMAIN_IDS: JSON.stringify({ 'example.test': 'verified-domain' }) };
    const sent = [];
    let authorized = true, failSend = false, domainOverride = null;
    global.fetch = async (url, options) => {
      if (url.includes('/domains/')) return domainOverride || Response.json({ name: 'example.test', status: authorized ? 'verified' : 'pending',
        capabilities: { sending: 'enabled' }, records: [{ record: 'DKIM', status: 'verified' }, { record: 'SPF', status: 'verified' }] });
      sent.push({ headers: options.headers, body: JSON.parse(options.body) });
      if (failSend) throw Error('simulated_transport_failure');
      return Response.json({ id: 'provider-receipt' });
    };
    const tokens = ['a'.repeat(32), 'b'.repeat(32)];
    for (let i = 0; i < 2; i++) {
      const ws = 'ws' + i, customer = 'customer' + i, submission = 'submission' + i;
      sqlite.prepare("INSERT INTO workspaces(id,name,created_at,updated_at) VALUES(?,?,?,?)").run(ws, ws, 'now', 'now');
      sqlite.prepare("INSERT INTO customers(id,workspace_id,display_name,status,created_at,updated_at) VALUES(?,?,?,'lead',?,?)").run(customer, ws, customer, 'now', 'now');
      sqlite.prepare("INSERT INTO website_submissions(id,workspace_id,integration_id,external_event_id,raw_payload,fields_json,email,customer_id,received_at,reconciliation_status) VALUES(?,?,?,?,?,'{}',?,?,?,'linked')").run(submission, ws, 'integration', submission, 'hash', 'client@example.com', customer, 'now');
      const address = `reply+${tokens[i]}@ops.fromtrees.studio`, user = `user${i}@example.test`;
      sqlite.prepare('INSERT INTO inquiry_reply_routes VALUES(?,?,?,?,?,?,?)').run(tokens[i], submission, ws, customer, user, address, 'now');
      sqlite.prepare("INSERT INTO inquiry_mail(submission_id,kind,payload,actor,state) VALUES(?,'reply',?,?,'pending')").run(submission, JSON.stringify({ from: user, to: 'client@example.com', cc: [user], reply_to: address, subject: 'Response', text: 'Hello', headers: { 'Message-ID': `<inquiry-${tokens[i]}@ops.fromtrees.studio>` } }), user);
      await api.deliver(env, submission, 'reply');
      assert.equal(sent.at(-1).body.from, user);
      assert.equal(sent.at(-1).body.reply_to, address);
    }
    assert.notEqual(sent[0].body.reply_to, sent[1].body.reply_to);
    console.log('PASS: outbound From, monitored Reply-To, threading and multiple sending users');
    authorized = false;
    await assert.rejects(api.requireAuthorizedInquirySender(env, 'user0@example.test'), /sender_not_authorized/);
    await assert.rejects(api.requireAuthorizedInquirySender(env, 'outsider@unverified.test'), /sender_not_authorized/);
    await assert.rejects(api.requireAuthorizedInquirySender(env, 'user@example.test\r\nBcc:evil@test.com'), /sender_not_authorized/);
    authorized = true;
    domainOverride = Response.json({ name: 'other.test', status: 'verified', capabilities: { sending: 'enabled' }, records: [] });
    await assert.rejects(api.requireAuthorizedInquirySender(env, 'user0@example.test'), /sender_not_authorized/);
    domainOverride = Response.json({ name: 'example.test', status: 'verified', capabilities: { sending: 'disabled' }, records: [] });
    await assert.rejects(api.requireAuthorizedInquirySender(env, 'user0@example.test'), /sender_not_authorized/);
    for (const missing of ['DKIM', 'SPF']) {
      domainOverride = Response.json({ name: 'example.test', status: 'verified', capabilities: { sending: 'enabled' },
        records: [{ record: missing === 'DKIM' ? 'SPF' : 'DKIM', status: 'verified' }, { record: missing, status: 'pending' }] });
      await assert.rejects(api.requireAuthorizedInquirySender(env, 'user0@example.test'), /sender_not_authorized/);
    }
    domainOverride = new Response('', { status: 503 });
    await assert.rejects(api.requireAuthorizedInquirySender(env, 'user0@example.test'), /sender_verification_unavailable/);
    domainOverride = null;
    console.log('PASS: sender authorization fails closed for unverified/mismatched/disabled identities and provider outages');
    const raw = Buffer.from('From: Client <client@example.com>\r\nMessage-ID: <reply1@client.test>\r\nSubject: Re: response\r\nIn-Reply-To: <outbound@test>\r\nReferences: <original@test>\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\nCustomer reply content\r\n--x\r\nContent-Disposition: attachment; filename="plan.txt"\r\n\r\nattachment bytes\r\n--x--');
    const receive = (token, sender = 'client@example.com', bytes = raw) => api.receiveInquiryReply(env, {
      envelopeTo: `reply+${token}@ops.fromtrees.studio`, forwardingEmail: sender, rawSize: bytes.length,
      raw: new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }),
    });
    const first = await receive(tokens[0]);
    failSend = true;
    await api.processInquiryReply(env, first.id);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_activities').get().n, 1);
    assert.equal(sqlite.prepare('SELECT state FROM inquiry_reply_receipts WHERE id=?').get(first.id).state, 'pending');
    const failed = sent.at(-1);
    failSend = false;
    sqlite.prepare('UPDATE inquiry_reply_receipts SET next_attempt=0 WHERE id=?').run(first.id);
    await Promise.all([api.processInquiryReply(env, first.id), api.processInquiryReply(env, first.id)]);
    assert.deepEqual(sent.at(-1), failed);
    const forward = sent.at(-1).body;
    assert.equal(forward.to, 'user0@example.test');
    assert.equal(forward.headers['In-Reply-To'], '<reply1@client.test>');
    assert.equal(forward.attachments[0].content_type, 'message/rfc822');
    assert.deepEqual(Buffer.from(forward.attachments[0].content, 'base64'), raw);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_activities').get().n, 1);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_note_files').get().n, 1);
    const activity = sqlite.prepare('SELECT * FROM customer_activities').get();
    assert.equal(activity.workspace_id, 'ws0'); assert.equal(activity.customer_id, 'customer0');
    assert.equal(activity.external_entity_id, 'submission0'); assert.match(activity.body, /Customer reply content/);
    assert.equal(sqlite.prepare('SELECT state FROM inquiry_reply_receipts WHERE id=?').get(first.id).state, 'sent');
    console.log('PASS: association, note, protected MIME attachment, forwarding content/threading, concurrent leases and retry idempotency');
    const count = sent.length;
    const duplicate = await receive(tokens[0], 'client@example.com', Buffer.concat([Buffer.from('Received: different transport\r\n'), raw]));
    assert.equal(duplicate.duplicate, true); assert.equal(duplicate.id, first.id);
    await api.processInquiryReply(env, first.id);
    assert.equal(sent.length, count);
    const other = await receive(tokens[1]); await api.processInquiryReply(env, other.id);
    assert.equal(sent.at(-1).body.to, 'user1@example.test');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM customer_activities WHERE workspace_id='ws1' AND customer_id='customer1'").get().n, 1);
    console.log('PASS: duplicate Message-ID handling across changed transport and tenant separation');
    await assert.rejects(receive('c'.repeat(32)), /email_mailbox_not_configured/);
    const foreign = await receive(tokens[0], 'intruder@example.com', Buffer.from('Message-ID: <intruder>\r\n\r\nDo not route'));
    assert.equal(foreign.status, 'needs_review');
    const loop = await receive(tokens[0], 'client@example.com', Buffer.from('Message-ID: <loop>\r\nAuto-Submitted: auto-replied\r\n\r\nLoop'));
    assert.equal(loop.status, 'needs_review');
    await api.processInquiryReply(env, foreign.id); await api.processInquiryReply(env, loop.id);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_activities').get().n, 2);
    const ownLoop = await receive(tokens[0], 'user0@example.test', Buffer.from('Message-ID: <own-loop>\r\n\r\nOwn sender'));
    assert.equal(ownLoop.status, 'needs_review');
    const list = await receive(tokens[0], 'client@example.com', Buffer.from('Message-ID: <list>\r\nList-ID: announcements.example.com\r\n\r\nList mail'));
    assert.equal(list.status, 'needs_review');
    await assert.rejects(api.receiveInquiryReply(env, { envelopeTo: `reply+${tokens[0]}@ops.fromtrees.studio`, forwardingEmail: 'client@example.com', rawSize: 1, raw: new ReadableStream({ start(c) { c.enqueue(raw); c.close(); } }) }), /email_size_mismatch/);
    console.log('PASS: unknown routes, unexpected senders and automatic mail loops held safely; bounded upload rejects size mismatch');
    const expired = await receive(tokens[0], 'client@example.com', Buffer.from('Message-ID: <expired>\r\n\r\nExpired'));
    sqlite.prepare('UPDATE inquiry_reply_receipts SET first_send=? WHERE id=?').run(Date.now() - 24 * 3600000, expired.id);
    const before = sent.length; await api.processInquiryReply(env, expired.id);
    assert.equal(sent.length, before);
    assert.equal(sqlite.prepare('SELECT state,last_error FROM inquiry_reply_receipts WHERE id=?').get(expired.id).last_error, 'idempotency_window_expired');
    console.log('PASS: ambiguous sends stop before provider idempotency expires');
    const noId = Buffer.from('Subject: No Message-ID\r\n\r\nA message without an identifier');
    const hashed = await receive(tokens[0], 'client@example.com', noId);
    assert.equal((await receive(tokens[0], 'client@example.com', noId)).id, hashed.id);
    const beforeRevoked = sent.length;
    authorized = false;
    await api.processInquiryReply(env, hashed.id);
    assert.equal(sent.length, beforeRevoked);
    assert.equal(sqlite.prepare('SELECT last_error FROM inquiry_reply_receipts WHERE id=?').get(hashed.id).last_error, 'sender_not_authorized');
    authorized = true;
    sqlite.prepare('UPDATE inquiry_reply_receipts SET next_attempt=0 WHERE id=?').run(hashed.id);
    await api.retryInquiryReplies(env);
    assert.equal(sent.length, beforeRevoked + 1);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_activities WHERE id=?').get('inquiry-reply-' + hashed.id).n, 1);
    console.log('PASS: raw hash deduplication and sender revocation/recovery during forwarding');
    const interrupted = await receive(tokens[0], 'client@example.com', Buffer.from('Message-ID: <interrupted>\r\n\r\nInterrupted before note'));
    const put = env.R2_TASK_FILES_BUCKET.put.bind(env.R2_TASK_FILES_BUCKET);
    env.R2_TASK_FILES_BUCKET.put = async () => { throw Error('storage_unavailable'); };
    const beforeStorage = sent.length;
    await api.processInquiryReply(env, interrupted.id);
    assert.equal(sent.length, beforeStorage);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_activities WHERE id=?').get('inquiry-reply-' + interrupted.id).n, 0);
    env.R2_TASK_FILES_BUCKET.put = put;
    sqlite.prepare('UPDATE inquiry_reply_receipts SET next_attempt=0 WHERE id=?').run(interrupted.id);
    await api.retryInquiryReplies(env);
    assert.equal(sent.length, beforeStorage + 1);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_activities WHERE id=?').get('inquiry-reply-' + interrupted.id).n, 1);
    console.log('PASS: storage interruption retries without forwarding before a durable note');
    const prepare = env.DB.prepare.bind(env.DB);
    env.DB.prepare = sql => {
      const statement = prepare(sql);
      if (sql.includes('INSERT INTO inquiry_reply_receipts')) {
        const run = statement.run.bind(statement);
        statement.run = async () => { await run(); throw Error('lost_insert_acknowledgement'); };
      }
      return statement;
    };
    const ambiguousRaw = Buffer.from('Message-ID: <ambiguous-insert>\r\n\r\nRetain committed original');
    await assert.rejects(receive(tokens[0], 'client@example.com', ambiguousRaw), /lost_insert_acknowledgement/);
    env.DB.prepare = prepare;
    const recovered = await receive(tokens[0], 'client@example.com', ambiguousRaw);
    assert.equal(recovered.duplicate, true);
    await api.retryInquiryReplies(env);
    assert.equal(sqlite.prepare('SELECT state FROM inquiry_reply_receipts WHERE id=?').get(recovered.id).state, 'sent');
    assert.deepEqual(Buffer.from(sent.at(-1).body.attachments[0].content, 'base64'), ambiguousRaw);
    console.log('PASS: lost receipt insert acknowledgement retains the original for retry');
    sqlite.prepare("UPDATE inquiry_mail SET state='pending',next_attempt=0 WHERE submission_id='submission0' AND kind='reply'").run();
    authorized = false;
    const beforeOutbound = sent.length;
    await api.deliver(env, 'submission0', 'reply');
    assert.equal(sent.length, beforeOutbound);
    authorized = true;
    sqlite.prepare("UPDATE inquiry_mail SET next_attempt=0,payload=json_set(payload,'$.reply_to','unsafe@example.com') WHERE submission_id='submission0' AND kind='reply'").run();
    await api.deliver(env, 'submission0', 'reply');
    assert.equal(sent.length, beforeOutbound);
    console.log('PASS: queued outbound sends recheck authorization and reject unsafe legacy headers');
    sqlite.prepare("INSERT INTO users(workspace_id,user_id,name,email,workspace_admin) VALUES('ws0','u0','First','user0@example.test',1),('ws1','u1','Second','user1@example.test',1)").run();
    sqlite.prepare("INSERT INTO website_submissions(id,workspace_id,integration_id,external_event_id,email,fields_json,raw_payload,received_at,customer_id,reconciliation_status) VALUES('new','ws0','integration','new','client@example.com','{}','{}','now','customer0','linked')").run();
    const jobs = [];
    const ctx = { waitUntil(job) { jobs.push(job); } };
    const sendRequest = user => new Request('https://internal/inquiry-replies/ws0/send/new', { method: 'POST', headers: { 'X-Auth-Request-Email': user }, body: JSON.stringify({ subject: 'New response', text: 'Hello customer', files: [], cc: [], from: 'spoof@other.test', reply_to: 'spoof@other.test' }) });
    authorized = false;
    assert.equal((await api.handleInquiryReplies(['ws0','send','new'], sendRequest('user0@example.test'), env, ctx)).status, 400);
    assert.equal(sqlite.prepare("SELECT count(*) n FROM inquiry_mail WHERE submission_id='new'").get().n, 0);
    authorized = true;
    assert.equal((await api.handleInquiryReplies(['ws0','send','new'], sendRequest('user1@example.test'), env, ctx)).status, 403);
    const badCc = sendRequest('user0@example.test');
    const badInput = await badCc.json();
    badInput.cc = ['invalid\u0000@example.test'];
    assert.equal((await api.handleInquiryReplies(['ws0','send','new'], new Request(badCc.url, { method: 'POST', headers: badCc.headers, body: JSON.stringify(badInput) }), env, ctx)).status, 400);
    const responses = await Promise.all([1, 2].map(() => api.handleInquiryReplies(['ws0','send','new'], sendRequest('user0@example.test'), env, ctx)));
    assert.deepEqual(responses.map(r => r.status), [202, 202]);
    await Promise.all(jobs);
    assert.equal(sent.at(-1).body.from, 'user0@example.test');
    assert.match(sent.at(-1).body.reply_to, /^reply\+[a-f0-9]{32}@ops\.fromtrees\.studio$/);
    assert.notEqual(sent.at(-1).body.reply_to, 'spoof@other.test');
    assert.equal(sqlite.prepare("SELECT count(*) n FROM inquiry_mail WHERE submission_id='new'").get().n, 1);
    const reviewResponse = await api.handleInquiryReplies(['ws1','inbound'], new Request('https://internal', { headers: { 'X-Auth-Request-Email': 'user1@example.test' } }), env, ctx);
    const review = await reviewResponse.json();
    assert.equal(review.length, 1); assert.equal(review[0].customer_id, 'customer1');
    console.log('PASS: real send handler enforces actor/workspace/provider identity, ignores spoofed headers, queues once and isolates operational review');
    env.EMAIL_INGESTION_SECRET = 'test-ingestion-secret';
    const newRoute = sqlite.prepare("SELECT address FROM inquiry_reply_routes WHERE submission_id='new'").get();
    const workerRaw = Buffer.from('Message-ID: <worker-reply>\r\nSubject: Signed ingestion\r\n\r\nCustomer reply through the Email Worker');
    let rejected = false;
    const inboundCtx = { waitUntil(job) { jobs.push(job); } };
    const workerEnv = { EMAIL_INGESTION_SECRET: env.EMAIL_INGESTION_SECRET, API: {
      async fetch(url, init) {
        const request = new Request(url, { ...init, duplex: 'half' });
        return api.handleCustomerEmails(['inbound'], request, env, inboundCtx, new URL(url));
      },
    } };
    const message = destination => ({ from: 'client@example.com', to: destination, rawSize: workerRaw.length,
      raw: new ReadableStream({ start(c) { c.enqueue(workerRaw); c.close(); } }), setReject() { rejected = true; } });
    const beforeWorker = sent.length;
    await api.emailWorker.email(message(newRoute.address), workerEnv);
    await Promise.all(jobs);
    assert.equal(rejected, false);
    assert.equal(sent.length, beforeWorker + 1);
    assert.equal(sent.at(-1).body.to, 'user0@example.test');
    await api.emailWorker.email(message(newRoute.address), workerEnv);
    await Promise.all(jobs);
    assert.equal(sent.length, beforeWorker + 1);
    await api.emailWorker.email(message('reply+' + 'f'.repeat(32) + '@ops.fromtrees.studio'), workerEnv);
    assert.equal(rejected, true);
    workerEnv.EMAIL_INGESTION_SECRET = 'incorrect-ingestion-secret';
    rejected = false;
    await api.emailWorker.email(message(newRoute.address), workerEnv);
    assert.equal(rejected, true);
    assert.equal(sqlite.prepare('SELECT count(*) n FROM customer_email_ingestions').get().n, 0);
    console.log('PASS: Email Worker signed ingestion, invalid signatures, unknown routing rejection and duplicate transport delivery');
    sqlite.close();
  } finally { rmSync(temporary, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
