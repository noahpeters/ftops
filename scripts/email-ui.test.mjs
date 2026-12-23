import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const entry = resolve(import.meta.dirname, "../apps/ui/src/features");
const code = await build({
  stdin: {
    contents:
      'export * from "./ingest/emailActions"; export * from "./customers/EmailBody"',
    resolveDir: entry,
  },
  bundle: true,
  platform: "node",
  jsx: "automatic",
  packages: "external",
  format: "cjs",
  write: false,
});
const mod = { exports: {} };
new Function("module", "require", code.outputFiles[0].text)(
  mod,
  createRequire(import.meta.url),
);
const { emailActions, EmailBody } = mod.exports;
test("only a privileged review can release held correspondence, never an ambiguous delivery", () => {
  const item = {
    kind: "inquiry",
    customer_id: "customer",
    status: "needs_review",
    can_review: true,
    deliveries: [{ state: "not_started" }],
  };
  assert.deepEqual(
    emailActions(item).actions.map((a) => a.id),
    ["authorize", "dismiss"],
  );
  assert.deepEqual(emailActions({ ...item, can_review: false }).actions, []);
  assert.deepEqual(
    emailActions({ ...item, deliveries: [{ state: "needs_review" }] }).actions,
    [],
  );
  assert.deepEqual(
    emailActions({
      ...item,
      activity_id: "note",
      file_error: "unavailable",
    }).actions.map((a) => a.id),
    ["files"],
  );
  assert.ok(
    emailActions({ ...item, kind: "ingestion", status: "failed" }).retry,
  );
  assert.ok(
    !emailActions({ ...item, kind: "inquiry", status: "failed" }).retry,
  );
});
test("the customer record renders readable escaped text and only protected inline media", () => {
  const file = {
    id: "image",
    content_type: "image/png",
    original_filename: "Élévation.png",
    content_id: "drawing",
  };
  const html = renderToStaticMarkup(
    React.createElement(EmailBody, {
      text: "Hello <script>fetch()</script>",
      files: [
        file,
        { ...file, id: "danger", content_type: "image/svg+xml" },
        { ...file, id: "removed", deprecated_at: "now" },
      ],
      preview: (id) => "/api/customer-files/" + id + "/preview",
    }),
  );
  assert.match(html, /Hello &lt;script&gt;/);
  assert.ok(
    html.includes("/api/customer-files/image/preview") &&
      html.includes("Élévation.png"),
  );
  assert.doesNotMatch(html, /danger|removed|<script>/);
});
