CREATE TABLE workspace_provisioning_integrations (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  service TEXT NOT NULL CHECK (service IN ('cabinitron', 'mail')),
  scope_id TEXT NOT NULL,
  label TEXT NOT NULL,
  PRIMARY KEY(workspace_id, service)
);
