# Quo customer SMS

Workspace administrators configure **SMS user mappings** in Integrations → Quo.
Each FTOPS workspace user has one mapping to a Quo integration, Quo user ID and
phone number ID. Saving another number replaces the mapping. Users cannot
choose or override the sending identity on individual messages. Unmapped users,
nonmembers, disabled integrations and unverifiable provider permissions cannot
send. Existing integration secrets are reused; no new credential is needed.

A customer record's **Send SMS** section uses an active contact's stored phone
number, recorded SMS consent and the current user's mapping. Record the source
of consent before sending. Consent is keyed by workspace and normalized phone,
so duplicate contacts cannot bypass opt-outs. Staff can record opt-outs; incoming
STOP, STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT, REVOKE and OPTOUT suppress the phone
across the workspace. Automatic START re-enablement is intentionally unsupported.
An opted-out phone requires an administrative review outside this UI; the consent
endpoint cannot clear suppression. SMS permission is never inferred from an
incoming inquiry or from a contact merely having a phone number.

## Provider attribution

Verified against Quo's official API documentation on 2026-12-05:

- [Send a text message](https://www.quo.com/docs/mdx/api-reference/messages/send-a-text-message)
  supports `from` (phone number ID) and `userId`. The documented behavior attributes
  the message to that user, who must be a member of the number. Omitting `userId`
  would attribute it to the number owner; FTOPS always supplies it.
- [Get a phone number](https://www.quo.com/docs/mdx/api-reference/phone-numbers/get-a-phone-number-by-id)
  exposes the number and its users. FTOPS checks the paginated workspace users,
  number membership and messaging restrictions on save and immediately before
  sending, using the mapped integration's credentials. Number permissions come from
  [List phone numbers](https://www.quo.com/docs/mdx/api-reference/phone-numbers/list-phone-numbers).
  Unknown restrictions fail closed. For +1 recipients, both US and Canada must be
  unrestricted because the prefix alone does not identify the country.

The send request does not transfer conversation ownership or promise exclusive
visibility in shared Quo inboxes. Quo controls those inbox permissions. Returned
provider user, number and addresses are preserved. Missing or different attribution
in the send response produces a visible warning rather than relabelling the message
as the requested user. No live account attribution or carrier delivery was tested in
this isolated workspace. Provider documentation and mocked API contracts establish
support; production inbox behavior still needs an authorized account check.

## Synchronization and failures

The existing signed webhook ingress dispatches message events to shared ingestion.
Subscribe the integration's existing webhook to the documented `message.received`
and `message.delivered` events. The published webhook creation contract does not
provide general sent/failed subscriptions; FTOPS does not depend on those events. The existing scheduled
conversation reconciliation also imports both directions, including messages sent
in Quo, without filtering to mapped users. Its initial window remains 90 days with
a five-minute overlap; the existing Sync conversations control requests a backfill.
Reconciliation is the fallback if an outgoing event is unavailable. Each sync also polls up to 100 unfinished outbound messages by provider ID,
including those outside the creation window. Polling rotates oldest checked first
so an unchanged pending status cannot starve newer sends. Poll failures surface in
integration sync status and do not advance the successful checkpoint.

Notes and `quo_sms_messages` retain direction, provider creation/update times,
sender, recipients, Quo user, number, conversation and message IDs, body, attachments
and delivery status. Message IDs are scoped to integrations; duplicate event delivery,
outbound echoes and repeated reconciliation update a single note. Existing legacy
message notes are adopted rather than duplicated. A unique customer phone match is
required for unsolicited messages. Ambiguous matches are stored without attaching
an arbitrary customer's note; scheduled reconciliation reports the ambiguity.

`202` means accepted by Quo, not delivered. Send failures are shown immediately;
subsequent delivery failures update the note. Each send is reserved under a request
ID before contacting Quo. Repeating that request never sends again. A timeout or
persistence error after acceptance can leave an unknown outcome; inspect Quo and
synchronized notes before composing another send. There is no provider idempotency
assumption or automatic retry of ambiguous sends. Each provider request is bounded by
a 15-second timeout; mapping validation fails closed.

## Local verification

Apply migration `0047_quo_sms.sql` through the usual migration workflow. Prior
migration files are unchanged. The generated migration manifest includes it.

Run `node scripts/verify-quo-sms.cjs` after installing dependencies (Node 22.13+).
This runs the actual service/handler code with SQLite and a small D1 interface
adapter and mocks only Quo HTTP. It covers all migrations, tenant isolation,
permissions, mapping revocation, consent, identity attribution, idempotency,
deduplication, direct Quo synchronization, delivery failures and STOP suppression.
It fails on assertions rather than silently skipping. It does not replace D1
runtime, TypeScript, lint, UI build or live carrier validation. Run the repository's
normal `npm run verify` when dependencies are available.
