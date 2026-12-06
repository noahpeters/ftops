# FTOPS staff sign-in

Staff can choose **Sign in with Custos** or their workspace’s OpenID Connect provider. Both flows use OAuth authorization code with S256 PKCE. The FTOPS session expires seven days after provider authentication. Custos shares the verified primary email and stable subject. The local mapping uses the subject, and existing FTOPS memberships and roles continue to govern access.

For workspace sign-in, the provider and its configuration are bound to one workspace ID. This session can only use that workspace and never has system administrator access. Removing a mapping or local workspace membership cuts off access.

## Enroll the UI Worker

1. Register the confidential client `ftops-web` in Custos for the exact redirect `https://ops.from-trees.com/auth/callback/custos`. Allow identity scopes `openid email` and place the digest of its private secret in the protected Custos registry.
2. Stage the following JSON as the `FTOPS_AUTH` secret on the **ftops-ui** Worker through Wrangler. Use a fresh, random 32-byte base64url session key and independent client secrets. Map only subjects verified by the configured issuer. The mapping values are the exact emails in FTOPS's existing users table. Keep the complete configuration out of GitHub.
3. For each workspace that uses a separate provider, register a confidential OIDC client at that provider with its own exact callback `https://ops.from-trees.com/auth/callback/<workspace-id>`. Use the actual FTOPS workspace ID, consisting of letters, numbers, underscores or hyphens, with `custos` reserved. The provider must sign ID tokens using RS256, support S256 PKCE and HTTP Basic at the token endpoint, and issue `email_verified` and `auth_time` claims. Deploy only HTTPS issuer and endpoint URLs approved for that workspace.

```json
{
  "sessionKey": "<base64url session key>",
  "custos": {
    "clientSecret": "<FTOPS client secret>",
    "identities": { "<Custos subject>": "staff@example.com" }
  },
  "workspaces": {
    "<workspace-id>": {
      "label": "Example workspace",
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

The release checks the registered native Custos callback and verifies that the UI Worker has the protected configuration before deploying it. The production Worker fails closed if the binding is absent. Confirm the mapping for each existing staff user before removing the legacy gate. Set GitHub configuration variables `FTOPS_CUSTOS_CUTOVER=true` and `FTOPS_LEGACY_ACCESS_ID` to the exact existing **ftops-ui** Access application ID for the cutover release. The reviewed workflow validates and deploys the Workers, then runs an isolated Terraform plan to remove only that app. It verifies the public login, anonymous API denial, and legal page. Clear the one-time cutover flag after success.

After release, verify a mapped Custos account still has its existing role. Test each configured workspace provider with a mapped user and check that the session cannot access a second workspace or system administration.
