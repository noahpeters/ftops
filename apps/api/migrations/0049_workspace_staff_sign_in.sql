CREATE TABLE workspace_staff_sign_in (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('custos', 'oidc', 'disabled')),
  revision TEXT NOT NULL,
  configuration TEXT
);

-- Preserve the existing Custos rollout when there is exactly one staffed workspace.
INSERT INTO workspace_staff_sign_in (workspace_id, mode, revision)
SELECT DISTINCT workspace_id, 'custos', 'initial'
FROM users
WHERE (SELECT COUNT(DISTINCT workspace_id) FROM users) = 1;
