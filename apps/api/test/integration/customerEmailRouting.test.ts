import { afterEach, expect, it, vi } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import { receiveCustomerEmail } from "../../src/services/customerEmailIngestion";
import { processEventMessage } from "../../src/processors/eventProcessor";
import { retryCustomerEmailDeliveries } from "../../src/services/customerEmailRouting";
import { route } from "../../src/lib/router";

afterEach(() => vi.unstubAllGlobals());

it("routes real MIME through ingestion, protects attachments and records a staff reply once", async () => {
  const context = await createTestEnv({
    env: {
      RESEND_API_KEY: "test-only",
      INQUIRY_SENDER_DOMAIN_IDS: JSON.stringify({ "example.com": "example" }),
      AI: {
        run: async () => ({
          response: { subject: "Project", summary: "Confirmed", confidence: 1 },
        }),
      },
    },
  });
  // Unlike legacy integration cases, this test must visibly fail if the runtime is unavailable.
  if (!context) throw new Error("Miniflare runtime unavailable for routing integration");
  const { env, db, mf } = context;
  try {
    await db.batch([
      db.prepare(
        `INSERT INTO email_ingestion_mailboxes VALUES ('routing','default','notes@in.example.com',1,NULL,'now','now')`
      ),
      db.prepare(
        `INSERT INTO users(workspace_id,user_id,name,email) VALUES ('default','routing-staff','Staff','staff@example.com')`
      ),
      db.prepare(
        `INSERT INTO email_ingestion_forwarders VALUES ('routing-staff','default','staff@example.com',1,NULL,'now','now')`
      ),
      db.prepare(
        `INSERT INTO email_staff_senders VALUES ('default','staff@example.com','staff@example.com',1)`
      ),
      db.prepare(
        `INSERT INTO customers(id,workspace_id,display_name,status,created_at,updated_at) VALUES ('routing-customer','default','Client','lead','now','now')`
      ),
      db.prepare(
        `INSERT INTO contacts(id,workspace_id,customer_id,display_name,email,is_primary,created_at,updated_at,status) VALUES ('routing-contact','default','routing-customer','Client','client@example.com',1,'now','now','active')`
      ),
    ]);
    const ingest = async (raw: string, from: string, to: string) => {
      const received = await receiveCustomerEmail(env, {
        raw: new TextEncoder().encode(raw).buffer,
        forwardingEmail: from,
        envelopeTo: to,
      });
      await processEventMessage(
        {
          source: "ftops",
          type: "customer.email.extract",
          idempotencyKey: received.id,
          payload: { ingestionId: received.id },
        },
        env
      );
      return received;
    };
    const message = (from: string, to: string, id: string) =>
      [
        "Authentication-Results: mx.cloudflare.net; dmarc=pass",
        `From: ${from}`,
        `To: ${to}`,
        `Message-ID: <${id}@example.com>`,
        "Subject: Re: Project",
        "References: <original@example.com>",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="routing"',
        "",
        "--routing",
        'Content-Type: multipart/alternative; boundary="body"',
        "",
        "--body",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Confirmed",
        "--body",
        "Content-Type: text/html; charset=utf-8",
        "",
        '<b>Confirmed</b><img src="cid:drawing">',
        "--body--",
        "--routing",
        'Content-Type: text/plain; name="dimensions.txt"',
        'Content-Disposition: attachment; filename="dimensions.txt"',
        "Content-Transfer-Encoding: base64",
        "",
        "ODQgaW5jaGVz",
        "--routing",
        'Content-Type: image/png; name="drawing.png"',
        'Content-Disposition: inline; filename="drawing.png"',
        "Content-ID: <drawing>",
        "Content-Transfer-Encoding: base64",
        "",
        "ZHJhd2luZw==",
        "--routing",
        'Content-Type: message/rfc822; name="original.eml"',
        'Content-Disposition: attachment; filename="original.eml"',
        "",
        "From: client@example.com",
        "To: staff@example.com",
        "Subject: Attached original",
        "",
        "Original message content",
        "--routing--",
        "",
      ].join("\r\n");
    await ingest(
      message("client@example.com", "notes@in.example.com", "original"),
      "client@example.com",
      "notes@in.example.com"
    );
    const conversation = await db
      .prepare(`SELECT id FROM customer_email_conversations`)
      .first<{ id: string }>();
    expect(conversation).toBeTruthy();
    const address = `reply+${conversation!.id}@in.example.com`;
    const raw = message("staff@example.com", address, "reply");
    await ingest(raw, "staff@example.com", address);
    await ingest(raw, "staff@example.com", address);
    expect(
      await db
        .prepare(
          `SELECT count(*) AS n FROM customer_activities WHERE created_by='staff@example.com'`
        )
        .first()
    ).toMatchObject({ n: 1 });
    const file = await db
      .prepare(
        `SELECT id,storage_key FROM customer_note_files WHERE original_filename='dimensions.txt'`
      )
      .first<{ id: string; storage_key: string }>();
    expect(await (await env.R2_TASK_FILES_BUCKET.get(file!.storage_key))!.text()).toBe("84 inches");
    const getFile = (email: string) =>
      route(
        new Request(`https://ftops.test/customer-files/${file!.id}/blob`, {
          headers: { "Cf-Access-Authenticated-User-Email": email },
        }),
        env,
        {} as ExecutionContext
      );
    const download = await getFile("staff@example.com");
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("84 inches");
    await db.batch([
      db.prepare(
        `INSERT INTO workspaces(id,name,created_at,updated_at) VALUES ('other','Other','now','now')`
      ),
      db.prepare(
        `INSERT INTO users(workspace_id,user_id,name,email) VALUES ('other','other-staff','Other Staff','other@example.com')`
      ),
    ]);
    expect((await getFile("other@example.com")).status).toBe(403);
    const getDeliveries = (email: string) =>
      route(
        new Request("https://ftops.test/customer-emails/deliveries?workspaceId=default", {
          headers: { "Cf-Access-Authenticated-User-Email": email },
        }),
        env,
        {} as ExecutionContext
      );
    expect((await getDeliveries("staff@example.com")).status).toBe(200);
    expect((await getDeliveries("other@example.com")).status).toBe(403);
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        if (_url === "https://api.resend.com/domains/example")
          return Response.json({
            name: "example.com",
            status: "verified",
            capabilities: { sending: "enabled" },
            records: [
              { record: "DKIM", status: "verified" },
              { record: "SPF", status: "verified" },
            ],
          });
        sent.push(JSON.parse(String(init.body)));
        return Response.json({ id: "test-receipt" });
      })
    );
    await retryCustomerEmailDeliveries(env);
    expect(sent).toHaveLength(2);
    expect(sent).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          to: "client@example.com",
          from: "staff@example.com",
          reply_to: address,
        }),
        expect.objectContaining({ to: "staff@example.com", reply_to: address }),
      ])
    );
    expect(sent[0].attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ filename: "dimensions.txt", content: "ODQgaW5jaGVz" }),
      ])
    );
    const reply = sent.find((mail) => mail.to === "client@example.com")!;
    expect(reply.text).toContain("Confirmed");
    expect(reply.html).toContain('src="cid:drawing"');
    expect(reply.headers).toMatchObject({
      "Auto-Submitted": "no",
      "In-Reply-To": "<reply@example.com>",
      References: "<original@example.com> <reply@example.com>",
    });
    expect(reply.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          filename: "drawing.png",
          content_id: "drawing",
          content: "ZHJhd2luZw==",
        }),
        expect.objectContaining({ filename: "original.eml" }),
      ])
    );
    await ingest(message("client@example.com", address, "followup"), "client@example.com", address);
    await retryCustomerEmailDeliveries(env);
    expect(sent).toHaveLength(3);
    expect(sent[2]).toMatchObject({ to: "staff@example.com", reply_to: address });
    expect(
      await db.prepare(`SELECT count(*) AS n FROM customer_email_conversations`).first()
    ).toMatchObject({ n: 1 });
    expect(
      await db
        .prepare(
          `SELECT count(*) AS n FROM customer_activities WHERE created_by='staff@example.com'`
        )
        .first()
    ).toMatchObject({ n: 1 });
  } finally {
    await mf.dispose();
  }
}, 60_000);
