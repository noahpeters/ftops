import { recordRejection, retryRejections } from "../../src/services/rejectedInquiries";
import { handleApiProxyRequest } from "../../../ui/src/worker/apiProxy";
import { processH2Inquiries } from "../../src/services/h2InquiryQueue";
import { describe, expect, it, vi } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import worker from "../../src/index";
import { handleH2WebsiteIntake } from "../../src/routes/websiteIntake";
import { route } from "../../src/lib/router";
import { encryptSecrets } from "../../src/lib/crypto/secrets";
import type { Env } from "../../src/lib/types";

const token = "test_website_credential_12345678901234567890";
const payload = {
  externalEventId: "event-1",
  email: "  Person@Example.com ",
  firstName: "Original",
  phone: "555-1234",
  budget: "around ten thousand",
  message: "A custom table",
};
function request(env: Env, path: string, body?: unknown, credential = token, method = "POST") {
  return route(
    new Request(`http://localhost${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${credential}`,
        ...(path.startsWith("/integrations") ? { Origin: "http://localhost:5173" } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
    {} as ExecutionContext
  );
}
async function setup() {
  const context = await createTestEnv({ env: { INTEGRATIONS_MASTER_KEY: "01".repeat(32) } });
  if (!context)
    throw new Error(
      "Website intake integration tests require the D1 emulator; localhost access is unavailable"
    );
  for (const [id, workspace] of [
    ["site-a", "default"],
    ["site-b", "ws_unknown"],
  ]) {
    const encrypted = await encryptSecrets(
      context.env,
      JSON.stringify({ intakeToken: id === "site-a" ? token : token + "_b" })
    );
    await context.db
      .prepare(
        `INSERT INTO integrations (id,workspace_id,provider,environment,external_account_id,secrets_key_id,secrets_ciphertext,is_active,created_at,updated_at) VALUES (?,?,'website','production',?,?,?,1,'now','now')`
      )
      .bind(id, workspace, id, encrypted.keyId, encrypted.ciphertext)
      .run();
  }
  return context;
}

describe("website intake", () => {
  it("pulls without a wakeup, replays a lost transfer receipt, and retries only unfinished destinations in FTOPS", async () => {
    const { env, db, mf } = await setup();
    env.H2_ACQUISITION_INTEGRATION_ID = "site-a";
    env.RESEND_API_KEY = "test";
    const record = {
      id: payload.externalEventId,
      notifyStaff: false,
      intake: payload,
      acknowledgement: { event: "inquiry.received", email: "person@example.com" },
      destinations: ["ftops", "resend"].map((kind) => ({
        kind,
        state: "pending",
        attempts: 0,
        nextAttempt: 0,
      })),
    };
    let transferred = false,
      loseReceipt = true;
    env.H2_INQUIRY_QUEUE = {
      fetch: async (input: RequestInfo | URL) => {
        if (String(input).endsWith("/pending")) return Response.json(transferred ? [] : [record]);
        // Both jobs already exist before H2 can acknowledge the transfer.
        expect(await db.prepare("SELECT count(*) AS n FROM h2_inquiry_jobs").first("n")).toBe(2);
        if (loseReceipt) {
          loseReceipt = false;
          return new Response(null, { status: 503 });
        }
        transferred = true;
        return Response.json({ received: true });
      },
    } as Fetcher;
    const provider = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ object: "event", event: "inquiry.received" }));
    vi.stubGlobal("fetch", provider);
    const ctx = {} as ExecutionContext;
    try {
      await processH2Inquiries(env, ctx);
      await processH2Inquiries(env, ctx);
      expect(transferred).toBe(true);
      expect(provider).toHaveBeenCalledTimes(1);
      expect(await db.prepare("SELECT count(*) AS n FROM website_submissions").first("n")).toBe(1);
      expect(
        await db
          .prepare("SELECT state,next_attempt FROM h2_inquiry_jobs WHERE kind='resend'")
          .first()
      ).toMatchObject({ state: "pending", next_attempt: expect.any(Number) });
      await db.prepare("UPDATE h2_inquiry_jobs SET next_attempt=0 WHERE kind='resend'").run();
      await Promise.all([processH2Inquiries(env, ctx), processH2Inquiries(env, ctx)]);
      expect(provider).toHaveBeenCalledTimes(2);
      expect(
        await db.prepare("SELECT count(*) AS n FROM h2_inquiry_jobs WHERE state='sent'").first("n")
      ).toBe(2);
      // A crashed acknowledgement may already have reached the customer.
      await db
        .prepare("UPDATE h2_inquiry_jobs SET state='sending',lease_until=0 WHERE kind='resend'")
        .run();
      await processH2Inquiries(env, ctx);
      expect(
        await db.prepare("SELECT state FROM h2_inquiry_jobs WHERE kind='resend'").first("state")
      ).toBe("review");
      expect(provider).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
      await mf.dispose();
    }
  });
  it("resolves private queue deliveries against the configured active integration", async () => {
    const { env, db, mf } = await setup();
    const ctx = {} as ExecutionContext;
    const request = () =>
      new Request("https://ftops.internal/h2-inquiry", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    try {
      expect((await route(request(), env, ctx)).status).toBe(404);
      expect((await handleH2WebsiteIntake(request(), env, ctx)).status).toBe(503);
      env.H2_ACQUISITION_INTEGRATION_ID = "site-b";
      expect((await handleH2WebsiteIntake(request(), env, ctx)).status).toBe(201);
      expect((await handleH2WebsiteIntake(request(), env, ctx)).status).toBe(200);
      expect(
        await db.prepare("SELECT workspace_id,integration_id FROM website_submissions").first()
      ).toEqual({ workspace_id: "ws_unknown", integration_id: "site-b" });
      await db.prepare("UPDATE integrations SET is_active=0 WHERE id='site-b'").run();
      expect((await handleH2WebsiteIntake(request(), env, ctx)).status).toBe(503);
    } finally {
      await mf.dispose();
    }
  });
  it("hands notifications off once and sends a member's edited reply with CC, template, and message attachments", async () => {
    const { env, db, mf } = await setup();
    env.APP_BASE_URL = "https://ops.example.test";
    env.DAILY_SUMMARY_FROM_EMAIL = "sender@example.test";
    env.RESEND_API_KEY = "test";
    const jobs: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (job: Promise<unknown>) => jobs.push(job),
    } as unknown as ExecutionContext;
    const mail = vi.fn(async (url: string, _options: RequestInit) => {
      expect(url).toBe("https://api.resend.com/emails");
      return Response.json({ id: "test-receipt" });
    });
    vi.stubGlobal("fetch", mail);
    const api = (path: string, body?: unknown, member = "admin") =>
      handleApiProxyRequest(
        new Request("https://ops.example.test/api/inquiry-replies/default/" + path, {
          method: body === undefined ? "GET" : "POST",
          headers: { "X-Debug-User-Email": member + "@example.test" },
          body:
            body === undefined
              ? undefined
              : body instanceof FormData || body instanceof Blob
                ? body
                : JSON.stringify(body),
        }),
        { API: { fetch: (request) => route(request as Request, env, ctx) } }
      );
    const submit = () =>
      route(
        new Request("https://ops.example.test/website-intake/site-a", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + token,
            "X-Inquiry-Notification": "ftops",
          },
          body: JSON.stringify({
            ...payload,
            lastName: "Customer",
            companyName: "Example Design",
            projectType: "Dining table",
            location: "Costa Mesa",
            timeline: "Before spring",
            sourcePath: "/contact",
            marketingConsent: {
              state: "granted",
              disclosureVersion: "website-inquiry-v1",
              capturedAt: "2026-01-01T00:00:00Z",
            },
            message: JSON.stringify({
              format: "h2-inquiry-v1",
              source_kind: "furniture",
              configurator_source: "table",
              submitted_at: "2026-01-01T00:00:00Z",
              utm_campaign: "winter",
              message: "Walnut table for six",
              details: {
                studySummary: "72 in × 36 in\nNatural finish",
                revision: 0,
                expandable: false,
                acquisition: { sessionId: "tracking-session-id" },
              },
            }),
          }),
        }),
        env,
        ctx
      );
    try {
      for (const [role, admin] of [
        ["admin", 1],
        ["staff", 0],
      ] as const)
        await db
          .prepare(
            "INSERT INTO users(workspace_id,user_id,name,email,workspace_admin,system_admin) VALUES('default',?,?,?,?,0)"
          )
          .bind(role, role, role + "@example.test", admin)
          .run();
      expect((await submit()).status).toBe(503);
      expect((await api("settings", { mailbox: "shop@example.test" }, "staff")).status).toBe(403);
      expect((await api("settings", { mailbox: "shop@example.test" })).ok).toBe(true);
      const attachmentLimit = 15 * 1024 * 1024;
      const replyAttachment = new Blob(["walnut photos"]);
      const guideBytes = attachmentLimit - replyAttachment.size;
      const upload = (filename: string, size: number) =>
        api("files?filename=" + filename, new Blob([new Uint8Array(size)]));
      const oversizedUpload = await upload("oversized.txt", attachmentLimit + 1);
      expect(oversizedUpload.status).toBe(400);
      expect(await oversizedUpload.json()).toEqual({ error: "Attachment limit is 15 MB" });
      const guideUpload = await upload("guide.txt", guideBytes);
      expect(guideUpload.status).toBe(201);
      const file = (await guideUpload.json()) as { id: string; bytes: number };
      expect(file.bytes).toBe(guideBytes);
      const extraUpload = await upload("extra.txt", replyAttachment.size + 1);
      expect(extraUpload.status).toBe(201);
      const extraFile = (await extraUpload.json()) as { id: string };
      const saveTemplate = (files: string[]) =>
        api("templates", {
          source: "furniture",
          subject: "Your table",
          text: "Hi {{first_name}}, about {{project_description}}.",
          files,
        });
      const oversizedTemplate = await saveTemplate([file.id, extraFile.id]);
      expect(oversizedTemplate.status).toBe(400);
      expect(await oversizedTemplate.json()).toEqual({
        error: "Attachments together must fit within 15 MB",
      });
      expect((await saveTemplate([file.id])).ok).toBe(true);
      const receipt = (await (await submit()).json()) as {
        submissionId: string;
        staffNotificationQueued: boolean;
      };
      expect(receipt.staffNotificationQueued).toBe(true);
      expect((await submit()).status).toBe(200);
      await Promise.all(jobs);
      const customer = await db
        .prepare("SELECT customer_id FROM website_submissions WHERE id=?")
        .bind(receipt.submissionId)
        .first<string>("customer_id");
      expect(mail).toHaveBeenCalledTimes(1);
      const emails = () =>
        mail.mock.calls.map((call) =>
          JSON.parse((call as unknown as [string, RequestInit])[1].body as string)
        );
      expect(emails()[0].text).toContain(
        "/customers/" + customer + "?inquiry=" + receipt.submissionId
      );
      expect(emails()[0]).toMatchObject({
        to: "shop@example.test",
        subject: "New customer inquiry",
      });
      const submittedLines = [
        "First name: Original",
        "Last name: Customer",
        "Company: Example Design",
        "Email: person@example.com",
        "Phone: 555-1234",
        "Project type: Dining table",
        "Project location: Costa Mesa",
        "Timeline: Before spring",
        "Budget: around ten thousand",
        "Message:\nWalnut table for six",
        "Study summary:\n72 in × 36 in\nNatural finish",
        "Revision: 0",
        "Expandable: false",
        "Source: /contact",
        "Source kind: furniture",
        "Configurator source: table",
        "utm_campaign: winter",
        "Submitted at: 2026-01-01T00:00:00Z",
        "Marketing email consent: Granted",
        "Marketing consent version: website-inquiry-v1",
      ];
      for (const line of submittedLines) {
        expect(emails()[0].text).toContain(line);
      }
      expect(emails()[0].text).not.toMatch(/h2-inquiry-v1|tracking-session-id/);
      const [draft] = (await (await api("customer/" + customer, undefined, "staff")).json()) as {
        text: string;
        files: { id: string }[];
        details: { label: string; text: string }[];
      }[];
      expect(draft).toMatchObject({
        from: "staff@example.test",
        replyTo: expect.stringMatching(
          /FTOPS monitored|^reply\+[a-f0-9]{32}@ops\.fromtrees\.studio$/
        ),
        cc: ["staff@example.test"],
      });
      expect(draft.text).toBe("Hi Original, about Walnut table for six.");
      for (const line of submittedLines) {
        const separator = line.indexOf(":");
        expect(draft.details).toContainEqual({
          label: line.slice(0, separator),
          text: line.slice(separator + 1).trimStart(),
        });
      }
      expect(JSON.stringify(draft.details)).not.toContain("tracking-session-id");
      expect(draft.files[0].id).toBe(file.id);
      const send = (cc: string[], attachment = replyAttachment) => {
        const form = new FormData();
        form.set(
          "reply",
          JSON.stringify({
            subject: "Walnut samples",
            text: "We can show you two finishes.",
            files: [file.id],
            cc,
            from: "spoof@example.test",
            reply_to: "spoof@example.test",
          })
        );
        form.append("attachment", attachment, "samples.txt");
        return api("send/" + receipt.submissionId, form, "staff");
      };
      expect((await send(["invalid-address"])).status).toBe(400);
      const oversizedReply = await send([], new Blob([replyAttachment, "!"]));
      expect(oversizedReply.status).toBe(400);
      expect(await oversizedReply.json()).toEqual({
        error: "Attachments together must fit within 15 MB",
      });
      const cc = [
        "Design@example.test",
        "design@example.test",
        "STAFF@example.test",
        "PERSON@example.com",
      ];
      const responses = await Promise.all([send(cc), send(cc)]);
      expect(responses.map((response) => response.status)).toEqual([202, 202]);
      await Promise.all(jobs);
      expect(mail).toHaveBeenCalledTimes(2);
      expect(emails()[1]).toMatchObject({
        to: "person@example.com",
        from: "staff@example.test",
        reply_to: expect.stringMatching(/^reply\+[a-f0-9]{32}@ops\.fromtrees\.studio$/),
        cc: ["staff@example.test", "Design@example.test"],
        subject: "Walnut samples",
        text: "We can show you two finishes.",
        attachments: [
          { filename: "guide.txt", content: expect.any(String) },
          { filename: "samples.txt", content: btoa("walnut photos") },
        ],
      });
      expect(emails()[1].attachments[0].content).toHaveLength(Math.ceil(guideBytes / 3) * 4);
      expect(
        await db
          .prepare(
            "SELECT file_state,direction,submission_id FROM email_correspondence WHERE submission_id=?"
          )
          .bind(receipt.submissionId)
          .first()
      ).toMatchObject({ direction: "outgoing", file_state: "complete" });
      // A different authenticated member can respond to another inquiry on the same domain.
      await db
        .prepare(
          `INSERT INTO website_submissions
        SELECT 'second-submission',workspace_id,integration_id,'second-event',email,fields_json,raw_payload,received_at,customer_id,contact_id,reconciliation_status
        FROM website_submissions WHERE id=?`
        )
        .bind(receipt.submissionId)
        .run();
      const failureLog = vi.spyOn(console, "error").mockImplementation(() => {});
      mail.mockImplementationOnce(async (url: string) => {
        expect(url).toBe("https://api.resend.com/emails");
        return Response.json({ message: "secret provider details" }, { status: 403 });
      });
      const second = await api(
        "send/second-submission",
        {
          subject: "Second reply",
          text: "Hello",
          files: [],
          from: "spoof@example.test",
        },
        "admin"
      );
      expect(second.status).toBe(202);
      await Promise.all(jobs);
      expect(emails()[2].from).toBe("admin@example.test");
      expect(failureLog).toHaveBeenCalledWith("inquiry_email_pending", {
        submissionId: "second-submission",
        kind: "reply",
        reason: "provider_403",
      });
      expect(JSON.stringify(failureLog.mock.calls)).not.toContain("secret provider details");
      expect(
        await db
          .prepare(
            "SELECT state FROM inquiry_mail WHERE submission_id='second-submission' AND kind='reply'"
          )
          .first("state")
      ).toBe("pending");
      failureLog.mockRestore();

      const sent = ((await (await api("customer/" + customer)).json()) as { id: string }[]).find(
        (entry) => entry.id === receipt.submissionId
      );
      expect(sent).toMatchObject({
        state: "sent",
        from: "staff@example.test",
        replyTo: expect.stringMatching(
          /FTOPS monitored|^reply\+[a-f0-9]{32}@ops\.fromtrees\.studio$/
        ),
        cc: ["staff@example.test", "Design@example.test"],
        files: [{ filename: "guide.txt" }, { filename: "samples.txt" }],
      });
      expect(
        (await env.R2_CUSTOMER_EMAILS_BUCKET.list({ prefix: "inquiry-replies/" })).objects
      ).toHaveLength(1);
      expect(await (await api("settings")).json()).toMatchObject({
        files: [{ id: extraFile.id }, { id: file.id }],
      });
    } finally {
      vi.unstubAllGlobals();
      await mf.dispose();
    }
  });

  it("accepts leads independently of background qualification and assesses the stored description", async () => {
    const { env, db, mf } = await setup();
    const tasks: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (task: Promise<unknown>) => tasks.push(task),
    } as unknown as ExecutionContext;
    const run = vi.fn().mockRejectedValue(new Error("unavailable"));
    env.AI = { run };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const post = (body: unknown) =>
      route(
        new Request("http://localhost/website-intake/site-a", {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(body),
        }),
        env,
        ctx
      );
    try {
      expect((await post(payload)).status).toBe(201);
      await Promise.all(tasks);
      expect(
        await db.prepare("SELECT count(*) AS n FROM customer_qualification_assessments").first()
      ).toEqual({ n: 0 });
      expect((await post(payload)).status).toBe(200);
      expect(run).toHaveBeenCalledTimes(1);
      run.mockResolvedValue({
        model: "jev-test",
        answers: {
          scope: {
            choice: "qualified",
            confidence: 0.95,
            probabilities: { qualified: 0.95, not_qualified: 0.03, unclear: 0.02 },
          },
        },
      });
      expect(
        (
          await post({
            ...payload,
            externalEventId: "event-2",
            message: JSON.stringify({
              format: "h2-inquiry-v1",
              message: "A custom walnut table",
              utm_source: "example",
              budget: "private",
            }),
          })
        ).status
      ).toBe(201);
      await Promise.all(tasks);
      expect(run.mock.calls[1][0]).toBe("typesafe/jev");
      expect(run.mock.calls[1][1].state).toEqual({ project_description: "A custom walnut table" });
      expect(
        await db
          .prepare(
            "SELECT classification,source_type,input_snapshot FROM customer_qualification_assessments"
          )
          .first()
      ).toMatchObject({
        classification: "qualified",
        source_type: "website_submission",
        input_snapshot: "A custom walnut table",
      });
    } finally {
      log.mockRestore();
      await mf.dispose();
    }
  });

  it("persists optional Meta attribution with its original inquiry and rejects malformed metadata", async () => {
    const { env, db, mf } = await setup();
    try {
      const metaAttribution = {
        fbclid: "click_123",
        fbc: "fb.1.1791130000000.click_123",
        fbp: "fb.1.1791130000000.123456",
        fbclidCapturedAt: "2026-10-04T17:00:00.000Z",
      };
      const body = { ...payload, metaAttribution };
      const accepted = await request(env, "/website-intake/site-a", body);
      expect(accepted.status).toBe(201);
      expect((await request(env, "/website-intake/site-a", body)).status).toBe(200);
      const row = await db
        .prepare(
          "SELECT fields_json,raw_payload,external_event_id,contact_id FROM website_submissions"
        )
        .first<{
          fields_json: string;
          raw_payload: string;
          external_event_id: string;
          contact_id: string;
        }>();
      expect(JSON.parse(row!.fields_json).metaAttribution).toEqual(metaAttribution);
      expect(JSON.parse(row!.raw_payload).metaAttribution).toEqual(metaAttribution);
      expect(row!.external_event_id).toBe(payload.externalEventId);
      expect(row!.contact_id).toBeTruthy();
      for (const invalid of [
        null,
        [],
        { fbp: 123 },
        { extra: "value" },
        { fbclid: "x".repeat(2001) },
        { fbclidCapturedAt: "invalid" },
      ]) {
        expect(
          (
            await request(env, "/website-intake/site-a", {
              ...payload,
              externalEventId: "invalid",
              metaAttribution: invalid,
            })
          ).status
        ).toBe(400);
      }
      expect(await db.prepare("SELECT count(*) AS n FROM website_submissions").first()).toEqual({
        n: 1,
      });
    } finally {
      await mf.dispose();
    }
  });

  it("serves the public intake URL through the deployed Worker entry point", async () => {
    const { env, mf } = await setup();
    try {
      const url = "https://api.from-trees.com/website-intake/site-a";
      const unauthenticated = await worker.fetch(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        }),
        env,
        {} as ExecutionContext
      );
      expect(unauthenticated.status).toBe(401);
      expect(await unauthenticated.json()).toEqual({ error: "invalid_integration_credential" });
      const accepted = await worker.fetch(
        new Request(url, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        }),
        env,
        {} as ExecutionContext
      );
      expect(accepted.status).toBe(201);
      expect(accepted.headers.get("Cache-Control")).toContain("no-store");
    } finally {
      await mf.dispose();
    }
  });

  it("rolls back a failed batch and safely retries distinct concurrent new events", async () => {
    const { env, db, mf } = await setup();
    try {
      await db
        .prepare(
          `CREATE TRIGGER fail_activity BEFORE INSERT ON customer_activities BEGIN SELECT RAISE(ABORT,'test_failure'); END`
        )
        .run();
      await expect(request(env, "/website-intake/site-a", payload)).rejects.toThrow("test_failure");
      for (const table of ["website_submissions", "customers", "contacts", "customer_activities"]) {
        expect(await db.prepare(`SELECT count(*) AS n FROM ${table}`).first()).toEqual({ n: 0 });
      }
      await db.prepare(`DROP TRIGGER fail_activity`).run();
      const responses = await Promise.all(
        [1, 2].map((n) =>
          request(env, "/website-intake/site-a", { ...payload, externalEventId: `new-${n}` })
        )
      );
      expect(responses.map((r) => r.status)).toEqual([201, 201]);
      expect(await db.prepare(`SELECT count(*) AS n FROM contacts`).first()).toEqual({ n: 1 });
      expect(await db.prepare(`SELECT count(*) AS n FROM website_submissions`).first()).toEqual({
        n: 2,
      });
    } finally {
      await mf.dispose();
    }
  });

  it("assigns credentials, normalizes domains, and regenerates without exposing saved secrets", async () => {
    const { env, db, mf } = await setup();
    try {
      const create = await request(env, "/integrations", {
        workspaceId: "default",
        provider: "website",
        environment: "production",
        sourceDomain: "HTTPS://WWW.Example.COM/contact",
        displayName: "Main site",
      });
      expect(create.status).toBe(201);
      expect(create.headers.get("Cache-Control")).toBe("no-store");
      const row = (await create.json()) as {
        id: string;
        intakeCredential: string;
        external_account_id: string;
      };
      expect(row.external_account_id).toBe("www.example.com");
      expect(row.intakeCredential).toMatch(/^[a-f0-9]{64}$/);
      expect(row).not.toHaveProperty("secrets_ciphertext");
      const stored = await db
        .prepare(`SELECT secrets_ciphertext FROM integrations WHERE id=?`)
        .bind(row.id)
        .first<{ secrets_ciphertext: string }>();
      expect(stored!.secrets_ciphertext).not.toContain(row.intakeCredential);
      expect(
        (await request(env, `/website-intake/${row.id}`, payload, row.intakeCredential)).status
      ).toBe(201);
      const domainEdit = await request(
        env,
        `/integrations/${row.id}`,
        { sourceDomain: "example.org." },
        token,
        "PATCH"
      );
      expect(await domainEdit.json()).toMatchObject({ external_account_id: "example.org" });
      const rotate = await request(
        env,
        `/integrations/${row.id}`,
        { regenerateCredential: true },
        token,
        "PATCH"
      );
      expect(rotate.status).toBe(200);
      expect(rotate.headers.get("Cache-Control")).toBe("no-store");
      const next = (await rotate.json()) as { intakeCredential: string };
      expect(next.intakeCredential).toMatch(/^[a-f0-9]{64}$/);
      expect(next.intakeCredential).not.toBe(row.intakeCredential);
      expect(
        (await request(env, `/website-intake/${row.id}`, payload, row.intakeCredential)).status
      ).toBe(401);
      expect(
        (await request(env, `/website-intake/${row.id}`, payload, next.intakeCredential)).status
      ).toBe(200);
      for (const path of ["/integrations?workspaceId=default", `/integrations/${row.id}`]) {
        const read = await request(env, path, undefined, token, "GET");
        const text = await read.text();
        expect(text).not.toContain(next.intakeCredential);
        expect(text).not.toContain("intakeCredential");
        expect(text).not.toContain("secrets_ciphertext");
      }
      expect(
        (
          await request(
            env,
            `/integrations/${row.id}`,
            { secrets: { intakeToken: token } },
            token,
            "PATCH"
          )
        ).status
      ).toBe(400);
      await db.prepare(`UPDATE integrations SET provider='quo' WHERE id=?`).bind(row.id).run();
      expect(
        (
          await request(
            env,
            `/integrations/${row.id}`,
            { regenerateCredential: true },
            token,
            "PATCH"
          )
        ).status
      ).toBe(400);
      expect(
        (await request(env, `/website-intake/${row.id}`, payload, next.intakeCredential)).status
      ).toBe(401);
    } finally {
      await mf.dispose();
    }
  });

  it("rejects invalid or duplicate source domains and unauthorized regeneration", async () => {
    const { env, db, mf } = await setup();
    try {
      const base = { workspaceId: "default", provider: "website", environment: "production" };
      for (const sourceDomain of [
        "",
        "new-site",
        "localhost",
        "127.0.0.1",
        "https://user:password@example.com",
        "https://example.com:8080",
        "ftp://example.com",
        "-bad.example.com",
        "bad domain.com",
      ]) {
        expect((await request(env, "/integrations", { ...base, sourceDomain })).status).toBe(400);
      }
      expect(
        (
          await request(env, "/integrations", {
            ...base,
            sourceDomain: "example.com",
            secrets: { intakeToken: token },
          })
        ).status
      ).toBe(400);
      const results = await Promise.all(
        [1, 2].map(() => request(env, "/integrations", { ...base, sourceDomain: "example.com" }))
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      const created = (await results.find((r) => r.status === 201)!.json()) as { id: string };
      const withoutOrigin = await route(
        new Request(`http://localhost/integrations/${created.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ regenerateCredential: true }),
        }),
        env,
        {} as ExecutionContext
      );
      expect(withoutOrigin.status).toBe(403);
      await db
        .prepare(
          `INSERT INTO users(workspace_id,user_id,name,email,workspace_admin,system_admin) VALUES ('ws_unknown','outsider','Outsider','outsider@example.com',1,0)`
        )
        .run();
      for (const method of ["GET", "PATCH"]) {
        const denied = await route(
          new Request(`http://localhost/integrations/${created.id}`, {
            method,
            headers: {
              "X-Debug-User-Email": "outsider@example.com",
              Origin: "http://localhost:5173",
              "content-type": "application/json",
            },
            ...(method === "PATCH" ? { body: JSON.stringify({ regenerateCredential: true }) } : {}),
          }),
          env,
          {} as ExecutionContext
        );
        expect(denied.status).toBe(403);
      }
    } finally {
      await mf.dispose();
    }
  });

  it("resolves tenants from credentials and rejects authority/CRUD fields and inactive integrations", async () => {
    const { env, db, mf } = await setup();
    try {
      expect((await request(env, "/website-intake/site-a", payload, "wrong")).status).toBe(401);
      expect((await request(env, "/website-intake/missing", payload)).status).toBe(401);
      for (const body of [
        { ...payload, workspaceId: "ws_unknown" },
        { ...payload, customerId: "x" },
        { ...payload, marketingConsent: false },
        { ...payload, opportunity: { description: "x", type: "furniture", budgetCents: "100" } },
      ]) {
        expect((await request(env, "/website-intake/site-a", body)).status).toBe(400);
      }
      expect(
        (await request(env, "/website-intake/site-a?workspaceId=ws_unknown", payload)).status
      ).toBe(400);
      expect((await request(env, "/website-intake/site-a", undefined, token, "GET")).status).toBe(
        405
      );
      expect(
        (await request(env, "/website-intake/site-a", { ...payload, message: "x".repeat(66000) }))
          .status
      ).toBe(413);
      expect((await request(env, "/website-intake/site-a", payload)).status).toBe(201);
      expect((await request(env, "/website-intake/site-b", payload)).status).toBe(401);
      expect((await request(env, "/website-intake/site-b", payload, token + "_b")).status).toBe(
        201
      );
      expect(
        (await db.prepare(`SELECT workspace_id FROM customers ORDER BY workspace_id`).all()).results
      ).toEqual([{ workspace_id: "default" }, { workspace_id: "ws_unknown" }]);
      await db.prepare(`UPDATE integrations SET is_active=0 WHERE id='site-a'`).run();
      expect((await request(env, "/website-intake/site-a", payload)).status).toBe(401);
    } finally {
      await mf.dispose();
    }
  });

  it("is atomic and idempotent under concurrent events, preserves raw evidence and established identities", async () => {
    const { env, db, mf } = await setup();
    try {
      const responses = await Promise.all([
        request(env, "/website-intake/site-a", payload),
        request(env, "/website-intake/site-a", payload),
      ]);
      expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
      expect(
        (await request(env, "/website-intake/site-a", { ...payload, message: "changed" })).status
      ).toBe(409);
      await Promise.all(
        [2, 3].map((n) =>
          request(env, "/website-intake/site-a", {
            ...payload,
            externalEventId: `event-${n}`,
            firstName: "Conflicting",
            phone: "new",
            lastName: "Added",
            message: `Inquiry revision ${n}`,
          })
        )
      );
      expect(await db.prepare(`SELECT count(*) AS n FROM customers`).first()).toEqual({ n: 1 });
      expect(
        await db
          .prepare(
            `SELECT first_name,last_name,phone,email,marketing_email_permission FROM contacts`
          )
          .first()
      ).toEqual({
        first_name: "Original",
        last_name: "Added",
        phone: "555-1234",
        email: "person@example.com",
        marketing_email_permission: "unknown",
      });
      const notes = await db
        .prepare(
          `SELECT a.body FROM customer_activities a
           JOIN website_submissions s ON s.id=a.external_entity_id AND s.customer_id=a.customer_id
           WHERE a.activity_type='note' AND a.source='website' AND a.is_human_authored=0
           ORDER BY s.external_event_id`
        )
        .all<{ body: string }>();
      expect(notes.results.map(({ body }) => body)).toEqual([
        expect.stringContaining("First name: Original"),
        expect.stringContaining("Message:\nInquiry revision 2"),
        expect.stringContaining("Message:\nInquiry revision 3"),
      ]);
      expect(await db.prepare(`SELECT count(*) AS n FROM customer_opportunities`).first()).toEqual({
        n: 0,
      });
      const row = await db
        .prepare(
          `SELECT raw_payload,fields_json FROM website_submissions WHERE external_event_id='event-1'`
        )
        .first<{ raw_payload: string; fields_json: string }>();
      expect(JSON.parse(row!.raw_payload)).toEqual(payload);
      expect(JSON.parse(row!.fields_json).budget).toBe(payload.budget);
      await expect(
        db.prepare(`UPDATE website_submissions SET email='other'`).run()
      ).rejects.toThrow("immutable");
      await expect(db.prepare(`DELETE FROM website_submissions`).run()).rejects.toThrow(
        "immutable"
      );
    } finally {
      await mf.dispose();
    }
  });

  it("retains consent history, ignores not_provided, supports revocation and ignores stale grants", async () => {
    const { env, db, mf } = await setup();
    try {
      const send = (id: string, consent?: unknown) =>
        request(env, "/website-intake/site-a", {
          ...payload,
          externalEventId: id,
          ...(consent ? { marketingConsent: consent } : {}),
        });
      expect(
        (await send("bad-grant", { state: "granted", capturedAt: "2026-01-01T00:00:00Z" })).status
      ).toBe(400);
      expect(
        (
          await send("grant", {
            state: "granted",
            disclosureVersion: "v1",
            capturedAt: "2026-01-01T00:00:00Z",
          })
        ).status
      ).toBe(201);
      await send("unspecified");
      expect(await db.prepare(`SELECT marketing_email_permission FROM contacts`).first()).toEqual({
        marketing_email_permission: "allowed",
      });
      await send("revoke", { state: "revoked", capturedAt: "2026-01-02T00:00:00Z" });
      await send("stale", {
        state: "granted",
        disclosureVersion: "v1",
        capturedAt: "2026-01-01T12:00:00Z",
      });
      await send("tie", {
        state: "granted",
        disclosureVersion: "v1",
        capturedAt: "2026-01-02T00:00:00Z",
      });
      await send("not-provided", { state: "not_provided" });
      expect(await db.prepare(`SELECT marketing_email_permission FROM contacts`).first()).toEqual({
        marketing_email_permission: "not_allowed",
      });
      expect(
        await db.prepare(`SELECT count(*) AS n FROM contact_marketing_events`).first()
      ).toEqual({ n: 4 });
      await expect(db.prepare(`DELETE FROM contact_marketing_events`).run()).rejects.toThrow(
        "immutable"
      );
    } finally {
      await mf.dispose();
    }
  });

  it("keeps ambiguous and archived matches for review without modifying contacts", async () => {
    const { env, db, mf } = await setup();
    try {
      await request(env, "/website-intake/site-a", payload);
      await db.prepare(`UPDATE contacts SET status='archived'`).run();
      const archived = await request(env, "/website-intake/site-a", {
        ...payload,
        externalEventId: "archived",
      });
      expect(await archived.json()).toMatchObject({ status: "needs_review" });
      await db.prepare(`UPDATE contacts SET status='active'`).run();
      await db
        .prepare(
          `INSERT INTO contacts(id,workspace_id,customer_id,display_name,email,created_at,updated_at) SELECT 'duplicate',workspace_id,customer_id,'Duplicate',email,created_at,updated_at FROM contacts`
        )
        .run();
      const ambiguous = await request(env, "/website-intake/site-a", {
        ...payload,
        externalEventId: "ambiguous",
        marketingConsent: { state: "revoked", capturedAt: "2026-01-01T00:00:00Z" },
      });
      expect(await ambiguous.json()).toMatchObject({ status: "needs_review" });
      expect(await db.prepare(`SELECT count(*) AS n FROM customer_activities`).first()).toEqual({
        n: 1,
      });
      expect(
        await db.prepare(`SELECT count(*) AS n FROM contact_marketing_events`).first()
      ).toEqual({ n: 0 });
    } finally {
      await mf.dispose();
    }
  });

  it("includes plain text and structured opportunity details in an unmatched inquiry notification", async () => {
    const { env, db, mf } = await setup();
    env.APP_BASE_URL = "https://ops.example.test";
    env.DAILY_SUMMARY_FROM_EMAIL = "sender@example.test";
    env.RESEND_API_KEY = "test";
    const jobs: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (job: Promise<unknown>) => jobs.push(job),
    } as unknown as ExecutionContext;
    const mail = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ id: "test-receipt" })
    );
    vi.stubGlobal("fetch", mail);
    try {
      await request(env, "/website-intake/site-a", payload);
      await db.prepare("UPDATE contacts SET status='archived'").run();
      await db.prepare("INSERT INTO inquiry_settings VALUES('default','shop@example.test')").run();
      const result = await route(
        new Request("https://ops.example.test/website-intake/site-a", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: "Bearer " + token,
            "X-Inquiry-Notification": "ftops",
          },
          body: JSON.stringify({
            ...payload,
            externalEventId: "unmatched-inquiry",
            message: "A custom table\nSeating for ten",
            opportunity: { description: "Dining table", type: "furniture", budgetCents: 500000 },
          }),
        }),
        env,
        ctx
      );
      expect(result.status).toBe(201);
      const receipt = (await result.json()) as { submissionId: string; status: string };
      expect(receipt.status).toBe("needs_review");
      await Promise.all(jobs);
      expect(mail).toHaveBeenCalledOnce();
      const notification = JSON.parse(mail.mock.calls[0][1].body as string);
      expect(notification.text).toContain("Message:\nA custom table\nSeating for ten");
      expect(notification.text).toContain(
        "Opportunity type: furniture\nOpportunity budget (cents): 500000\nOpportunity description: Dining table"
      );
      expect(notification.text).toContain(
        "Review unmatched inquiry: https://ops.example.test/customers?inquiry=" +
          receipt.submissionId +
          "&workspace=default"
      );
    } finally {
      vi.unstubAllGlobals();
      await mf.dispose();
    }
  });

  it("creates or links opportunities only with explicit structured amounts", async () => {
    const { env, db, mf } = await setup();
    try {
      const opportunity = { description: "Dining table", type: "furniture", budgetCents: 500000 };
      expect(
        (await request(env, "/website-intake/site-a", { ...payload, opportunity })).status
      ).toBe(201);
      expect(
        (
          await request(env, "/website-intake/site-a", {
            ...payload,
            externalEventId: "event-2",
            opportunity: { ...opportunity, budgetCents: 700000 },
          })
        ).status
      ).toBe(201);
      expect(
        await db
          .prepare(`SELECT count(*) AS n,max(budget_cents) AS budget FROM customer_opportunities`)
          .first()
      ).toEqual({ n: 1, budget: 500000 });
      expect(
        await db.prepare(`SELECT count(*) AS n FROM website_submission_opportunities`).first()
      ).toEqual({ n: 2 });
    } finally {
      await mf.dispose();
    }
  });

  it("exposes staff contact preferences and history while enforcing workspace access", async () => {
    const { env, db, mf } = await setup();
    try {
      await request(env, "/website-intake/site-a", payload);
      const contact = await db
        .prepare(`SELECT id,customer_id FROM contacts`)
        .first<{ id: string; customer_id: string }>();
      const path = `/customers/${contact!.customer_id}/contacts/${contact!.id}`;
      const patch = await request(
        env,
        path,
        { marketingEmailPermission: "allowed" },
        token,
        "PATCH"
      );
      expect(patch.status).toBe(200);
      const detail = await request(env, path, undefined, token, "GET");
      expect(await detail.json()).toMatchObject({
        marketing_email_permission: "allowed",
        marketing_email_history: [{ source: "manual", permission: "allowed" }],
      });
      expect(
        (await request(env, path, { marketingEmailPermission: "invalid" }, token, "PATCH")).status
      ).toBe(400);
      await request(env, path, { marketingEmailPermission: "unknown" }, token, "PATCH");
      expect(
        await db.prepare(`SELECT count(*) AS n FROM contact_marketing_events`).first()
      ).toEqual({ n: 2 });
      await db
        .prepare(
          `INSERT INTO users(workspace_id,user_id,name,email,workspace_admin,system_admin) VALUES ('ws_unknown','outsider','Outsider','outsider@example.com',0,0)`
        )
        .run();
      const forbidden = await route(
        new Request(`http://localhost${path}`, {
          headers: { "X-Debug-User-Email": "outsider@example.com" },
        }),
        env,
        {} as ExecutionContext
      );
      expect(forbidden.status).toBe(403);
      expect(
        (await request(env, "/website-submissions?workspaceId=default", undefined, token, "GET"))
          .status
      ).toBe(403);
      expect(
        (
          await request(env, "/website-intake/site-a", {
            ...payload,
            externalEventId: "still-valid",
          })
        ).status
      ).toBe(201);
    } finally {
      await mf.dispose();
    }
  });
});

it("isolates rejections, skips unattributed visits and retries Meta with one stable event", async () => {
  const { env, db, mf } = await setup();
  const tasks: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => tasks.push(p) } as unknown as ExecutionContext;
  env.H2_ACQUISITION_INTEGRATION_ID = "site-a";
  await db
    .prepare("UPDATE integrations SET external_account_id='from-trees.com' WHERE id='site-a'")
    .run();
  env.RESEND_API_KEY = "test";
  env.DAILY_SUMMARY_FROM_EMAIL = "notifications@fromtrees.studio";
  env.META_DATASET_ID = "123";
  env.META_CAPI_TOKEN = "dummy";
  const send = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ events_received: 1 }));
  const mail = vi.fn(async (_init: RequestInit) => Response.json({ id: "test-email" }));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    url === "https://api.resend.com/emails" ? mail(init) : send(url, init)
  );
  try {
    const row = {
      id: "aaaaaaaa-bbbb-cccc-dddd-000000000001",
      path: "/contact",
      at: Date.now(),
      notice: "cease-v1",
      message: "private pitch",
      email: "private@example.org",
      meta: { agent: "Browser", fbc: "fb.1.1798000000000.realClick" },
    };
    const post = (body: unknown) =>
      recordRejection(
        new Request("https://internal/rejected-inquiry", {
          method: "POST",
          body: JSON.stringify(body),
        }),
        env,
        ctx
      );
    expect((await post(row)).status).toBe(200);
    await Promise.all(tasks);
    await post(row);
    await post({
      ...row,
      id: row.id.slice(0, -1) + "2",
      meta: { agent: "Browser", fbp: "fb.1.1798000000000.1234" },
    });
    await Promise.all(tasks);
    expect(send).toHaveBeenCalledTimes(1);
    await db.prepare("UPDATE rejected_inquiries SET next_attempt=0").run();
    await retryRejections(env);
    expect(send).toHaveBeenCalledTimes(2);
    expect(mail).toHaveBeenCalledTimes(2);
    for (const [options] of mail.mock.calls) {
      expect(JSON.parse(String(options.body))).toMatchObject({
        to: "spam-alert@fromtrees.studio",
        text: expect.stringContaining("private pitch"),
      });
    }
    expect(
      new Set(mail.mock.calls.map(([o]) => new Headers(o.headers).get("idempotency-key"))).size
    ).toBe(2);
    const body = send.mock.calls[0][1].body;
    expect(body).toEqual(send.mock.calls[1][1].body);
    expect(body).not.toContain("private");
    expect(JSON.parse(body).data[0]).toMatchObject({
      event_name: "UnqualifiedLead",
      user_data: { fbc: row.meta.fbc },
    });
    expect(
      (await db.prepare("SELECT meta_state FROM rejected_inquiries ORDER BY submission_id").all())
        .results
    ).toEqual([{ meta_state: "sent" }, { meta_state: "skipped" }]);
    for (const table of ["website_submissions", "inquiry_mail", "customers"])
      expect(await db.prepare("SELECT count(*) AS n FROM " + table).first("n")).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    await mf.dispose();
  }
});
