# FTOPS staff sign-in

Workspace admins manage staff authentication in **Users → Staff sign-in** for the selected workspace. Choose Custos, a custom OIDC provider, or Disabled. Staff retain the roles on their existing workspace memberships. Sessions are scoped to that workspace and expire within seven days of authentication. A workspace login grants workspace administration when their membership permits it.

## Custom OIDC provider

1. Create a confidential web application in the identity provider. Copy the **Callback URL** from FTOPS into its registration.
2. Enter the provider’s exact HTTPS issuer URL, client ID, and client secret. The provider needs OIDC discovery, authorization code flow with PKCE S256, client-secret Basic or POST authentication, and signed ID tokens that include an authentication time.
3. If the provider does not assert a verified staff email, add a subject mapping for each affected member. Enter one trusted provider subject and the existing FTOPS staff email per line.
4. Save and share the **Workspace sign-in link**. On that link, FTOPS passes the entered email to the selected provider as a login hint. Staff can use the custom workspace link with their company provider alone. Updating the configuration expires existing sign-in sessions for that workspace.

The main app sign-in uses Custos email verification to discover eligible memberships privately. One eligible workspace opens directly. When there are several, the chooser shows only that user’s eligible memberships. Custom providers can use the workspace link to go straight to their own provider.

A matching, verified Custos email can enroll an existing staff member on their first sign-in. This creates a subject link for the existing staff account. A later Custos email change preserves the link, and removing the last matching staff membership removes it.

## Service configuration

Provide a random, 32-byte base64url `WORKSPACE_OIDC_ENCRYPTION_KEY` as a protected secret on **ftops-api**. FTOPS encrypts workspace client secrets before saving them. The settings API never returns those secrets. Back up the encryption key through the deployment secret store before using the custom provider option.

The existing `FTOPS_AUTH` secret on **ftops-ui** contains the session key and native Custos client configuration for `ftops-web`. Custos uses the exact callback `https://ops.from-trees.com/auth/callback/custos` and the scopes `openid email`. Existing external providers configured through `FTOPS_AUTH.workspaces` can migrate through the workspace settings. Register the shown callback and supply the client secret when saving.

The migration preserves the existing native Custos rollout when there is exactly one staffed workspace. To enable sign-in on another workspace, its administrator must configure a provider.
