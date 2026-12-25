"use client";

import { Applications } from "./Applications";
import { ProvisioningIntegrations } from "./ProvisioningIntegrations";
import { WorkspacePage } from "~/components/WorkspacePage";
import { QuoSmsMappings } from "./QuoSmsMappings";
import { color, metrics } from "@from-trees/ui/tokens.stylex";
import { Button, Panel, Section, Select, Status, TextInput } from "@from-trees/ui";
import { useNavigate } from "react-router";
import { websiteAnalyticsPath } from "../analytics/model";
import { useCallback, useEffect, useState } from "react";
import stylex from "~/lib/stylex";
import {
  createIntegration,
  deleteIntegration,
  listIntegrations,
  updateIntegration,
  type IntegrationRow,
  qboBootstrap,
  qboConnectUrl,
  qboDisconnect,
  qboStatus,
  syncQuoConversations,
  type QboConnectionStatus,
} from "./api";
import type { WorkspaceRow } from "../workspaces/api";

type IntegrationsPanelProps = {
  canManageApplications: boolean;
  workspaceId: string | null;
  workspaces: WorkspaceRow[];
  websiteIntegrationId: string | null;
};

const PROVIDERS = [
  { value: "shopify", label: "Shopify" },
  { value: "qbo", label: "QuickBooks" },
  { value: "quo", label: "Quo" },
  { value: "website", label: "Website intake" },
];
const ENVIRONMENTS = ["sandbox", "production"];

const styles = stylex.create({
  muted: {
    color: color.muted,
  },
  panelSub: {
    marginTop: "16px",
  },
  formGrid: {
    display: "grid",
    gap: "12px",
  },
  formRow: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  credentialInput: {
    width: "100%",
    boxSizing: "border-box",
    fontFamily: "monospace",
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    marginTop: "10px",
  },
  error: {
    color: color.danger,
  },
  tableWrap: {
    border: `1px solid ${color.border}`,
    borderRadius: metrics.radius,
    overflowX: "auto",
  },
  secondaryButton: {
    border: `1px solid ${color.border}`,
    backgroundColor: color.surface,
    color: color.ink,
    padding: "6px 10px",
    borderRadius: metrics.radius,
    cursor: "pointer",
    marginLeft: "6px",
  },
  dangerButton: {
    border: `1px solid ${color.danger}`,
    backgroundColor: color.dangerSurface,
    color: color.danger,
    padding: "6px 10px",
    borderRadius: metrics.radius,
    cursor: "pointer",
    marginLeft: "6px",
  },
});

export function IntegrationsPanel({
  canManageApplications,
  workspaceId,
  workspaces,
  websiteIntegrationId,
}: IntegrationsPanelProps) {
  const navigate = useNavigate();
  const [integrations, setIntegrations] = useState<IntegrationRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [issuedCredential, setIssuedCredential] = useState<{
    id: string;
    domain: string;
    value: string;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const [rotatingId, setRotatingId] = useState<string | null>(null);
  const [domainUpdate, setDomainUpdate] = useState<Record<string, string>>({});
  useEffect(() => {
    setIssuedCredential(null);
    setCopied(false);
  }, [workspaceId]);

  const [error, setError] = useState<string | null>(null);

  const [provider, setProvider] = useState<"shopify" | "qbo" | "quo" | "website">("shopify");
  const [environment, setEnvironment] = useState<"sandbox" | "production">("production");
  const [externalAccountId, setExternalAccountId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [quoWebhookSecret, setQuoWebhookSecret] = useState("");
  const [secretUpdate, setSecretUpdate] = useState<Record<string, string>>({});
  const [quoWebhookSecretUpdate, setQuoWebhookSecretUpdate] = useState<Record<string, string>>({});
  const [qboConnections, setQboConnections] = useState<QboConnectionStatus[]>([]);
  const [syncingQuoId, setSyncingQuoId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await listIntegrations(workspaceId);
    if (result.ok) {
      setIntegrations(result.data ?? []);
    } else {
      setError(result.text || "Failed to load integrations.");
    }
    if (workspaceId) {
      const status = await qboStatus(workspaceId);
      if (status.ok) setQboConnections(status.data ?? []);
    }
    setLoading(false);
  }, [workspaceId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function submitIntegration() {
    if (!workspaceId) {
      setError("Select a workspace first.");
      return;
    }
    const secrets =
      provider === "shopify"
        ? { webhookSecret: secretValue }
        : provider === "qbo"
          ? { webhookVerifierToken: secretValue }
          : provider === "website"
            ? undefined
            : { apiKey: secretValue, webhookSigningSecret: quoWebhookSecret };
    setSaving(true);
    setError(null);
    let result;
    try {
      result = await createIntegration({
        workspaceId,
        provider,
        environment: provider === "quo" ? "production" : environment,
        ...(provider === "website"
          ? { sourceDomain: externalAccountId }
          : { externalAccountId: provider === "quo" ? workspaceId : externalAccountId }),
        displayName,
        secrets,
      });
    } catch {
      setSaving(false);
      setError("Could not save the integration. Try again.");
      return;
    }
    setSaving(false);
    if (!result.ok) {
      setError(result.text || "Failed to create integration.");
      return;
    }
    if (result.data?.intakeCredential) {
      setIssuedCredential({
        id: result.data.id,
        domain: result.data.external_account_id,
        value: result.data.intakeCredential,
      });
      setCopied(false);
    }
    setExternalAccountId("");
    setDisplayName("");
    setSecretValue("");
    setQuoWebhookSecret("");
    await refresh();
  }

  async function regenerateCredential(integration: IntegrationRow) {
    setRotatingId(integration.id);
    setIssuedCredential(null);
    setError(null);
    try {
      const result = await updateIntegration(integration.id, { regenerateCredential: true });
      if (!result.ok || !result.data?.intakeCredential) {
        setError(result.text || "Could not generate a new credential.");
        return;
      }
      setIssuedCredential({
        id: integration.id,
        domain: result.data.external_account_id,
        value: result.data.intakeCredential,
      });
      setCopied(false);
    } catch {
      setError("Could not generate a new credential. Try again.");
    } finally {
      setRotatingId(null);
    }
  }
  async function saveDomain(integration: IntegrationRow) {
    const result = await updateIntegration(integration.id, {
      sourceDomain: domainUpdate[integration.id],
    });
    if (!result.ok) {
      setError(result.text || "Could not save the website domain.");
      return;
    }
    setDomainUpdate((prev) => {
      const next = { ...prev };
      delete next[integration.id];
      return next;
    });
    await refresh();
  }

  async function toggleActive(integration: IntegrationRow) {
    const result = await updateIntegration(integration.id, {
      is_active: integration.is_active ? 0 : 1,
    });
    if (!result.ok) setError(result.text || "Failed to update integration.");
    await refresh();
  }

  async function saveSecrets(integration: IntegrationRow) {
    if (integration.provider === "website") return;
    const next = secretUpdate[integration.id]?.trim();
    const nextQuoWebhookSecret = quoWebhookSecretUpdate[integration.id]?.trim();
    if (!next && !nextQuoWebhookSecret) return;
    const secrets =
      integration.provider === "shopify"
        ? { webhookSecret: next }
        : integration.provider === "qbo"
          ? { webhookVerifierToken: next }
          : {
              ...(next ? { apiKey: next } : {}),
              ...(nextQuoWebhookSecret ? { webhookSigningSecret: nextQuoWebhookSecret } : {}),
            };
    const result = await updateIntegration(integration.id, { secrets });
    if (!result.ok) {
      setError(result.text || "Failed to replace integration secret.");
      return;
    }
    setSecretUpdate((prev) => ({ ...prev, [integration.id]: "" }));
    setQuoWebhookSecretUpdate((prev) => ({ ...prev, [integration.id]: "" }));
    await refresh();
  }

  async function removeIntegration(id: string) {
    const result = await deleteIntegration(id);
    if (!result.ok) setError(result.text || "Failed to delete integration.");
    await refresh();
  }

  function connectQbo() {
    if (!workspaceId) return setError("Select a workspace first.");
    window.location.assign(qboConnectUrl(workspaceId, environment));
  }

  async function disconnectQbo(id: string) {
    if (!workspaceId) return;
    const result = await qboDisconnect(workspaceId, id);
    if (!result.ok) setError(result.text || "Failed to disconnect QuickBooks.");
    await refresh();
  }

  async function bootstrapQbo(id: string) {
    if (!workspaceId) return;
    const result = await qboBootstrap(workspaceId, id);
    if (!result.ok) setError(result.text || "Failed to start bootstrap import.");
    await refresh();
  }

  async function syncQuo(id: string) {
    setSyncingQuoId(id);
    setError(null);
    const result = await syncQuoConversations(id);
    if (!result.ok) setError(result.text || "Failed to sync Quo conversations.");
    setSyncingQuoId(null);
    await refresh();
  }

  return (
    <WorkspacePage label="Integrations" title="Integrations">
      {canManageApplications && workspaceId && (
        <Applications key={workspaceId} workspaceId={workspaceId} />
      )}
      {workspaceId && <ProvisioningIntegrations workspaceId={workspaceId} />}
      <p className={stylex(styles.muted)}>
        Webhook endpoints:
        <br />
        Shopify: <code>https://api.from-trees.com/ingest/shopify/webhook?env=production</code>
        <br />
        QBO: <code>https://api.from-trees.com/ingest/qbo/webhook?env=production</code>
        <br />
        Quo: shown per integration below (the URL includes its non-secret integration ID)
      </p>

      <Panel title="QuickBooks connection">
        <div className={stylex(styles.actions)}>
          <Select
            label="QuickBooks environment"
            value={environment}
            onChange={(event) => setEnvironment(event.target.value as "sandbox" | "production")}
          >
            {ENVIRONMENTS.map((item) => (
              <option key={item}>{item}</option>
            ))}
          </Select>
          <Button type="button" onPress={connectQbo}>
            Connect or reconnect QuickBooks
          </Button>
        </div>
        {qboConnections.length === 0 && (
          <p className={stylex(styles.muted)}>QuickBooks is disconnected.</p>
        )}
        {qboConnections.map((connection) => (
          <div key={connection.id} className={stylex(styles.panelSub)}>
            <strong>{connection.connection_status}</strong> · {connection.environment} · realm{" "}
            {connection.external_account_id}
            <p>
              Token health: {connection.token_health} · Last sync:{" "}
              {connection.last_successful_sync_at ?? "Never"}
            </p>
            {connection.connection_error && (
              <p className={stylex(styles.error)}>{connection.connection_error}</p>
            )}
            {connection.bootstrap_status && (
              <p>
                Bootstrap: {connection.bootstrap_status} · {connection.entity_type} at{" "}
                {connection.start_position} · {connection.imported_count} imported
                {connection.bootstrap_error ? ` · ${connection.bootstrap_error}` : ""}
              </p>
            )}
            <div className={stylex(styles.actions)}>
              <Button
                type="button"
                onPress={() => bootstrapQbo(connection.id)}
                isDisabled={!connection.is_active}
              >
                Start or resume bootstrap
              </Button>
              <Button type="button" variant="danger" onPress={() => disconnectQbo(connection.id)}>
                Disconnect
              </Button>
            </div>
          </div>
        ))}
      </Panel>

      <Panel title="Create integration">
        <div className={stylex(styles.formGrid)}>
          <div className={stylex(styles.formRow)}>
            <Select label="Workspace" value={workspaceId ?? ""} onChange={() => undefined} disabled>
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>
                  {workspace.name}
                </option>
              ))}
            </Select>
          </div>
          {provider === "quo" && (
            <div className={stylex(styles.formRow)}>
              <TextInput
                label="Quo webhook signing secret"
                type="password"
                value={quoWebhookSecret}
                onChange={(event) => setQuoWebhookSecret(event.target.value)}
                placeholder="Base64 signing secret from Quo"
              />
            </div>
          )}
          <div className={stylex(styles.formRow)}>
            <Select
              label="Provider"
              value={provider}
              onChange={(event) =>
                setProvider(event.target.value as "shopify" | "qbo" | "quo" | "website")
              }
            >
              {PROVIDERS.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </Select>
          </div>
          {provider !== "quo" && (
            <>
              <div className={stylex(styles.formRow)}>
                <Select
                  label="Environment"
                  value={environment}
                  onChange={(event) =>
                    setEnvironment(event.target.value as "sandbox" | "production")
                  }
                >
                  {ENVIRONMENTS.map((item) => (
                    <option key={item} value={item}>
                      {item}
                    </option>
                  ))}
                </Select>
              </div>
              <div className={stylex(styles.formRow)}>
                <TextInput
                  label={provider === "website" ? "Source website domain" : "External account ID"}
                  aria-label={
                    provider === "website" ? "Source website domain" : "External account ID"
                  }
                  value={externalAccountId}
                  onChange={(event) => setExternalAccountId(event.target.value)}
                  placeholder={
                    provider === "shopify"
                      ? "shop.myshopify.com"
                      : provider === "website"
                        ? "example.com"
                        : "realmId"
                  }
                />
              </div>
            </>
          )}
          <div className={stylex(styles.formRow)}>
            <TextInput
              label="Display name"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder="Optional label"
            />
          </div>
          {provider !== "website" && (
            <div className={stylex(styles.formRow)}>
              <TextInput
                label={
                  provider === "shopify"
                    ? "Webhook secret"
                    : provider === "qbo"
                      ? "Webhook verifier token"
                      : "Quo API key"
                }
                type="password"
                autoComplete="new-password"
                value={secretValue}
                onChange={(event) => setSecretValue(event.target.value)}
                placeholder={provider === "quo" ? "Quo API key" : "Secret"}
              />
            </div>
          )}
        </div>
        <div className={stylex(styles.actions)}>
          <Button
            type="button"
            onPress={submitIntegration}
            isDisabled={saving || rotatingId !== null}
          >
            {saving ? "Saving…" : "Save integration"}
          </Button>
        </div>
        {error && <Status tone="danger">{error}</Status>}
      </Panel>

      {issuedCredential && (
        <Panel title={`Credential for ${issuedCredential.domain}`}>
          <p>
            Copy this credential into your website’s server settings. It is shown only here; ftops
            does not display it again after you leave this page.
          </p>
          <TextInput
            label="Generated intake credential"
            aria-label="Generated intake credential"
            readOnly
            value={issuedCredential.value}
          />
          <div className={stylex(styles.actions)}>
            <Button
              type="button"
              onPress={async () => {
                try {
                  await navigator.clipboard.writeText(issuedCredential.value);
                  setCopied(true);
                } catch {
                  setError("Could not copy automatically. Select and copy the credential above.");
                }
              }}
            >
              {copied ? "Copied" : "Copy credential"}
            </Button>
            <Button type="button" onPress={() => setIssuedCredential(null)}>
              Dismiss
            </Button>
          </div>
          <p>
            Intake endpoint:{" "}
            <code>{`https://api.from-trees.com/website-intake/${issuedCredential.id}`}</code>
          </p>
        </Panel>
      )}
      <Panel title="Existing integrations">
        {loading && <Status>Loading integrations…</Status>}
        {integrations.length === 0 && !loading && <Status>No integrations yet.</Status>}
        {integrations.map((integration) => (
          <Section
            key={integration.id}
            title={`${integration.display_name ?? integration.external_account_id} · ${integration.provider} · ${integration.environment}`}
          >
            <div>
              {integration.provider === "website" ? (
                <>
                  <TextInput
                    aria-label={`Source website domain for ${integration.external_account_id}`}
                    value={domainUpdate[integration.id] ?? integration.external_account_id}
                    onChange={(event) =>
                      setDomainUpdate((prev) => ({
                        ...prev,
                        [integration.id]: event.target.value,
                      }))
                    }
                  />
                  <Button
                    type="button"
                    isDisabled={
                      domainUpdate[integration.id] === undefined ||
                      domainUpdate[integration.id] === integration.external_account_id
                    }
                    onPress={() => saveDomain(integration)}
                  >
                    Save domain
                  </Button>
                </>
              ) : (
                integration.external_account_id
              )}
            </div>
            <div>{integration.display_name ?? "-"}</div>
            <div>{integration.is_active ? "yes" : "no"}</div>
            <div>
              {integration.provider !== "website" && (
                <TextInput
                  label={`Replacement secret for ${integration.display_name ?? integration.external_account_id}`}
                  type="password"
                  autoComplete="new-password"
                  value={secretUpdate[integration.id] ?? ""}
                  onChange={(event) =>
                    setSecretUpdate((prev) => ({
                      ...prev,
                      [integration.id]: event.target.value,
                    }))
                  }
                  placeholder={
                    integration.provider === "quo" ? "Replace API key" : "Replace secret"
                  }
                />
              )}
              {integration.provider === "website" && (
                <div>
                  <code>{`https://api.from-trees.com/website-intake/${integration.id}`}</code>
                </div>
              )}
              {integration.provider === "quo" && (
                <>
                  <br />
                  <TextInput
                    label={`Replacement webhook signing secret for ${integration.display_name ?? integration.external_account_id}`}
                    type="password"
                    value={quoWebhookSecretUpdate[integration.id] ?? ""}
                    onChange={(event) =>
                      setQuoWebhookSecretUpdate((prev) => ({
                        ...prev,
                        [integration.id]: event.target.value,
                      }))
                    }
                    placeholder="Replace webhook signing secret"
                  />
                  <br />
                  <small>
                    <code>{`https://api.from-trees.com/ingest/quo/${integration.id}/webhook`}</code>
                  </small>
                  <br />
                  <small>
                    Conversation sync:{" "}
                    {integration.quo_conversations_sync_error
                      ? `Error: ${integration.quo_conversations_sync_error}`
                      : (integration.quo_conversations_last_synced_at ?? "Not run yet")}
                  </small>
                </>
              )}
            </div>
            <div>
              {integration.id === websiteIntegrationId && (
                <Button
                  variant="ghost"
                  icon="view"
                  onPress={() => navigate(websiteAnalyticsPath(integration.id))}
                >
                  Website analytics
                </Button>
              )}
              {integration.provider === "website" ? (
                <>
                  <Button
                    type="button"
                    isDisabled={saving || rotatingId !== null}
                    onPress={() => regenerateCredential(integration)}
                  >
                    {rotatingId === integration.id ? "Generating…" : "Generate new credential"}
                  </Button>
                  <small>
                    Replaces the current credential immediately. Update your website’s server
                    settings afterward.
                  </small>
                </>
              ) : (
                <Button type="button" onPress={() => saveSecrets(integration)}>
                  Save secret
                </Button>
              )}
              <Button type="button" variant="secondary" onPress={() => toggleActive(integration)}>
                {integration.is_active ? "Disable" : "Enable"}
              </Button>
              {integration.provider === "quo" && (
                <QuoSmsMappings
                  workspaceId={integration.workspace_id}
                  integrationId={integration.id}
                />
              )}
              {integration.provider === "quo" && (
                <Button
                  type="button"
                  variant="secondary"
                  isDisabled={!integration.is_active || syncingQuoId === integration.id}
                  onPress={() => syncQuo(integration.id)}
                >
                  {syncingQuoId === integration.id ? "Syncing…" : "Sync conversations"}
                </Button>
              )}
              <Button
                type="button"
                variant="danger"
                onPress={() => removeIntegration(integration.id)}
              >
                Delete
              </Button>
            </div>
          </Section>
        ))}
      </Panel>
    </WorkspacePage>
  );
}
