import { describe, expect, it } from "vitest";
import { attachmentIds, validateBlocks } from "../../src/customerEvents/content";

describe("producer content blocks", () => {
  it("preserves ordering, decimal values, independent links and document metadata", () => {
    const image = crypto.randomUUID();
    const thumbnail = crypto.randomUUID();
    const pdf = crypto.randomUUID();
    const blocks = [
      { type: "text", text: "Instrument battery installed" },
      { type: "markdown", text: "**Zone 4**" },
      { type: "html", text: "<p>Peak <b>12 &amp; 16</b></p>" },
      { type: "fields", items: [{ label: "Sensor", value: "A-17" }] },
      { type: "date", label: "Last tested", value: "2024-02-29" },
      { type: "timestamp", label: "Next test", value: "2027-03-14T07:18:19+02:00" },
      { type: "status", label: "Reading", value: "Valid" },
      { type: "entity", label: "Logger", entityType: "device", entityId: "a17" },
      { type: "money", label: "Cost", amount: "1234567890123456789.50", currency: "CAD" },
      {
        type: "image",
        attachmentId: image,
        thumbnailId: thumbnail,
        caption: "Fixture",
        description: "Before test",
      },
      { type: "document", attachmentId: pdf },
      { type: "file", attachmentId: pdf },
      {
        type: "externalFile",
        url: "https://lab.example.test/reports/17",
        label: "Audit",
        application: "lab",
      },
      {
        type: "link",
        url: "https://lab.example.test/17?tab=history",
        label: "History",
        relationship: "details",
        description: "See earlier tests",
        entityType: "instrument",
        entityId: "17",
        application: "lab",
      },
    ];
    expect(validateBlocks()).toEqual([]);
    const validated = validateBlocks(blocks);
    expect(JSON.parse(JSON.stringify(validated))).toEqual(blocks);
    expect(attachmentIds(validated)).toEqual([image, thumbnail, pdf]);
  });

  it("emits only attribute-free formatting, escaping even nested source text", () => {
    const [result] = validateBlocks([
      {
        type: "html",
        text: `<p onclick="alert(1)">Valid <i style="background:url(https://example.test)">italic</i><br>&lt;img&gt; &amp; more<script>alert(1)</script><style>p{}</style><img src="https://example.test/x"><a href="javascript:x()">link</a></p>`,
      },
    ]);
    expect(result).toEqual({
      type: "html",
      text: "<p>Valid <i>italic</i><br>&lt;img&gt; &amp; morelink</p>",
    });
    const [nested] = validateBlocks([
      {
        type: "html",
        text: "ok<svg><foreignObject><math><mtext><table><mglyph><style><!--</style><img src=x onerror=alert(1)>",
      },
    ]);
    expect(nested).toEqual({ type: "html", text: "ok" });
  });

  it("rejects unsafe URLs and common bearer links", () => {
    for (const type of ["link", "externalFile"]) {
      for (const url of [
        "http://example.test",
        "//example.test",
        "javascript:alert(1)",
        "data:text/html,bad",
        "file:///x",
        "https://name:password@example.test",
        "https://example.test/a\nb",
        "https://example.test/?X-Amz-Signature=secret",
        "https://example.test/#access_token=secret",
      ]) {
        expect(() => validateBlocks([{ type, url, label: "Open" }])).toThrow("invalid_url");
      }
    }
  });

  it("rejects wrong field types, invalid dates, unknown blocks and unbounded payloads", () => {
    for (const block of [
      null,
      [],
      { type: "embed", src: "http://example.test" },
      { type: "text", text: "ok", workspaceId: "injected" },
      { type: "text", text: "🌏".repeat(16385) },
      { type: "markdown", text: "" },
      { type: "image", attachmentId: "../../a" },
      { type: "document", attachmentId: crypto.randomUUID(), thumbnailId: "remote" },
      { type: "fields", items: [] },
      { type: "fields", items: [{ label: "key", value: {} }] },
      { type: "money", label: "Amount", amount: 1, currency: "USD" },
      { type: "money", label: "Amount", amount: "-2.0", currency: "US" },
      { type: "date", label: "Date", value: "2026-02-29" },
      { type: "timestamp", label: "When", value: "2026-12-12T12:00:00" },
    ]) {
      expect(() => validateBlocks([block])).toThrow();
    }
    expect(() => validateBlocks(Array(129).fill({ type: "text", text: "a" }))).toThrow(
      "invalid_blocks"
    );
    expect(() =>
      attachmentIds(
        Array.from({ length: 49 }, () => ({ type: "file", attachmentId: crypto.randomUUID() }))
      )
    ).toThrow("too_many_attachments");
  });
});
