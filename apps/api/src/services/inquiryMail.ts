import type { Env } from "../lib/types";

export const defaultTemplate = {
  subject: "Your project inquiry",
  body: "Hello {{first_name}},\n\nThank you for telling us about your project. We'd love to learn more.\n\nBest,\nThe team",
  files: "[]",
};

export type FileRef = { id: string; filename: string; bytes: number; replyUpload?: true };
export type Template = typeof defaultTemplate;
export type Submission = {
  id: string;
  email: string;
  workspace_id: string;
  fields_json: string;
  customer_id: string | null;
  received_at: string;
};
export type Fields = Record<string, string> & { email: string; externalEventId: string };
export type Opportunity = {
  description: string;
  type: "furniture" | "cabinets" | "other";
  budgetCents: number;
};
export type Consent = {
  state: "granted" | "revoked" | "not_provided";
  disclosureVersion?: string;
  capturedAt?: string;
};

type StoredInquiryFields = Partial<
  Record<
    | "externalEventId"
    | "email"
    | "firstName"
    | "lastName"
    | "name"
    | "phone"
    | "companyName"
    | "projectType"
    | "location"
    | "timeline"
    | "budget"
    | "message"
    | "sourcePath",
    string
  >
> & { marketingConsent?: Consent; opportunity?: Opportunity };

export function readInquiryEnvelope(message: unknown): Record<string, unknown> | undefined {
  if (typeof message !== "string") return;
  try {
    const envelope = JSON.parse(message);
    if (envelope?.format === "h2-inquiry-v1") return envelope;
  } catch {
    // Other integrations send plain text.
  }
}

function inquiryDetails(
  fields: StoredInquiryFields,
  envelope = readInquiryEnvelope(fields.message)
) {
  const { marketingConsent: consent, opportunity } = fields;
  const formatLabel = (key: string) => {
    const label = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ");
    return label.charAt(0).toUpperCase() + label.slice(1).toLowerCase();
  };
  const lines: [string, unknown][] = [
    ["Name", fields.name],
    ["First name", fields.firstName],
    ["Last name", fields.lastName],
    ["Company", fields.companyName],
    ["Email", fields.email],
    ["Phone", fields.phone],
    ["Project type", fields.projectType],
    ["Project location", fields.location],
    ["Timeline", fields.timeline],
    ["Budget", fields.budget],
    ["Source", fields.sourcePath],
    ["Source kind", envelope?.source_kind],
    ["Configurator source", envelope?.configurator_source],
    ["Submission ID", fields.externalEventId],
    ["Submitted at", envelope?.submitted_at],
    ["Marketing email consent", consent?.state && formatLabel(consent.state)],
    ["Marketing consent version", consent?.disclosureVersion],
    ["Marketing consent captured at", envelope?.submitted_at ? undefined : consent?.capturedAt],
    ["Opportunity type", opportunity?.type],
    ["Opportunity budget (cents)", opportunity?.budgetCents],
    ["Opportunity description", opportunity?.description],
  ];
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"]) {
    lines.push([key, envelope?.[key]]);
  }
  const message = envelope ? envelope.message : fields.message;
  if (typeof message === "string" && message) lines.push(["Message", message]);
  const details = envelope?.details;
  if (details && typeof details === "object" && !Array.isArray(details)) {
    for (const [key, value] of Object.entries(details)) {
      if (key !== "acquisition") lines.push([formatLabel(key), value]);
    }
  }
  return lines
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([label, value]) => {
      const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
      return { label, text };
    });
}

export function inquiryDetailsText(fields: StoredInquiryFields) {
  return inquiryDetails(fields)
    .map(({ label, text }) => {
      const multiline = label === "Message" || /[\r\n]/.test(text);
      return label + (multiline ? ":\n" : ": ") + text;
    })
    .join("\n");
}

export function describe(row: Submission) {
  const f = JSON.parse(row.fields_json) as StoredInquiryFields;
  const envelope = readInquiryEnvelope(f.message);
  const project =
    typeof envelope?.message === "string"
      ? envelope.message
      : f.opportunity?.description || f.message || "";
  const source =
    typeof envelope?.source_kind === "string" ? envelope.source_kind : f.sourcePath || "default";
  const name = f.name || [f.firstName, f.lastName].filter(Boolean).join(" ");
  const fields: Record<string, string> = {
    name,
    first_name: f.firstName || name.split(/\s+/)[0] || "there",
    last_name: f.lastName || name.split(/\s+/).slice(1).join(" "),
    project_description: project,
    project_type: f.projectType || "",
  };
  return { source, project, fields, details: inquiryDetails(f, envelope) };
}

export type Mail = {
  to: string;
  from: string;
  subject: string;
  text: string;
  files?: FileRef[];
  reply_to?: string;
  cc?: string[];
  headers?: Record<string, string>;
};
export async function deliver(env: Env, id: string, kind: string) {
  const now = Date.now();
  // Resend retains idempotency keys for 24 hours. Stop ambiguous retries before expiry.
  const job = await env.DB.prepare(
    `UPDATE inquiry_mail SET next_attempt=?, first_attempt=coalesce(first_attempt,?)
    WHERE submission_id=? AND kind=? AND state='pending' AND next_attempt<=?
    AND (first_attempt IS NULL OR first_attempt>?) RETURNING payload`
  )
    .bind(now + 60000, now, id, kind, now, now - 23 * 3600000)
    .first<{ payload: string }>();
  if (!job) {
    await env.DB.prepare(
      "UPDATE inquiry_mail SET state='needs_review' WHERE submission_id=? AND kind=? AND state='pending' AND first_attempt<=? AND next_attempt<=?"
    )
      .bind(id, kind, now - 23 * 3600000, now)
      .run();
    return;
  }
  try {
    const { files = [], ...message } = JSON.parse(job.payload) as Mail;
    if (kind === "reply") {
      const route = await env.DB.prepare(
        "SELECT recipient,address FROM inquiry_reply_routes WHERE submission_id=?"
      )
        .bind(id)
        .first<{ recipient: string; address: string }>();
      if (!route || message.from !== route.recipient || message.reply_to !== route.address)
        throw Error("unsafe_legacy_reply");
    }
    const attachments = [];
    for (const file of files) {
      const prefix = file.replyUpload ? "inquiry-replies/" : "inquiry-templates/";
      const object = await env.R2_CUSTOMER_EMAILS_BUCKET.get(prefix + file.id);
      if (!object) throw new Error("attachment_unavailable");
      const bytes = new Uint8Array(await object.arrayBuffer());
      let binary = "";
      for (let i = 0; i < bytes.length; i += 8192)
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      attachments.push({ filename: file.filename, content: btoa(binary) });
    }
    if (!env.RESEND_API_KEY) throw new Error("missing_email_configuration");
    const result = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: "Bearer " + env.RESEND_API_KEY,
        "content-type": "application/json",
        "idempotency-key": "ftops-inquiry-" + kind + "-" + id,
      },
      body: JSON.stringify({ ...message, attachments }),
      signal: AbortSignal.timeout(15000),
    });
    if (!result.ok) throw new Error(`provider_${result.status}`);
    const receipt = (await result.json()) as { id?: string };
    if (!receipt.id) throw new Error("missing_receipt");
    await env.DB.prepare(
      "UPDATE inquiry_mail SET state='sent',provider_id=? WHERE submission_id=? AND kind=?"
    )
      .bind(receipt.id, id, kind)
      .run();
  } catch (error) {
    const reason =
      error instanceof Error && /^provider_[0-9]{3}$/.test(error.message)
        ? error.message
        : "delivery_failed";
    console.error("inquiry_email_pending", { submissionId: id, kind, reason });
  }
}

export async function retryInquiryMail(env: Env) {
  const jobs = await env.DB.prepare(
    "SELECT submission_id,kind FROM inquiry_mail WHERE state='pending' AND next_attempt<=? ORDER BY next_attempt LIMIT 30"
  )
    .bind(Date.now())
    .all<{ submission_id: string; kind: string }>();
  for (const job of jobs.results) await deliver(env, job.submission_id, job.kind);
}
