# Customer email ingestion

FTOPS receives forwarded customer mail through a dedicated Cloudflare Email Routing subdomain. Cloudflare accepts SMTP; FTOPS does not run an SMTP server.

## Flow

1. Route the dedicated `ops.fromtrees.studio` subdomain through Cloudflare Email Routing.
2. Route `notes@ops.fromtrees.studio` to the `ftops-email` Worker for normal customer email notes.
3. Route `doodle@ops.fromtrees.studio` to the same Worker for automated Doodle booking ingestion.
4. The Email Worker streams normal raw MIME through the `API` service binding with a timestamped HMAC signature, declared byte length, and the SMTP envelope addresses. The API writes that stream to bounded multipart R2 uploads while computing its SHA-256 digest.
5. The API resolves the envelope recipient to one workspace, then authorizes the envelope sender inside that workspace. Normal customer email ingestion never trusts a header `From` value for authorization.
6. FTOPS archives the raw `.eml` in the private `ftops-customer-emails` R2 bucket, parses MIME as a stream, and writes decoded attachments through bounded multipart R2 uploads rather than buffering them in Worker memory.
7. Recognized Doodle booking notifications are handled deterministically before the generic email summarizer. Other messages continue through Contact matching and AI extraction as normal.
8. Generic candidate notes remain pending until a user applies or dismisses them. Applying a candidate creates a normal customer note with source provenance and copies every email attachment into the existing protected customer-note file store.

No cross-workspace fallback is allowed. If a recipient mailbox is unknown, a forwarding user is not authorized for that workspace, or Contact matching is ambiguous, FTOPS rejects or holds the ingestion for review rather than searching another workspace.

If processing is interrupted, records older than ten minutes remain visible in the **Needs attention** filter. The hourly maintenance job automatically requeues up to twenty stale records per run.

## Doodle bookings

`doodle@ops.fromtrees.studio` is a dedicated automation mailbox. The Email Worker grants the Doodle ingestion identity only when all of the following are true:

- the recipient is exactly `doodle@ops.fromtrees.studio`;
- the message is a Doodle booking notification (`SE_PARTICIPATION_NOTIF_BOOKING_O` / `New time booked for ...`);
- the original message identifies `mailer@doodle.com`;
- the preserved message contains Doodle DKIM plus a successful Doodle DKIM or DMARC authentication result.

This dedicated path exists so automatic forwarding services such as iCloud can rewrite the SMTP envelope without opening the normal `notes@...` mailbox to arbitrary senders.

For a recognized booking, FTOPS:

- extracts the invitee name, phone, physical/project address, meeting details, Doodle invite link, and custom invitee fields;
- matches an existing Contact conservatively by normalized phone first, then by a unique exact name;
- sends ambiguous matches to `needs_match` instead of creating a duplicate;
- creates a new `lead` Customer and primary Contact when no match exists;
- adds the supplied physical address as the primary `project_site` address;
- adds an immutable Doodle activity/note containing the booking and project details;
- creates a `scoping` Opportunity for substantive project bookings and classifies it as furniture, cabinets, or other;
- preserves the exact Doodle budget answer in the note. Because the current Opportunity schema stores one numeric budget, a numeric Doodle range uses its midpoint as the working `budget_cents`; unknown or omitted budgets use zero until the Opportunity budget model supports nullable/range values;
- treats explicit reschedule-only text as administrative activity and does not create another Opportunity;
- deduplicates repeated deliveries by raw message hash and Doodle `Message-Id`;
- enqueues the existing Quo Contact sync after creating or enriching a Contact.

### iCloud forwarding rule

After the Doodle mailbox has been deployed, create an iCloud Mail rule that forwards Doodle booking notifications to `doodle@ops.fromtrees.studio`. Limit the rule as tightly as iCloud allows, ideally to messages from `mailer@doodle.com` whose subject begins with `New time booked for`.

Do not forward general mail to the Doodle address. Normal customer correspondence should continue to use `notes@ops.fromtrees.studio`.

## Required Cloudflare setup

Before enabling a route in production:

- The private R2 bucket `ftops-customer-emails` must exist before the first deployment. It was created as a private WNAM bucket on August 18, 2026.
- GitHub Actions must have `EMAIL_INGESTION_SECRET`. The workflow applies the same masked value to `ftops` and `ftops-email` with Wrangler's supported bulk-secret command.
- On a push to `main`, Actions verifies the monorepo, applies the API migration, deploys the API and its secret, and only then deploys the Email Worker and its copy of the secret.
- Enable Email Routing for the dedicated inbound subdomain. Do not change the MX records for the company’s normal mail domain.
- Deployment idempotently binds both `notes@ops.fromtrees.studio` and `doodle@ops.fromtrees.studio` to `ftops-email` and registers both workspace mailbox records.
- Register employee envelope addresses as normal forwarders for the workspace. The synthetic Doodle authorization identity is provisioned only for the dedicated Doodle mailbox path.

The application endpoints are:

- `GET|POST /customer-emails/mailboxes?workspaceId=...` for workspace-admin mailbox configuration.
- `GET|POST /customer-emails/forwarders?workspaceId=...` for workspace-admin forwarding authorization.
- `GET /customer-emails?workspaceId=...&status=needs_match` for the review queue.
- `POST /customer-emails/ingestions/:id/match` to assign an unmatched message to a Customer and optional Contact in the same workspace.
- `POST /customer-emails/candidates/:id/apply|dismiss` for note review.

## Local testing

The Email Worker can receive a local RFC 822 message through Wrangler’s email-event endpoint. The API integration suite covers workspace isolation, Contact matching, AI candidates, provenance, and attachment application, while Doodle unit coverage exercises booking field extraction, budget handling, classification, reschedule behavior, and sender recognition.

GitHub Actions configures the workspace mailboxes and authorized workspace users after deploying `ftops-email`, then idempotently enables routing only for `ops.fromtrees.studio` and upserts both Worker address rules. The apex `fromtrees.studio` iCloud MX records are never changed.

## Staff replies through FTOPS

Migration `0045_customer_email_routing.sql` adds conversation routes, explicit staff
send-as grants and a durable delivery outbox. Direct mail from an unambiguous Contact
can be forwarded to workspace staff before AI extraction completes. Staff archives
and Doodle notifications retain their existing ingestion behavior. Forwarding is
opted in by provisioning staff send-as grants; an ordinary forwarding authorization
alone does not enable delivery.

Each forwarded message has Reply-To `reply+<opaque-conversation-id>@<inbound-domain>`.
Staff replies and subsequent customer replies use the existing signed Email Worker
endpoint and private MIME archive. The route fixes the workspace, Customer and
original customer address. A customer cannot select another Customer by changing
To, CC, Reply-To, quoted text or subject. Staff must still be a workspace user, an
enabled workspace forwarder and have an enabled send-as grant. Other contacts and
staff in other workspaces cannot use the route. All relay messages require a single
header From matching the authenticated envelope sender and a passing DMARC result
in the first raw Authentication-Results field prepended by Cloudflare's receiving
MX. Unsupported/malformed authentication evidence fails closed. Later fields are
never searched for passing evidence.

Plain text, HTML, decoded attachments (including attached RFC 822 messages and inline
Content-IDs), References and In-Reply-To survive the relay. Generated relay Message-IDs
are stable across retries. Staff replies create immutable customer notes and copy
attachments to the existing protected note-file bucket. The note and delivery jobs
are committed in one D1 transaction. Notes describe correspondence accepted for
delivery; delivery status and provider receipts are tracked separately. Staff and
customer deliveries use fixed recipients; CC/BCC from incoming messages never expand
the relay. Relay markers and automatic replies are rejected to prevent forwarding
loops. Duplicate events and repeat Message-IDs from the same sender/conversation do
not create additional notes or deliveries.
Human-authored staff replies retain `Auto-Submitted: no`; automated forwarding to
staff uses `auto-generated`. Both directions retain the FTOPS relay loop marker.
Retries also restore the applied state of an outgoing ingestion if its note/outbox
transaction committed but the database acknowledgement was lost.

The minute scheduler retries pending deliveries with a stable Resend idempotency
key, a claim lease and a 15-second provider timeout. Payloads are persisted before
sending and remain unchanged across retries. After 23 hours from the first attempt,
ambiguous jobs become `needs_review`, before the provider's 24-hour idempotency window
expires. Never reset or resend an ambiguous job without first reconciling provider
receipts. Disabled routes and revoked staff membership/grants are checked again at
send time. `GET /customer-emails/deliveries?workspaceId=...` exposes attempts, state,
last error and provider receipt only within the authorized workspace. Existing
Needs attention ingestion views expose failures before outbox creation. Stale queued,
processing and transient failed ingestions are recovered by hourly maintenance.

### Staff forwarding setup

Inquiry replies use a 32-character token. Forwarded customer conversations use a
hyphenated UUID. Both reach the same Email Worker and require signed streaming
ingress. The conversation route also checks enabled workspace membership and
the exact configured From grant. Before each delivery, FTOPS uses the same live provider domain, SPF and DKIM verification as inquiry replies. Provision a staff grant only after the
email provider authorizes the From identity, using lowercase email addresses:

```sql
INSERT INTO email_staff_senders(workspace_id,email,from_address,enabled)
VALUES ('<workspace>', '<staff-login-email>', '<provider-authorized-from>', 1)
ON CONFLICT(workspace_id,email) DO UPDATE
SET from_address=excluded.from_address,enabled=1;
```

The staff login must also exist in `users` and be enabled in
`email_ingestion_forwarders` in that workspace. Disable the grant to revoke send-as.
Configure `reply@ops.fromtrees.studio` to the same Email Worker (the deployment workflow
now declares this literal address). Enable Email Routing subaddressing in Cloudflare
Settings so `reply+...` reaches that literal rule while preserving `message.to`.
This uses no catch-all and does not modify apex MX records. Enable subaddressing
before provisioning grants. Other inbound domains require the equivalent literal
`reply@<domain>` route and subaddressing configuration.
See [Cloudflare's subaddressing documentation](https://developers.cloudflare.com/email-service/configuration/email-routing-addresses/#subaddressing)
and [receiving authentication requirements](https://developers.cloudflare.com/email-service/api/route-emails/email-handler/#authentication-results).

### Routing checks

`npm --workspace apps/api run test:routing` exercises real SQLite migrations and the
routing state machine, with the MIME parser stubbed at its boundary. It covers two
staff, two customers and two workspaces, threading, HTML, attachment delivery and note
storage, repeated events, invalid routes, revoked grants, provider failures and
idempotency expiry. The integration test `customerEmailRouting.test.ts` uses actual
MIME parsing, R2, D1, the ingestion entry point and event processor. Both checks are
included in API verification. Node 22.13+ is required for the standalone SQLite check.
