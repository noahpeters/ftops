import { Button, Panel, Status, gap, layout } from "@from-trees/ui";
import { useEffect, useState } from "react";
import stylex from "~/lib/stylex";
import { workspaceConnection, type ManagedService, type ServiceConnection } from "../users/api";

const names = { cabinitron: "Cabinitron", mail: "Mail" } satisfies Record<ManagedService, string>;

function Connection({ workspaceId, service }: { workspaceId: string; service: ManagedService }) {
  const [data, setData] = useState<ServiceConnection>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    workspaceConnection(workspaceId, service)
      .then((result) => {
        if (current && result.ok && result.data) setData(result.data);
        else if (current) setError("Could not load the approval from the service.");
      })
      .catch(() => {
        if (current) setError("Could not load the approval from the service.");
      })
      .finally(() => {
        if (current) setBusy(false);
      });
    return () => {
      current = false;
    };
  }, [workspaceId, service]);

  async function change(method: "PUT" | "DELETE") {
    setBusy(true);
    setError("");
    try {
      const result = await workspaceConnection(workspaceId, service, method);
      if (!result.ok || !result.data) {
        setError(result.text || "Could not update the integration.");
        return;
      }
      setData((previous) => ({
        approved: previous?.approved ?? null,
        connection: result.data!.connection,
      }));
    } catch {
      setError("Could not update the integration.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={stylex(layout.stack, gap.xs)}>
      <strong>{names[service]}</strong>
      <span>
        {data?.connection?.label ?? data?.approved?.label ?? "Awaiting approval in the service"}
      </span>
      {data?.connection && data.approved?.scope_id !== data.connection.scope_id && (
        <Status tone="danger">The service no longer approves this connection.</Status>
      )}
      {error && <Status tone="danger">{error}</Status>}
      <div>
        {data?.connection ? (
          <Button onPress={() => void change("DELETE")} isDisabled={busy}>
            Disconnect {names[service]}
          </Button>
        ) : (
          <Button onPress={() => void change("PUT")} isDisabled={busy || !data?.approved}>
            Connect {names[service]}
          </Button>
        )}
      </div>
    </div>
  );
}

export function ProvisioningIntegrations({ workspaceId }: { workspaceId: string }) {
  return (
    <Panel title="User provisioning">
      <p>
        Ops workspace ID <code>{workspaceId}</code>
      </p>
      <div className={stylex(layout.stack, gap.md)}>
        <Connection
          key={workspaceId + "/cabinitron"}
          workspaceId={workspaceId}
          service="cabinitron"
        />
        <Connection key={workspaceId + "/mail"} workspaceId={workspaceId} service="mail" />
      </div>
    </Panel>
  );
}
