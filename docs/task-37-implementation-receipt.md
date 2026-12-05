# Task #37 implementation receipt

Staff replies to forwarded customer mail now return through an opaque FTOPS conversation address. Existing ingestion authenticates the sender and resolves the stored workspace, customer and recipient. Staff replies create one correspondence note with attachments and queue customer delivery using the staff user's authorized From grant. Both directions retain the routing Reply-To for subsequent replies.

The implementation preserves text/HTML, inline Content-IDs, attached messages and ancestry. Transactional notes/outbox records, stable provider idempotency keys, claim leases and failure recovery prevent repeated effects; ambiguous deliveries stop for review before idempotency expires. Workspace-scoped delivery status exposes attempts, errors and receipts. Revoked grants are checked again before sending. Routing markers, authentication and fixed recipients guard against loops and open relay.

## Validation

The complete npm verification suite was decomposed into its scripts and individual integration files to avoid recovery timeouts. All 23 API integration files, API formatting/lint/typecheck and 74 unit tests, 14 standalone routing tests, webhooks/email/UI verification, all four workspace builds, migration-edit guard, whitespace guard, meta script tests and 9 extra planning tests passed. Exact commands, outcomes, input fingerprint and the 19-file implementation manifest are in [the verification ledger](task-37-verification.json). Build source-map diagnostics from UI dependencies were nonfatal. No repository browser/e2e suite is supplied; configured capture is publisher-owned. No required local check remains outstanding.

## Review relationship and setup

The original checkpoint was verified at `a8ef504`. During recovery it was reconciled with the merged inquiry reply implementation at `0703c7f`. The conversation tables now use migration 0046, both retry paths run in scheduled maintenance, and the inbound handler distinguishes inquiry tokens from conversation addresses. The original ledger describes the checkpoint before reconciliation.

Apply migrations before deploying the API. Provision only provider-authorized From grants, configure the monitored `reply@<inbound-domain>` route, and enable Cloudflare subaddressing before enabling staff forwarding. [Operational documentation](customer-email-ingestion.md#staff-replies-through-ftops) describes configuration, authorization and recovery, including reconciliation of ambiguous deliveries.

Suggested non-draft PR title: **Route staff replies through FTOPS customer conversations**.

Workspace edits are ready for the configured publisher. No direct GitHub write, push, merge, deployment or publication occurred; publication remains unconfirmed.
