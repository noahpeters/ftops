import { Button, Panel, Select, Status, TextArea, TextInput, gap, layout } from "@from-trees/ui";
import { useEffect, useState } from "react";
import { buildUrl, fetchJson } from "@/lib/api";
import stylex from "~/lib/stylex";

type Mode = "custos" | "oidc" | "disabled";
type Oidc = {
  issuer: string;
  clientId: string;
  hasSecret: boolean;
  accounts: Record<string, string>;
};
type Settings = { mode: Mode; available: { oidc: boolean }; oidc: Oidc | null; callback: string };

export function StaffSignInSettings({ workspaceId }: { workspaceId: string }): JSX.Element {
  const endpoint = buildUrl(`/workspaces/${encodeURIComponent(workspaceId)}/staff-sign-in`);
  const [settings, setSettings] = useState<Settings>();
  const [mode, setMode] = useState<Mode>("disabled");
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [secret, setSecret] = useState("");
  const [mappings, setMappings] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { ok, data } = await fetchJson<Settings>(endpoint);
        if (!active) return;
        if (!ok || !data) throw new Error();
        setSettings(data);
        setMode(data.mode);
        setIssuer(data.oidc?.issuer ?? "");
        setClientId(data.oidc?.clientId ?? "");
        setMappings(
          Object.entries(data.oidc?.accounts ?? {})
            .map(([sub, email]) => sub + "\t" + email)
            .join("\n")
        );
      } catch {
        if (active) setError("Unable to load staff sign-in settings.");
      }
    })();
    return () => {
      active = false;
    };
  }, [endpoint]);

  async function save() {
    setError("");
    setNotice("");
    setSaving(true);
    try {
      const accounts = Object.fromEntries(
        mappings
          .split("\n")
          .filter((line) => line.trim())
          .map((line) => {
            const parts = line.trim().split(/\s+/);
            if (parts.length !== 2)
              throw new Error("Enter one provider subject and staff email per line.");
            return parts;
          })
      );
      const result = await fetchJson<Settings & { error?: string }>(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode,
          ...(mode === "oidc"
            ? { oidc: { issuer, clientId, clientSecret: secret, accounts } }
            : {}),
        }),
      });
      if (!result.ok || !result.data)
        throw new Error(result.data?.error || "Unable to save staff sign-in settings.");
      setSettings(result.data);
      setSecret("");
      setNotice("Staff sign-in settings saved. Staff may need to sign in again.");
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Unable to save staff sign-in settings."
      );
    } finally {
      setSaving(false);
    }
  }

  const next = "/tasks?" + new URLSearchParams({ workspace: workspaceId });
  return (
    <Panel title="Staff sign-in">
      <form
        {...stylex.props(layout.stack, gap.sm)}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        {settings ? (
          <>
            <Select
              label="Sign-in provider"
              value={mode}
              disabled={saving}
              onChange={(event) => setMode(event.target.value as Mode)}
            >
              <option value="disabled">Disabled</option>
              <option value="custos">Custos</option>
              <option value="oidc" disabled={!settings.available.oidc}>
                Custom OIDC provider
              </option>
            </Select>
            {mode === "oidc" && (
              <>
                <TextInput
                  label="Issuer URL"
                  type="url"
                  value={issuer}
                  required
                  onChange={(event) => setIssuer(event.target.value)}
                />
                <TextInput
                  label="Client ID"
                  value={clientId}
                  required
                  onChange={(event) => setClientId(event.target.value)}
                />
                <TextInput
                  label="Client secret"
                  type="password"
                  autoComplete="new-password"
                  value={secret}
                  required={
                    !settings.oidc?.hasSecret ||
                    settings.oidc.issuer !== issuer ||
                    settings.oidc.clientId !== clientId
                  }
                  onChange={(event) => setSecret(event.target.value)}
                />
                <TextInput label="Callback URL" value={settings.callback} readOnly />
                <TextArea
                  label="Subject mappings"
                  help="Optional. Enter one provider subject and staff email per line, separated by a space. Without a mapping, the provider must verify the staff email."
                  value={mappings}
                  onChange={(event) => setMappings(event.target.value)}
                />
              </>
            )}
            <div>
              <Button variant="primary" type="submit" isDisabled={saving}>
                Save sign-in settings
              </Button>
            </div>
          </>
        ) : (
          !error && <Status>Loading staff sign-in settings…</Status>
        )}
        {settings && settings.mode !== "disabled" && (
          <a href={"/auth/sign-in?" + new URLSearchParams({ next })}>Workspace sign-in link</a>
        )}
        {error && <Status tone="danger">{error}</Status>}
        {notice && <Status tone="success">{notice}</Status>}
      </form>
    </Panel>
  );
}
