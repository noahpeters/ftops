import { readFileSync } from "node:fs";
import { simpleParser } from "mailparser";
import { expect, it, vi } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import { receiveInquiryReply, processInquiryReply } from "../../src/services/inquiryReplyIngestion";
import { operateEmail } from "../../src/services/emailOperations";
import { handleCustomerFiles } from "../../src/routes/customerFiles";
import { insertReceipt, retryFiles } from "../../src/services/correspondence";

it("retries throttling with the identical receipt after a lost acknowledgement", async () => {
  const context = await createTestEnv();
  if (!context) throw Error("Miniflare unavailable");
  const { db, mf } = context;
  try {
    const stmt = db.prepare(
      "INSERT INTO workspaces(id,name,created_at,updated_at) VALUES('test-once','Test','now','now') ON CONFLICT DO NOTHING"
    );
    let calls = 0;
    const run = async () => {
      if (++calls === 1) throw Error("D1 throttled");
      const result = await stmt.run();
      if (calls === 2) throw Error("acknowledgement lost");
      return result;
    };
    await insertReceipt({ run } as unknown as D1PreparedStatement, "synthetic");
    expect(calls).toBe(3);
    expect(
      await db.prepare("SELECT count(*) n FROM workspaces WHERE id='test-once'").first("n")
    ).toBe(1);
  } finally {
    await mf.dispose();
  }
});

const synthetic = (authenticated: boolean) =>
  Buffer.from(
    [
      ...(authenticated
        ? [
            'Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=example.com; arc=none smtp.remote-ip="2001:db8::2"',
          ]
        : []),
      "From: test@example.com",
      "To: reply+" + "d".repeat(32) + "@ops.fromtrees.studio",
      "Subject: Project",
      "Message-ID: <replay@example.com>",
      "MIME-Version: 1.0",
      'Content-Type: multipart/mixed; boundary="files"',
      "",
      "--files",
      "Content-Type: text/html; charset=utf-8",
      "",
      '<p>Review plans</p><img src="cid:drawing">',
      ...["image/png", "application/pdf"].flatMap((type, n) => [
        "--files",
        "Content-Type: " + type,
        "Content-Disposition: " +
          (n ? "attachment" : "inline") +
          "; filename*=UTF-8''caf%C3%A9.pdf",
        ...(n ? [] : ["Content-ID: <drawing>"]),
        "Content-Transfer-Encoding: base64",
        "",
        btoa("part" + n),
      ]),
      "--files--",
      "",
    ].join("\r\n")
  );

it.each(["probe", "mailbox"])(
  "replays %s MIME through private files without duplicating the activity",
  async (mode) => {
    const local =
      !process.env.CI &&
      (mode === "probe" ? process.env.FTOPS_PROBE_EML : process.env.FTOPS_MAILBOX_EML);
    const bytes = Uint8Array.from(
      local ? (readFileSync(local) as unknown as Uint8Array) : synthetic(mode === "probe")
    );
    const parsed = await simpleParser(Buffer.from(bytes), { skipImageLinks: true });
    const sender = parsed.from!.value[0].address!;
    const address = (Array.isArray(parsed.to) ? parsed.to[0] : parsed.to)!.value[0].address!;
    const token = address.slice(6, 38);
    const context = await createTestEnv();
    if (!context) throw Error("Miniflare unavailable");
    const { env, db, mf } = context;
    const network = vi.fn(async () => new Response("offline", { status: 503 }));
    vi.stubGlobal("fetch", network);
    try {
      await db.batch([
        db.prepare(
          "INSERT INTO customers(id,workspace_id,display_name,status,created_at,updated_at) VALUES('test','default','Test','lead','now','now')"
        ),
        db
          .prepare(
            "INSERT INTO website_submissions(id,workspace_id,integration_id,external_event_id,email,fields_json,raw_payload,received_at,customer_id,reconciliation_status) VALUES('sub','default','integration','event',?,'{}','{}','now','test','linked')"
          )
          .bind(sender),
        db
          .prepare(
            "INSERT INTO inquiry_reply_routes VALUES(?,'sub','default','test','staff@example.test',?,'now')"
          )
          .bind(token, address),
        db
          .prepare(
            "INSERT INTO inquiry_mail(submission_id,kind,payload,state) VALUES('sub','reply',?,'sent')"
          )
          .bind(JSON.stringify({ to: sender, from: "staff@example.test", reply_to: address })),
      ]);
      const deliver = () =>
        receiveInquiryReply(env, {
          raw: new Response(bytes).body!,
          rawSize: bytes.length,
          forwardingEmail: "gateway@example.test",
          envelopeTo: address,
        });
      const bucket = env.R2_CUSTOMER_EMAILS_BUCKET;
      if (mode === "probe") {
        const broken = {
          ...env,
          R2_CUSTOMER_EMAILS_BUCKET: {
            createMultipartUpload: async () => {
              throw Error("storage_unavailable");
            },
          } as unknown as R2Bucket,
        };
        await expect(
          receiveInquiryReply(broken, {
            raw: new Response(bytes).body!,
            rawSize: bytes.length,
            forwardingEmail: sender,
            envelopeTo: address,
          })
        ).rejects.toThrow("storage_unavailable");
        expect(await db.prepare("SELECT count(*) n FROM inquiry_reply_receipts").first("n")).toBe(
          0
        );
        const { id } = await deliver();
        const failedCopy = new Proxy(bucket, {
          get(target, k) {
            if (k === "put")
              return async () => {
                throw Error("storage_unavailable");
              };
            const value = Reflect.get(target, k);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        await processInquiryReply({ ...env, R2_CUSTOMER_EMAILS_BUCKET: failedCopy }, id);
        expect(
          await db.prepare("SELECT file_state,file_error FROM email_correspondence").first()
        ).toMatchObject({ file_state: "pending", file_error: "storage_unavailable" });
        expect(
          await db.prepare("SELECT last_error FROM inquiry_reply_receipts").first("last_error")
        ).toBe("forward_provider_503");
        await db.prepare("UPDATE email_correspondence SET file_due=0").run();
        await retryFiles(env);
        expect((await deliver()).duplicate).toBe(true);
        expect(network).toHaveBeenCalledTimes(1);
      } else {
        await bucket.put("private/source", bytes);
        await db.batch([
          db
            .prepare(
              "INSERT INTO inquiry_reply_receipts(id,route_token,fingerprint,raw_key,envelope_from,state,created_at) VALUES('recovered',?,'test','private/source','','recorded','now')"
            )
            .bind(token),
          db.prepare(
            "INSERT INTO customer_activities(id,workspace_id,customer_id,activity_type,subject,body,source,external_entity_id,occurred_at,created_at) VALUES('inquiry-reply-recovered','default','test','note','Test','Recovered','inquiry_reply','sub','now','now')"
          ),
        ]);
        const actor = {
          email: "admin@example.test",
          isSystemAdmin: false,
          workspaceIds: ["default"],
          workspaceAdminIds: ["default"],
        };
        for (const apply of [false, true, true]) {
          const r = await operateEmail(
            env,
            actor,
            "inquiry",
            "recovered",
            "recover",
            new Request("https://test/", {
              method: "POST",
              body: JSON.stringify({ workspaceId: "default", apply }),
            })
          );
          expect(r.ok).toBe(true);
          if (!apply)
            expect(await db.prepare("SELECT count(*) n FROM customer_note_files").first("n")).toBe(
              0
            );
        }
        expect(network).not.toHaveBeenCalled();
      }
      expect(await db.prepare("SELECT count(*) n FROM customer_activities").first("n")).toBe(1);
      expect(
        await db.prepare("SELECT file_state FROM email_correspondence").first("file_state")
      ).toBe("complete");
      const files = await db
        .prepare("SELECT id,original_filename,content_id FROM customer_note_files ORDER BY id")
        .all<{ id: string; original_filename: string; content_id: string }>();
      expect(files.results.length).toBe(parsed.attachments.length + 1);
      if (!local) expect(files.results[0].content_id).toBe("drawing");
      for (const [index, a] of parsed.attachments.entries()) {
        const file = files.results[index];
        expect(file.original_filename === a.filename).toBe(true);
        const response = await handleCustomerFiles(
          [file.id, "blob"],
          new Request("https://test/", {
            headers: { "Cf-Access-Authenticated-User-Email": "admin@example.test" },
          }),
          env
        );
        expect(response.status).toBe(200);
        const downloaded = new Uint8Array(await response.arrayBuffer());
        expect(
          downloaded.length === a.content.length && downloaded.every((v, i) => v === a.content[i])
        ).toBe(true);
      }
    } finally {
      vi.unstubAllGlobals();
      await mf.dispose();
    }
  }
);
