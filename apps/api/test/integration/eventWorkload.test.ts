import { it, expect, vi } from "vitest";
import { customerEvents } from "../../examples/customer-events";
import { issueProducer } from "../../src/customerEvents/auth";
import { scopes } from "../../src/customerEvents/contract";
import worker from "../../src/index";
import { createTestEnv, dispatchRequest } from "../helpers/miniflare";

it("measures acceptance, queue redelivery and mixed keyset pages without timing gates", async () => {
  const ctx = await createTestEnv({ env: { INTEGRATIONS_MASTER_KEY: "ac".repeat(32) } });
  if (!ctx) throw Error("D1 emulator required");
  const { db, mf, env } = ctx;
  try {
    await db.batch([
      db.prepare(
        "INSERT INTO customers(id,workspace_id,display_name,created_at,updated_at) VALUES('customer','default','Synthetic','now','now')"
      ),
      db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<1000)
 INSERT INTO customer_activities(id,workspace_id,customer_id,activity_type,subject,source,body,occurred_at,created_at)
 SELECT 'original-'||n,'default','customer','note','Original','manual','private legacy',strftime('%Y-%m-%dT%H:%M:%fZ','2026-01-01','+'||n||' minutes'),'now' FROM seq`),
    ]);
    const p = await issueProducer(env, "default", "field-research", scopes);
    const client = customerEvents(p.credential, (r) =>
      worker.fetch(r, env, {} as ExecutionContext)
    );
    const messages: unknown[] = [];
    env.EVENT_QUEUE.send = vi.fn(async (body) => {
      messages.push(body);
    });
    const n = 100;
    const make = (k: number) => ({
      externalId: "station-" + k,
      type: "geology.strata.classified",
      title: "Station " + k,
      schemaVersion: 5,
      customers: [{ id: "customer" }],
      occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 1000 - k * 5)).toISOString(),
      blocks: [{ type: "text" as const, text: "private observation ".repeat(100) }],
      metadata: { k },
    });
    const start = performance.now();
    const receipts = [];
    for (let k = 0; k < n; k += 10) {
      const { results } = await client.batch(Array.from({ length: 10 }, (_, i) => make(k + i)));
      expect(results.every((r) => r.status === 202)).toBe(true);
      receipts.push(...results);
    }
    const accepted = performance.now();
    expect(receipts).toHaveLength(n);
    expect(messages).toHaveLength(n);
    const ack = vi.fn(),
      retry = vi.fn();
    const deliveries = [...messages, messages[0]].map((body) => ({ body, ack, retry }));
    for (let i = 0; i < deliveries.length; i += 10)
      await worker.queue(
        { messages: deliveries.slice(i, i + 10) } as unknown as Parameters<typeof worker.queue>[0],
        env,
        {} as ExecutionContext
      );
    const processed = performance.now();
    expect(ack).toHaveBeenCalledTimes(n + 1);
    expect(retry).not.toHaveBeenCalled();
    const receipt = await client.lookup("station-0");
    expect((await client.result(receipt.id)).state).toBe("processed");
    expect(await client.record(make(0))).toMatchObject({ id: receipt.id, duplicate: true });
    expect((await client.get(receipt.id)).customerIds).toEqual(["customer"]);
    expect((await client.customer({ id: "customer" })).name).toBe("Synthetic");
    const latencies: number[] = [],
      seen = new Set<string>();
    let cursor: string | null = null;
    do {
      const t = performance.now();
      const response = await dispatchRequest(
        "http://localhost/customers/customer/history?limit=25" +
          (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
        env
      );
      const json = await response.text();
      latencies.push(performance.now() - t);
      expect(response.status).toBe(200);
      expect(json).not.toContain("private");
      const page = JSON.parse(json) as { items: { id: string }[]; nextCursor: string | null };
      for (const item of page.items) {
        if (seen.has(item.id)) throw Error("duplicate history entry");
        seen.add(item.id);
      }
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(1100);
    latencies.sort((a, b) => a - b);
    const percentile = (p: number) => latencies[Math.ceil(latencies.length * p) - 1];
    console.log(
      JSON.stringify({
        accepted: n,
        acceptMs: accepted - start,
        processMs: processed - accepted,
        pages: latencies.length,
        p50Ms: percentile(0.5),
        p95Ms: percentile(0.95),
      })
    );
  } finally {
    await mf.dispose();
  }
});
