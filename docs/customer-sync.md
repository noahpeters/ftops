# Customer directory sync v1

## Audit and model decisions before implementation

The private ApplicationApi and StaffApi boundaries landed in FTOPS #66 (9e1eb40). Cabinitron foundation d8678dfa landed in main bc826760. Verification-only consent explicitly promises no customer data. Never upgrade it implicitly. Preserve all FTOPS screens. Require a separate same-origin API approval by a verified FTOPS workspace administrator for each existing authorization. Cabinitron Verify discovers that additional grant. A new authorization needs a fresh grant. Check both permission sets on every customer operation.

FTOPS migrations 0020/23/27 store global IDs scoped by workspace. Cabinitron 0026 uses tenant/id composite keys and increments a customer version on every staff edit including child edits. Both have lead/active/completed/archived customers and active/inactive/archived contacts. Map displayName, companyName, primaryContactId, status and contact displayName, role, phone and email. First and last components, CRM notes, acquisition fields and contact marketing permissions stay in FTOPS. Cabinitron notes, review flags, legacy identifiers and address labels stay local. Map address types billing/shipping/project_site/other, structured postal fields and primary by type. FTOPS currently lacks address archival. Add a backend archive marker and preserve the record. FTOPS has no canonical merge route. Cabinitron merges retain aliases, copy children to new IDs, and retain prior document references. Guard against joining two different remote identities.

FTOPS staff routes write customer and child tables directly and add staff history. Quo, website and QuickBooks also write directory fields. External entities is constrained to accounting records and uses provider integration IDs. Track directory changes at the D1 boundary for all writers. Never call workflow handlers to sync. No timeline, marketing or provider actions. Cabinitron's 30-minute scheduled handler already isolates maintenance. Persist sync state on customer mutation and reconcile in bounded batches. Existing revision links, signed copies, contact and address FK guards and document preparation in customerReferences.ts remain unchanged.

Cabinitron Customers manages directory and profile. CustomerPicker is shared by EstimateWorkflow (estimates and invoices) and DesignApprovals. Linked-customer shortcuts use these same workflows. Inquiries are intake-linked in inquiryCustomerStatements without a staff conversion picker. Project and portal relationships derive from existing records. Standalone design assets, legacy name fallbacks, customer-facing forms and merge-target selection are not canonical identity creation workflows. Keep the existing merge dialog for local duplicates. Use released From Trees dialogs, menu actions and header diagnostics.

## Shared protocol

Private POST /v1/customers with the existing verified bearer plus {installationId,externalWorkspaceId,authorizationId,workspaceId,action,...}. All operations below require an active supplemental customers:sync grant bound to this exact authorization. Private verify result adds customerSync:boolean, while the scopes array stays verification-only. Grant and revoke via POST /api/integrations/applications/customer-access {workspaceId,authorizationId,enabled:boolean} behind StaffApi. Never modify presentation. Return {error:"forbidden"} 403 on missing grant, 409 {error:"conflict"} stale version or payload conflict, 409 {error:"possible_match"} on creation requiring explicit confirmation.

Customer = {id:string,version:number,displayName:string,companyName:string,status,primaryContactId:string|null,contacts:Contact[],addresses:Address[]}. Contacts and addresses use exactly services/customer.ts CustomerContact and CustomerAddress except omit label. Empty optional text is "". Mutation new child IDs use "new:"+localId with primary referencing same. Existing canonical child IDs must belong to this customer. A successful write returns {customer,assigned:Record<string,string>} mapping new:… keys to assigned canonical IDs.
- search {q:string,offset:number} -> {items:Customer[],more:boolean} bounded to 15. Include archived. Search name/company, contacts, email, normalized telephone and address.
- get {id} -> {customer,localId?} with creation key only for the originating installation
- create {localId,operationId,customer,confirmed:boolean} (customer.id="" version=0) -> write result. Idempotency by authenticated installation, localId and operation. Detect plausible matches if !confirmed.
- update {localId,operationId,customer} -> write result. Compare canonical version atomically. Preserve omitted children. Replays must not duplicate.
- changes {cursor:number} -> {ids:string[],cursor:number,more:boolean} workspace-scoped IDs only. Monotonic sequence. 100 changes per page. No full data replication.
- batch {ids:string[]} -> {items:Customer[]} at most 15, scoped.

## Staff-facing local protocol

Base /t/{slug}/api/customers/sync. GET base optionally ?localId=... returns {enabled:boolean,availability:"none"|"connected"|"unavailable"|"reauthorize"|"disabled",state?:"unlinked"|"linked"|"pending"|"conflict"|"possible_match"|"failed",base?:Customer,remote?:Customer}. Hide controls when disabled or none. GET /search?q=&offset= returns {items:(Customer & {linkedLocalId?:string})[],more:boolean}. Hide mapped hits for import. Match mode may show linked hits to direct users to the local merge. POST /import {remoteId} or /link {localId,remoteId,version,remoteVersion} returns local CustomerDetail. Link applies reviewed canonical fields while retaining unrelated local children. POST /create {localId,version} confirms intentional creation. POST /resolve {localId,version,remoteVersion,choice:"local"|"remote"} resolves differences after review. POST /retry {localId} requests recovery. Last three return refreshed CustomerDetail. All customer operations staff-only. Normal creation goes through existing local POST and automatically queues a duplicate-checked create.

## Rollout and access

Deploy the FTOPS migration 0057, issuer and staff proxy first, then Cabinitron 0105 and consumer through the ordinary release process. Both upgrades default to no customer access. Existing verification consent remains valid. Each customer grant authorizes the connected business's staff and service to read the workspace directory, create canonical records and update shared fields and lifecycle. It never authorizes activity, consent, messaging, billing or documents.

1. An owner or admin establishes a connected application for their business and approves the intended workspace. Verify both sides of that association.
2. In the authenticated FTOPS staff API context, a workspace administrator requests `GET /api/integrations/applications?workspaceId=X`. Confirm the connected entry's exact application, installation and external workspace before using its authorizationId. With the same verified staff session and same-origin JSON request, explicitly approve only that entry. The API checks active status, registration support and admin membership. This is an administrative API step. No FTOPS screen changes are required.

```http
POST /api/integrations/applications/customer-access
Content-Type: application/json

{"workspaceId":"X","authorizationId":"grant-x","enabled":true}
```

3. In Cabinitron, use Configure and Verify connection. The private verify response carries the supplemental decision independently of connection:verify. Only a capable installation with an approved decision gets customer controls. Installation lookup fails closed if ambiguous. Once activated, new manual customers qualify for creation and already linked rows resume. Other existing records require explicit matching.
4. Send the same staff request with enabled false to withdraw directory access immediately at the issuer. Decisions are append-only. Cabinitron clears its cached entitlement at verification or the next denied request. Disable suspends local use. Reauthorization on the same installation preserves mappings and requires fresh permission. Disconnect retires that installation. A new installation has independent mappings even when the workspace is the same. Local records and documents remain available.

The [request schema, responses and examples](customer-sync.schema.json) describe the private binding. Supply an installation bearer in the Authorization header. The entrypoint fixes the registered client. The server validates all four identifiers against that credential, checks the current authorization and the latest workspace decision. Commands are limited to 1 MiB. Each collection admits 100 children, names and roles 160 characters, email 254, phone 80 and each postal field 512. Use the narrower local editor limits when entering new data. A canonical profile outside the contract needs correction at its source. Substring search scans within a workspace and uses a stable name and ID order. Offset pages can move during concurrent edits. An empty search can return the first page. No credentials or private records belong in logs.

## Reconciliation and recovery

```mermaid
sequenceDiagram
  participant Staff
  participant Local as Business directory
  participant Adapter as Installed application
  participant Canonical as Workspace directory
  Staff->>Local: Select an available customer
  Local->>Adapter: Get by remote ID in this installation
  Adapter->>Canonical: Authenticated current profile
  Canonical-->>Local: Shared fields and canonical version
  Local->>Local: Atomic import or reuse winning mapping
  Staff->>Local: Save local changes
  Local->>Local: Commit revision and pending work
  Local->>Adapter: Merge against latest profile and save operation
  Adapter->>Canonical: Conditional update with operation ID
  Canonical-->>Local: Confirmed profile and assigned IDs
  Local->>Local: Apply only against expected local version
  Local->>Canonical: Scheduled scoped changes through adapter
  Canonical-->>Local: Changed IDs and next cursor
  Local->>Local: Queue linked IDs and advance cursor atomically
```

A matching candidate is a suggestion. Staff compare the chosen record and confirm both versions. A confirmed link takes the shared parent values from the canonical record. It retains separate, unmapped local children and publishes them as additions. Review them first, including duplicate-looking contacts. A verified remote mapping always wins over a name, phone or email resemblance. For deliberate new records the create transaction checks for matching names, companies, contact names, email and normalized phone before inserting. A possible match holds the local draft for staff to match or explicitly create. No intake, legacy, snapshot or imported row automatically initiates creation.

A single customer revision covers the parent and all individual children. The change index stores only the latest sequence per canonical customer. Existing unchanged rows have version 1. A shared change from any writer moves that ID beyond the prior cursor. Missing children are never implicit deletes. Archive and restore use explicit statuses. The private address archive marker excludes retired addresses from normal staff detail. No supported FTOPS merge operation exists. Treat a missing canonical customer as requiring intervention. Local merges preserve the alias and move a single mapping and its child IDs to the survivor. Resolve outstanding writes, conflicts or incompatible canonical links before merging.

Compare the last shared snapshot with the local draft and current canonical fields by stable ID. Combine independent edits, treating each primary choice as one preference. For incompatible edits retain the draft, baseline and remote value for staff review. Choosing a side resolves conflicting fields while preserving independent changes. A newer version requires review again. A stale compare-and-set cannot overwrite either revision. Acknowledgments racing later local edits install assigned IDs and retain the submitted local view as a temporary merge base. Inbound edits use a distinct mutation token. Unchanged profiles skip republishing.

Persist the exact immutable operation before contacting the issuer. A scoped operation key and a second unique create key on the installation's local ID protect against lost acknowledgments. Retries return the original committed result. A mismatched fingerprint is a conflict. These acknowledgments contain shared directory data and must receive the same access, backup and retention controls as customers. There is no automated pruning. Never drop a pending command to force a retry. The local draft remains editable during outages.

The existing 30-minute maintenance job checks up to four installations in least-recently-checked order. Each pass consumes up to 100 changed IDs, marks existing links only, and handles up to eight due rows using a batched read. Two old links per pass can be rechecked after a day to catch missed notifications. Local saves also request background processing. Private requests have five-second timeouts. A transient error retains the command with exponential retry starting at 30 seconds and capped at six hours, subject to the schedule. Recovery time depends on backlog. Use staff retry for pending or failed records after correcting invalid input or service access. Inspect installation status, last error class, cursor and pending counts by business and installation. No customer payload is required for diagnostics. For withdrawal or invalid credentials restore explicit access before retrying.

Historical estimates, approvals, invoices, signatures, PDFs, payment records and customer snapshots remain outside these writes. New document preparation resolves the current local record. Any future event capability would need independent consent and could resolve a linked canonical ID through tenant, installation and surviving local ID. No event is emitted here.

## Synthetic verification

Run `node scripts/verify-customer-sync.mjs ../ftops-customer-sync` in the Cabinitron checkout with dependencies installed and a trusted path to this FTOPS revision. The harness bundles both handlers, applies both migration histories to isolated in-memory SQLite databases, and uses synthetic accounts and an in-process service binding. It exercises tenant boundaries, creation, selection, duplicate review, shared fields, conflicts, races, lost responses, outage recovery, revocation and absence of activity writes. It does not contact deployed services.
