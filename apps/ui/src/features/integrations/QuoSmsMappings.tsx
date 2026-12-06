import { useEffect, useState } from "react";
import { buildUrl, fetchJson } from "../../lib/api";
type Mapping = {
  user_id: string;
  name: string;
  email: string;
  integration_id: string | null;
  quo_user_id: string | null;
  phone_number_id: string | null;
};
export function QuoSmsMappings({
  workspaceId,
  integrationId,
}: {
  workspaceId: string;
  integrationId: string;
}) {
  const [rows, setRows] = useState<Mapping[]>([]);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const endpoint = buildUrl("/integrations/quo-sms-mappings", { workspaceId });
  useEffect(() => {
    let active = true;
    fetchJson<Mapping[]>(endpoint)
      .then((r) => {
        if (active) {
          if (r.ok) setRows(r.data || []);
          else setNotice(r.text);
        }
      })
      .catch(() => {
        if (active) setNotice("Unable to load SMS mappings.");
      });
    return () => {
      active = false;
    };
  }, [endpoint]);
  async function save(row: Mapping, remove = false) {
    setBusy(true);
    setNotice("");
    try {
      const result = await fetchJson(endpoint, {
        method: remove ? "DELETE" : "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: row.user_id,
          integrationId,
          quoUserId: row.quo_user_id,
          phoneNumberId: row.phone_number_id,
        }),
      });
      setNotice(result.ok ? "Mapping saved." : result.text);
      if (result.ok && remove)
        setRows(
          rows.map((r) =>
            r.user_id === row.user_id
              ? { ...r, integration_id: null, quo_user_id: null, phone_number_id: null }
              : r
          )
        );
    } catch {
      setNotice("Unable to save mapping.");
    } finally {
      setBusy(false);
    }
  }
  function edit(id: string, key: "quo_user_id" | "phone_number_id", value: string) {
    setRows(rows.map((r) => (r.user_id === id ? { ...r, [key]: value } : r)));
  }
  return (
    <details>
      <summary>SMS user mappings</summary>
      <p>
        Assign each FTOPS user one Quo identity and one sending number. Membership is validated when
        saving and sending. Saving replaces the mapping for that user in this workspace.
      </p>
      {rows.map((row) => (
        <fieldset key={row.user_id} disabled={busy}>
          <legend>
            {row.name} ({row.email})
          </legend>
          {row.integration_id && row.integration_id !== integrationId && (
            <p>Currently mapped to another integration.</p>
          )}
          <label>
            Quo user ID{" "}
            <input
              value={row.quo_user_id || ""}
              onChange={(e) => edit(row.user_id, "quo_user_id", e.target.value)}
              placeholder="US…"
            />
          </label>
          <label>
            Authorized phone number ID{" "}
            <input
              value={row.phone_number_id || ""}
              onChange={(e) => edit(row.user_id, "phone_number_id", e.target.value)}
              placeholder="PN…"
            />
          </label>
          <button type="button" onClick={() => void save(row)}>
            Validate and save
          </button>
          <button type="button" onClick={() => void save(row, true)}>
            Remove mapping
          </button>
        </fieldset>
      ))}
      {notice && <p role="status">{notice}</p>}
    </details>
  );
}
