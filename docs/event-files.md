# Customer event content and file API v1

All routes below are relative to `https://api.from-trees.com/customer-events/v1`. Include `Authorization: Bearer <integration credential>` on every request, including binary upload, finalization and download. Use a server-side client. Send JSON with `Content-Type: application/json`.

## Upload a file

The producer needs `attachment:upload` for staging, writing, finalizing and referencing an upload during event creation. Independently grant `attachment:read` for retrieval. Never place credentials or file contents in an event body.

1. Calculate the byte length and SHA-256 digest of the complete file. POST metadata to `/attachments` (maximum 4 KiB JSON).

   ```json
   {
     "filename": "reading.txt",
     "contentType": "text/plain",
     "sizeBytes": 3,
     "sha256": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
   }
   ```

   The digest above is for the three ASCII bytes `abc`, without a newline. The filename must have 1–255 characters, no path separators, control characters or bidirectional overrides. Give a bare MIME type without parameters. Size is 1 byte through 100 MiB inclusive, subject to the account HTTP request limit. SHA-256 is 64 hexadecimal digits.

   A 201 response reserves an upload for 24 hours. Save this response. The expiry is milliseconds since the Unix epoch.

   ```json
   {
     "id": "92b46dc6-77dc-4782-b73b-6be7acfe4357",
     "state": "staged",
     "expiresAt": 1798243200000
   }
   ```

2. PUT the raw bytes to `/attachments/{id}` with `Content-Length` matching `sizeBytes`. Do not use multipart encoding. A 200 response includes the same ID and `state: uploaded`. R2 verifies the digest and conditionally writes once. Duplicate PUTs cannot overwrite bytes. After losing the response, finalize first. Send the PUT again only if finalization reports `upload_required`.
3. POST to `/attachments/{id}/finalize` with no body. A 200 response includes the same ID and `state: ready`, or `attached` after the file has been used. Retrying finalization is safe. FTOPS checks stored size and checksum. Formats eligible for inline preview must also pass a signature check using up to 64 initial bytes.
4. Use the returned ID as an `attachmentId` or `thumbnailId` in an event block. Finalize every file before submitting the event. Event acceptance atomically claims them for one event. Several blocks can refer to the same file in one event. A producer can supply a separate, smaller image for the thumbnail. There is no server-side image conversion. Preserve IDs when retrying the event.

If staging itself times out, start a new upload. Orphaned reservations expire automatically. For 400 or 422 responses correct the request, starting over if the metadata was incorrect. A 409 `attachment_finalized` prevents replacing bytes. A 410 requires restaging. Retry temporary 5xx errors with backoff. Use the existing event receipt to check for acceptance before substituting new upload IDs after a timeout.

## Retrieve a file

Use GET `/attachments/{id}/blob` to download. GET `/attachments/{id}/preview` permits PDF, JPEG, PNG, GIF, WebP and AVIF. Other formats, including office documents, HTML and SVG, return 422 on preview. All download responses use attachment disposition. The original filename is preserved. File responses are private and non-cacheable with MIME sniffing disabled. Format checks do not scan for malware. Treat downloads as untrusted.

A file is readable only through a processed event with a current customer association. The API checks both the owning integration instance and workspace. Staff requests use `/api/customers/{customerId}/history/files/{id}/{preview|blob}` through the authenticated UI with workspace and exact customer membership checks. A missing, unresolved, unrelated or removed file returns 404.

File bytes are streamed into the existing protected R2 bucket under the isolated `event-files/` prefix. The service never publishes a bucket URL. D1 owns the lifecycle and metadata in `event_files`. Scheduled cleanup marks expired, unclaimed rows as deleting before touching R2. Redaction also marks files for deletion. Each pass handles up to 50 rows, deletes R2 objects and then removes the D1 tombstones. Failed storage operations leave the tombstones in place for the next pass.

## Ordered content blocks

The event's optional `blocks` array accepts up to 128 entries and 48 distinct local file IDs including thumbnails. These limits are subject to the overall event byte limit. The example below illustrates independent block types. Substitute actual finalized IDs before submitting.

```json
[
  { "type": "text", "text": "Calibration finished" },
  { "type": "markdown", "text": "**Station 4** passed." },
  { "type": "html", "text": "<p>Temperature <strong>stable</strong></p>" },
  {
    "type": "image",
    "attachmentId": "e27ec67d-870a-438f-b684-5e8adba27598",
    "thumbnailId": "665f9d4d-f761-41ff-b10d-e10b7c35af24",
    "caption": "Gauge",
    "description": "Final reading"
  },
  { "type": "document", "attachmentId": "f82a12ee-c868-4d68-989b-d1a1371ee564" },
  { "type": "file", "attachmentId": "92b46dc6-77dc-4782-b73b-6be7acfe4357" },
  { "type": "fields", "items": [{ "label": "Sensor", "value": "A17" }] },
  { "type": "money", "label": "Fee", "amount": "12.50", "currency": "CAD" },
  { "type": "date", "label": "Installed", "value": "2026-01-10" },
  { "type": "timestamp", "label": "Checked", "value": "2026-12-21T01:02:03Z" },
  { "type": "status", "label": "Result", "value": "Passed" },
  { "type": "entity", "label": "Instrument", "entityType": "device", "entityId": "A17" },
  {
    "type": "externalFile",
    "label": "View report",
    "url": "https://lab.example.test/reports/17",
    "application": "lab"
  },
  {
    "type": "link",
    "label": "History",
    "url": "https://lab.example.test/devices/17",
    "relationship": "details",
    "description": "See earlier readings",
    "entityType": "device",
    "entityId": "A17",
    "application": "lab"
  }
]
```

- Use nonempty strings. Labels, relationship names, application names, entity types and IDs allow up to 256 characters. Put additional producer-defined fields in event metadata.
- Text, Markdown and HTML allow 64 KiB UTF-8 each. HTML is reserialized into escaped text and attribute-free `p br strong b i em u s blockquote code pre ul ol li h2 h3 h4 hr sub sup` tags. Script and style contents are discarded. Sanitized HTML must also fit 65,536 UTF-16 units. Markdown rendering skips raw HTML and remote images.
- Image, document and file blocks require an attachment ID. Thumbnail ID, caption (512 characters) and description (2,048 characters) are optional.
- Fields contain 1–64 label and string value pairs. Values allow 4,096 characters. A money amount is a signed decimal string, optionally negative, up to 40 characters. Currency is three uppercase letters. Dates are calendar dates. Timestamps require seconds and a zone offset or Z. Status text allows 512 characters.
- Use `externalFile` for a file retained by another application, and `link` for ordinary navigation. Both require a label and absolute HTTPS URL (4,096 characters). All other example attributes are optional. Descriptions allow 2,048 characters. Send a durable application route that authenticates the viewer. Never send presigned URLs or credentials. FTOPS rejects embedded credentials and common bearer-token or signature parameters. Arbitrary application-specific secrets cannot be reliably detected. FTOPS makes no remote fetches. The origin remains responsible for access control.

## Verification

From `apps/api`, run `npm run test:unit -- test/unit/eventContent.test.ts` and `npm run test:int -- test/integration/eventFiles.test.ts`. The latter bundles the production attachment handler into a local workerd instance using Miniflare and sends synthetic HTTP requests with explicit content lengths. It exercises native stream uploads, R2 checksum enforcement, simultaneous finalization, cross-workspace and integration isolation, safe preview, redaction and recovery after a simulated R2 deletion failure. Its test-only wrapper supplies a synthetic authenticated identity. Producer authentication is covered independently by `eventProducerAuth.test.ts`.
