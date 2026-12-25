import {
  Badge,
  Button,
  Dialog,
  InfoTooltip,
  Panel,
  Section,
  Select,
  Status,
  gap,
  layout,
} from "@from-trees/ui";
import { useEffect, useState } from "react";
import { WorkspacePage } from "~/components/WorkspacePage";
import { buildUrl, fetchJson } from "~/lib/api";
import stylex from "~/lib/stylex";
import { callbackUrl, permissions, supported } from "./applicationProtocol";

type Application = {
  applicationName: string;
  externalWorkspaceId: string;
  externalWorkspaceName: string;
  scopes: string[];
};

type Consent = Application & {
  workspaces: { id: string; name: string }[];
  expiresAt: string;
};

type Grant = Application & {
  authorizationId: string;
  installationId: string;
  status: "connected" | "revoked" | "superseded";
  authorizedAt: string;
  authorizedBy: string;
  lastVerifiedAt: string | null;
  lastError: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
};

const base = "/integrations/applications";
const date = (value: string) =>
  new Date(value).toLocaleString("en-US", {
    timeZone: "America/Los_Angeles",
    dateStyle: "medium",
    timeStyle: "long",
  });
const submit = <T,>(path: string, body: object) =>
  fetchJson<T>(buildUrl(base + path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function useResource<T>(url: string) {
  const [data, setData] = useState<T | null>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    fetchJson<T>(url, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setData(result.ok ? result.data : null);
      })
      .catch(() => {
        if (!controller.signal.aborted) setData(null);
      });
    return () => controller.abort();
  }, [url, revision]);
  return { data, reload: () => setRevision((r) => r + 1) };
}

export function ApplicationConsent({ requestId }: { requestId: string }) {
  const { data, reload } = useResource<Consent>(buildUrl(base + "/consent", { requestId }));
  const [workspaceId, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const selected = data?.workspaces.find((w) => w.id === workspaceId);

  async function decide(decision: "approve" | "cancel") {
    if (busy || !data || (decision === "approve" && (!selected || !supported(data.scopes)))) return;
    setBusy(true);
    setFailed(false);
    try {
      const response = await submit<{ redirectUrl: string }>("/consent", {
        requestId,
        decision,
        ...(decision === "approve" ? { workspaceId } : {}),
      });
      if (!response.ok || !response.data) throw Error();
      window.location.replace(callbackUrl(response.data.redirectUrl, decision === "approve"));
    } catch {
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <WorkspacePage label="Integrations" title="Authorize application">
      {data === undefined ? (
        <Status>Loading request…</Status>
      ) : !data ? (
        <Panel title="Request unavailable" actions={<Button onPress={reload}>Retry</Button>}>
          This request may have expired or already been used. Start a new connection from the
          application.
        </Panel>
      ) : (
        <Panel title={data.applicationName}>
          <div>
            Connect <strong>{data.externalWorkspaceName}</strong> ({data.externalWorkspaceId}) to an
            FTOPS workspace you administer.
          </div>
          <Section title="Requested permissions">
            {permissions(data.scopes)}
            {supported(data.scopes) && (
              <div>
                This authorization stays active until revoked or disconnected. Granting access does
                not publish events or upload files.
              </div>
            )}
          </Section>
          <Select
            label="FTOPS workspace"
            value={workspaceId}
            disabled={busy}
            onChange={(event) => select(event.target.value)}
          >
            <option value="">Select a workspace</option>
            {data.workspaces.map((workspace) => (
              <option key={workspace.id} value={workspace.id}>
                {workspace.name} ({workspace.id})
              </option>
            ))}
          </Select>
          {!data.workspaces.length && <div>No workspace is available for this request.</div>}
          <div>Access continues after sign-out. You can revoke access in Integrations.</div>
          <div>Request expires {date(data.expiresAt)}</div>
          {failed && (
            <Status tone="danger">
              Could not complete the request. Start a new connection if it expired.
            </Status>
          )}
          <div className={stylex(layout.row, layout.wrap, gap.sm)}>
            <Button isDisabled={busy} onPress={() => void decide("cancel")}>
              Cancel
            </Button>
            <Button
              variant="primary"
              isDisabled={busy || !selected || !supported(data.scopes)}
              onPress={() => void decide("approve")}
            >
              Authorize connection
            </Button>
          </div>
        </Panel>
      )}
    </WorkspacePage>
  );
}

export function Applications({ workspaceId }: { workspaceId: string }) {
  const { data, reload } = useResource<{ applications: Grant[] }>(buildUrl(base, { workspaceId }));
  const [target, setTarget] = useState<Grant | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function revoke() {
    if (!target || busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const result = await submit<{ ok: boolean }>("/revoke", {
        workspaceId,
        authorizationId: target.authorizationId,
      });
      if (!result.ok || !result.data?.ok) throw Error();
      setTarget(null);
      reload();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const errors = data?.applications.filter((grant) => grant.lastError);
  return (
    <Panel
      title="Authorized applications"
      actions={
        <div className={stylex(layout.row, layout.alignCenter, gap.sm)}>
          {!!errors?.length && (
            <InfoTooltip label="connection errors">
              {errors
                .map(
                  (grant) =>
                    grant.applicationName +
                    " · " +
                    grant.externalWorkspaceName +
                    " — " +
                    grant.lastError
                )
                .join("\n")}
            </InfoTooltip>
          )}
          <Button onPress={reload} isDisabled={busy || data === undefined}>
            Refresh
          </Button>
        </div>
      }
    >
      {data === undefined ? (
        <Status>Loading authorizations…</Status>
      ) : !data ? (
        "Authorization history unavailable."
      ) : !data.applications.length ? (
        "No applications have been authorized in this workspace."
      ) : (
        data.applications.map((grant) => (
          <Section
            key={grant.authorizationId}
            title={grant.applicationName + " · " + grant.externalWorkspaceName}
            collapsible
            defaultOpen={grant.status === "connected"}
          >
            <div>
              <Badge tone={grant.status === "connected" ? "success" : "neutral"}>
                {grant.status}
              </Badge>
            </div>
            <div>
              External workspace {grant.externalWorkspaceId} · Installation {grant.installationId}
            </div>
            <div>Permissions · {permissions(grant.scopes)}</div>
            <div>
              Authorized {date(grant.authorizedAt)} by {grant.authorizedBy}
            </div>
            <div>
              Last verification · {grant.lastVerifiedAt ? date(grant.lastVerifiedAt) : "Never"}
            </div>
            {grant.revokedAt && (
              <div>
                Revoked {date(grant.revokedAt)}
                {grant.revokedBy && " by " + grant.revokedBy}
              </div>
            )}
            {grant.status === "connected" && (
              <div>
                <Button
                  variant="danger"
                  onPress={() => {
                    setFailed(false);
                    setTarget(grant);
                  }}
                >
                  Revoke access
                </Button>
              </div>
            )}
          </Section>
        ))
      )}
      <Dialog
        open={!!target}
        dismissible={!busy}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title="Revoke access?"
        footer={
          <>
            <Button isDisabled={busy} onPress={() => setTarget(null)}>
              Cancel
            </Button>
            <Button variant="danger" busy={busy} onPress={() => void revoke()}>
              Revoke access
            </Button>
          </>
        }
      >
        {target && (
          <div>
            {target.applicationName} will lose access for {target.externalWorkspaceName} (
            {target.externalWorkspaceId}). Connecting again will require authorization.
          </div>
        )}
        {failed && (
          <Status tone="danger">Could not revoke access. Retry or refresh the list.</Status>
        )}
      </Dialog>
    </Panel>
  );
}
