import {
  Badge,
  Button,
  Dialog,
  InfoTooltip,
  List,
  Panel,
  Section,
  Select,
  Status,
  Switch,
  TextInput,
  gap,
  layout,
} from "@from-trees/ui";
import { useEffect, useState } from "react";
import { buildUrl, fetchJson } from "~/lib/api";
import stylex from "~/lib/stylex";
import { listCustomerPage } from "../customers/api";

const permissionLabels: Record<string, string> = {
  "event:create": "Record events",
  "event:read": "Read this producer’s events",
  "customer:lookup": "Look up customers",
  "customer:associate": "Associate customers",
  "attachment:upload": "Upload attachments",
  "attachment:read": "Read this producer’s attachments",
  "event:correct": "Correct, supersede or retract events",
};
type Producer = {
  integrationId: string;
  producer: string;
  scopes: string[];
  version: number;
  enabled: boolean;
  revoked: boolean;
  accepted: number;
  processed: number;
  pending: number;
  failed: number;
  unresolved: number;
  duplicates: number;
  attachmentFailures: number;
  ingestionFailures: number;
  lastIngestion: string | null;
  latencyMs: number | null;
};
type Customer = { id: string; name: string };
type Receipt = {
  id: string;
  external_id: string | null;
  state: string;
  revision: number;
  title: string;
  type: string;
  ingested_at: string;
  attempts: number;
  last_error: string | null;
  customers: Customer[];
  requested: ({ id: string } | { externalId: string; integrationId?: string })[];
};
type Page<T> = { items: T[]; next: string | null };
type ReviewPage = Page<Receipt> & {
  failures: { id: string; kind: string; code: string; created_at: string }[];
};
const base = "/integrations/event-producers";
const date = (iso: string) => new Date(iso).toLocaleString();

function usePage<T>(url: string) {
  const [data, setData] = useState<T>();
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    setData(undefined);
    void fetchJson<T>(url, { signal: controller.signal })
      .then((result) => {
        if (controller.signal.aborted) return;
        if (result.ok && result.data) setData(result.data);
        else setFailed(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [url, version]);
  return { data, failed, refresh: () => setVersion((v) => v + 1) };
}

async function modify(workspaceId: string, path: string, method: "POST" | "PATCH", body: unknown) {
  const result = await fetchJson<{ credential?: string; error?: string }>(
    buildUrl(base + path, { workspaceId }),
    {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }
  );
  if (!result.ok || !result.data)
    throw new Error(
      result.status === 409
        ? "This record changed. Refresh before trying again."
        : result.data?.error?.replace(/_/g, " ") || "Could not save changes. Try again."
    );
  return result.data;
}

const labels = {
  create: "Add producer",
  permissions: "Edit permissions",
  rotate: "Rotate credential",
  revoke: "Revoke credential",
  disable: "Disable producer",
  enable: "Enable producer",
  associate: "Set customers",
  retry: "Retry processing",
  redact: "Redact event",
  delete: "Delete event",
};
type Setting = {
  action: "create" | "permissions" | "rotate" | "revoke" | "disable" | "enable";
  row?: Producer;
};
type Operation = { action: "retry" | "associate" | "redact" | "delete"; row: Receipt };

function Settings({
  workspaceId,
  editing,
  close,
}: {
  workspaceId: string;
  editing: Setting;
  close: (credential?: string, changed?: boolean) => void;
}) {
  const { action, row } = editing;
  const [name, setName] = useState(row?.producer ?? "");
  const [scopes, setScopes] = useState(row?.scopes ?? ["event:create", "customer:associate"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const editingScopes = action === "create" || action === "permissions";
  async function save() {
    setBusy(true);
    setError("");
    try {
      const result = row
        ? await modify(workspaceId, "/" + row.integrationId, "PATCH", {
            version: row.version,
            action,
            scopes: action === "permissions" ? scopes : undefined,
          })
        : await modify(workspaceId, "", "POST", { producer: name, scopes });
      close(result.credential, true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={labels[action]}
      description={row?.producer}
      open
      dismissible={!busy}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button isDisabled={busy} onPress={() => close()}>
            Cancel
          </Button>
          <Button
            variant={action === "revoke" ? "danger" : "primary"}
            busy={busy}
            isDisabled={editingScopes && (!scopes.length || !/^[a-z][a-z0-9._-]{0,63}$/.test(name))}
            onPress={save}
          >
            {labels[action]}
          </Button>
        </>
      }
    >
      <div className={stylex(layout.stack, gap.md)}>
        {action === "create" && (
          <TextInput
            label="Application identifier"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={64}
            placeholder="workshop-log"
            help="Start with a lowercase letter. Use lowercase letters, numbers, dots, underscores or hyphens."
          />
        )}
        {editingScopes &&
          Object.entries(permissionLabels).map(([scope, label]) => (
            <Switch
              key={scope}
              disabled={busy}
              label={label}
              selected={scopes.includes(scope)}
              onChange={(on) =>
                setScopes((current) =>
                  on ? [...current, scope] : current.filter((value) => value !== scope)
                )
              }
            />
          ))}
        {action === "rotate" && (
          <p>
            The old credential will stop working immediately. Save the new credential before closing
            the next dialog.
          </p>
        )}
        {action === "revoke" && (
          <p>
            This destroys the credential and disables the integration. Rotate the credential before
            enabling it again.
          </p>
        )}
        {action === "disable" && (
          <p>New requests will be refused until an administrator enables this producer.</p>
        )}
        {action === "enable" && (
          <p>The current credential will work again with its assigned permissions.</p>
        )}
        {error && <Status tone="danger">{error}</Status>}
      </div>
    </Dialog>
  );
}

function EventAction({
  workspaceId,
  producerId,
  operation,
  close,
}: {
  workspaceId: string;
  producerId: string;
  operation: Operation;
  close: (changed?: boolean) => void;
}) {
  const { row, action } = operation;
  const [customers, setCustomers] = useState(row.customers);
  const [query, setQuery] = useState("");
  const [choices, setChoices] = useState<Customer[]>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const destructive = action === "redact" || action === "delete";
  async function search() {
    setBusy(true);
    setError("");
    try {
      const result = await listCustomerPage(workspaceId, {
        search: query.trim(),
        limit: 20,
        offset: 0,
      });
      if (!result.ok || !result.data) throw new Error();
      setChoices(result.data.items.map((c) => ({ id: c.id, name: c.display_name })));
    } catch {
      setError("Could not search customers. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function submit() {
    setBusy(true);
    setError("");
    try {
      await modify(workspaceId, "/" + producerId + "/events/" + row.id, "POST", {
        action,
        revision: row.revision,
        customerIds: action === "associate" ? customers.map((c) => c.id) : undefined,
      });
      close(true);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={labels[action]}
      open
      dismissible={!busy}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <Button isDisabled={busy} onPress={() => close()}>
            Cancel
          </Button>
          <Button
            variant={destructive ? "danger" : "primary"}
            onPress={submit}
            isDisabled={busy || (action === "associate" && !customers.length)}
          >
            {labels[action]}
          </Button>
        </>
      }
    >
      <div className={stylex(layout.stack, gap.md)}>
        <strong>{row.title}</strong>
        <span>
          {row.external_id ?? row.id} · {row.type} · {date(row.ingested_at)}
        </span>
        {row.last_error && (
          <Section title="Processing error" collapsible hasError>
            {row.last_error}
          </Section>
        )}
        {action === "retry" && (
          <p>Check the event again using its recorded customer references and current mappings.</p>
        )}
        {destructive && (
          <p>
            This permanently removes content and attachment access for all associated customers. The
            action is audited and cannot be undone.
          </p>
        )}
        {action === "associate" && (
          <>
            {row.requested.length > 0 && (
              <Section title="Requested references">
                {row.requested.map((ref, i) => (
                  <div key={i}>
                    {"id" in ref
                      ? ref.id
                      : [ref.integrationId, ref.externalId].filter(Boolean).join(" · ")}
                  </div>
                ))}
              </Section>
            )}
            <Section title="Customers to keep">
              <p>Saving replaces all associations. Verify each customer ID before saving.</p>
              <List
                label="Selected customers"
                items={customers.map((c) => ({
                  id: c.id,
                  title: c.name,
                  metadata: c.id,
                  actions: [
                    {
                      id: "remove",
                      label: "Remove",
                      onAction: () => setCustomers(customers.filter((item) => item.id !== c.id)),
                    },
                  ],
                }))}
                emptyMessage="Select at least one customer."
              />
            </Section>
            <TextInput
              label="Find a customer"
              value={query}
              disabled={busy}
              onChange={(e) => {
                setQuery(e.target.value);
                setChoices(undefined);
              }}
            />
            <Button isDisabled={busy || !query.trim()} onPress={search}>
              Search
            </Button>
            {choices && (
              <List
                label="Customer search results"
                emptyMessage="No matches. Try a different search."
                items={choices.map((c) => ({
                  id: c.id,
                  title: c.name,
                  metadata: c.id,
                  actions: [
                    {
                      id: "add",
                      label: "Add customer",
                      disabled:
                        customers.length >= 32 || customers.some((item) => item.id === c.id),
                      onAction: () => setCustomers([...customers, c]),
                    },
                  ],
                }))}
              />
            )}
          </>
        )}
        {error && <Status tone="danger">{error}</Status>}
      </div>
    </Dialog>
  );
}

function Review({
  workspaceId,
  producer,
  refreshOverview,
  close,
}: {
  workspaceId: string;
  producer: Producer;
  refreshOverview: () => void;
  close: () => void;
}) {
  const [view, setView] = useState("attention");
  const [before, setBefore] = useState<string>();
  const [operation, setOperation] = useState<Operation>();
  const { data, failed, refresh } = usePage<ReviewPage>(
    buildUrl(base + "/" + producer.integrationId + "/events", { workspaceId, view, before })
  );
  return (
    <Panel
      title={`Events from ${producer.producer} · ${producer.integrationId.slice(0, 8)}`}
      actions={
        <div className={stylex(layout.row, gap.sm)}>
          {failed && (
            <InfoTooltip label="event loading error">
              Could not load events. Refresh to try again.
            </InfoTooltip>
          )}
          <Button onPress={refresh}>Refresh</Button>
          <Button onPress={close}>Close</Button>
        </div>
      }
    >
      <Select
        label="Event status"
        value={view}
        onChange={(e) => {
          setBefore(undefined);
          setView(e.target.value);
        }}
      >
        <option value="attention">Pending, failed or unresolved</option>
        <option value="unresolved">Unresolved customers</option>
        <option value="all">All events</option>
      </Select>
      {failed && (
        <Section title="Unable to load events" collapsible hasError>
          Refresh or check your integration permissions.
        </Section>
      )}
      {!data && !failed && <Status>Loading events…</Status>}
      {data && (
        <>
          {data.failures.length > 0 && (
            <Section title="Recent ingestion and attachment errors" collapsible hasError>
              <List
                label="Recent failures"
                items={data.failures.map((f) => ({
                  id: f.id,
                  title: f.code,
                  metadata: f.kind + " · " + date(f.created_at),
                }))}
              />
            </Section>
          )}
          <List
            label="Customer event receipts"
            emptyMessage="No events match this filter."
            items={data.items.map((row) => {
              const actions: Operation["action"][] =
                row.state === "deleted"
                  ? []
                  : row.state === "redacted"
                    ? ["delete"]
                    : row.state === "processed"
                      ? ["associate", "redact", "delete"]
                      : ["retry", "associate", "redact", "delete"];
              return {
                id: row.id,
                title: row.title,
                metadata: [
                  row.state,
                  row.type,
                  date(row.ingested_at),
                  row.external_id ?? row.id,
                  row.last_error,
                ]
                  .filter(Boolean)
                  .join(" · "),
                actions: actions.map((action) => ({
                  id: action,
                  label: labels[action],
                  destructive: action === "redact" || action === "delete",
                  onAction: () => setOperation({ row, action }),
                })),
              };
            })}
          />
          <div className={stylex(layout.row, gap.sm)}>
            {before && <Button onPress={() => setBefore(undefined)}>Newest events</Button>}
            {data.next && <Button onPress={() => setBefore(data.next!)}>Older events</Button>}
          </div>
        </>
      )}
      {operation && (
        <EventAction
          workspaceId={workspaceId}
          producerId={producer.integrationId}
          operation={operation}
          close={(changed) => {
            setOperation(undefined);
            if (changed) {
              refresh();
              refreshOverview();
            }
          }}
        />
      )}
    </Panel>
  );
}

export function EventProducers({ workspaceId }: { workspaceId: string }) {
  const [after, setAfter] = useState<string>();
  const [editing, setEditing] = useState<Setting>();
  const [inspect, setInspect] = useState<Producer>();
  const [credential, setCredential] = useState<string>();
  const { data, failed, refresh } = usePage<Page<Producer>>(buildUrl(base, { workspaceId, after }));
  return (
    <>
      <Panel
        title="Customer event producers"
        actions={
          <div className={stylex(layout.row, layout.wrap, gap.sm)}>
            {failed && (
              <InfoTooltip label="producer loading error">
                Could not load producers. Refresh to try again.
              </InfoTooltip>
            )}
            <Button onPress={refresh}>Refresh</Button>
            <Button onPress={() => setEditing({ action: "create" })}>Add producer</Button>
          </div>
        }
      >
        {failed && (
          <Section title="Unable to load producers" collapsible hasError>
            Refresh or check your integration permissions.
          </Section>
        )}
        {!data && !failed && <Status>Loading producers…</Status>}
        {data && !data.items.length && <p>No customer event producers connected.</p>}
        {data?.items.map((row) => (
          <Section
            key={row.integrationId}
            title={`${row.producer} · ${row.integrationId.slice(0, 8)} · ${row.revoked ? "Revoked" : row.enabled ? "Enabled" : "Disabled"} · ${row.unresolved} unresolved · ${row.failed} failed`}
            collapsible
            hasError={row.failed + row.unresolved > 0}
          >
            <div>
              Integration ID <code>{row.integrationId}</code>
            </div>
            <div className={stylex(layout.row, layout.wrap, gap.sm)}>
              {row.scopes.map((scope) => (
                <Badge key={scope}>{permissionLabels[scope]}</Badge>
              ))}
            </div>
            <div>
              Last ingestion {row.lastIngestion ? date(row.lastIngestion) : "never"} · Mean
              processing time {row.latencyMs === null ? "unavailable" : row.latencyMs + " ms"}
            </div>
            <div>
              {row.accepted} accepted · {row.processed} processed · {row.pending} pending ·{" "}
              {row.failed} failed · {row.unresolved} unresolved · {row.duplicates} duplicate{" "}
              {row.duplicates === 1 ? "delivery" : "deliveries"}
            </div>
            <div>
              Last 30 days · {row.ingestionFailures} ingestion{" "}
              {row.ingestionFailures === 1 ? "error" : "errors"} · {row.attachmentFailures}{" "}
              attachment {row.attachmentFailures === 1 ? "error" : "errors"}
            </div>
            <div className={stylex(layout.row, layout.wrap, gap.sm)}>
              <Button variant="primary" onPress={() => setInspect(row)}>
                Review events
              </Button>
              <Button onPress={() => setEditing({ action: "permissions", row })}>
                Edit permissions
              </Button>
              <Button onPress={() => setEditing({ action: "rotate", row })}>
                Rotate credential
              </Button>
              {!row.revoked && (
                <>
                  <Button
                    onPress={() => setEditing({ action: row.enabled ? "disable" : "enable", row })}
                  >
                    {row.enabled ? "Disable" : "Enable"}
                  </Button>
                  <Button variant="danger" onPress={() => setEditing({ action: "revoke", row })}>
                    Revoke
                  </Button>
                </>
              )}
            </div>
          </Section>
        ))}
        <div className={stylex(layout.row, gap.sm)}>
          {after && <Button onPress={() => setAfter(undefined)}>First producers</Button>}
          {data?.next && <Button onPress={() => setAfter(data.next!)}>Next producers</Button>}
        </div>
      </Panel>
      {inspect && (
        <Review
          key={inspect.integrationId}
          workspaceId={workspaceId}
          producer={inspect}
          refreshOverview={refresh}
          close={() => setInspect(undefined)}
        />
      )}
      {editing && (
        <Settings
          workspaceId={workspaceId}
          editing={editing}
          close={(token, changed) => {
            setEditing(undefined);
            if (changed) {
              setCredential(token);
              refresh();
            }
          }}
        />
      )}
      {credential && (
        <Dialog
          title="Save the producer credential"
          open
          dismissible={false}
          onOpenChange={() => {}}
          footer={<Button onPress={() => setCredential(undefined)}>Done</Button>}
        >
          <p>Copy this value to the producer’s secret store. It will only be shown once.</p>
          <TextInput
            label="Bearer credential"
            value={credential}
            readOnly
            onFocus={(e) => e.currentTarget.select()}
          />
        </Dialog>
      )}
    </>
  );
}
