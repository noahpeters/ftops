# Customer event API v1

FTOPS owns customers, contact relationships, membership decisions and the staff history. A producer reports an occurrence, owns the external facts and hosts any linked business interface. FTOPS has no event-type registry. Introducing another namespaced type or changing producer metadata requires no FTOPS release. Adding a new **block primitive** changes the contract and needs a compatible reader and validator.

- [Architecture audit and decisions](customer-event-audit.md)
- [OpenAPI 3.1 specification and examples](customer-events.openapi.yaml)
- [Producer setup, permissions and operations](event-administration.md)
- [Content blocks, uploads and safe downloads](event-files.md)
- [Staff history, compatible activity sources and merges](event-history.md)
- [TypeScript client](../apps/api/examples/customer-events.ts) and [contract](../apps/api/src/customerEvents/contract.ts)

## Connect and publish

A workspace administrator creates a connection in Integrations, chooses the producer slug and grants only the necessary permissions. Store the one-time credential in the sending service's secret manager. A replacement credential on the same connection preserves the identity. A new connection starts a separate ID namespace, even for the same application.

Send server-to-server requests to `https://api.from-trees.com/customer-events/v1` with `Authorization: Bearer <credential>`. Use UTF-8 `application/json` for JSON. Omit query parameters. The integration instance and workspace come only from the encrypted integration record. Staff headers cannot substitute for a producer credential. The UI's private staff API handles administration. Do not put this credential in a browser.

The client takes a credential at runtime and uses standard Fetch and Web Crypto. This example expects two ArrayBuffers and an already verified customer ID. A production sender should persist the resulting file IDs and event JSON together in its outbox before the first record attempt.

```ts
import { customerEvents } from "./apps/api/examples/customer-events";
const api = customerEvents(credential);
const photo = await api.upload("reef.png", "image/png", photoBytes);
const report = await api.upload("survey.pdf", "application/pdf", reportBytes);
const observation = {
  externalId: "transect-493-dive-7",
  type: "reef.transect.completed",
  schemaVersion: 3,
  occurredAt: "2026-12-02T12:30:00-08:00",
  title: "Transect 493 surveyed",
  summary: "The team identified 18 species.",
  customers: [{ id: verifiedCustomerId }],
  presentation: { category: "Field work", icon: "camera", label: "Survey" },
  blocks: [
    { type: "text" as const, text: "The western section had the most diversity." },
    { type: "image" as const, attachmentId: photo, caption: "Western section" },
    { type: "document" as const, attachmentId: report },
    { type: "fields" as const, items: [{ label: "Species", value: "18" }] },
    { type: "link" as const, label: "Open survey", url: "https://research.example.test/dive/7" }
  ],
  metadata: { samplingProtocol: 9, stationIds: ["R1", "R2"] }
};
const receipt = await api.record(observation);
const state = await api.result(receipt.id);
```

## API reference

| Method and path | Permission | Result |
| --- | --- | --- |
| POST /events | event:create plus content permissions | 202 after durable acceptance, 200 for identical replay |
| POST /batch | same per item | 200 with indexed outcomes for a valid batch wrapper |
| GET /results/{id} | event:read | This instance's latest receipt state without a body |
| GET /events/{id} | event:read | Receipt, sanitized event and current customer IDs |
| POST /lookup | event:read | Same detail by `{"externalId":"transect-493-dive-7"}` |
| POST /customers/lookup | customer:lookup | Canonical ID and name for one exact customer reference |
| GET /health | event:read | Totals and last ingestion by state, duplicates and twenty recent classified errors |
| POST /attachments, PUT /attachments/{id}, POST /attachments/{id}/finalize | attachment:upload | Reserve, stream raw bytes and verify before event submission |
| GET /attachments/{id}/preview or /blob | attachment:read | Private stream after processing and association |

For example, POST /events accepts this minimal payload with event:create and customer:associate.

```json
{"externalId":"trip-18","type":"outdoors.trip.departed","schemaVersion":1,"occurredAt":"2026-12-03T14:00:00Z","title":"Trip departed","customers":[{"id":"customer-17"}]}
```

A 202 response can look like this.

```json
{"id":"5484d4ca-4585-4fd4-bfe4-7cf6a522747b","state":"accepted","ingestedAt":"2026-12-03T14:01:02.123Z","processedAt":null,"error":null,"attempts":0,"duplicate":false}
```

For POST /batch, send `{"events":[eventA,eventB]}` with actual event objects. The zero-based index maps a result to the original item. A valid wrapper can contain rejected items. A retried batch can produce these outcomes.

```json
{"results":[{"index":0,"status":200,"id":"5484d4ca-4585-4fd4-bfe4-7cf6a522747b","state":"processed","duplicate":true,"ingestedAt":"2026-12-03T14:01:02.123Z","processedAt":"2026-12-03T14:01:03.000Z","error":null,"attempts":1},{"index":1,"status":422,"state":"rejected","error":"invalid_namespaced_type","field":"type"}]}
```

## Contract and association rules

Required fields are an opaque externalId (up to 256 characters), type (up to 160, two or more dot-separated segments of ASCII letters, digits, hyphens or underscores), positive safe integer schemaVersion, occurrence time with seconds and UTC or numeric offset, and title (512). The URL version defines the shared envelope. schemaVersion belongs to the producer. Times normalize to UTC milliseconds. Keep exact decimals in money strings and oversized numeric identifiers in strings.

Optional fields include summary (2,048), category, actor with name and optional id, entity with type, id and optional version, correlationId, causationId, presentation with label, category and icon, customers, contactIds, projectIds, opportunityIds, relatedEvents, blocks and metadata. Explicit category wins over presentation.category. Most strings are limited to 256 UTF-16 units unless otherwise specified. The API rejects unsupported envelope fields. Put producer-specific JSON under metadata. Metadata is available through the owning producer's detail API and excluded from staff rendering.

- Supply canonical references like `{"id":"customer-17"}`. To use a verified mapping send `{"externalId":"source-42","integrationId":"mapping-connection"}`. Omitting integrationId selects the authenticated instance. This field selects an active in-workspace customer mapping only. It cannot change provenance. Only linked customer-to-customer external_entities records qualify. Mapping use also requires customer:lookup.
- Supply customer:associate for customer, contact, project or opportunity associations. Membership is workspace-wide for the connection, consistent with the current CRM authorization model. Known out-of-workspace canonical IDs are rejected. Missing mappings, unknown IDs or no references hold the entire event as unresolved, including all its files. No best-effort partial display or contact guessing occurs. Staff can set the complete association or retry after mapping. Contacts and opportunities must belong to selected customers. Projects must exist in this workspace. External entities are opaque provenance, never internal authorization keys.
- Up to 32 entries per association array, 128 ordered blocks, 48 distinct stored files, 100 MiB per file, 64 KiB per text block, 64 KiB metadata, 512 KiB per event, 25 events and 4 MiB per batch. Lookup and upload metadata requests allow 4 KiB. Event JSON nesting is limited to depth 16 with the event at depth zero. Unsafe object keys and non-finite numbers are rejected.
- Retain the original record. For an amendment submit a fresh external ID and `"relatedEvents":[{"id":"<stable event ID>","relationship":"corrects"}]`. Use related for a neutral link. corrects, supersedes and retracts require event:correct. The target must already exist on the same connection. For out-of-order relationships retry after the target is accepted. Ordinary timestamps can arrive in any order. Correction badges appear on shared customer histories. No projection or automatic action follows an amendment.

## Delivery, reconciliation and security

The service validates and sanitizes input. A D1 batch inserts the envelope, claims finalized files and indexes related entities. A unique key combines workspace, integration, producer and SHA-256 of the external ID. A separate digest of the canonical original JSON differentiates identical replay from conflict. Object key order is insignificant. Preserve all values, array order, original timestamps and upload IDs. A successful replay returns the existing ID and increments its duplicate count. The durable receipt doubles as the job record. The queue carries only the FTOPS ID. Network delivery may repeat.

| State or HTTP error | Action |
| --- | --- |
| accepted, pending | Durable and waiting, or leased for processing. Read results with increasing intervals. |
| processed | Committed memberships and visible history. No further send required. |
| unresolved | Staff review or mapping repair followed by explicit retry. |
| retryable with a receipt ID | Worker retry is scheduled. Inspect health and the staff queue. |
| failed | Dead-letter state in D1. Investigate the code and retry or correct membership as an administrator. |
| redacted, deleted | Body and access removed. A tombstone retains the original key and digest to prevent replay resurrection. |
| 400, 413, 415, 422 rejected | Fix JSON, size, MIME, validation, references or file readiness. Rejected items have no new receipt. |
| 401, 403, 404 | Check active credential, permissions, route and ownership. Avoid blind retries. |
| 409 external_id_conflict | Fetch the original. A different occurrence or correction requires its own ID. |
| 429, 5xx or timeout without a receipt | Back off with jitter and retry the identical item. If available, use lookup first. |

Every minute the existing scheduler recovers up to 25 due or expired jobs, including lost notifications. A conditional two-minute lease and monotonic revision prevent a stale worker from committing after another claim or administrative change. Transient failures wait 1, 2, 4, 8, 16, 32 and 64 minutes between attempts. After eight attempts or a permanent membership mismatch staff can intervene. Administrative retry resets the budget. The hourly job removes up to 1,000 failure classifications older than 30 days and cleans up to 50 expired or removed files. Monitor growth using the integration panel. Recovery is bounded, so investigate a sustained backlog or repeated cleanup failures.

Use HTTPS links to authenticated application pages. Never transmit bearer URLs, passwords or credentials as content. Treat arbitrary attachments as untrusted. Logs use generated event or failure IDs for correlation, integration IDs, attempts and controlled codes. Producer metadata, URLs, external identifiers, display names and payloads stay out of application logs. Privacy actions are audited and revoke file access immediately. Removal from R2 is asynchronous. Source-system data and independently authored related events have their own retention policies.

## Verification and rollout

Run `npm run verify` from the repository root. The synthetic workload is reproducible with `npm --workspace apps/api run test:int -- eventWorkload`. On the local Node 24.13.0 Miniflare run, ten sequential authenticated batches of ten events with approximately 2 KB of text per event took **365 ms** for acceptance. The queue handler processed 100 distinct local receipts and one redelivery in **584 ms**. The mixed history contained those events and 1,000 notes. All 44 pages of 25 were distinct, with a 5.03 ms median and 8.21 ms p95 including local staff route dispatch and serialization. These measurements exclude internet transit, production queue delay and R2 transfer. CI checks completeness and uniqueness without a wall-clock threshold. The timeline index serves new events. Legacy date normalization, substring filtering and grouped health totals can scan matching records. Reassess on production volumes.

Deploy through GitHub main only. Land the schema before the service, then admin, history and verification. Retarget each dependent PR to main once its parent lands and wait for each Main workflow to finish before advancing. Verify the new public route denies unauthenticated requests and the existing website smoke test still passes. Verify the private staff surface before enabling producers. If a sender misbehaves, disable that instance and retain receipts. A rollback must preserve the additive tables and stored objects. Reconcile pending receipts after restoring compatible workers.

A future Cabinitron integration can obtain a separate service identity, store FTOPS canonical customer IDs, stage allowed files, and publish from its own durable outbox. Its domain types, entity versions and authenticated links remain producer choices. This release includes no sender, customer sync, business-specific handler or change to that application.
