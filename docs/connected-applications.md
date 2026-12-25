# Connected applications • protocol 1

## Audit and decisions before implementation

Cabinitron scopes staff to a tenant through sessions and membership, with owner/admin for configuration. Its Workspace OIDC and Custos clients sign in people. Its MCP authorization grants bind users and tool resources. Neither can safely delegate a durable business installation. Reuse staff session checks, SHA256/S256 code flow primitives, server Worker service bindings, D1 and the existing Credential Broker managed workspace encryption key. Keep installations and authorization attempts separate from business workflows. Use the existing business settings, staff help and From Trees controls.

FTOPS staff identity comes through the UI worker and private StaffApi. Reuse its authenticated workspace selection, admin policy, integrations panel and same-origin mutation guards. Existing integration rows, encrypted QuickBooks OAuth client credentials and provider mapping records describe outbound connections. Custos grants staff identity. None issues independent workspace grants to remote installations. The main branch at e6bfcc5 contains customer event schema and contract only. Directory synchronization is independent of event ingestion, communications and activity.

Credential Broker provisions the existing workspace encryption key per Worker. Its operation-specific entrypoints do not offer a general token store. Use domain-separated installation secret derivation with that managed key, opaque random credential references and one-way verifiers at the issuer. Never store bearer secrets in application D1. A fresh authorization rotates the credential reference. Obtain short-lived access only as needed. Cloudflare private service bindings are available within the same account. Keep the registered client on a dedicated private entrypoint like StaffApi with fixed client identity, no public token endpoint. Future registrations require their own authenticated channel.

## Wire agreement

All private calls use POST JSON https://application.internal/v1/<operation> over binding CONNECTED_APPLICATIONS to service ftops entrypoint ApplicationApi (trusted registered client cabinitron). Successful replies are JSON without envelope. Errors {error:string} with status 400 invalid_request, 401 invalid_grant or expired or revoked, 403 forbidden, 409 conflict, 503 unavailable. No redirects on private calls.

- requests {clientId:"cabinitron", installationId, externalWorkspaceId, externalWorkspaceName, redirectUri:"https://cabinitron.com/api/applications/callback", scopes:["connection:verify","customers:sync","event:create","event:read","customer:lookup","customer:associate","attachment:upload","attachment:read","event:correct"], state, codeChallenge, refreshChallenge, expectedWorkspaceId?} -> {requestId}. Both challenges S256 base64url. State and verifier 43 base64url characters. Request expires within 10 minutes. Redirect browser to https://ops.from-trees.com/integrations?authorize=<requestId>.
- Staff consent selects an admin workspace, grants scopes explicitly or cancels. Redirect to exact callback with state and code or error=access_denied. Recheck staff session, membership, business and single-use attempt on callback.
- token {grantType:"authorization_code", code, codeVerifier, redirectUri, installationId, externalWorkspaceId} or {grantType:"refresh_token", authorizationId, refreshToken, installationId, externalWorkspaceId, workspaceId} -> {authorizationId, workspaceId, workspaceName, scopes, accessToken, expiresIn} seconds. Unique active authorization per client+externalWorkspaceId+installationId. Activate and replace only on exchange, bind reconnect to existing workspace. Check refreshChallenge against S256(refreshToken). Refresh mints a fresh short-lived token, independent of browser session, old tokens remain valid to expiry unless revoked. Rotate refresh credentials by explicit reauthorization.
- verify and revoke {authorizationId, workspaceId, installationId, externalWorkspaceId} Authorization Bearer accessToken -> {authorizationId, workspaceId, workspaceName, scopes} or {ok:true}. Enforce all context, scope, status and expiry from grant. No tenant input from end user trusted across the boundary.

Single current installation per business for this provider via policy-specific unique index. Explicit disconnect before switching. Never infer grants from capabilities. One authorization covers the full set of permissions below.

## Deployment and trust boundary

Deploy the issuer first via the FTOPS review and release workflow, including migration 0056, the API entrypoint and the staff UI. Check that the named binding exists in the same account before approving the Cabinitron release with migration 0104. Neither migration authorizes anything. Never bind an untrusted preview or another application to this client's entrypoint. Cloudflare account deployment administrators are trusted to control service bindings, including StaffApi. This protocol is private, not a public OAuth or OIDC discovery endpoint. An external account requires a separately authenticated transport and registered adapter before onboarding.

No static client secret is needed. The Credential Broker's existing per-Worker workspace key provisioning must already be active for Cabinitron. The application uses that managed key locally with HKDF-SHA256, a fresh random reference as salt and distinct protocol, purpose, business, application and installation context. Broker key replacement makes old refresh proofs invalid. Reauthorize affected installations after rotation. The broker does not receive or retain bearer tokens. Only the server can derive proofs. The installation stores a reference, the issuer stores only SHA-256 verifiers for refresh and access, and access tokens live only for one operation. Never export the key, print request bodies, record callback URLs or forward credentials to arbitrary URLs.

```mermaid
sequenceDiagram
    actor Admin
    participant C as Business settings
    participant S as Private issuer
    participant F as Staff integrations
    Admin->>C: Connect as owner or admin
    C->>S: Push installation, state and S256 challenges
    S-->>C: Opaque request handle
    C-->>Admin: Navigate to consent
    Admin->>F: Sign in, choose eligible workspace and approve
    F->>S: Store one-time code digest and staff decision
    F-->>C: Browser callback with code and state
    C->>C: Validate session, business, membership and claim attempt
    C->>S: Redeem code with verifier
    S-->>C: Verified authorization, workspace, scope and access
    Admin->>C: Verify
    C->>S: Refresh proof with full installation context
    S-->>C: Short-lived access
    C->>S: Verify with bearer and matching context
    S-->>C: Grant metadata only
```

## Interfaces and operation

Cabinitron owners and admins use Settings → Connected applications. GET /api/business/{businessId}/applications returns registered definitions and cached current installation summaries. POST /api/business/{businessId}/applications/{appId}/{connect|cancel|verify|disable|enable|disconnect} requires same-origin session and JSON {"installationId":null} for first install or the displayed installation ID for subsequent actions. Response {"ok":true} includes a redirect for connect. Use connect again for reauthorization. A stale installation, invalid transition or pending exchange returns 409. Reload before retrying. GET /api/applications/callback is bound to the exact initiating session and active admin role. A separate legacy Ops user provisioning agreement has no authority here.

FTOPS uses /api/integrations/applications through the staff proxy. GET /consent?requestId=… returns the business and eligible workspaces. POST /consent accepts requestId, decision approve or cancel and workspaceId for approval. Both require administrative membership under the current staff identity and sign-in scope. Switch staff workspace through sign-in if needed. GET ?workspaceId=… lists grant history. POST /revoke requires workspaceId and authorizationId. No contents of the private token exchange are exposed to the panel.

The private [JSON Schema](connected-applications.schema.json) describes protocol v1. Request handles expire in 600 seconds, approval codes in at most 90 seconds and access tokens in 300 seconds. Grants continue until revocation or replacement. All credential requests check the active grant and the complete mapping. Access expiry permits one refresh and retry. Refreshes can overlap safely because each mints an independent access token and no caller replaces a shared bearer. A new consent replaces the previous authorization in the single-use exchange transaction. The installation stays pinned to its original remote workspace, even after a lost response.

## Failure handling

- No installation means no remote calls. Listing uses local metadata only. Verify explicitly to update health. Timeouts are five seconds per private request. Connection checks are optional. Directory reconciliation runs on the existing maintenance schedule.
- A pending attempt reserves the current slot. Cancel or retry after expiry. Browser cancellation leaves previous grants untouched. A claimed callback has a short recovery lease. Replays fail closed. If a response is lost, reload settings and reconnect the same installation if necessary. Check FTOPS history and revoke any grant left without a local mapping before abandoning an interrupted installation.
- A transport failure reports unavailable. Expiry, revocation and invalid grants are distinct conditions. Reconnect on invalid credentials. Disable suspends local use. Re-enable requires successful verification. Disconnect first disables local access, then revokes remotely and retires the credential reference. If revocation is pending, retry disconnect after recovery or revoke from FTOPS and retry. No business records are deleted. Switching workspace requires disconnect and a new installation with explicit approval.
- Diagnose by installation and authorization IDs, lifecycle history, safe error class and verification time. Check staff membership, trusted origins, key provisioning and service binding before retrying. Revoke at the issuer immediately for a suspected compromise. Keep the issuer available for revocation while rolling back the consumer.

## Extending the protocol

Add a registered client with a dedicated authenticated channel, exact callback and scope allowlist at the issuer. Add a definition, adapter transport, supported protocol, requested scopes, configuration schema, icon and help in the client registry. Reuse the existing controls. The unique active-slot index applies only to the first provider. Applications with multiple installations must select by installation ID and list each instance. Another business uses its own admin consent, even for the same remote workspace.

The connection includes [customer synchronization](customer-sync.md). Use verifyInstallation(env, tenantId, installationId) without a staff session to verify an active mapping. Extend the adapter with typed operations after the receiving service implements each capability. Enforce both capability support and stored grant on both sides. Require fresh explicit consent for scope changes. Never infer permission from an updated application definition.

Use FTOPS canonical IDs and version-aware customer, contact and address mapping keyed by both workspaces and installation. Isolate reconciliation cursors the same way. Customer project portals remain in Cabinitron. FTOPS activity remains staff-facing.

## Workspace permissions

The workspace administrator approves the complete list once in the existing connection dialog. Code exchange, refresh, verification and installation history use that same set. The grant has no scheduled expiration. Access tokens renew automatically. Disable pauses access, and revocation or uninstall ends access. There is no separate setup for events or files.

| Permission | Authorized access |
| --- | --- |
| `connection:verify` | Check connection health |
| `customers:sync` | Search, create and synchronize customers, contacts and addresses |
| `customer:lookup` | Resolve customer identities for events |
| `customer:associate` | Associate events with customers |
| `event:create` | Publish customer events |
| `event:read` | Read this installation's events and receipts |
| `event:correct` | Correct, supersede or retract its own events |
| `attachment:upload` | Upload event attachments |
| `attachment:read` | Read this installation's event attachments |

Consent records the event and file permissions in advance. The currently implemented operations are connection management and directory synchronization. There is no event transport, automatic publication, file transfer or producer provisioning in this change. The grant does not include staff administration, deletion or redaction. Release both scope lists together before onboarding. Incomplete or unexpected permission sets fail closed.
