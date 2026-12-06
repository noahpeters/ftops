# FTOPS staff sign-in

Staff enter their email on the public FTOPS sign-in page. Custos prefills that address and verifies it with an emailed code. FTOPS then reads memberships for the verified identity. One eligible workspace goes directly to sign-in. Two or more appear in a chooser that shows only those memberships. An address with no eligible memberships receives a generic sign-in denial.

Workspaces without a configured provider use Custos. On first sign-in, FTOPS links the verified Custos subject to the existing staff account with the matching email. This creates no memberships or permissions. The link survives a Custos primary-email change and is removed when the last matching staff membership is removed. Optional explicit mappings reserve existing account links when the two email addresses differ. For other workspaces, FTOPS forwards the account email as an OpenID Connect `login_hint` to the configured provider. Choose a provider that honors `login_hint` to avoid a second email entry. FTOPS checks that the returned subject maps to the same FTOPS account selected during discovery.

Both flows use OAuth authorization code with S256 PKCE. The FTOPS session expires seven days after provider authentication. A workspace-provider session stays in the selected workspace and cannot use system administration. A native Custos session targets the selected workspace and preserves explicitly assigned system administrator access. Removing a mapping or local workspace membership cuts off access.

## Enroll the UI Worker

1. Release Custos email prefill support, then register the confidential client `ftops-web` in Custos for the exact redirect `https://ops.from-trees.com/auth/callback/custos`. Allow identity scopes `openid email` and place the digest of its private secret in the protected Custos registry.
2. Stage the following JSON as the `FTOPS_AUTH` secret on the **ftops-ui** Worker through Wrangler. Use a fresh, random 32-byte base64url session key and independent client secrets. Optional Custos mapping values are the exact emails in FTOPS’s existing users table. Existing staff whose verified Custos email matches their FTOPS email enroll on first sign-in. Only map external provider subjects verified by the configured issuer. Keep the complete configuration out of GitHub.
3. For each workspace that uses a separate provider, generate a distinct random 32-byte base64url route ID (for example, `openssl rand -base64 32 | tr "+/" "-_" | tr -d "=\n"`). Use it as the configuration key and register the exact callback `https://ops.from-trees.com/auth/callback/<route-id>`. Set `workspaceId` to the existing FTOPS workspace ID. The provider must sign ID tokens using RS256, support S256 PKCE and HTTP Basic at the token endpoint, and issue `email_verified` and `auth_time` claims. Deploy only HTTPS issuer and endpoint URLs approved for that workspace.

```json
{
  "sessionKey": "<base64url session key>",
  "custos": {
    "clientSecret": "<FTOPS client secret>",
    "identities": { "<Custos subject>": "staff@example.com" }
  },
  "workspaces": {
    "<route-id>": {
      "workspaceId": "<FTOPS workspace ID>",
      "issuer": "https://login.example.com",
      "authorizationEndpoint": "https://login.example.com/authorize",
      "tokenEndpoint": "https://login.example.com/token",
      "jwksUri": "https://login.example.com/jwks",
      "clientId": "<workspace client ID>",
      "clientSecret": "<workspace client secret>",
      "identities": { "<provider subject>": "staff@example.com" }
    }
  }
}
```

## Production cutover

The release checks the registered native Custos callback and verifies that the UI Worker has the protected configuration before deploying it. The production Worker fails closed if the binding is absent. Confirm which staff can enroll with their existing email, and configure explicit links for addresses that differ, before removing the legacy gate. Set GitHub configuration variables `FTOPS_CUSTOS_CUTOVER=true` and `FTOPS_LEGACY_ACCESS_ID` to the exact existing **ftops-ui** Access application ID for the cutover release. The reviewed workflow validates and deploys the Workers, then runs an isolated Terraform plan to remove only that app. It verifies the public login, anonymous API denial, and legal page. Clear the one-time cutover flag after success.

After release, verify a mapped Custos account still has its existing role. Test each configured workspace provider with a mapped user and check that the session cannot access a second workspace or system administration.
