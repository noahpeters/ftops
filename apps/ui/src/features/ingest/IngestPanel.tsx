"use client";

import { WorkspacePage } from "~/components/WorkspacePage";
import { useCallback, useEffect, useRef, useState } from "react";
import stylex from "~/lib/stylex";
import {
  Button,
  DataTable,
  Dialog,
  Panel,
  SegmentedControl,
  Select,
  Status,
  gap,
  layout,
  type TableColumn,
  type TableQuery,
} from "@from-trees/ui";
import {
  getIngestRequest,
  listEmailIngestions,
  listIngestRequests,
  replayIngestRequest,
  retryEmailIngestion,
  type EmailIngestionSummary,
  type IngestRequestDetail,
  type IngestRequestSummary,
} from "./api";
import type { WorkspaceRow } from "../workspaces/api";

const PROVIDERS = ["shopify", "qbo", "quo"] as const;
const ENVIRONMENTS = ["production", "sandbox"] as const;
const EMAIL_STATUSES = [
  "attention",
  "all",
  "failed",
  "needs_match",
  "ready",
  "applied",
  "dismissed",
] as const;

const styles = stylex.create({
  layout: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 2fr) minmax(0, 1fr)",
      "@media (max-width: 960px)": "minmax(0, 1fr)",
    },
    gap: "16px",
    alignItems: "start",
  },
  json: { overflowX: "auto", maxWidth: "100%", margin: 0 },
});

const initialQuery: TableQuery = { search: "", filters: {}, sort: null, page: 1, pageSize: 10 };
const emailColumns: TableColumn<EmailIngestionSummary>[] = [
  { id: "received", label: "Received", kind: "date", value: (item) => item.received_at },
  {
    id: "status",
    label: "Status",
    kind: "status",
    value: (item) => ({
      label: item.status.replace(/_/g, " "),
      tone:
        item.status === "failed" ? "danger" : item.status === "needs_match" ? "warning" : "neutral",
    }),
  },
  {
    id: "sender",
    label: "Sender",
    kind: "text",
    value: (item) => item.original_sender_email ?? item.forwarding_email,
  },
  {
    id: "customer",
    label: "Customer",
    kind: "text",
    value: (item) => item.customer_display_name ?? "Not matched",
  },
  { id: "subject", label: "Subject", kind: "text", value: (item) => item.subject },
  { id: "messages", label: "Messages", kind: "number", value: (item) => item.message_count },
  {
    id: "notes",
    label: "Notes applied / total",
    kind: "text",
    value: (item) => `${item.applied_candidate_count}/${item.candidate_count}`,
  },
  {
    id: "attachments",
    label: "Attachments",
    kind: "number",
    value: (item) => item.attachment_count,
  },
  { id: "failure", label: "Failure reason", kind: "text", value: (item) => item.failure_reason },
];

export function IngestPanel({
  workspaceId,
  workspaces,
}: {
  workspaceId: string | null;
  workspaces: WorkspaceRow[];
}) {
  const [provider, setProvider] = useState<string>("shopify");
  const [environment, setEnvironment] = useState<string>("production");
  const [view, setView] = useState<"email" | "webhooks">("email");
  const [emailStatus, setEmailStatus] = useState<string>("attention");
  const [requests, setRequests] = useState<IngestRequestSummary[]>([]);
  const [emailIngestions, setEmailIngestions] = useState<EmailIngestionSummary[]>([]);
  const [selected, setSelected] = useState<IngestRequestDetail | null>(null);
  const [selectedEmail, setSelectedEmail] = useState<EmailIngestionSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{
    type: "success" | "error" | "info";
    message: string;
  } | null>(null);
  const [replayingIds, setReplayingIds] = useState<Set<string>>(new Set());
  const [retryingEmailIds, setRetryingEmailIds] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [replayTarget, setReplayTarget] = useState<string | null>(null);
  const [emailQuery, setEmailQuery] = useState<TableQuery>(initialQuery);
  const [requestQuery, setRequestQuery] = useState<TableQuery>(initialQuery);
  const detailRequest = useRef(0);
  const listRequest = useRef(0);
  const workspaceMap = new Map(workspaces.map((ws) => [ws.id, ws.name]));
  const latestRetryableEmail = emailIngestions.find(
    (ingestion) => ingestion.status === "failed" && ingestion.customer_id
  );

  const refresh = useCallback(async () => {
    const request = ++listRequest.current;
    setLoading(true);
    setError(null);
    try {
      if (view === "email") {
        if (!workspaceId) {
          setEmailIngestions([]);
          setLoading(false);
          return;
        }
        const result = await listEmailIngestions({
          workspaceId,
          status: emailStatus === "all" ? undefined : emailStatus,
        });
        if (request !== listRequest.current) return;
        if (result.ok) {
          setEmailIngestions(result.data ?? []);
          setSelectedEmail(null);
        } else setError(result.text || "Failed to load email processing activity.");
        setLoading(false);
        return;
      }
      const result = await listIngestRequests({
        provider,
        environment,
        workspaceId: workspaceId ?? undefined,
        limit: 50,
      });
      if (request !== listRequest.current) return;
      if (result.ok) {
        setRequests(result.data?.requests ?? []);
        setSelected(null);
      } else {
        setError(result.text || "Failed to load ingest requests.");
      }
    } catch (cause) {
      if (request === listRequest.current) {
        setError(cause instanceof Error ? cause.message : "Failed to load ingest activity.");
      }
    } finally {
      if (request === listRequest.current) setLoading(false);
    }
  }, [emailStatus, environment, provider, view, workspaceId]);

  useEffect(() => {
    // Previous details must not populate a different workspace or activity view.
    detailRequest.current += 1;
    setReplayTarget(null);
    setSelected(null);
    setSelectedEmail(null);
    setDetailLoading(false);
    setEmailQuery(initialQuery);
    setRequestQuery(initialQuery);
    void refresh();
    return () => {
      listRequest.current += 1;
      detailRequest.current += 1;
    };
  }, [refresh]);

  async function loadDetail(id: string) {
    const request = ++detailRequest.current;
    setDetailLoading(true);
    setSelected(null);
    try {
      const result = await getIngestRequest(id);
      if (request !== detailRequest.current) return;
      if (result.ok) setSelected(result.data ?? null);
      else setError(result.text || "Failed to load detail.");
    } catch (cause) {
      if (request === detailRequest.current) {
        setError(cause instanceof Error ? cause.message : "Failed to load detail.");
      }
    } finally {
      if (request === detailRequest.current) setDetailLoading(false);
    }
  }

  async function handleReplay(id: string) {
    if (replayingIds.has(id)) return;
    setReplayingIds((previous) => new Set(previous).add(id));
    setToast(null);
    try {
      const result = await replayIngestRequest(id);
      if (result.ok) {
        await refresh();
        setToast({ type: "success", message: `Replayed ${id}` });
        setReplayTarget(null);
      } else if (result.status === 409 && result.data?.error === "already_emitted") {
        setToast({ type: "info", message: `Already emitted (skipped): ${id}` });
        setReplayTarget(null);
      } else {
        setToast({ type: "error", message: result.text || "Replay failed." });
      }
    } catch (cause) {
      setToast({
        type: "error",
        message: cause instanceof Error ? cause.message : "Replay failed.",
      });
    } finally {
      setReplayingIds((previous) => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  }

  async function handleEmailRetry(ingestion: EmailIngestionSummary) {
    if (retryingEmailIds.has(ingestion.id)) return;
    setRetryingEmailIds((previous) => new Set(previous).add(ingestion.id));
    setToast(null);
    try {
      const result = await retryEmailIngestion(ingestion);
      if (result.ok) {
        await refresh();
        setToast({
          type: "success",
          message: `Email processing queued again: ${ingestion.subject || ingestion.id}`,
        });
      } else {
        setToast({ type: "error", message: result.text || "Email retry failed." });
      }
    } catch (cause) {
      setToast({
        type: "error",
        message: cause instanceof Error ? cause.message : "Email retry failed.",
      });
    } finally {
      setRetryingEmailIds((previous) => {
        const next = new Set(previous);
        next.delete(ingestion.id);
        return next;
      });
    }
  }

  const requestColumns: TableColumn<IngestRequestSummary>[] = [
    { id: "received", label: "Received", kind: "date", value: (item) => item.received_at },
    {
      id: "workspace",
      label: "Workspace",
      kind: "text",
      value: (item) => workspaceMap.get(item.workspace_id) ?? item.workspace_id,
    },
    {
      id: "integration",
      label: "Integration",
      kind: "text",
      value: (item) => item.integration_display_name ?? null,
    },
    {
      id: "routed",
      label: "Routed",
      kind: "text",
      value: (item) => (item.integration_id ? "Yes" : "No"),
    },
    {
      id: "verified",
      label: "Verified",
      kind: "text",
      value: (item) => (item.signature_verified ? "Yes" : "No"),
    },
    {
      id: "event",
      label: "Event",
      kind: "text",
      value: (item) => item.event_type ?? item.topic ?? null,
    },
    { id: "shop", label: "Shop", kind: "text", value: (item) => item.shop_domain ?? null },
    { id: "webhook", label: "Webhook ID", kind: "text", value: (item) => item.webhook_id ?? null },
    {
      id: "error",
      label: "Error",
      kind: "text",
      value: (item) => item.verify_error ?? item.emit_error ?? null,
    },
  ];
  const filteredEmails = emailIngestions.filter((item) =>
    JSON.stringify(item).toLowerCase().includes(emailQuery.search.trim().toLowerCase())
  );
  const filteredRequests = requests.filter((item) =>
    JSON.stringify(item).toLowerCase().includes(requestQuery.search.trim().toLowerCase())
  );

  return (
    <WorkspacePage
      bodyClassName={stylex(layout.stack, gap.lg)}
      label="Ingest"
      title="Ingest"
      headerControls={
        <Button onPress={refresh} isDisabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <SegmentedControl
        label="Ingest activity"
        value={view}
        onChange={(value) => {
          setView(value as "email" | "webhooks");
          setToast(null);
        }}
        narrowBehavior="select"
        options={[
          { value: "email", label: "Email processing" },
          { value: "webhooks", label: "Webhook requests" },
        ]}
      />
      <Panel title="Filters">
        <div className={stylex(layout.row, layout.wrap, gap.md)}>
          {view === "email" ? (
            <Select
              label="Email status"
              value={emailStatus}
              onChange={(event) => {
                setEmailStatus(event.target.value);
                setEmailQuery(initialQuery);
              }}
            >
              {EMAIL_STATUSES.map((item) => (
                <option key={item} value={item}>
                  {item === "attention" ? "Needs attention" : item.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
          ) : (
            <>
              <Select
                label="Provider"
                value={provider}
                onChange={(event) => {
                  setProvider(event.target.value);
                  setRequestQuery(initialQuery);
                }}
              >
                {PROVIDERS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
              <Select
                label="Environment"
                value={environment}
                onChange={(event) => {
                  setEnvironment(event.target.value);
                  setRequestQuery(initialQuery);
                }}
              >
                {ENVIRONMENTS.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            </>
          )}
          <Select label="Workspace" value={workspaceId ?? ""} disabled>
            {!workspaceId && <option value="">Select a workspace in the header</option>}
            {workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name}
              </option>
            ))}
          </Select>
        </div>
      </Panel>
      {view === "email" && !workspaceId && (
        <Status>Select a workspace to view email processing.</Status>
      )}
      {view === "email" && emailIngestions.length > 0 && emailStatus === "attention" && (
        <Status tone="warning">
          {emailIngestions.length} email{emailIngestions.length === 1 ? "" : "s"} need attention.
          Select an email to inspect the recorded failure.
          {latestRetryableEmail && (
            <Button
              onPress={() => handleEmailRetry(latestRetryableEmail)}
              busy={retryingEmailIds.has(latestRetryableEmail.id)}
            >
              Retry latest failed email: {latestRetryableEmail.subject || "No subject"}
            </Button>
          )}
        </Status>
      )}
      {toast && (
        <Status
          tone={
            toast.type === "error" ? "danger" : toast.type === "success" ? "success" : "neutral"
          }
        >
          {toast.message}
        </Status>
      )}
      <div className={stylex(styles.layout)}>
        {view === "email" ? (
          <Panel title="Email processing">
            <DataTable
              label="email processing records"
              columns={emailColumns}
              query={emailQuery}
              onQueryChange={setEmailQuery}
              page={{
                query: emailQuery,
                items: filteredEmails.slice(
                  (emailQuery.page - 1) * emailQuery.pageSize,
                  emailQuery.page * emailQuery.pageSize
                ),
                total: filteredEmails.length,
              }}
              loading={loading}
              error={error ?? undefined}
              onRetry={refresh}
              getRowId={(item) => item.id}
              getRowLabel={(item) => item.subject ?? item.id}
              onOpenRow={setSelectedEmail}
              rowActions={(item) =>
                item.status === "failed" && item.customer_id
                  ? [
                      {
                        id: "retry",
                        label: "Retry processing",
                        icon: "history",
                        disabled: retryingEmailIds.has(item.id),
                        onAction: () => {
                          void handleEmailRetry(item);
                        },
                      },
                    ]
                  : []
              }
            />
          </Panel>
        ) : (
          <Panel title="Webhook requests">
            <DataTable
              label="webhook requests"
              columns={requestColumns}
              query={requestQuery}
              onQueryChange={setRequestQuery}
              page={{
                query: requestQuery,
                items: filteredRequests.slice(
                  (requestQuery.page - 1) * requestQuery.pageSize,
                  requestQuery.page * requestQuery.pageSize
                ),
                total: filteredRequests.length,
              }}
              loading={loading}
              error={error ?? undefined}
              onRetry={refresh}
              getRowId={(item) => item.id}
              getRowLabel={(item) => item.webhook_id ?? item.id}
              onOpenRow={(item) => {
                void loadDetail(item.id);
              }}
              rowActions={(item) => [
                {
                  id: "replay",
                  label: item.signature_verified
                    ? "Replay request"
                    : "Replay unavailable: signature not verified",
                  icon: "history",
                  disabled: !item.signature_verified || replayingIds.has(item.id),
                  onAction: () => setReplayTarget(item.id),
                },
              ]}
            />
          </Panel>
        )}
        <Panel title={view === "email" ? "Email processing detail" : "Request detail"}>
          {view === "email" ? (
            selectedEmail ? (
              <>
                {selectedEmail.status === "failed" && selectedEmail.customer_id && (
                  <Button
                    onPress={() => handleEmailRetry(selectedEmail)}
                    busy={retryingEmailIds.has(selectedEmail.id)}
                  >
                    Retry processing
                  </Button>
                )}
                <pre className={stylex(styles.json)}>{JSON.stringify(selectedEmail, null, 2)}</pre>
              </>
            ) : (
              <Status>Select an email to inspect its processing details.</Status>
            )
          ) : detailLoading ? (
            <Status>Loading request details…</Status>
          ) : selected ? (
            <pre className={stylex(styles.json)}>{JSON.stringify(selected, null, 2)}</pre>
          ) : (
            <Status>Select a request to inspect.</Status>
          )}
        </Panel>
      </div>
      <Dialog
        title="Replay ingest request"
        description="This will re-enqueue the same event."
        open={replayTarget !== null}
        onOpenChange={(open) => {
          if (!open) setReplayTarget(null);
        }}
        dismissible={!replayTarget || !replayingIds.has(replayTarget)}
        footer={
          <>
            <Button
              onPress={() => setReplayTarget(null)}
              isDisabled={Boolean(replayTarget && replayingIds.has(replayTarget))}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              busy={Boolean(replayTarget && replayingIds.has(replayTarget))}
              onPress={() => {
                if (replayTarget) void handleReplay(replayTarget);
              }}
            >
              Replay
            </Button>
          </>
        }
      >
        {replayTarget && <p>Request: {replayTarget}</p>}
        {toast?.type === "error" && <Status tone="danger">{toast.message}</Status>}
      </Dialog>
    </WorkspacePage>
  );
}
