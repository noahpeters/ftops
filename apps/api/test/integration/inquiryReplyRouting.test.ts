import { emailOperations, operateEmail } from "../../src/services/emailOperations";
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
    },
  });
  if (!context) throw Error("Miniflare unavailable; inquiry MIME integration was not verified");
  const { env, db, mf } = context;
  const token = "a".repeat(32);
  const address = `reply+${token}@ops.fromtrees.studio`;
  const forwards: { body: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    expect(url).toBe("https://api.resend.com/emails");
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
      "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=example.com",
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
      validSignature = true,
      source = raw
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
          new TextEncoder().encode(
            `v2\n${timestamp}\n${sender}\n${destination}\n${source.byteLength}`
          )
        )
      ).toString("hex");
      const request = new Request("http://internal/customer-emails/inbound", {
        method: "POST",
        body: source,
        headers: {
          "x-ftops-email-signature-version": "2",
          "x-ftops-email-timestamp": timestamp,
          "x-ftops-email-signature": validSignature ? signature : "00".repeat(32),
          "x-ftops-envelope-from": sender,
          "x-ftops-envelope-to": destination,
          "x-ftops-raw-size": String(source.byteLength),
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
      .prepare(
        "SELECT storage_key FROM customer_note_files WHERE original_filename='original.eml' AND activity_id=?"
      )
      .bind(note!.id)
      .first<{ storage_key: string }>();
    const stored = await env.R2_CUSTOMER_EMAILS_BUCKET.get(file!.storage_key);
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
    const attachment = await db
      .prepare(
        "SELECT storage_key FROM customer_note_files WHERE activity_id=? AND original_filename='drawing.txt'"
      )
      .bind(note!.id)
      .first<string>("storage_key");
    expect(await (await env.R2_CUSTOMER_EMAILS_BUCKET.get(attachment!))!.text()).toBe(
      "drawing attachment bytes"
    );
    const held = await inbound("unknown@example.com");
    // The same Message-ID on the same route cannot create a second receipt,
    // even if its envelope is changed by a repeated delivery.
    expect(held.status).toBe(200);
    const variant = (name: string, auth = "pass") =>
      new TextEncoder().encode(
        new TextDecoder()
          .decode(raw)
          .replace("customer-reply@", name + "@")
          .replace("dmarc=pass", "dmarc=" + auth)
          .replace("Subject:", "Cc: user@example.test\r\nSubject:")
      );
    const accept = async (data: Uint8Array<ArrayBuffer>) => {
      const r = await inbound("gateway@mailer.example", address, true, data);
      expect(r.status).toBe(202);
      await Promise.all(jobs);
      return ((await r.json()) as { id: string }).id;
    };
    const malformed = await accept(
      new TextEncoder().encode(
        "From: invalid\r\nSubject: missing boundary\r\nContent-Type: multipart/mixed; boundary=x\r\n\r\n--bad"
      )
    );
    expect(
      await db
        .prepare("SELECT state FROM inquiry_reply_receipts WHERE id=?")
        .bind(malformed)
        .first("state")
    ).toBe("needs_review");
    expect(
      await db
        .prepare("SELECT count(*) n FROM customer_activities WHERE id=?")
        .bind("inquiry-reply-" + malformed)
        .first("n")
    ).toBe(0);
    const spoof = await accept(variant("spoof", "fail"));
    const list = async () =>
      (await (await emailOperations(env, "default", "attention", true, 0)).json()) as {
        id: string;
        status: string;
      }[];
    expect(await list()).toContainEqual(
      expect.objectContaining({
        id: spoof,
        status: "needs_review",
        failure_reason: "email_sender_authentication_failed",
      })
    );
    const actor = {
      email: "staff@example.test",
      workspaceIds: ["default"],
      workspaceAdminIds: ["default"],
      isSystemAdmin: false,
    };
    const operation = async (id: string, action: string, workspaceId = "default", apply = false) =>
      await operateEmail(
        env,
        actor,
        "inquiry",
        id,
        action,
        new Request("https://test/", {
          method: "POST",
          body: JSON.stringify({ workspaceId, apply }),
        })
      );
    expect((await operation(spoof, "authorize", "other")).status).toBe(403);
    expect((await operation(spoof, "dismiss")).ok).toBe(true);
    const alias = await accept(variant("alias", "none"));
    expect((await operation(alias, "authorize")).ok).toBe(true);
    await processInquiryReply(env, alias);
    expect(
      await db
        .prepare("SELECT state,notification_state FROM inquiry_reply_receipts WHERE id=?")
        .bind(alias)
        .first()
    ).toMatchObject({ state: "recorded", notification_state: "suppressed" });
    expect(await (await operation(alias, "recover")).json()).toMatchObject({ dryRun: true });
    expect((await operation(alias, "recover", "default", true)).ok).toBe(true);
    expect(forwards).toHaveLength(1);
    await db
      .prepare(
        "INSERT INTO users(workspace_id,user_id,name,email) VALUES ('default','inquiry-owner','Staff','user@example.test')"
      )
      .run();
    const staffCopy = new TextEncoder().encode(
      new TextDecoder()
        .decode(variant("staff-copy"))
        .replace("header.from=example.com", "header.from=example.test")
        .replace("Customer <client@example.com>", "Staff <user@example.test>")
        .replace("To: " + address, "To: client@example.com")
        .replace("Cc: user@example.test", "Cc: " + address)
    );
    const copyId = await accept(staffCopy);
    expect(
      await db
        .prepare(
          "SELECT direction,notification_state FROM email_correspondence e JOIN inquiry_reply_receipts r ON e.activity_id='inquiry-reply-'||r.id WHERE r.id=?"
        )
        .bind(copyId)
        .first()
    ).toMatchObject({ direction: "outgoing", notification_state: "suppressed" });
    expect(forwards).toHaveLength(1);
    const fail = vi.fn(async () => new Response("unavailable", { status: 503 }));
    vi.stubGlobal("fetch", fail);
    const pending = await accept(variant("gateway"));
    expect(
      await db
        .prepare("SELECT count(*) n FROM customer_activities WHERE id=?")
        .bind("inquiry-reply-" + pending)
        .first("n")
    ).toBe(1);
    expect(
      await db
        .prepare("SELECT last_error FROM inquiry_reply_receipts WHERE id=?")
        .bind(pending)
        .first("last_error")
    ).toBe("forward_provider_503");
    await db
      .prepare("UPDATE inquiry_reply_receipts SET next_attempt=0,first_send=1 WHERE id=?")
      .bind(pending)
      .run();
    await processInquiryReply(env, pending);
    expect(fail).toHaveBeenCalledTimes(1);
    expect(
      await db
        .prepare("SELECT body FROM customer_activities WHERE id=?")
        .bind("inquiry-reply-" + pending)
        .first("body")
    ).toContain("Cc: user@example.test");
    expect((await operation(pending, "authorize")).ok).toBe(false);
    expect(
      await db
        .prepare("SELECT last_error FROM inquiry_reply_receipts WHERE id=?")
        .bind(pending)
        .first("last_error")
    ).toBe("idempotency_window_expired");
    await db
      .prepare(
        "INSERT INTO contacts(id,workspace_id,customer_id,display_name,email,status,created_at,updated_at) VALUES('alternate','default','reply-customer','Second','alias@example.com','active','now','now')"
      )
      .run();
    const other = await accept(
      new TextEncoder().encode(
        new TextDecoder()
          .decode(variant("other-contact"))
          .replace("client@example.com", "alias@example.com")
      )
    );
    expect(
      await db
        .prepare("SELECT contact_id FROM email_correspondence WHERE activity_id=?")
        .bind("inquiry-reply-" + other)
        .first("contact_id")
    ).toBe("alternate");
    const missing = variant("missing");
    const noId = new TextEncoder().encode(
      new TextDecoder().decode(missing).replace(/^Message-ID:.*$/im, "")
    );
    await accept(noId);
    expect((await inbound("gateway@mailer.example", address, true, noId)).status).toBe(200);
    expect(await db.prepare("SELECT count(*) n FROM customer_email_ingestions").first("n")).toBe(0);
  } finally {
    await mf.dispose();
  }
});
