import { it, expect, vi } from "vitest";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { createTestEnv } from "../helpers/miniflare";
import { issueProducer } from "../../src/customerEvents/auth";
import { scopes } from "../../src/customerEvents/contract";
import {
  administerEvent,
  processReceipt,
  recoverEvents,
  maintainEvents,
} from "../../src/customerEvents/processing";
import worker from "../../src/index";

const specimen = {
  externalId: "A1",
  type: "fieldwork.lichen.fluoresced",
  schemaVersion: 17,
  occurredAt: "2025-04-01T10:12:33-07:00",
  title: "New fluorescence reading",
  customers: [{ id: "one" }, { id: "two" }],
  metadata: { sensor: { series: [1, 2, 3] } },
  actor: { id: "test", name: "Synthetic field team" },
  entity: { id: "lab-7", type: "survey", version: "11" },
  presentation: { icon: "camera", label: "Observation", category: "Samples" },
  blocks: [
    { type: "text", text: "A rare result" },
    { type: "markdown", text: "**Yellow**" },
    { type: "html", text: '<p onclick="evil()">Safe</p><script>evil()</script>' },
    { type: "fields", items: [{ label: "Intensity", value: "47 cd" }] },
    { type: "money", amount: "50.15", currency: "GBP", label: "Materials" },
    { type: "link", label: "View survey", url: "https://example.test/survey/7" },
  ],
};
const master = "ab".repeat(32);
async function setup(script?: string) {
  const context = await createTestEnv({
    script,
    eventQueue: Boolean(script),
    env: { INTEGRATIONS_MASTER_KEY: master },
  });
  if (!context) throw Error("D1 emulator required");
  const { db, env } = context;
  await db
    .prepare(
      `INSERT INTO customers(id,workspace_id,display_name,created_at,updated_at) VALUES
 ('one','default','Synthetic','now','now'),('two','default','Synthetic two','now','now'),('other','ws_unknown','Elsewhere','now','now')`
    )
    .run();
  const p = await issueProducer(env, "default", "field-lab", scopes);
  return { ...context, p };
}
const root = "https://api.from-trees.com/customer-events/v1/";
it("persists once, distinguishes partial failures, isolates instances and recovers interrupted processing", async () => {
  const { env, db, mf, p } = await setup();
  try {
    const call = async (
      path: string,
      body?: unknown,
      token = p.credential
    ): Promise<{ status: number; id?: string; results?: unknown }> => {
      const response = await worker.fetch(
        new Request(root + path, {
          method: body ? "POST" : "GET",
          body: body ? JSON.stringify(body) : undefined,
          headers: {
            "content-type": "application/json",
            Authorization: "Bearer " + token,
            "x-debug-user-email": "admin@example.test",
          },
        }),
        env,
        {} as ExecutionContext
      );
      return { status: response.status, ...((await response.json()) as Record<string, unknown>) };
    };
    const send = vi.fn(async () => {
      throw Error("synthetic queue interruption");
    });
    env.EVENT_QUEUE.send = send;
    const results = await Promise.all([call("events", specimen), call("events", specimen)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 202]);
    const id = String(results[0].id);
    expect(results[1].id).toBe(id);
    expect(send).toHaveBeenCalledTimes(1);
    expect(await call("events", { ...specimen, title: "changed" })).toMatchObject({ status: 409 });
    expect(await call("events", { ...specimen, producer: "other" })).toMatchObject({ status: 422 });
    expect(await call("events", { ...specimen, workspaceId: "ws_unknown" })).toMatchObject({
      status: 422,
    });
    expect(
      await call("events", { ...specimen, externalId: "cross", customers: [{ id: "other" }] })
    ).toMatchObject({ status: 422 });
    expect(
      await call("events", { ...specimen, externalId: "bad", contactIds: ["missing"] })
    ).toMatchObject({ status: 422 });
    expect(await call("events", specimen, "bad")).toMatchObject({ status: 401 });
    expect(await call("results/" + id)).toMatchObject({ state: "accepted" });
    await recoverEvents(env);
    await Promise.all([processReceipt(env, id), processReceipt(env, id)]);
    const event = await call("events/" + id);
    expect(event).toMatchObject({
      state: "processed",
      attempts: 1,
      customerIds: ["one", "two"],
      event: { metadata: specimen.metadata, occurredAt: "2025-04-01T17:12:33.000Z" },
    });
    expect(JSON.stringify(event)).not.toContain("evil");
    expect(await call("lookup", { externalId: "A1" })).toMatchObject({ id });
    expect(await call("customers/lookup", { id: "one" })).toMatchObject({ id: "one" });
    const another = await issueProducer(env, "default", "rental", scopes);
    expect(await call("events/" + id, undefined, another.credential)).toMatchObject({
      status: 404,
    });
    const older = {
      externalId: "A1",
      type: "rental.kayak.returned",
      schemaVersion: 1,
      title: "Dock 3",
      occurredAt: "2025-03-02T02:00:00Z",
      customers: [{ id: "one" }],
      blocks: [{ type: "status", label: "Inspection", value: "complete" }],
    };
    expect(await call("events", older, another.credential)).toMatchObject({ status: 202 });
    const withdrawal = {
      ...older,
      externalId: "A2",
      relatedEvents: [{ id, relationship: "retracts" }],
    };
    expect(await call("events", withdrawal, another.credential)).toMatchObject({ status: 422 });
    const events = [
      specimen,
      withdrawal,
      { ...older, type: "bad" },
      { ...older, externalId: "A3", relatedEvents: [{ id, relationship: "corrects" }] },
    ];
    for (const status of [202, 200]) {
      const batch = await call("batch", { events });
      expect(batch.results).toMatchObject([
        { status: 200 },
        { status },
        { status: 422 },
        { status },
      ]);
    }
    await recoverEvents(env);
    expect(
      await db
        .prepare("SELECT count(*) n FROM event_refs WHERE kind='event' AND target_id=?")
        .bind(id)
        .first("n")
    ).toBe(2);
    expect(await db.prepare("SELECT count(*) n FROM customer_activities").first("n")).toBe(0);
    expect(await call("health")).toMatchObject({ status: 200 });
    const missing = await call("events", {
      ...older,
      externalId: "missing",
      customers: [{ externalId: "unmapped" }],
    });
    const missingId = String(missing.id);
    await db
      .prepare("UPDATE customer_events SET state='pending',due=0 WHERE id=?")
      .bind(missingId)
      .run();
    await recoverEvents(env);
    expect(await call("results/" + missingId)).toMatchObject({ state: "unresolved" });
    await db
      .prepare(
        `INSERT INTO external_entities(id,workspace_id,integration_id,provider,entity_type,local_entity_type,local_entity_id,external_id,sync_status,created_at,updated_at)
 VALUES('m','default',?,'lab','customer','customer','two','unmapped','linked','now','now')`
      )
      .bind(p.integrationId)
      .run();
    await administerEvent(env, "default", missingId, "staff", "retry");
    expect(await call("events/" + missingId)).toMatchObject({
      state: "processed",
      customerIds: ["two"],
    });
    expect(await db.prepare("SELECT count(*) n FROM customers").first("n")).toBe(3);
    const job = await call("events", { ...older, externalId: "transient" });
    const broken = {
      ...env,
      DB: {
        prepare: (query: string) => {
          if (query.includes("WITH requested")) throw Error("temporary");
          return db.prepare(query);
        },
      },
    } as unknown as typeof env;
    await processReceipt(broken, String(job.id));
    expect(await call("results/" + job.id)).toMatchObject({ state: "retryable", attempts: 1 });
    await processReceipt(env, String(job.id));
    expect(await call("results/" + job.id)).toMatchObject({ attempts: 1 });
    for (let n = 1; n < 8; n++)
      await processReceipt(broken, String(job.id), Date.now() + n * 86400000);
    expect(await call("results/" + job.id)).toMatchObject({ state: "failed", attempts: 8 });
    await administerEvent(env, "default", String(job.id), "staff", "retry");
    expect(await call("results/" + job.id)).toMatchObject({ state: "processed" });
  } finally {
    await mf.dispose();
  }
});

it("accepts authenticated raw uploads in workerd and claims both files atomically on a replayable event", async () => {
  const script = (
    await build({
      stdin: {
        resolveDir: process.cwd(),
        contents: `
 import worker from "./src/index"
 export default {
   fetch(request,env,ctx){return worker.fetch(request,{...env,INTEGRATIONS_MASTER_KEY:"${master}"},ctx)},
   queue:worker.queue
 }`,
      },
      write: false,
      bundle: true,
      format: "esm",
      platform: "node",
      // Supply the CommonJS builtin resolver used by the existing mail parser.
      banner: {
        js: 'import {createRequire} from "node:module"; const builtin=createRequire("file:///worker.js"); const require=name=>builtin(name).default ?? builtin(name);',
      },
      target: "es2022",
    })
  ).outputFiles[0].text;
  const { db, mf, env, p } = await setup(script);
  try {
    const staffHeaders = { "x-debug-user-email": "synthetic@example.test" };
    expect((await mf.dispatchFetch(root + "health", { headers: staffHeaders })).status).toBe(401);
    expect(
      (
        await mf.dispatchFetch("https://api.from-trees.com/customers/one", {
          headers: { ...staffHeaders, authorization: "Bearer " + p.credential },
        })
      ).status
    ).toBe(404);
    async function call(path: string, body?: unknown) {
      const data = typeof body === "string" ? body : JSON.stringify(body);
      return mf.dispatchFetch(root + path, {
        method: typeof body === "string" ? "PUT" : body ? "POST" : "GET",
        body: data,
        headers: {
          Authorization: "Bearer " + p.credential,
          "Content-Type": "application/json",
          ...(data ? { "Content-Length": String(new TextEncoder().encode(data).length) } : {}),
        },
      });
    }
    async function file(filename: string, contentType: string, bytes: string) {
      const init = await call("attachments", {
        filename,
        contentType,
        sizeBytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      });
      const { id } = (await init.json()) as { id: string };
      expect((await call("attachments/" + id, bytes)).status).toBe(200);
      expect((await call("attachments/" + id + "/finalize", {})).status).toBe(200);
      return id;
    }
    const image = await file("test.gif", "image/gif", "GIF89a");
    const pdf = await file("measure.pdf", "application/pdf", "%PDF-1.4\nfixture");
    const event = {
      ...specimen,
      blocks: [
        ...specimen.blocks,
        { type: "image", attachmentId: image },
        { type: "document", attachmentId: pdf },
      ],
    };
    expect(
      (
        await call("events", {
          ...event,
          blocks: [...event.blocks, { type: "file", attachmentId: crypto.randomUUID() }],
        })
      ).status
    ).toBe(422);
    const result = await call("events", event);
    expect(result.status).toBe(202);
    const { id } = (await result.json()) as { id: string };
    expect((await call("events", event)).status).toBe(200);
    expect((await call("events", { ...event, externalId: "reuse" })).status).toBe(422);
    await vi.waitFor(
      async () => {
        expect(await (await call("results/" + id)).json()).toMatchObject({
          state: "processed",
          attempts: 1,
        });
      },
      { timeout: 10000, interval: 150 }
    );
    expect(await (await call("attachments/" + pdf + "/blob")).text()).toContain("%PDF");
    expect(
      await db.prepare("SELECT count(*) n FROM event_files WHERE event_id=?").bind(id).first("n")
    ).toBe(2);
    await administerEvent(env, "default", id, "staff", "delete");
    expect((await call("attachments/" + pdf + "/blob")).status).toBe(404);
    await maintainEvents(env);
    expect(await db.prepare("SELECT count(*) n FROM event_files").first("n")).toBe(0);
    expect(await (await call("events", event)).json()).toMatchObject({
      id,
      state: "deleted",
      duplicate: true,
    });
  } finally {
    await mf.dispose();
  }
});
