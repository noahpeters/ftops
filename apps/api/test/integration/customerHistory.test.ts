import { moveEventHistory } from "../../src/customerEvents/merge";
import { recordEvent, retrieveEvent } from "../../src/customerEvents/ledger";
import { processReceipt } from "../../src/customerEvents/processing";
import { expect, it } from "vitest";
import { createTestEnv, dispatchRequest } from "../helpers/miniflare";
import { issueProducer } from "../../src/customerEvents/auth";

it("paginates mixed history without copying notes or leaking bodies, unlinked records or hidden events", async () => {
  const context = await createTestEnv({ env: { INTEGRATIONS_MASTER_KEY: "42".repeat(32) } });
  if (!context) throw new Error("D1 emulator required");
  const { db, env, mf } = context;
  try {
    const { integrationId } = await issueProducer(env, "default", "spectrometer", ["event:create"]);
    const when = "2026-03-01T12:00:00.000Z";
    const prepare = (sql: string, ...values: string[]) => db.prepare(sql).bind(...values);
    await db.batch([
      prepare(
        "INSERT INTO users(workspace_id,user_id,name,email) VALUES('default','tester','Staff','unknown@local')"
      ),
      ...["a", "b", "c"].map((id) =>
        prepare(
          "INSERT INTO customers(id,workspace_id,display_name,created_at,updated_at) VALUES(?,?,?,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",
          id,
          id === "c" ? "ws_unknown" : "default",
          id
        )
      ),
      prepare(
        "INSERT INTO projects(id,title,project_type,status,created_at,updated_at) VALUES('p','Survey','internal','intake',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
      ),
      ...["manual", "quo", "website", "quickbooks"].map((source, i) =>
        prepare(
          "INSERT INTO customer_activities(id,workspace_id,customer_id,activity_type,subject,source,body,occurred_at,created_at) VALUES(?,'default','a','note',?,?,'private legacy text',?,CURRENT_TIMESTAMP)",
          i === 0 ? "base" : source,
          source + " entry",
          source,
          i === 0 ? "2026-03-01T04:00:00-08:00" : "2026-02-15T12:00:00Z"
        )
      ),
      prepare(
        "INSERT INTO email_correspondence(activity_id,workspace_id,customer_id,contact_id,direction,sender,recipients,recorded_at,files,file_state) VALUES('base','default','a','person','inbound','sender@example.test','[]',CURRENT_TIMESTAMP,'[]','complete')"
      ),
      prepare(
        "INSERT INTO customer_note_files(id,workspace_id,customer_id,activity_id,original_filename,content_type,size_bytes,storage_key,created_at) VALUES('file','default','a','base','photo.png','image/png',16,'protected',CURRENT_TIMESTAMP)"
      ),
    ]);
    for (const id of ["base", "later", "pending", "hidden"]) {
      const at = id === "later" ? "2026-03-02T12:00:00.000Z" : when;
      await db.batch([
        prepare(
          `INSERT INTO customer_events(id,workspace_id,integration_id,producer,external_id,external_key,content_hash,type,category,schema_version,occurred_at,ingested_at,title,summary,body_json,state,due)
          VALUES(?,'default',?,'spectrometer',?,?,'digest','coating.iridescence.measured','Testing',1,?,CURRENT_TIMESTAMP,?,'Bronze sample',?,?,0)`,
          id,
          integrationId,
          id,
          id,
          at,
          id,
          JSON.stringify({
            metadata: { secret: "never display" },
            blocks: [{ type: "text", text: "private detail" }],
          }),
          id === "pending" ? "pending" : "processed"
        ),
        prepare(
          "INSERT INTO event_customers VALUES('default',?,?,?)",
          id,
          id === "hidden" ? "b" : "a",
          at
        ),
      ]);
    }
    await db.batch([
      prepare(
        "INSERT INTO event_refs VALUES('default','base','project','p',''),('default','base','contact','person',''),('default','later','event','base','retracts'),('default','hidden','event','base','corrects')"
      ),
      prepare("INSERT INTO event_customers VALUES('default','base','b',?)", when),
    ]);
    const get = (query = "", customer = "a") =>
      dispatchRequest("http://localhost/customers/" + customer + "/history" + query, env);
    const page = async (query = "", customer = "a") => {
      const response = await get(query, customer);
      expect(response.status).toBe(200);
      return (await response.json()) as {
        items: { id: string; kind: string }[];
        nextCursor: string | null;
      };
    };
    const all = await page();
    expect(all.items.map((item) => item.id)).toEqual([
      "later",
      "base",
      "base",
      "website",
      "quo",
      "quickbooks",
    ]);
    expect(all.items[1]).toMatchObject({ kind: "event", amendedBy: "retracts" });
    expect(all.items[2]).toMatchObject({ kind: "activity", label: "inbound", attachmentCount: 1 });
    expect(JSON.stringify(all)).not.toMatch(
      /private|never display|protected|hidden|pending|corrects/
    );
    const paginated = [];
    let cursor: string | null = null;
    do {
      const result = await page(
        "?limit=1" + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "")
      );
      paginated.push(...result.items);
      cursor = result.nextCursor;
    } while (cursor && paginated.length < 10);
    expect(paginated).toEqual(all.items);
    expect((await page("?contactId=person")).items).toEqual([all.items[1], all.items[2]]);
    expect(
      (
        await page(
          "?projectId=p&category=Testing&type=coating.iridescence.measured&source=spectrometer"
        )
      ).items
    ).toEqual([all.items[1]]);
    expect((await page("?attachments=1")).items).toEqual([all.items[2]]);
    expect((await page("?from=2026-03-02&before=2026-03-03&search=BRONZE")).items).toEqual([
      all.items[0],
    ]);
    expect((await page("?search=legacy")).items).toHaveLength(4);
    expect(await (await get("?projects=1")).json()).toEqual([{ id: "p", title: "Survey" }]);
    expect(await (await get("?kind=activity&id=base")).json()).toMatchObject({
      activity: { direction: "inbound", body: "private legacy text" },
    });
    expect(await (await get("?kind=event&id=base")).json()).toEqual({
      blocks: [{ type: "text", text: "private detail" }],
      files: [],
      related: [{ id: "later", title: "later", relationship: "retracts", outgoing: 0 }],
    });
    expect((await get("?kind=event&id=base", "b")).status).toBe(200);
    expect((await get("?kind=event&id=hidden")).status).toBe(404);
    expect((await get("?kind=event&id=pending")).status).toBe(404);
    expect((await get("?kind=activity&id=base", "b")).status).toBe(404);
    expect((await get("", "c")).status).toBe(403);
    for (const q of ["?cursor=bad", "?limit=101", "?before=invalid"])
      expect((await get(q)).status).toBe(400);
  } finally {
    await mf.dispose();
  }
});

it("preserves one receipt and redirects delayed references when two associated customers merge", async () => {
  const context = await createTestEnv({ env: { INTEGRATIONS_MASTER_KEY: "42".repeat(32) } });
  if (!context) throw Error("D1 emulator required");
  const { env, db, mf } = context;
  try {
    const p = await issueProducer(env, "default", "observatory", [
      "event:create",
      "customer:associate",
      "event:read",
    ]);
    await db
      .prepare(
        `INSERT INTO customers(id,workspace_id,display_name,customer_type,created_at,updated_at) VALUES
 ('old','default','Imported','quickbooks','now','now'),('keep','default','Local','direct','now','now'),('elsewhere','ws_unknown','Foreign','direct','now','now')`
      )
      .run();
    const body = {
      externalId: "o1",
      type: "observatory.cloud.sighted",
      schemaVersion: 3,
      title: "Cloud",
      occurredAt: "2025-05-01T12:00:00Z",
      customers: [{ id: "old" }, { id: "keep" }],
    };
    const first = await recordEvent(env, p, body);
    const second = await recordEvent(env, p, {
      ...body,
      externalId: "o2",
      customers: [{ id: "old" }],
    });
    await processReceipt(env, first.id);
    await db.batch(moveEventHistory(env.DB, "default", "old", "elsewhere", "staff", "quickbooks"));
    expect(await retrieveEvent(env, p, first.id)).toMatchObject({ customerIds: ["keep", "old"] });
    await db.batch([
      ...moveEventHistory(env.DB, "default", "old", "keep", "staff", "quickbooks"),
      db.prepare("DELETE FROM customers WHERE id='old' AND workspace_id='default'"),
    ]);
    await processReceipt(env, second.id);
    expect(await retrieveEvent(env, p, first.id)).toMatchObject({
      customerIds: ["keep"],
      event: { customers: body.customers },
    });
    expect(await retrieveEvent(env, p, second.id)).toMatchObject({
      customerIds: ["keep"],
      state: "processed",
    });
    expect(await recordEvent(env, p, body)).toMatchObject({ duplicate: true, id: first.id });
    expect(
      await db.prepare("SELECT count(*) n FROM event_audit WHERE action='merge'").first("n")
    ).toBe(1);
  } finally {
    await mf.dispose();
  }
});
