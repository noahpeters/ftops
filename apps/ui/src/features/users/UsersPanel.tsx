"use client";

import { color, metrics, space } from "@from-trees/ui/tokens.stylex";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button,
  Panel,
  Section,
  Status,
  Switch,
  TextInput,
  WorkspaceHeader,
  gap,
  layout,
} from "@from-trees/ui";
import stylex from "~/lib/stylex";
import {
  createUser,
  deleteUser,
  listUsers,
  sendDailySummary,
  updateUser,
  type WorkspaceUser,
} from "./api";

const styles = stylex.create({
  panel: {
    padding: { default: "24px 32px", "@media (max-width: 640px)": "12px 4px" },
  },
  form: {
    display: "grid",
    gap: space.md,
    gridTemplateColumns: "repeat(auto-fit, minmax(min(220px, 100%), 1fr))",
    marginBottom: space.lg,
  },
  field: {
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
  },
  actions: {
    display: "flex",
    gap: space.sm,
    flexWrap: "wrap",
    alignItems: "center",
  },
  tableWrap: {
    border: `1px solid ${color.border}`,
    borderRadius: metrics.radius,
    overflowX: "auto",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
  },
  th: {
    textAlign: "left",
    fontSize: "12px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    color: color.muted,
    padding: "10px 12px",
    borderBottom: `1px solid ${color.border}`,
    backgroundColor: color.subtle,
  },
  td: {
    padding: "10px 12px",
    borderBottom: `1px solid ${color.border}`,
    fontSize: "14px",
  },
  rowActions: {
    display: "flex",
    gap: space.sm,
    flexWrap: "wrap",
  },
});

type Props = {
  workspaceId: string | null;
  canEditSystemAdmin?: boolean;
};

export function UsersPanel({ workspaceId, canEditSystemAdmin = false }: Props): JSX.Element {
  const [users, setUsers] = useState<WorkspaceUser[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sendingSummaryUserId, setSendingSummaryUserId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [workspaceAdmin, setWorkspaceAdmin] = useState(false);
  const [systemAdmin, setSystemAdmin] = useState(false);

  const normalizedUsers = useMemo(
    () =>
      users.map((user) => ({
        ...user,
        workspace_admin: Boolean(user.workspace_admin),
        system_admin: Boolean(user.system_admin),
      })),
    [users]
  );

  const loadUsers = useCallback(async () => {
    if (!workspaceId) {
      setUsers([]);
      return;
    }
    setLoading(true);
    setError(null);
    const result = await listUsers(workspaceId);
    if (!result.ok) {
      setError(result.text || "Failed to load users.");
      setUsers([]);
    } else {
      setUsers(result.data ?? []);
    }
    setLoading(false);
  }, [workspaceId]);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function handleCreate() {
    if (!workspaceId) return;
    const trimmedName = name.trim();
    const trimmedEmail = email.trim();
    if (!trimmedName || !trimmedEmail) {
      setError("Name and email are required.");
      return;
    }
    const result = await createUser(workspaceId, {
      name: trimmedName,
      email: trimmedEmail,
      workspace_admin: workspaceAdmin,
      system_admin: systemAdmin,
    });
    if (!result.ok) {
      setError(result.text || "Failed to create user.");
      return;
    }
    setName("");
    setEmail("");
    setWorkspaceAdmin(false);
    setSystemAdmin(false);
    await loadUsers();
  }

  async function handleUpdate(
    user: WorkspaceUser,
    changes: {
      name?: string;
      email?: string;
      workspace_admin?: boolean;
      system_admin?: boolean;
    }
  ) {
    if (!workspaceId) return;
    const result = await updateUser(workspaceId, user.user_id, changes);
    if (!result.ok) {
      setError(result.text || "Failed to update user.");
      return;
    }
    await loadUsers();
  }

  async function handleDelete(user: WorkspaceUser) {
    if (!workspaceId) return;
    const result = await deleteUser(workspaceId, user.user_id);
    if (!result.ok) {
      setError(result.text || "Failed to delete user.");
      return;
    }
    await loadUsers();
  }

  async function handleSendSummary(user: WorkspaceUser) {
    if (!workspaceId) return;
    setError(null);
    setNotice(null);
    setSendingSummaryUserId(user.user_id);
    const result = await sendDailySummary(workspaceId, user.user_id);
    setSendingSummaryUserId(null);
    if (!result.ok) {
      setError(result.text || `Failed to send today's summary to ${user.email}.`);
      return;
    }
    setNotice(
      `Today's summary was sent to ${user.email} (${result.data?.taskCount ?? 0} tasks, ${
        result.data?.customerCount ?? 0
      } customers).`
    );
  }

  return (
    <section className={stylex(styles.panel, layout.stack, gap.lg)}>
      <WorkspaceHeader
        label="Users"
        title="Users"
        level={1}
        metadata={workspaceId ? `Workspace: ${workspaceId}` : "Select a workspace to manage users."}
      >
        <Button onPress={loadUsers} isDisabled={loading}>
          {loading ? "Refreshing..." : "Refresh"}
        </Button>
      </WorkspaceHeader>

      {error && <Status tone="danger">{error}</Status>}
      {notice && <Status tone="success">{notice}</Status>}
      {loading && <Status>Loading users…</Status>}

      <Panel title="Add user">
        <div className={stylex(styles.form)}>
          <TextInput label="Name" value={name} onChange={(event) => setName(event.target.value)} />
          <TextInput
            label="Email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <div className={stylex(styles.field)}>
            <Switch
              label="Workspace admin"
              selected={workspaceAdmin}
              onChange={setWorkspaceAdmin}
            />
            <Switch
              label="System admin"
              selected={systemAdmin}
              onChange={setSystemAdmin}
              disabled={!canEditSystemAdmin}
            />
          </div>
          <div className={stylex(styles.actions)}>
            <Button variant="primary" onPress={handleCreate} isDisabled={!workspaceId}>
              Add user
            </Button>
          </div>
        </div>
      </Panel>

      <Panel title="Workspace users">
        {normalizedUsers.length === 0 && !loading && !error && (
          <Status>{workspaceId ? "No users yet." : "Select a workspace to view users."}</Status>
        )}
        {normalizedUsers.map((user) => (
          <Section key={user.user_id} title={user.email}>
            <p>Workspace: {user.workspace_id}</p>
            <div className={stylex(styles.form)}>
              <TextInput
                label={`Name for ${user.email}`}
                value={user.name}
                onChange={(event) =>
                  setUsers((prev) =>
                    prev.map((entry) =>
                      entry.user_id === user.user_id
                        ? { ...entry, name: event.target.value }
                        : entry
                    )
                  )
                }
                onBlur={() => void handleUpdate(user, { name: user.name })}
              />

              <TextInput
                label={`Email for ${user.name}`}
                value={user.email}
                onChange={(event) =>
                  setUsers((prev) =>
                    prev.map((entry) =>
                      entry.user_id === user.user_id
                        ? { ...entry, email: event.target.value }
                        : entry
                    )
                  )
                }
                onBlur={() => void handleUpdate(user, { email: user.email })}
              />

              <Switch
                label={`Workspace admin for ${user.name}`}
                selected={user.workspace_admin}
                onChange={(selected) => void handleUpdate(user, { workspace_admin: selected })}
              />

              <Switch
                label={`System admin for ${user.name}`}
                selected={user.system_admin}
                onChange={(selected) => void handleUpdate(user, { system_admin: selected })}
                disabled={!canEditSystemAdmin}
              />

              <div className={stylex(styles.rowActions)}>
                <Button
                  type="button"
                  onPress={() => void handleSendSummary(user)}
                  isDisabled={sendingSummaryUserId !== null}
                >
                  {sendingSummaryUserId === user.user_id
                    ? "Sending summary..."
                    : "Send today's summary"}
                </Button>
                <Button variant="danger" onPress={() => void handleDelete(user)}>
                  Delete
                </Button>
              </div>
            </div>
          </Section>
        ))}
      </Panel>
    </section>
  );
}
