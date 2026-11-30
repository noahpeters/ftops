import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import { route } from "../../src/lib/router";
import type { ExecutionContext } from "@cloudflare/workers-types";
import { processEventMessage } from "../../src/processors/eventProcessor";
import type { EventQueuePayload } from "../../src/lib/types";

describe("customers API", () => {
  afterEach(() => vi.restoreAllMocks());

  it("creates an unlinked customer and loads detail and filters", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;
    const created = await request(env, "/customers", {
      method: "POST",
      body: JSON.stringify({
        workspaceId: "default",
        displayName: "Acme Millwork",
        companyName: "Acme",
        status: "lead",
      }),
    });
    expect(created.status).toBe(201);
    const detail = (await created.json()) as {
      customer: { id: string; quickbooks_sync_status: string };
    };
    expect(detail.customer.quickbooks_sync_status).toBe("not_linked");
    const list = await request(
      env,
      "/customers?workspaceId=default&search=Acme&status=lead&sync=not_linked"
    );
    expect(list.status).toBe(200);
    expect((await list.json()) as unknown[]).toHaveLength(1);
    const loaded = await request(env, `/customers/${detail.customer.id}`);
    expect(loaded.status).toBe(200);

    const updated = await request(env, `/customers/${detail.customer.id}`, {
      method: "PATCH",
      body: JSON.stringify({
        displayName: "Acme Workshop",
        status: "active",
        leadSource: "Architect referral",
      }),
    });
    expect(updated.status).toBe(200);
    expect((await updated.json()) as unknown).toMatchObject({
      customer: {
        display_name: "Acme Workshop",
        status: "active",
        lead_source: "Architect referral",
      },
    });

    const multiStatusList = await request(env, "/customers?workspaceId=default&status=lead,active");
    expect(multiStatusList.status).toBe(200);
    expect((await multiStatusList.json()) as Array<{ status: string }>).toEqual([
      expect.objectContaining({ status: "active" }),
    ]);

    const pagedList = await request(
      env,
      "/customers?workspaceId=default&status=lead,active&limit=1&offset=0"
    );
    expect(pagedList.status).toBe(200);
    expect(await pagedList.json()).toMatchObject({
      items: [expect.objectContaining({ id: detail.customer.id })],
      total: 1,
      totalContacts: 0,
      limit: 1,
      offset: 0,
      hasMore: false,
    });

    const note = await request(env, `/customers/${detail.customer.id}/activities`, {
      method: "POST",
      headers: { "X-Debug-User-Email": "author@example.com" },
      body: JSON.stringify({
        subject: "Site visit",
        body: "## Decisions\n\n- Use **white oak**\n- Confirm hardware",
      }),
    });
    expect(note.status).toBe(201);
    const activities = (await note.json()) as Array<{
      body: string | null;
      created_by: string | null;
    }>;
    expect(activities[0]).toMatchObject({
      subject: "Site visit",
      body: "## Decisions\n\n- Use **white oak**\n- Confirm hardware",
      created_by: "author@example.com",
    });
    const sortedByLastNote = await request(
      env,
      "/customers?workspaceId=default&sort=last_note_desc"
    );
    expect(sortedByLastNote.status).toBe(200);
    expect((await sortedByLastNote.json()) as unknown).toMatchObject([
      { id: detail.customer.id, last_note_at: expect.any(String) },
    ]);
    const invalidSort = await request(env, "/customers?workspaceId=default&sort=unknown");
    expect(invalidSort.status).toBe(400);
    await mf.dispose();
  });

  it("filters by first response across linked inquiries before paginating", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, db, mf } = context;
    try {
      const customers = [
        ["manual", "Acme A"],
        ["replied", "Acme B"],
        ["waiting", "Acme C"],
        ["review", "Acme D"],
      ];
      await db.batch(
        customers.map(([id, name]) =>
          db
            .prepare(
              "INSERT INTO customers (id,workspace_id,display_name,status,created_at,updated_at) VALUES (?,'default',?,'lead',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
            )
            .bind(id, name)
        )
      );
      const submissions = [
        ["s1", "replied", "default"],
        ["s2", "waiting", "default"],
        ["s3", "waiting", "default"],
        ["s4", "review", "default"],
        ["s5", "manual", "other"],
        ["s6", null, "default"],
      ];
      await db.batch(
        submissions.map(([id, customer, workspace]) =>
          db
            .prepare(
              "INSERT INTO website_submissions (id,workspace_id,integration_id,external_event_id,email,fields_json,raw_payload,received_at,customer_id,reconciliation_status) VALUES (?,?,'test-website',?,'test@example.com','{}','{}',CURRENT_TIMESTAMP,?,?)"
            )
            .bind(id, workspace, id, customer, customer ? "linked" : "needs_review")
        )
      );
      await db.batch([
        db.prepare(
          "INSERT INTO contacts (id,workspace_id,customer_id,display_name,status,created_at,updated_at) VALUES ('contact','default','waiting','Acme contact','active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)"
        ),
        db.prepare(
          "INSERT INTO inquiry_mail (submission_id,kind,payload,state) VALUES ('s1','reply','{}','sent'),('s2','reply','{}','sent'),('s3','notification','{}','sent'),('s3','reply','{}','pending'),('s4','reply','{}','needs_review')"
        ),
      ]);
      await db
        .prepare(
          `INSERT INTO customer_activities
           (id,workspace_id,customer_id,activity_type,subject,source,external_entity_id,occurred_at,created_at)
         VALUES ('inquiry-note','default','waiting','note','Website inquiry','website','s3',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP),
                ('legacy-inquiry','default','waiting','website_submission','Website inquiry','website','s2',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`
        )
        .run();
      expect(await (await request(env, "/customers/waiting")).json()).toMatchObject({
        customer: { needs_first_response: 1 },
        activities: expect.arrayContaining([
          expect.objectContaining({ id: "inquiry-note", activity_type: "note" }),
          expect.objectContaining({ id: "legacy-inquiry", activity_type: "note" }),
        ]),
      });
      const filtered = "/customers?workspaceId=default&status=lead&search=Acme&needsFirstResponse=";
      const firstPage = await request(env, filtered + "1&limit=1");
      expect(await firstPage.json()).toMatchObject({
        items: [{ id: "waiting", needs_first_response: 1 }],
        total: 2,
        totalContacts: 1,
        hasMore: true,
      });
      const secondPage = await request(env, filtered + "1&limit=1&offset=1");
      expect(await secondPage.json()).toMatchObject({
        items: [{ id: "review", needs_first_response: 1 }],
        hasMore: false,
      });
      const noResponseNeeded = await request(env, filtered + "0");
      expect(await noResponseNeeded.json()).toEqual([
        expect.objectContaining({ id: "manual", needs_first_response: 0 }),
        expect.objectContaining({ id: "replied", needs_first_response: 0 }),
      ]);
      await db.prepare("UPDATE customers SET notes='Replied by phone' WHERE id='waiting'").run();
      expect(await (await request(env, filtered + "1")).json()).toEqual([
        expect.objectContaining({ id: "review" }),
      ]);
      await db.prepare("UPDATE customers SET notes=NULL WHERE id='waiting'").run();
      await db
        .prepare("UPDATE inquiry_mail SET state='sent' WHERE submission_id='s3' AND kind='reply'")
        .run();
      const refreshed = await request(env, filtered + "1");
      expect(await refreshed.json()).toEqual([
        expect.objectContaining({ id: "review", needs_first_response: 1 }),
      ]);
      await db
        .prepare(
          `INSERT INTO customer_activities
             (id,workspace_id,customer_id,activity_type,subject,source,occurred_at,created_at)
           VALUES ('prior-note','default','review','note','Responded to inquiry','manual',
             '2026-11-05T21:00:00Z','2026-11-05T21:00:00Z')`
        )
        .run();
      expect(await (await request(env, filtered + "1")).json()).toEqual([]);
      expect(await (await request(env, "/customers/review")).json()).toMatchObject({
        customer: { needs_first_response: 0 },
      });
    } finally {
      await mf.dispose();
    }
  });

  it("sorts all customer columns before pagination and falls back to creation date", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, db, mf } = context;
    try {
      await db.batch([
        db.prepare(`INSERT INTO customers (id,workspace_id,display_name,status,created_at,updated_at)
          VALUES ('manual','default','A manual','active','2026-11-10T00:00:00Z','2026-11-10T00:00:00Z'),
                 ('website','default','Z website','lead','2026-11-11T00:00:00Z','2026-11-11T00:00:00Z')`),
        db.prepare(`INSERT INTO website_submissions (id,workspace_id,integration_id,external_event_id,email,fields_json,raw_payload,received_at,customer_id,reconciliation_status)
          VALUES ('first','default','site','event-1','test@example.com','{}','{}','2026-11-05T00:00:00Z','website','linked'),
                 ('second','default','site','event-2','test@example.com','{}','{}','2026-11-12T00:00:00Z','website','linked')`),
      ]);
      const base = "/customers?workspaceId=default&limit=1&sort=";
      for (const column of [
        "name",
        "primary_contact",
        "status",
        "first_response",
        "inquiry_or_created",
        "last_note",
        "next_follow_up",
        "quickbooks",
        "qualification",
        "work",
      ]) {
        for (const direction of ["asc", "desc"]) {
          expect((await request(env, base + column + "_" + direction)).status).toBe(200);
        }
      }
      expect(await (await request(env, base + "inquiry_or_created_asc")).json()).toMatchObject({
        total: 2,
        items: [{ id: "website", inquiry_or_created_at: "2026-11-05T00:00:00Z" }],
      });
      expect(await (await request(env, base + "inquiry_or_created_desc")).json()).toMatchObject({
        items: [{ id: "manual", inquiry_or_created_at: "2026-11-10T00:00:00Z" }],
      });
      expect(await (await request(env, base + "first_response_desc")).json()).toMatchObject({
        items: [{ id: "website", needs_first_response: 1 }],
      });
      expect((await request(env, base + "name_unknown")).status).toBe(400);
    } finally {
      await mf.dispose();
    }
  });

  it("enforces authorization and workspace isolation", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, db, mf } = context;
    await db
      .prepare(
        `INSERT INTO users (workspace_id,user_id,name,email,workspace_admin,system_admin) VALUES ('default','u1','One','one@example.com',0,0)`
      )
      .run();
    const forbidden = await request(env, "/customers?workspaceId=ws_unknown", {
      headers: { "X-Debug-User-Email": "one@example.com" },
    });
    expect(forbidden.status).toBe(403);
    const unknown = await request(env, "/customers?workspaceId=default", {
      headers: { "X-Debug-User-Email": "other@example.com" },
    });
    expect(unknown.status).toBe(403);
    await mf.dispose();
  });

  it("keeps optional customer tasks separate from recurring computed follow-up", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;
    const created = await request(env, "/customers", {
      method: "POST",
      body: JSON.stringify({ workspaceId: "default", displayName: "Follow-up Customer" }),
    });
    const customer = (await created.json()) as { customer: { id: string } };
    const dueAt = "2030-04-10T17:30:00.000Z";

    const note = await request(env, `/customers/${customer.customer.id}/activities`, {
      method: "POST",
      body: JSON.stringify({
        subject: "Proposal call",
        body: "They will review this week.",
        followUpAt: dueAt,
        followUpDescription: "Call about the proposal",
      }),
    });
    expect(note.status).toBe(201);

    const loaded = await request(env, `/customers/${customer.customer.id}`);
    const detail = (await loaded.json()) as {
      customer: { next_follow_up_at: string | null };
      tasks: Array<{
        id: string;
        project_id: string | null;
        customer_id: string;
        status: string;
        due_at: string;
        assigned_to: string | null;
      }>;
    };
    expect(detail.customer.next_follow_up_at).not.toBe(dueAt);
    expect(detail.customer.next_follow_up_at).toEqual(expect.any(String));
    expect(detail.tasks[0]).toMatchObject({
      project_id: null,
      customer_id: customer.customer.id,
      status: "scheduled",
      due_at: dueAt,
      assigned_to: null,
    });
    const sortedByFollowUp = await request(
      env,
      "/customers?workspaceId=default&sort=next_follow_up_asc"
    );
    expect(sortedByFollowUp.status).toBe(200);

    const completed = await request(env, `/tasks/${detail.tasks[0].id}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "done" }),
    });
    expect(completed.status).toBe(200);
    const after = (await (await request(env, `/customers/${customer.customer.id}`)).json()) as {
      customer: { next_follow_up_at: string | null };
    };
    expect(after.customer.next_follow_up_at).toEqual(expect.any(String));
    await mf.dispose();
  });

  it("stores AI note guidance and lets the newest human note supersede it", async () => {
    const queued: EventQueuePayload[] = [];
    const run = vi
      .fn()
      .mockResolvedValueOnce({
        response: JSON.stringify({
          type: "date",
          interpretedDate: "2030-09-15T09:00:00-07:00",
          cadence: null,
          confidence: 0.93,
          explanation: "Customer asked to reconnect next month.",
        }),
      })
      .mockResolvedValueOnce({
        response: JSON.stringify({
          type: "none",
          interpretedDate: null,
          cadence: null,
          confidence: 0.98,
          explanation: "No explicit future-contact guidance.",
        }),
      });
    const context = await createTestEnv({
      env: {
        AI: { run },
        EVENT_QUEUE: { send: vi.fn(async (message: EventQueuePayload) => queued.push(message)) },
      },
    });
    if (!context) return;
    const { env, db, mf } = context;
    const created = await request(env, "/customers", {
      method: "POST",
      body: JSON.stringify({ workspaceId: "default", displayName: "Guided Customer" }),
    });
    const customer = (await created.json()) as { customer: { id: string } };

    const firstNoteResponse = await request(env, `/customers/${customer.customer.id}/activities`, {
      method: "POST",
      body: JSON.stringify({ subject: "Call", body: "Please follow up next month." }),
    });
    expect(firstNoteResponse.status).toBe(201);
    expect(run).not.toHaveBeenCalled();
    expect(queued).toHaveLength(1);
    await processEventMessage(queued.shift()!, env);
    const guided = (await (await request(env, `/customers/${customer.customer.id}`)).json()) as {
      customer: {
        next_follow_up_at: string;
        guidance_type: string;
        guidance_confidence: number;
        source_note_id: string;
      };
    };
    expect(guided.customer).toMatchObject({
      next_follow_up_at: "2030-09-15T16:00:00.000Z",
      guidance_type: "date",
      guidance_confidence: 0.93,
    });
    const firstSourceNoteId = guided.customer.source_note_id;

    const secondNoteResponse = await request(env, `/customers/${customer.customer.id}/activities`, {
      method: "POST",
      body: JSON.stringify({ subject: "Update", body: "Measurements confirmed." }),
    });
    const secondActivities = (await secondNoteResponse.json()) as Array<{
      id: string;
      activity_type: string;
    }>;
    const secondNoteId = secondActivities.find((activity) => activity.activity_type === "note")!.id;
    expect(run).toHaveBeenCalledTimes(1);
    expect(queued).toHaveLength(1);
    await processEventMessage(queued.shift()!, env);
    const superseded = (await (
      await request(env, `/customers/${customer.customer.id}`)
    ).json()) as { customer: { guidance_type: string; source_note_id: string } };
    expect(superseded.customer.guidance_type).toBe("none");
    expect(superseded.customer.source_note_id).not.toBe(firstSourceNoteId);
    expect(run).toHaveBeenCalledTimes(2);

    const streamed = await request(
      env,
      `/customers/${customer.customer.id}/follow-up-stream?noteId=${secondNoteId}`
    );
    expect(streamed.headers.get("content-type")).toBe("text/event-stream");
    expect(await streamed.text()).toContain(`\"source_note_id\":\"${secondNoteId}\"`);

    const beforeSystemNote = await db
      .prepare(
        `SELECT last_human_note_at FROM (SELECT (SELECT MAX(a.occurred_at) FROM customer_activities a WHERE a.customer_id=c.id AND a.activity_type='note' AND a.is_human_authored=1) AS last_human_note_at FROM customers c WHERE c.id=?)`
      )
      .bind(customer.customer.id)
      .first<{ last_human_note_at: string }>();
    await db
      .prepare(
        `INSERT INTO customer_activities (id,workspace_id,customer_id,activity_type,subject,body,source,occurred_at,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`
      )
      .bind(
        crypto.randomUUID(),
        "default",
        customer.customer.id,
        "note",
        "Automated sync",
        "system note",
        "system",
        "2040-01-01T00:00:00.000Z",
        null,
        "2040-01-01T00:00:00.000Z"
      )
      .run();
    const afterSystemNote = await db
      .prepare(
        `SELECT MAX(a.occurred_at) AS last_human_note_at FROM customer_activities a WHERE a.customer_id=? AND a.activity_type='note' AND a.is_human_authored=1`
      )
      .bind(customer.customer.id)
      .first<{ last_human_note_at: string }>();
    expect(afterSystemNote?.last_human_note_at).toBe(beforeSystemNote?.last_human_note_at);
    await mf.dispose();
  }, 15_000);

  it("assigns customer follow-up tasks to workspace users", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, db, mf } = context;
    const created = await request(env, "/customers", {
      method: "POST",
      body: JSON.stringify({ workspaceId: "default", displayName: "Assigned Customer" }),
    });
    const customer = (await created.json()) as { customer: { id: string } };
    await db
      .prepare(
        `INSERT INTO users (workspace_id,user_id,name,email,workspace_admin,system_admin) VALUES ('default','followup-owner','Follow-up Owner','owner@example.com',0,0)`
      )
      .run();
    const note = await request(env, `/customers/${customer.customer.id}/activities`, {
      method: "POST",
      headers: { "X-Debug-User-Email": "owner@example.com" },
      body: JSON.stringify({
        subject: "Assigned follow-up",
        body: "Please call next week.",
        followUpAt: "2030-05-01T17:00:00.000Z",
        followUpDescription: "Call customer",
        followUpAssignedTo: "followup-owner",
      }),
    });
    expect(note.status).toBe(201);
    const detail = (await (
      await request(env, `/customers/${customer.customer.id}`, {
        headers: { "X-Debug-User-Email": "owner@example.com" },
      })
    ).json()) as { tasks: Array<{ assigned_to: string | null }> };
    expect(detail.tasks[0].assigned_to).toBe("followup-owner");

    const invalid = await request(env, `/customers/${customer.customer.id}/activities`, {
      method: "POST",
      headers: { "X-Debug-User-Email": "owner@example.com" },
      body: JSON.stringify({
        subject: "Invalid assignee",
        followUpAt: "2030-05-02T17:00:00.000Z",
        followUpDescription: "Call customer",
        followUpAssignedTo: "missing-user",
      }),
    });
    expect(invalid.status).toBe(400);
    await mf.dispose();
  });

  it("creates, reads, edits, validates, and archives contacts", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;
    const createdCustomer = await request(env, "/customers", {
      method: "POST",
      body: JSON.stringify({ workspaceId: "default", displayName: "Smith Residence" }),
    });
    const customer = (await createdCustomer.json()) as { customer: { id: string } };

    const invalid = await request(env, `/customers/${customer.customer.id}/contacts`, {
      method: "POST",
      body: JSON.stringify({ firstName: "Alex", email: "not-an-email" }),
    });
    expect(invalid.status).toBe(400);

    const created = await request(env, `/customers/${customer.customer.id}/contacts`, {
      method: "POST",
      body: JSON.stringify({
        firstName: "Alex",
        lastName: "Smith",
        email: "alex@example.com",
        phone: "555-0100",
        role: "Homeowner",
        isPrimary: true,
      }),
    });
    expect(created.status).toBe(201);
    const detail = (await created.json()) as {
      customer: { primary_contact_id: string };
      contacts: Array<{ id: string; display_name: string; status: string; is_primary: number }>;
    };
    const contact = detail.contacts[0];
    expect(contact).toMatchObject({ display_name: "Alex Smith", status: "active", is_primary: 1 });
    expect(detail.customer.primary_contact_id).toBe(contact.id);

    const loaded = await request(env, `/customers/${customer.customer.id}/contacts/${contact.id}`);
    expect(loaded.status).toBe(200);

    const updated = await request(
      env,
      `/customers/${customer.customer.id}/contacts/${contact.id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ lastName: "Jones", status: "inactive", phone: "555-0199" }),
      }
    );
    expect(updated.status).toBe(200);
    const updatedDetail = (await updated.json()) as {
      contacts: Array<{ display_name: string; email: string; phone: string; status: string }>;
    };
    expect(updatedDetail.contacts[0]).toMatchObject({
      display_name: "Alex Jones",
      email: "alex@example.com",
      phone: "555-0199",
      status: "inactive",
    });

    const archived = await request(
      env,
      `/customers/${customer.customer.id}/contacts/${contact.id}`,
      {
        method: "DELETE",
      }
    );
    expect(archived.status).toBe(200);
    const finalDetail = await request(env, `/customers/${customer.customer.id}`);
    const finalBody = (await finalDetail.json()) as {
      customer: { primary_contact_id: string | null };
      contacts: Array<{ status: string; archived_at: string | null; is_primary: number }>;
    };
    expect(finalBody.contacts[0].status).toBe("archived");
    expect(finalBody.contacts[0].archived_at).toBeTruthy();
    expect(finalBody.contacts[0].is_primary).toBe(0);
    expect(finalBody.customer.primary_contact_id).toBeNull();
    await mf.dispose();
  });

  it("stores protected note attachments and supports deprecation", async () => {
    const context = await createTestEnv({
      env: { ALLOW_R2_FALLBACK_UPLOADS: "true" },
    });
    if (!context) return;
    const { env, mf } = context;
    const created = await request(env, "/customers", {
      method: "POST",
      body: JSON.stringify({ workspaceId: "default", displayName: "Files Customer" }),
    });
    const customer = (await created.json()) as { customer: { id: string } };
    const customerPath = `/customers/${customer.customer.id}`;
    const createdNote = await request(env, `${customerPath}/activities?response=note-id`, {
      method: "POST",
      body: JSON.stringify({ subject: "Selections", body: "Current selections attached." }),
    });
    expect(createdNote.status).toBe(201);
    const { noteId: activityId } = (await createdNote.json()) as { noteId: string };
    expect(activityId).toEqual(expect.any(String));
    const laterNote = await request(env, `${customerPath}/activities?response=note-id`, {
      method: "POST",
      body: JSON.stringify({ subject: "Unrelated note" }),
    });
    expect(laterNote.status).toBe(201);
    const { noteId: laterNoteId } = (await laterNote.json()) as { noteId: string };
    expect(laterNoteId).not.toBe(activityId);

    const uploadId = crypto.randomUUID();
    const metadata = {
      activityId,
      filename: "selections.pdf",
      contentType: "application/pdf",
      sizeBytes: 7,
    };
    const init = () =>
      request(env, `${customerPath}/files/init`, {
        method: "POST",
        body: JSON.stringify({ ...metadata, uploadId }),
      });
    const initialized = await init();
    expect(initialized.status).toBe(200);
    const upload = (await initialized.json()) as { uploadUrl: string; storageKey: string };
    const resumed = await init();
    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toMatchObject({ storageKey: upload.storageKey });
    expect(upload.storageKey).toContain(uploadId);
    const uploaded = await request(env, upload.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "application/pdf" },
      body: "pdfdata",
    });
    expect(uploaded.status).toBe(200);
    const complete = () =>
      request(env, `${customerPath}/files/complete`, {
        method: "POST",
        body: JSON.stringify({ ...metadata, storageKey: upload.storageKey }),
      });
    const completed = await complete();
    expect(completed.status).toBe(201);
    const file = (await completed.json()) as { id: string; deprecated_at: string | null };
    expect(file.deprecated_at).toBeNull();
    const repeated = await complete();
    expect(repeated.status).toBe(200);
    expect(await repeated.json()).toMatchObject({ id: file.id, activity_id: activityId });
    const afterComplete = await init();
    expect(await afterComplete.json()).toEqual({ storageKey: upload.storageKey, completed: true });
    const detail = (await (await request(env, customerPath)).json()) as {
      activities: { id: string; activity_type: string }[];
      files: unknown[];
    };
    const notes = detail.activities.filter((activity) => activity.activity_type === "note");
    expect(notes.map((note) => note.id).sort()).toEqual([activityId, laterNoteId].sort());
    expect(detail.files).toEqual([
      expect.objectContaining({ id: file.id, activity_id: activityId }),
    ]);

    const deprecated = await request(env, `/customer-files/${file.id}`, {
      method: "PATCH",
      body: JSON.stringify({ deprecated: true }),
    });
    expect(deprecated.status).toBe(200);
    expect((await deprecated.json()) as unknown).toMatchObject({
      id: file.id,
      deprecated_at: expect.any(String),
    });
    const download = await request(env, `/customer-files/${file.id}/download`);
    expect(download.status).toBe(200);
    expect((await download.json()) as unknown).toMatchObject({
      downloadUrl: `/customer-files/${file.id}/blob`,
    });
    const previewed = await request(env, `/customer-files/${file.id}/preview`);
    expect(previewed.status).toBe(200);
    expect(previewed.headers.get("content-type")).toBe("application/pdf");
    expect(previewed.headers.get("content-disposition")).toBe('inline; filename="selections.pdf"');
    expect(await previewed.text()).toBe("pdfdata");
    await mf.dispose();
  });

  it("creates, reads, validates, and edits customer opportunities", async () => {
    const context = await createTestEnv();
    if (!context) return;
    const { env, mf } = context;
    const createdCustomer = await request(env, "/customers", {
      method: "POST",
      body: JSON.stringify({ workspaceId: "default", displayName: "River House" }),
    });
    const customer = (await createdCustomer.json()) as { customer: { id: string } };
    const path = `/customers/${customer.customer.id}/opportunities`;

    const invalid = await request(env, path, {
      method: "POST",
      body: JSON.stringify({ description: "Library", type: "millwork", budgetCents: -1 }),
    });
    expect(invalid.status).toBe(400);

    const created = await request(env, path, {
      method: "POST",
      body: JSON.stringify({
        description: "Built-in library wall",
        type: "cabinets",
        budgetCents: 1850000,
        status: "scoping",
      }),
    });
    expect(created.status).toBe(201);
    const detail = (await created.json()) as {
      opportunities: Array<{
        id: string;
        opportunity_type: string;
        budget_cents: number;
        status: string;
      }>;
    };
    expect(detail.opportunities[0]).toMatchObject({
      opportunity_type: "cabinets",
      budget_cents: 1850000,
      status: "scoping",
    });

    const opportunityId = detail.opportunities[0].id;
    const loaded = await request(env, `${path}/${opportunityId}`);
    expect(loaded.status).toBe(200);
    const updated = await request(env, `${path}/${opportunityId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "quoted", budgetCents: 1925000 }),
    });
    expect(updated.status).toBe(200);
    const updatedDetail = (await updated.json()) as {
      opportunities: Array<{ description: string; budget_cents: number; status: string }>;
    };
    expect(updatedDetail.opportunities[0]).toMatchObject({
      description: "Built-in library wall",
      budget_cents: 1925000,
      status: "quoted",
    });

    const listed = (await (await request(env, "/customers?workspaceId=default")).json()) as Array<{
      id: string;
      non_lost_opportunity_total_cents: number;
    }>;
    expect(listed).toContainEqual(
      expect.objectContaining({
        id: customer.customer.id,
        non_lost_opportunity_total_cents: 1925000,
      })
    );

    const lost = await request(env, `${path}/${opportunityId}`, {
      method: "PATCH",
      body: JSON.stringify({ status: "lost" }),
    });
    expect(lost.status).toBe(200);
    const listedAfterLoss = (await (
      await request(env, "/customers?workspaceId=default")
    ).json()) as Array<{ id: string; non_lost_opportunity_total_cents: number }>;
    expect(listedAfterLoss).toContainEqual(
      expect.objectContaining({
        id: customer.customer.id,
        non_lost_opportunity_total_cents: 0,
      })
    );
    await mf.dispose();
  });
});

function request(env: Parameters<typeof route>[1], path: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("content-type", "application/json");
  return route(
    new Request(`http://localhost${path}`, { ...init, headers }),
    env,
    {} as ExecutionContext
  );
}
