# Customer event operations

Use **Integrations → Customer event producers** in the selected workspace. Workspace administrators and system administrators can change producers and resolve events. Other staff retain the existing customer profile permissions. The staff proxy forwards authenticated identity through its private service binding. A producer credential has no staff permissions.

## Connect a producer

1. Choose **Add producer**. Assign an application identifier such as `workshop-log`. Use 1–64 lowercase letters, digits, periods, underscores or hyphens, starting with a letter. This value is part of historical provenance. Each connection receives a separate integration ID, even when the application name is the same.
2. Select only the permissions required. For a simple write-only producer with canonical customer IDs, keep **Record events** and **Associate customers**. Add upload access for media, read access for reconciliation and lookup access for verified external customer references.
3. Copy the newly generated credential directly to the producer’s secret store. Use it as a Bearer credential on the versioned API. Keep it out of URLs, browser code, analytics and logs.
4. Submit an event and check **Review events**. Choose **All events** to view processed events.

| Permission           | Grant                                                                    |
| -------------------- | ------------------------------------------------------------------------ |
| `event:create`       | Submit individual or batched events                                      |
| `event:read`         | Read this connection's receipts, event payloads and health               |
| `customer:lookup`    | Look up a customer by canonical ID or verified external mapping          |
| `customer:associate` | Include customer and related CRM associations                            |
| `attachment:upload`  | Stage, finalize and attach private files                                 |
| `attachment:read`    | Retrieve files for this connection                                       |
| `event:correct`      | Submit a correction, superseding event or retraction for this connection |

**Edit permissions** changes the current grants. **Disable** pauses authentication while keeping the same credential. **Revoke** destroys its verifier and disables the connection. **Rotate credential** immediately invalidates the previous credential and displays its replacement once. A disabled or revoked connection needs **Enable** after rotation. Coordinate the cutover with the sender and replay missed deliveries using their original identifiers. Keep the same integration instance to preserve deduplication. Already accepted work remains eligible for processing.

The existing integration store encrypts a SHA-256 verifier of a random 256-bit credential, the producer’s permissions and the workspace and instance identity under the existing integration master key. No application-specific Worker secret is required. A missing integration key or unsupported key version requires repairing the Worker’s key configuration.

## Inspect and resolve

- **Refresh** loads on demand. The overview counts durable receipts including removed records, current processed records, pending work (accepted or processing), failures (retryable or awaiting intervention), unresolved records and identical duplicate deliveries. Latency is the mean time from ingestion through first successful processing for receipts with both timestamps, including time waiting for association. Ingestion and attachment errors count the past 30 days.
- **Review events** opens a queue ordered by ingestion time. It includes up to ten recent failure codes and pages of 25 receipts. Check the relevant connection, external ID, event type and requested references before intervening. Verify permissions and fix invalid input or upload checksums at the sender before resubmitting rejected requests.
- Use **Retry processing** for pending or failed work after the underlying issue is resolved, or after adding a verified external mapping. This resets the attempt budget and checks the recorded references again. Check the refreshed state afterward.
- **Set customers** replaces the complete membership set with 1–32 existing workspace customers. Search and add each intended customer, verify canonical IDs and retain any existing associations still required. Linked contacts and opportunities must still belong to selected customers. The original references remain in the receipt. Changes are audited with actor, time and prior and replacement IDs.
- For a historical correction, submit a new linked event. Reserve **Redact event** and **Delete event** for privacy or security decisions. Both remove content, links, memberships and file access across every associated customer. Object cleanup runs asynchronously. Deletion also clears the customer IDs in association audits. A minimal receipt remains to prevent replay resurrection. Neither action erases material held by a source application.

## Private staff routes

The authenticated UI proxy prefixes these paths with `/api`. Every route requires `?workspaceId=...` and mutations require a trusted staff origin and JSON up to 64 KiB. Successful credential responses use no-store caching. Refresh on a stale version or revision (HTTP 409).

| Method | Path under `/integrations/event-producers` | Payload or result                                                                                                                                 |
| ------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | root                                       | Producer settings and metrics. Use `after` with the returned `next` cursor.                                                                       |
| POST   | root                                       | `{"producer":"workshop-log","scopes":["event:create","customer:associate"]}` returns instance identity and one-time credential.                   |
| PATCH  | `/{integrationId}`                         | `{"version":0,"action":"rotate"}` returns a new credential. Other actions are `permissions` (include `scopes`), `enable`, `disable` and `revoke`. |
| GET    | `/{integrationId}/events`                  | Use `view=attention`, `view=all` or `view=unresolved` and `before` with the returned `next` cursor.                                               |
| POST   | `/{integrationId}/events/{eventId}`        | `{"action":"associate","customerIds":["example-id"],"revision":1}`. Other actions are `retry`, `redact` and `delete`.                             |
