export type EmailWorkerEnv = {
  API: { fetch: typeof fetch };
  EMAIL_INGESTION_SECRET: string;
};

const MAX_RAW_BYTES = 25 * 1024 * 1024;
const DOODLE_MAILBOX = "doodle@ops.fromtrees.studio";
const DOODLE_AUTHORIZED_FORWARDER = "doodle@doodle.com";

export default {
  async fetch(): Promise<Response> {
    return new Response(JSON.stringify({ ok: true, service: "ftops-email" }), {
      headers: { "content-type": "application/json" },
    });
  },

  async email(
    message: ForwardableEmailMessage,
    env: EmailWorkerEnv,
  ): Promise<void> {
    if (message.rawSize <= 0 || message.rawSize > MAX_RAW_BYTES) {
      message.setReject("Message is too large for FTOPS ingestion");
      return;
    }
    if (!env.EMAIL_INGESTION_SECRET)
      throw new Error("email_ingestion_secret_missing");
    const timestamp = String(Date.now());
    const originalEnvelopeFrom = normalizeEmail(message.from);
    const envelopeTo = normalizeEmail(message.to);
    const doodleRaw =
      envelopeTo === DOODLE_MAILBOX
        ? await new Response(message.raw).arrayBuffer()
        : null;
    const envelopeFrom =
      doodleRaw && isTrustedDoodleForward(doodleRaw, envelopeTo)
        ? DOODLE_AUTHORIZED_FORWARDER
        : originalEnvelopeFrom;
    const signature = await sign(
      env.EMAIL_INGESTION_SECRET,
      `v2\n${timestamp}\n${envelopeFrom}\n${envelopeTo}\n${message.rawSize}`,
    );
    const response = await env.API.fetch(
      "http://internal/customer-emails/inbound",
      {
        method: "POST",
        headers: {
          "content-type": "message/rfc822",
          "x-ftops-email-timestamp": timestamp,
          "x-ftops-email-signature": signature,
          "x-ftops-email-signature-version": "2",
          "x-ftops-raw-size": String(message.rawSize),
          "x-ftops-envelope-from": envelopeFrom,
          "x-ftops-original-envelope-from": originalEnvelopeFrom,
          "x-ftops-envelope-to": envelopeTo,
        },
        body: doodleRaw || message.raw,
      },
    );
    const data = (await response.json().catch(() => null)) as {
      id?: string;
      status?: string;
      error?: string;
    } | null;
    console.info("email_ingress", {
      route: envelopeTo.startsWith("reply+") ? "reply" : "mailbox",
      size: message.rawSize,
      receiptId: data?.id,
      status: response.status,
      reason: data?.error?.match(/^[a-z_]+$/)?.[0],
    });
    if (response.status === 403 && data?.error !== "invalid_signature") {
      message.setReject("This sender or FTOPS mailbox is not authorized");
      return;
    }
    if (response.status === 400) {
      message.setReject("Invalid message size or content");
      return;
    }
    if (!response.ok) {
      throw new Error(`email_ingestion_api_failed:${response.status}`);
    }
  },
} satisfies ExportedHandler<EmailWorkerEnv>;

export function isTrustedDoodleForward(raw: ArrayBuffer, envelopeTo: string) {
  if (normalizeEmail(envelopeTo) !== DOODLE_MAILBOX) return false;
  const headersAndBody = new TextDecoder().decode(
    raw.slice(0, Math.min(raw.byteLength, 256 * 1024)),
  );
  const fromDoodle = /(?:^|\r?\n)From:\s*Doodle\s*<mailer@doodle\.com>/i.test(
    headersAndBody,
  );
  const bookingTemplate =
    /(?:^|\r?\n)X-Mailgun-Template-Name:\s*SE_PARTICIPATION_NOTIF_BOOKING_O\s*$/im.test(
      headersAndBody,
    );
  const bookingSubject =
    /(?:^|\r?\n)Subject:\s*(?:Fwd?:\s*)?New time booked for\s+/im.test(
      headersAndBody,
    );
  const doodleDkim =
    /(?:^|\r?\n)DKIM-Signature:[\s\S]{0,600}?\bd=doodle\.com\b/i.test(
      headersAndBody,
    );
  const authenticatedDoodle =
    /(?:Authentication-Results|ARC-Authentication-Results):[^\r\n]*(?:dmarc=pass[^\r\n]*header\.from=doodle\.com|dkim=pass[^\r\n]*header\.d=doodle\.com)/i.test(
      headersAndBody,
    );
  return (
    fromDoodle &&
    bookingTemplate &&
    bookingSubject &&
    doodleDkim &&
    authenticatedDoodle
  );
}

function normalizeEmail(value: string) {
  return value.trim().toLowerCase().replace(/^<|>$/g, "");
}
async function sign(secret: string, value: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return bytesToHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)),
    ),
  );
}
function bytesToHex(bytes: Uint8Array) {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
