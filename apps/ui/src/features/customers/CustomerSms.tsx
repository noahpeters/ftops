import { useEffect, useState } from "react";
import { buildUrl, fetchJson } from "../../lib/api";

type SmsState = {
  sender: string | null;
  error: string | null;
  contacts: Array<{ id: string; display_name: string; phone: string | null; consent: string }>;
};
export function CustomerSms({ customerId, onSent }: { customerId: string; onSent: () => void }) {
  const [state, setState] = useState<SmsState | null>(null);
  const [contactId, setContactId] = useState("");
  const [content, setContent] = useState("");
  const [evidence, setEvidence] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  // Retain the same request ID after a transport failure to prevent a duplicate send.
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const endpoint = buildUrl(`/customers/${encodeURIComponent(customerId)}/sms`);
  useEffect(() => {
    let active = true;
    fetchJson<SmsState>(endpoint)
      .then((result) => {
        if (!active) return;
        if (result.ok && result.data) {
          setState(result.data);
          setContactId(result.data.contacts[0]?.id || "");
        } else setNotice(result.text || "Unable to load SMS settings.");
      })
      .catch(() => {
        if (active) setNotice("Unable to load SMS settings.");
      });
    return () => {
      active = false;
    };
  }, [endpoint]);
  const contact = state?.contacts.find((c) => c.id === contactId);
  async function submit(method: "POST" | "PUT", status?: string) {
    setBusy(true);
    setNotice("");
    try {
      const result = await fetchJson<{ error?: string; warning?: string; status?: string }>(
        endpoint,
        {
          method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            method === "PUT" ? { contactId, status, evidence } : { contactId, content, requestId }
          ),
        }
      );
      if (!result.ok) {
        setNotice(
          `${result.data?.error || result.text || "SMS request failed"}. Check Quo before retrying a send.`
        );
        return;
      }
      if (method === "POST") {
        setNotice(
          result.data?.warning ||
            `Accepted by Quo (${result.data?.status || "queued"}). Delivery updates appear in notes.`
        );
        setContent("");
        setRequestId(crypto.randomUUID());
        onSent();
      }
      const refreshed = await fetchJson<SmsState>(endpoint);
      if (refreshed.ok) setState(refreshed.data);
    } catch {
      setNotice(
        "Request outcome unknown. Check Quo before retrying; retrying this unchanged message will use the same request ID."
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Customer SMS">
      <h3>Send SMS</h3>
      {state?.sender && <p>From {state.sender}</p>}
      {state?.error && (
        <p role="alert">
          Sending unavailable: {state.error}. Ask a workspace administrator to configure your Quo
          mapping.
        </p>
      )}
      <label>
        Recipient{" "}
        <select
          value={contactId}
          disabled={busy}
          onChange={(e) => {
            setContactId(e.target.value);
            setRequestId(crypto.randomUUID());
          }}
        >
          <option value="">Choose contact</option>
          {state?.contacts
            .filter((c) => c.phone)
            .map((c) => (
              <option key={c.id} value={c.id}>
                {c.display_name} · {c.phone}
              </option>
            ))}
        </select>
      </label>
      {contact && <p>SMS consent: {contact.consent}</p>}
      {contact && contact.consent !== "opted_out" && (
        <div>
          <label>
            Consent evidence{" "}
            <input
              value={evidence}
              maxLength={1000}
              disabled={busy}
              onChange={(e) => setEvidence(e.target.value)}
              placeholder="When and how this recipient agreed to SMS"
            />
          </label>
          <button
            type="button"
            disabled={busy || !evidence.trim()}
            onClick={() => void submit("PUT", "consented")}
          >
            Record consent
          </button>
          <button
            type="button"
            disabled={busy || !evidence.trim()}
            onClick={() => void submit("PUT", "opted_out")}
          >
            Record opt-out
          </button>
        </div>
      )}
      {contact?.consent === "opted_out" && (
        <p>SMS blocked for this phone number. Opt-out requires review before re-enabling.</p>
      )}
      <label>
        Message{" "}
        <textarea
          value={content}
          maxLength={1600}
          disabled={busy}
          onChange={(e) => {
            setContent(e.target.value);
            setRequestId(crypto.randomUUID());
          }}
        />
      </label>
      <button
        type="button"
        disabled={
          busy ||
          !state?.sender ||
          !!state.error ||
          contact?.consent !== "consented" ||
          !content.trim()
        }
        onClick={() => void submit("POST")}
      >
        {busy ? "Working…" : "Send SMS"}
      </button>
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
