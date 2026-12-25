-- Registered clients live in the binding registry. Registration alone grants no access.
CREATE TABLE application_authorizations (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  external_workspace_id TEXT NOT NULL,
  external_workspace_name TEXT NOT NULL,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id),
  scopes TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('connected','superseded','revoked')),
  authorized_by TEXT NOT NULL,
  authorized_at TEXT NOT NULL,
  refresh_challenge TEXT,
  last_verified_at TEXT,
  last_error TEXT,
  revoked_by TEXT,
  revoked_at TEXT
);
CREATE UNIQUE INDEX application_active ON application_authorizations(client_id, installation_id)
  WHERE status='connected';
CREATE INDEX application_installation ON application_authorizations(client_id, installation_id);
CREATE INDEX application_history ON application_authorizations(workspace_id, authorized_at DESC, id DESC);

-- A single in-flight attempt per installation. No code, verifier or token stored in clear.
CREATE TABLE application_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  installation_id TEXT NOT NULL,
  external_workspace_id TEXT NOT NULL,
  external_workspace_name TEXT NOT NULL,
  expected_workspace_id TEXT,
  scopes TEXT NOT NULL,
  state TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  refresh_challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  code_hash TEXT UNIQUE,
  workspace_id TEXT REFERENCES workspaces(id),
  authorized_by TEXT,
  authorized_at TEXT,
  UNIQUE(client_id, installation_id)
);
CREATE INDEX application_expiry ON application_requests(expires_at);
CREATE TABLE application_access (
  token_hash TEXT PRIMARY KEY,
  authorization_id TEXT NOT NULL REFERENCES application_authorizations(id),
  expires_at INTEGER NOT NULL
);
CREATE INDEX application_access_expiry ON application_access(expires_at);
