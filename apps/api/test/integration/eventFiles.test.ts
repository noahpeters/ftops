import { createHash } from "node:crypto";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";
import { createTestEnv } from "../helpers/miniflare";
import { issueProducer } from "../../src/customerEvents/auth";
import { type Producer } from "../../src/customerEvents/contract";
import { cleanupAttachments, staffAttachment } from "../../src/customerEvents/files";

describe("private event files", () => {
  it("checks streamed bytes, fences producers, grants access through a processed customer association and retries deletion", async () => {
    // Dispatch over HTTP so R2 sees native known-length request streams in workerd.
    const script = (
      await build({
        stdin: {
          resolveDir: process.cwd(),
          contents: `
          import {handleAttachments} from "./src/customerEvents/files";
          export default {async fetch(request,env){
            const path=new URL(request.url).pathname.split("/").filter(Boolean);
            try {
              return await handleAttachments(path,request,env,JSON.parse(request.headers.get("x-test-principal")));
            } catch(error) {
              if(!error.status) throw error;
              return Response.json({code:error.code,status:error.status},{status:error.status});
            }
          }};
        `,
        },
        write: false,
        bundle: true,
        format: "esm",
        target: "es2022",
      })
    ).outputFiles[0].text;
    const context = await createTestEnv({
      script,
      env: { INTEGRATIONS_MASTER_KEY: "12".repeat(32) },
    });
    if (!context) throw new Error("D1 emulator required");
    const { db, env, mf } = context;
    try {
      const owner: Producer = await issueProducer(env, "default", "access-lab", [
        "attachment:read",
        "attachment:upload",
      ]);
      const other = { ...owner, integrationId: crypto.randomUUID() };
      const elsewhere = { ...owner, workspaceId: "ws_unknown" };
      async function call(path: string[], method = "GET", body?: string, p = owner) {
        const result = await mf.dispatchFetch("https://example.test/" + path.join("/"), {
          method,
          body,
          headers: {
            "x-test-principal": JSON.stringify(p),
            "content-type": method === "PUT" ? "application/octet-stream" : "application/json",
            ...(body ? { "content-length": String(new TextEncoder().encode(body).length) } : {}),
          },
        });
        if (!result.ok) {
          const err = (await result.clone().json()) as { code?: string };
          if (err.code) throw err;
        }
        return result;
      }
      function metadata(body: string, filename: string, contentType: string) {
        return {
          filename,
          contentType,
          sizeBytes: new TextEncoder().encode(body).byteLength,
          sha256: createHash("sha256").update(body).digest("hex"),
        };
      }
      const pdf = "%PDF-1.4\nSynthetic\n%%EOF";
      const data = metadata(pdf, "café.pdf", "application/pdf");
      const json = JSON.stringify(data);
      await expect(call([], "POST", json, { ...owner, scopes: [] })).rejects.toMatchObject({
        status: 403,
      });
      await expect(call([], "POST", " ".repeat(4097))).rejects.toMatchObject({ status: 413 });
      for (const invalid of [
        { filename: "../file" },
        { filename: "a\nb" },
        { sizeBytes: 104857601 },
        { sha256: "bad" },
        { contentType: "text/html;script" },
        { workspaceId: "ws_unknown" },
      ]) {
        await expect(
          call([], "POST", JSON.stringify({ ...data, ...invalid }))
        ).rejects.toMatchObject({ status: 422 });
      }
      const response = await call([], "POST", json);
      expect(response.status).toBe(201);
      const { id } = (await response.json()) as { id: string };
      const finalize = [id, "finalize"];
      await expect(call(finalize, "POST")).rejects.toMatchObject({ code: "upload_required" });
      await expect(call([id], "PUT", pdf, other)).rejects.toMatchObject({ status: 404 });
      await expect(call([id], "PUT", "x")).rejects.toMatchObject({
        code: "content_length_mismatch",
      });
      await expect(call([id], "PUT", "z".repeat(pdf.length))).rejects.toMatchObject({
        code: "checksum_mismatch",
      });
      expect((await call([id], "PUT", pdf)).status).toBe(200);
      expect((await call([id], "PUT", pdf)).status).toBe(200);
      await expect(call(finalize, "POST", undefined, elsewhere)).rejects.toMatchObject({
        status: 404,
      });
      await Promise.all(
        [1, 2].map(async () =>
          expect(await (await call(finalize, "POST")).json()).toEqual({ id, state: "ready" })
        )
      );
      await expect(call([id], "PUT", pdf)).rejects.toMatchObject({ status: 409 });
      expect((await call([id, "blob"])).status).toBe(404);
      async function ready(body: string, filename: string, mime: string) {
        const info = metadata(body, filename, mime);
        const { id } = (await (await call([], "POST", JSON.stringify(info))).json()) as {
          id: string;
        };
        expect((await call([id], "PUT", body)).status).toBe(200);
        expect((await call([id, "finalize"], "POST")).status).toBe(200);
        return id;
      }
      await expect(ready("<script>bad()</script>", "spoof.png", "image/png")).rejects.toMatchObject(
        { code: "attachment_type_mismatch" }
      );
      const image = await ready("GIF89a", "test.gif", "image/gif");
      const unsafe = await ready("<svg onload='alert(1)'/>", "graphic.svg", "image/svg+xml");
      await db.batch([
        db.prepare(`INSERT INTO customers(id,workspace_id,display_name,status,created_at,updated_at)
        VALUES ('test','default','Synthetic','active','now','now')`),
        db
          .prepare(
            `INSERT INTO customer_events(id,workspace_id,integration_id,producer,external_key,content_hash,type,schema_version,occurred_at,ingested_at,title,state,due)
        VALUES ('evt','default',?,'access-lab','external','hash','access.measured',1,'now','now','Study','unresolved',0)`
          )
          .bind(owner.integrationId),
        db.prepare("UPDATE event_files SET event_id='evt',state='attached' WHERE state='ready'"),
      ]);
      expect((await call([id, "blob"])).status).toBe(404);
      await db.batch([
        db.prepare("INSERT INTO event_customers VALUES ('default','evt','test','now')"),
        db.prepare("UPDATE customer_events SET state='processed' WHERE id='evt'"),
      ]);
      expect(await (await call(finalize, "POST")).json()).toEqual({ id, state: "attached" });
      await expect(
        call([id, "blob"], "GET", undefined, { ...owner, scopes: ["attachment:upload"] })
      ).rejects.toMatchObject({ status: 403 });
      for (const stranger of [other, elsewhere]) {
        expect((await call([id, "blob"], "GET", undefined, stranger)).status).toBe(404);
      }
      expect((await staffAttachment(env, "default", "another", id, "preview")).status).toBe(404);
      expect((await staffAttachment(env, "ws_unknown", "test", id, "preview")).status).toBe(404);
      const preview = await staffAttachment(env, "default", "test", id, "preview");
      expect(preview.headers.get("content-disposition")).toContain("inline;");
      expect(preview.headers.get("content-disposition")).toContain("caf%C3%A9.pdf");
      expect(preview.headers.get("cache-control")).toContain("no-store");
      expect(preview.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await preview.text()).toBe(pdf);
      expect(await (await call([image, "preview"])).text()).toBe("GIF89a");
      expect((await call([unsafe, "preview"])).status).toBe(422);
      const raw = await call([unsafe, "blob"]);
      expect(raw.headers.get("content-disposition")).toContain("attachment;");
      expect(await raw.text()).toContain("<svg");
      const orphan = await ready("abandoned", "orphan.dat", "application/octet-stream");
      await db.prepare("UPDATE event_files SET expires_at=0").run();
      await expect(call([orphan, "finalize"], "POST")).rejects.toMatchObject({ status: 410 });
      const failing = {
        ...env,
        R2_CUSTOMER_EMAILS_BUCKET: {
          delete: async () => {
            throw new Error("synthetic outage");
          },
        } as unknown as R2Bucket,
      };
      await expect(cleanupAttachments(failing)).rejects.toThrow("synthetic outage");
      expect(
        await db.prepare("SELECT state FROM event_files WHERE id=?").bind(orphan).first("state")
      ).toBe("deleting");
      await cleanupAttachments(env);
      expect(await env.R2_CUSTOMER_EMAILS_BUCKET.head("event-files/" + orphan)).toBeNull();
      expect(await (await call([id, "blob"])).text()).toBe(pdf);
      await db.prepare("UPDATE customer_events SET state='redacted' WHERE id='evt'").run();
      expect((await call([id, "blob"])).status).toBe(404);
      await db
        .prepare("UPDATE event_files SET state='deleting',expires_at=?")
        .bind(Date.now() + 50000)
        .run();
      await cleanupAttachments(env);
      await cleanupAttachments(env);
      expect(
        (await env.R2_CUSTOMER_EMAILS_BUCKET.list({ prefix: "event-files/" })).objects
      ).toHaveLength(0);
    } finally {
      await mf.dispose();
    }
  });
});
