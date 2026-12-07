"use client";

import { WorkspacePage } from "~/components/WorkspacePage";
import {
  Button,
  DataTable,
  Panel,
  Section,
  Select,
  SidePanel,
  Status,
  Switch,
  TextInput,
  gap,
  layout,
  type TableColumn,
  type TableQuery,
} from "@from-trees/ui";
import { useCallback, useEffect, useState } from "react";
import stylex from "~/lib/stylex";
import {
  createUser,
  listUsers,
  sendDailySummary,
  serviceAccess,
  updateUser,
  type CabinitronAccess,
  type CustosAccess,
  type PersonalMailbox,
  type WorkspaceUser,
} from "./api";
import type { FetchJsonResult } from "~/lib/api";

const columns: TableColumn<WorkspaceUser>[] = [
  { id: "name", label: "Name", kind: "text", sortable: true, value: (user) => user.name },
  {
    id: "email",
    label: "Email",
    kind: "text",
    sortable: true,
    fillWidth: true,
    value: (user) => user.email,
  },
];
const initialQuery: TableQuery = { search: "", filters: {}, sort: null, page: 1, pageSize: 10 };
const custosLabels = {
  none: "No account",
  invited: "Setup link issued",
  expired: "Setup link expired",
  setup_required: "Setup in progress",
  active: "Active",
  existing: "Existing Custos account",
  revoked: "Invitation cancelled",
};

function problem<T>(result: FetchJsonResult<T>, fallback: string) {
  const body = result.data as { error?: string } | null;
  return body?.error ? body.error.replace(/_/g, " ") : fallback;
}

function useUserService<T>(user: WorkspaceUser, service: "custos" | "cabinitron" | "mail") {
  const [value, setValue] = useState<T | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    serviceAccess<T>(user.workspace_id, user.user_id, service)
      .then((result) => {
        if (!current) return;
        if (result.ok) setValue(result.data);
        else setError(problem(result, "Could not read service access."));
      })
      .catch(() => {
        if (current) setError("Could not read service access.");
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [user.workspace_id, user.user_id, service]);

  async function update(method: string, body?: object) {
    setBusy(true);
    setError("");
    try {
      const changed = await serviceAccess<T>(
        user.workspace_id,
        user.user_id,
        service,
        method,
        body
      );
      if (!changed.ok) {
        setError(problem(changed, "Could not update service access."));
        return null;
      }
      const confirmed = await serviceAccess<T>(user.workspace_id, user.user_id, service);
      if (confirmed.ok) setValue(confirmed.data);
      else
        setError("The service accepted the change, but its current state could not be confirmed.");
      return changed.data;
    } catch {
      setError("Could not confirm the request with the service.");
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { value, busy, error, update };
}

function ServiceStatus({ busy, error }: { busy: boolean; error: string }) {
  if (error) return <Status tone="danger">{error}</Status>;
  return busy ? <Status>Checking access…</Status> : null;
}

function CustosSection({ user, mailboxReady }: { user: WorkspaceUser; mailboxReady: boolean }) {
  const custos = useUserService<CustosAccess>(user, "custos");
  const [link, setLink] = useState("");
  const value = custos.value;
  async function change(method: "POST" | "DELETE") {
    setLink("");
    const result = await custos.update(method);
    if (result?.link) setLink(result.link);
  }
  return (
    <Section title="Custos">
      <ServiceStatus {...custos} />
      {value && <p>{custosLabels[value.state]}</p>}
      {value && ["none", "invited", "expired", "revoked"].includes(value.state) && (
        <Button isDisabled={custos.busy || !mailboxReady} onPress={() => void change("POST")}>
          {value.state === "none" ? "Generate setup link" : "Generate new setup link"}
        </Button>
      )}
      {value?.state === "invited" && (
        <Button isDisabled={custos.busy} onPress={() => void change("DELETE")}>
          Cancel invitation
        </Button>
      )}
      {link && <TextInput label="One-time setup link" value={link} readOnly />}
    </Section>
  );
}

function CabinitronSection({ user }: { user: WorkspaceUser }) {
  const cabinitron = useUserService<CabinitronAccess>(user, "cabinitron");
  const [role, setRole] = useState("designer");
  return (
    <Section title="Cabinitron">
      <ServiceStatus {...cabinitron} />
      {cabinitron.value && (
        <>
          <p>Current role: {cabinitron.value.role ?? "No access"}</p>
          {cabinitron.value.role !== "owner" && (
            <>
              <Select label="Role" value={role} onChange={(event) => setRole(event.target.value)}>
                <option value="designer">Designer</option>
                <option value="admin">Admin</option>
              </Select>
              <Button
                isDisabled={cabinitron.busy}
                onPress={() => void cabinitron.update("PUT", { role })}
              >
                Save role
              </Button>
              {cabinitron.value.role && (
                <Button
                  isDisabled={cabinitron.busy}
                  onPress={() => void cabinitron.update("DELETE", {})}
                >
                  Revoke access
                </Button>
              )}
            </>
          )}
        </>
      )}
    </Section>
  );
}

function MailSection({ mail }: { mail: ReturnType<typeof useUserService<PersonalMailbox>> }) {
  return (
    <Section title="Personal mailbox">
      <ServiceStatus {...mail} />
      {mail.value?.state === "conflict" && (
        <Status tone="danger">This address is already in use.</Status>
      )}
      {mail.value?.state === "active" && (
        <>
          <p>{mail.value.address} is ready for Custos onboarding.</p>
          <Button isDisabled={mail.busy} onPress={() => void mail.update("DELETE")}>
            Revoke mailbox access
          </Button>
        </>
      )}
      {mail.value && (mail.value.state === "unclaimed" || mail.value.state === "revoked") && (
        <Button isDisabled={mail.busy} onPress={() => void mail.update("PUT")}>
          {mail.value.state === "revoked" ? "Restore mailbox access" : "Provision personal mailbox"}
        </Button>
      )}
    </Section>
  );
}

function UserCard({
  user,
  onClose,
  onChange,
  canEditSystemAdmin,
}: {
  user: WorkspaceUser;
  onClose: () => void;
  onChange: (user: WorkspaceUser) => void;
  canEditSystemAdmin: boolean;
}) {
  const mail = useUserService<PersonalMailbox>(user, "mail");
  const [name, setName] = useState(user.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  async function save(changes: Parameters<typeof updateUser>[2]) {
    setBusy(true);
    setError("");
    try {
      const result = await updateUser(user.workspace_id, user.user_id, changes);
      if (result.ok && result.data) onChange(result.data);
      else setError(problem(result, "Could not update the user."));
    } catch {
      setError("Could not update the user.");
    } finally {
      setBusy(false);
    }
  }
  async function summary() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await sendDailySummary(user.workspace_id, user.user_id);
      if (result.ok) setNotice("Daily summary sent.");
      else setError(problem(result, "Could not send the daily summary."));
    } catch {
      setError("Could not send the daily summary.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <SidePanel
      title={user.name}
      description={user.email}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <div className={stylex(layout.stack, gap.md)}>
        {error && <Status tone="danger">{error}</Status>}
        {notice && <Status>{notice}</Status>}
        <div className={stylex(layout.stack, gap.sm)}>
          <TextInput label="Name" value={name} onChange={(event) => setName(event.target.value)} />
          <div>
            <Button
              isDisabled={busy || !name.trim() || name === user.name}
              onPress={() => void save({ name })}
            >
              Save name
            </Button>
          </div>
        </div>
        <Section title="Ops">
          <Switch
            label="Workspace access"
            selected={Boolean(user.ops_enabled)}
            disabled={busy}
            onChange={(checked) => void save({ ops_enabled: checked })}
          />
          <Switch
            label="Workspace admin"
            selected={Boolean(user.workspace_admin)}
            disabled={busy || !user.ops_enabled}
            onChange={(checked) => void save({ workspace_admin: checked })}
          />
          {canEditSystemAdmin && (
            <Switch
              label="System admin"
              selected={Boolean(user.system_admin)}
              disabled={busy || !user.ops_enabled}
              onChange={(checked) => void save({ system_admin: checked })}
            />
          )}
          <Button isDisabled={busy || !user.ops_enabled} onPress={() => void summary()}>
            Send today’s summary
          </Button>
        </Section>
        <MailSection mail={mail} />
        <CustosSection user={user} mailboxReady={mail.value?.state === "active"} />
        <CabinitronSection user={user} />
      </div>
    </SidePanel>
  );
}

type Props = { workspaceId: string | null; canEditSystemAdmin?: boolean };

function WorkspaceUsers({
  workspaceId,
  canEditSystemAdmin = false,
}: {
  workspaceId: string;
  canEditSystemAdmin?: boolean;
}) {
  const [users, setUsers] = useState<WorkspaceUser[]>([]);
  const [selected, setSelected] = useState("");
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [createError, setCreateError] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [query, setQuery] = useState<TableQuery>(initialQuery);
  const active = users.find((user) => user.user_id === selected);
  const search = query.search.trim().toLowerCase();
  const filtered = users.filter((user) =>
    `${user.name} ${user.email}`.toLowerCase().includes(search)
  );
  const column = query.sort?.key === "email" ? "email" : "name";
  const direction = query.sort?.direction === "descending" ? -1 : 1;
  filtered.sort((a, b) => direction * a[column].localeCompare(b[column]));
  const start = (query.page - 1) * query.pageSize;

  const refresh = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const result = await listUsers(workspaceId);
      if (result.ok) setUsers(result.data ?? []);
      else setLoadError(problem(result, "Could not load users."));
    } catch {
      setLoadError("Could not load users.");
    } finally {
      setLoading(false);
    }
  }, [workspaceId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function addUser() {
    setSaving(true);
    setCreateError("");
    try {
      const result = await createUser(workspaceId, { name, email, ops_enabled: false });
      if (!result.ok || !result.data) {
        setCreateError(problem(result, "Could not create the user."));
        return;
      }
      const user = result.data;
      setUsers((previous) => [...previous, user]);
      setCreating(false);
      setSelected(user.user_id);
      setName("");
      setEmail("");
    } catch {
      setCreateError("Could not create the user.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Panel
        title="People"
        actions={
          <Button
            variant="primary"
            onPress={() => {
              setCreateError("");
              setCreating(true);
            }}
          >
            Add user
          </Button>
        }
      >
        <DataTable
          label="Users"
          columns={columns}
          query={query}
          onQueryChange={setQuery}
          page={{
            query,
            items: filtered.slice(start, start + query.pageSize),
            total: filtered.length,
          }}
          getRowId={(user) => user.user_id}
          getRowLabel={(user) => user.name}
          onOpenRow={(user) => setSelected(user.user_id)}
          loading={loading}
          error={loadError || undefined}
          onRetry={refresh}
        />
      </Panel>
      {active && (
        <UserCard
          key={active.user_id}
          user={active}
          onClose={() => setSelected("")}
          canEditSystemAdmin={canEditSystemAdmin}
          onChange={(user) =>
            setUsers((previous) =>
              previous.map((entry) => (entry.user_id === user.user_id ? user : entry))
            )
          }
        />
      )}
      {creating && (
        <SidePanel
          title="Add user"
          open
          dismissible={!saving}
          onOpenChange={(open) => {
            if (!open) setCreating(false);
          }}
          footer={
            <Button
              variant="primary"
              busy={saving}
              isDisabled={!name.trim() || !email.trim()}
              onPress={() => void addUser()}
            >
              Add user
            </Button>
          }
        >
          {createError && <Status tone="danger">{createError}</Status>}
          <TextInput label="Name" value={name} onChange={(event) => setName(event.target.value)} />
          <TextInput
            label="Email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </SidePanel>
      )}
    </>
  );
}

export function UsersPanel({ workspaceId, canEditSystemAdmin }: Props): JSX.Element {
  return (
    <WorkspacePage label="Users" title="Users">
      {workspaceId ? (
        <WorkspaceUsers
          key={workspaceId}
          workspaceId={workspaceId}
          canEditSystemAdmin={canEditSystemAdmin}
        />
      ) : (
        <Status>Select a workspace to manage users.</Status>
      )}
    </WorkspacePage>
  );
}
