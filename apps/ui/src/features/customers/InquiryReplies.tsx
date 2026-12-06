import {
  Button,
  Panel,
  Section,
  Select,
  Status,
  Switch,
  TextArea,
  TextInput,
} from "@from-trees/ui";
import { useEffect, useState } from "react";
import { buildUrl, fetchJson } from "../../lib/api";

type FileRef = { id: string; filename: string; bytes: number };
type Template = { source: string; subject: string; body: string; files: string };
type Settings = {
  mailbox: string;
  templates: Template[];
  files: FileRef[];
  defaultTemplate: Template;
};
type Reply = {
  state: string | null;
  from: string;
  replyTo?: string;
  cc: string[];
  subject: string;
  text: string;
  files: FileRef[];
};
type Inquiry = Reply & {
  id: string;
  email: string;
  source: string;
  project: string;
  details?: { label: string; text: string }[];
  received: string;
};
const attachmentSizeLimitMB = 15;
const attachmentLimit = attachmentSizeLimitMB * 1024 * 1024;
const attachmentCountLimit = 12;
const sources = [
  "default",
  "contact",
  "furniture",
  "cabinetry",
  "designers",
  "table_study",
  "cabinet_study",
  "cabinet_price",
  "cabinet_share",
];
const labels: Record<string, string> = {
  default: "Default for other inquiries",
  contact: "General contact",
  furniture: "Furniture",
  cabinetry: "Cabinetry",
  designers: "Designers",
  table_study: "Table configurator",
  cabinet_study: "Cabinet configurator",
  cabinet_price: "Cabinet pricing",
  cabinet_share: "Cabinet sharing",
};
function endpoint(workspace: string, action: string) {
  return buildUrl("/inquiry-replies/" + encodeURIComponent(workspace) + "/" + action);
}
async function call<T>(url: string, init?: RequestInit) {
  const result = await fetchJson<T>(url, init);
  if (!result.ok || !result.data)
    throw new Error(
      (result.data as { error?: string } | null)?.error || "Unable to complete the request"
    );
  return result.data;
}
function post(body: unknown) {
  return {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}
function errorText(e: unknown) {
  return e instanceof Error ? e.message : "Request failed";
}
export function InquirySettings({ workspace }: { workspace: string }) {
  const [settings, setSettings] = useState<Settings | null>(null),
    [source, setSource] = useState("default"),
    [mailbox, setMailbox] = useState(""),
    [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const [subject, setSubject] = useState(""),
    [body, setBody] = useState(""),
    [files, setFiles] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    call<Settings>(endpoint(workspace, "settings"))
      .then((s) => {
        if (live) {
          setSettings(s);
          setMailbox(s.mailbox);
        }
      })
      .catch((e) => live && setMessage(errorText(e)));
    return () => {
      live = false;
    };
  }, [workspace]);
  const selectedTemplate =
    settings?.templates.find((t) => t.source === source) ??
    settings?.templates.find((t) => t.source === "default") ??
    settings?.defaultTemplate;
  useEffect(() => {
    const t = selectedTemplate;
    if (!t) return;
    setSubject(t.subject);
    setBody(t.body);
    setFiles(JSON.parse(t.files).map((f: FileRef) => f.id));
  }, [source, selectedTemplate]);
  async function save(action: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (e) {
      setMessage(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Panel title="Inquiry email settings">
      <Section title="Settings" collapsible>
        <div data-inquiry-form>
          <p>Choose the team inbox for new inquiry alerts.</p>
          <fieldset disabled={busy || !settings}>
            <TextInput
              label="Team email"
              type="email"
              value={mailbox}
              onChange={(e) => setMailbox(e.target.value)}
            />

            <Button
              onPress={() =>
                save(async () => {
                  await call(endpoint(workspace, "settings"), post({ mailbox }));
                  setMessage("Team inbox saved.");
                })
              }
            >
              Save team inbox
            </Button>
          </fieldset>
          <fieldset disabled={busy || !settings}>
            <legend>Response template</legend>
            <Select
              label="Inquiry entry point"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              {sources.map((s) => (
                <option key={s} value={s}>
                  {labels[s]}
                </option>
              ))}
            </Select>

            <TextInput
              label="Subject"
              value={subject}
              maxLength={240}
              onChange={(e) => setSubject(e.target.value)}
            />

            <TextArea
              label="Email text"
              rows={8}
              value={body}
              onChange={(e) => setBody(e.target.value)}
            />

            <p>Insert a field in the email text</p>
            {["first_name", "last_name", "name", "project_type", "project_description"].map(
              (key) => (
                <Button key={key} onPress={() => setBody(body + "{{" + key + "}}")}>
                  {key.replace(/_/g, " ")}
                </Button>
              )
            )}
            <p>Standard attachments ({attachmentSizeLimitMB} MB combined)</p>
            {settings?.files.map((f) => (
              <Switch
                key={f.id}
                label={f.filename}
                selected={files.includes(f.id)}
                onChange={(selected) =>
                  setFiles(selected ? [...files, f.id] : files.filter((k) => k !== f.id))
                }
                disabled={busy}
              />
            ))}
            <label>
              Add attachment to library
              <input
                type="file"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f)
                    void save(async () => {
                      if (f.size > attachmentLimit)
                        throw new Error(`Attachment exceeds ${attachmentSizeLimitMB} MB`);
                      const ref = await call<FileRef>(
                        endpoint(workspace, "files") + "?filename=" + encodeURIComponent(f.name),
                        { method: "POST", body: f }
                      );
                      setSettings((s) => s && { ...s, files: [...s.files, ref] });
                      setFiles((prev) => [...prev, ref.id]);
                    });
                }}
              />
            </label>
            <Button
              onPress={() =>
                save(async () => {
                  await call(
                    endpoint(workspace, "templates"),
                    post({ source, subject, text: body, files })
                  );
                  setSettings(await call<Settings>(endpoint(workspace, "settings")));
                  setMessage("Template saved.");
                })
              }
            >
              Save response template
            </Button>
          </fieldset>
          {message && <Status>{message}</Status>}
        </div>
      </Section>
    </Panel>
  );
}

export function InquiryReplies({ workspace, customer }: { workspace: string; customer: string }) {
  const [rows, setRows] = useState<Inquiry[]>([]),
    [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const data = await call<Inquiry[]>(
          endpoint(workspace, "customer/" + encodeURIComponent(customer))
        );
        if (live) {
          setRows(data);
          if (data.some((x) => x.state === "pending")) timer = setTimeout(load, 10000);
        }
      } catch (e) {
        if (live) setError(errorText(e));
      }
    }
    void load();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [workspace, customer, revision]);
  const target = new URLSearchParams(
    typeof window !== "undefined" ? window.location.search : ""
  ).get("inquiry");
  return (
    <>
      {error && <Status tone="danger">{error}</Status>}
      {!!rows.length && (
        <section data-inquiry-form>
          <h3>Website inquiries</h3>
          {rows.map((row, index) => (
            <InquiryDraft
              key={row.id}
              row={row}
              focus={row.id === target}
              showDetails={target ? row.id === target : index === 0}
              send={async (subject, text, files, cc, attachments) => {
                const body = new FormData();
                body.set("reply", JSON.stringify({ subject, text, files, cc }));
                for (const file of attachments) body.append("attachment", file);
                const result = await call<Reply>(endpoint(workspace, "send/" + row.id), {
                  method: "POST",
                  body,
                });
                setRevision((v) => v + 1);
                setRows((prev) => prev.map((x) => (x.id === row.id ? { ...x, ...result } : x)));
              }}
            />
          ))}
        </section>
      )}
    </>
  );
}
function InquiryDraft({
  row,
  focus,
  showDetails,
  send,
}: {
  row: Inquiry;
  focus: boolean;
  showDetails: boolean;
  send: (
    subject: string,
    text: string,
    files: string[],
    cc: string[],
    attachments: File[]
  ) => Promise<void>;
}) {
  const [open, setOpen] = useState(focus),
    [subject, setSubject] = useState(row.subject),
    [text, setText] = useState(row.text),
    [files, setFiles] = useState(row.files.map((f) => f.id)),
    [additionalCc, setAdditionalCc] = useState(""),
    [attachments, setAttachments] = useState<File[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const selectedTemplates = row.files.filter((f) => files.includes(f.id));
  const totalBytes =
    selectedTemplates.reduce((total, file) => total + file.bytes, 0) +
    attachments.reduce((total, file) => total + file.size, 0);
  const attachmentError =
    totalBytes > attachmentLimit
      ? `Attachments together must fit within ${attachmentSizeLimitMB} MB.`
      : selectedTemplates.length + attachments.length > attachmentCountLimit
        ? "A response can have up to 12 attachments."
        : "";
  return (
    <Panel
      title={`${labels[row.source] || row.source} · ${new Date(row.received).toLocaleDateString("en-US", { timeZone: "America/Los_Angeles" })}`}
    >
      {row.details?.length ? (
        <Section title="Submitted inquiry details" collapsible defaultOpen={showDetails}>
          <dl>
            {row.details.map(({ label, text }, index) => (
              <div key={index}>
                <dt>
                  <strong>{label}</strong>
                </dt>
                <dd
                  style={{ marginInlineStart: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                >
                  {text}
                </dd>
              </div>
            ))}
          </dl>
        </Section>
      ) : row.project ? (
        <p style={{ whiteSpace: "pre-wrap" }}>{row.project}</p>
      ) : null}
      {row.state ? (
        <Section
          collapsible
          title={
            row.state === "sent"
              ? "Reply sent"
              : row.state === "pending"
                ? "Reply queued for delivery"
                : "Delivery needs review"
          }
        >
          <p>To {row.email}</p>
          {row.from && <p>From {row.from}</p>}
          {row.replyTo && <p>Reply-To {row.replyTo}</p>}
          {!!row.cc.length && <p>CC {row.cc.join(", ")}</p>}
          <strong>{row.subject}</strong>
          <p style={{ whiteSpace: "pre-wrap" }}>{row.text}</p>
          {row.files.map((f) => (
            <span key={f.id}>{f.filename} </span>
          ))}
        </Section>
      ) : open ? (
        <fieldset disabled={busy}>
          <legend>Reply to {row.email}</legend>
          <p>From {row.from}</p>
          <p>Reply-To {row.replyTo}</p>
          <p>CC {row.cc.join(", ")} (automatically included)</p>
          <TextInput
            label="Additional CC addresses"
            value={additionalCc}
            onChange={(event) => setAdditionalCc(event.target.value)}
            placeholder="Separate email addresses with commas"
            disabled={busy}
          />
          <TextInput
            label="Subject"
            value={subject}
            onChange={(event) => setSubject(event.target.value)}
            disabled={busy}
          />
          <TextArea
            label="Message"
            rows={8}
            value={text}
            onChange={(event) => setText(event.target.value)}
            disabled={busy}
          />
          {row.files.map((f) => (
            <Switch
              key={f.id}
              label={f.filename}
              selected={files.includes(f.id)}
              onChange={(selected) =>
                setFiles(selected ? [...files, f.id] : files.filter((k) => k !== f.id))
              }
              disabled={busy}
            />
          ))}
          <label>
            Add attachments to this response ({attachmentSizeLimitMB} MB combined)
            <input
              type="file"
              multiple
              onChange={(event) => {
                const picked = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                setError("");
                setAttachments((previous) => [...previous, ...picked.filter((file) => file.size)]);
                if (picked.some((file) => !file.size)) setError("Empty files cannot be attached.");
              }}
            />
          </label>
          {attachments.map((file, index) => (
            <div key={index}>
              {file.name}{" "}
              <Button
                isDisabled={busy}
                onPress={() => setAttachments((previous) => previous.filter((_, i) => i !== index))}
              >
                Remove {file.name}
              </Button>
            </div>
          ))}
          {attachmentError && <Status tone="danger">{attachmentError}</Status>}
          <Button
            variant="primary"
            busy={busy}
            isDisabled={!subject.trim() || !text.trim() || !!attachmentError}
            onPress={async () => {
              setBusy(true);
              setError("");
              try {
                const cc = additionalCc.split(/[,;\s]+/).filter(Boolean);
                await send(subject, text, files, cc, attachments);
              } catch (e) {
                setError(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            Send response
          </Button>
          <Button isDisabled={busy} onPress={() => setOpen(false)}>
            Close draft
          </Button>
          {error && <Status tone="danger">{error}</Status>}
        </fieldset>
      ) : (
        <Button onPress={() => setOpen(true)}>Respond to inquiry</Button>
      )}
    </Panel>
  );
}

export function UnmatchedInquiry({ workspace, id }: { workspace: string; id: string }) {
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let live = true;
    call<{ email: string; fields_json: string }>(
      buildUrl("/website-submissions/" + encodeURIComponent(id), { workspaceId: workspace })
    )
      .then((row) => {
        const f = JSON.parse(row.fields_json);
        if (live)
          setNotice(
            "Customer match needs review for " + (f.name || row.email) + " (" + row.email + ")."
          );
      })
      .catch((e) => live && setNotice(errorText(e)));
    return () => {
      live = false;
    };
  }, [workspace, id]);
  return <Status>{notice}</Status>;
}
