import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createTestEnv } from "../helpers/miniflare";
import { handleCustomerEmails } from "../../src/routes/customerEmails";
import { processInquiryReply } from "../../src/services/inquiryReplyIngestion";

afterEach(() => vi.unstubAllGlobals());

it("ingests signed customer replies as notes and forwards the original MIME exactly once", async () => {
  const nativeCrypto = crypto;
  class DigestStream extends WritableStream<Uint8Array> {
    digest: Promise<ArrayBuffer>;
    constructor() {
      const hash = createHash("sha256");
      let finish!: (value: ArrayBuffer) => void;
      const digest = new Promise<ArrayBuffer>((resolve) => {
        finish = resolve;
      });
      super({
        write(chunk) {
          hash.update(chunk);
        },
        close() {
          finish(Uint8Array.from(hash.digest()).buffer);
        },
      });
      this.digest = digest;
    }
  }
  vi.stubGlobal("crypto", {
    subtle: nativeCrypto.subtle,
    randomUUID: nativeCrypto.randomUUID.bind(nativeCrypto),
    DigestStream,
  });
  const context = await createTestEnv({
    env: {
      EMAIL_INGESTION_SECRET: "test-secret",
      RESEND_API_KEY: "test",
      INQUIRY_SENDER_DOMAIN_IDS: '{"example.test":"domain-test"}',
    },
  });
  if (!context) throw Error("Miniflare unavailable; inquiry MIME integration was not verified");
  const { env, db, mf } = context;
  const token = "a".repeat(32);
  const address = `reply+${token}@ops.fromtrees.studio`;
  const forwards: { body: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (url.includes("/domains/"))
      return Response.json({
        name: "example.test",
        status: "verified",
        capabilities: { sending: "enabled" },
        records: [
          { record: "DKIM", status: "verified" },
          { record: "SPF", status: "verified" },
        ],
      });
    forwards.push({
      body: String(options.body),
      headers: options.headers as Record<string, string>,
    });
    return Response.json({ id: "forward-receipt" });
  });
  const jobs: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (job: Promise<unknown>) => jobs.push(job),
  } as unknown as ExecutionContext;
  const raw = new TextEncoder().encode(
    [
      "From: Customer <client@example.com>",
      "To: " + address,
      "Message-ID: <customer-reply@example.com>",
      "Subject: Re: Your project",
      "In-Reply-To: <inquiry-original@ops.fromtrees.studio>",
      "References: <root@example.com>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="reply-test"',
      "",
      "--reply-test",
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Please use the attached drawing.",
      "--reply-test",
      'Content-Type: text/plain; name="drawing.txt"',
      'Content-Disposition: attachment; filename="drawing.txt"',
      "Content-Transfer-Encoding: base64",
      "",
      btoa("drawing attachment bytes"),
      "--reply-test--",
      "",
    ].join("\r\n")
  );
  try {
    await db.batch([
      db.prepare(
        "INSERT INTO customers(id,workspace_id,display_name,status,created_at,updated_at) VALUES('reply-customer','default','Customer','lead','now','now')"
      ),
      db.prepare(`INSERT INTO website_submissions(id,workspace_id,integration_id,external_event_id,email,fields_json,raw_payload,received_at,customer_id,reconciliation_status)
        VALUES('reply-submission','default','integration','event','client@example.com','{}','{}','now','reply-customer','linked')`),
      db
        .prepare(
          "INSERT INTO inquiry_reply_routes VALUES(?,'reply-submission','default','reply-customer','user@example.test',?,'now')"
        )
        .bind(token, address),
      db
        .prepare(
          "INSERT INTO inquiry_mail(submission_id,kind,payload,actor,state) VALUES('reply-submission','reply',?,'user@example.test','sent')"
        )
        .bind(
          JSON.stringify({ from: "user@example.test", to: "client@example.com", reply_to: address })
        ),
    ]);
    async function inbound(
      sender = "client@example.com",
      destination = address,
      validSignature = true
    ) {
      const timestamp = String(Date.now());
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode("test-secret"),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const signature = Buffer.from(
        await crypto.subtle.sign(
          "HMAC",
          key,
          new TextEncoder().encode(`v2\n${timestamp}\n${sender}\n${destination}\n${raw.byteLength}`)
        )
      ).toString("hex");
      const request = new Request("http://internal/customer-emails/inbound", {
        method: "POST",
        body: raw,
        headers: {
          "x-ftops-email-signature-version": "2",
          "x-ftops-email-timestamp": timestamp,
          "x-ftops-email-signature": validSignature ? signature : "00".repeat(32),
          "x-ftops-envelope-from": sender,
          "x-ftops-envelope-to": destination,
          "x-ftops-raw-size": String(raw.byteLength),
        },
      });
      return handleCustomerEmails(["inbound"], request, env, ctx, new URL(request.url));
    }
    expect((await inbound(undefined, undefined, false)).status).toBe(403);
    expect(
      (await inbound(undefined, "reply+" + "b".repeat(32) + "@ops.fromtrees.studio")).status
    ).toBe(403);
    const response = await inbound();
    expect(response.status).toBe(202);
    const receipt = (await response.json()) as { id: string };
    await Promise.all(jobs);
    const note = await db
      .prepare("SELECT * FROM customer_activities WHERE source='inquiry_reply'")
      .first<Record<string, unknown>>();
    expect(note).toMatchObject({
      workspace_id: "default",
      customer_id: "reply-customer",
      external_entity_id: "reply-submission",
    });
    expect(note?.body).toContain("Please use the attached drawing.");
    const file = await db
      .prepare("SELECT storage_key FROM customer_note_files WHERE activity_id=?")
      .bind(note!.id)
      .first<{ storage_key: string }>();
    const stored = await env.R2_TASK_FILES_BUCKET.get(file!.storage_key);
    expect(new Uint8Array(await stored!.arrayBuffer())).toEqual(raw);
    expect(forwards).toHaveLength(1);
    const forwarded = JSON.parse(forwards[0].body);
    expect(forwarded).toMatchObject({
      from: "user@example.test",
      to: "user@example.test",
      reply_to: address,
      headers: {
        "In-Reply-To": "<customer-reply@example.com>",
        "X-FTOPS-Inquiry-Forward": receipt.id,
      },
    });
    expect(new Uint8Array(Buffer.from(forwarded.attachments[0].content, "base64"))).toEqual(raw);
    expect((await inbound()).status).toBe(200);
    await processInquiryReply(env, receipt.id);
    expect(forwards).toHaveLength(1);
    expect(
      await db
        .prepare("SELECT count(*) n FROM customer_activities WHERE source='inquiry_reply'")
        .first("n")
    ).toBe(1);
    const held = await inbound("unknown@example.com");
    // The same Message-ID on the same route cannot create a second receipt,
    // even if its envelope is changed by a repeated delivery.
    expect(held.status).toBe(200);
    expect(await db.prepare("SELECT count(*) n FROM customer_email_ingestions").first("n")).toBe(0);
  } finally {
    await mf.dispose();
  }
});
