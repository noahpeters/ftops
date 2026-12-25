// Server-side example. Pass a credential read from your secret manager.
// The only dependency on FTOPS source is a type-only import.
import type { CustomerRef, EventInput } from "../src/customerEvents/contract";

type Receipt = {
  id: string;
  state: string;
  error: string | null;
  attempts: number;
  ingestedAt: string;
  processedAt: string | null;
};
type Outcome =
  | ({ status: 200 | 202; duplicate: boolean } & Receipt)
  | { status: number; state: "rejected" | "retryable"; error: string; field?: string };
export function customerEvents(
  credential: string,
  send: (request: Request) => Promise<Response> = fetch
) {
  const root = "https://api.from-trees.com/customer-events/v1/";
  async function request<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const binary = body instanceof ArrayBuffer;
    const headers = new Headers({ Authorization: "Bearer " + credential });
    if (body !== undefined)
      headers.set("Content-Type", binary ? "application/octet-stream" : "application/json");
    const response = await send(
      new Request(root + path, {
        headers,
        method,
        body: binary ? body : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(binary ? 300000 : 30000),
      })
    );
    if (!response.ok) {
      const data = (await response.json().catch(() => null)) as {
        error?: string;
        field?: string;
      } | null;
      throw Object.assign(new Error(data?.error ?? "request_failed"), {
        status: response.status,
        field: data?.field,
        retryable: response.status === 429 || response.status >= 500,
      });
    }
    return (await response.json()) as T;
  }
  return {
    record: (event: EventInput) =>
      request<Receipt & { duplicate: boolean }>("events", "POST", event),
    batch: (events: EventInput[]) =>
      request<{ results: (Outcome & { index: number })[] }>("batch", "POST", { events }),
    get: (id: string) =>
      request<Receipt & { event?: EventInput; customerIds?: string[] }>(
        "events/" + encodeURIComponent(id)
      ),
    result: (id: string) => request<Receipt>("results/" + encodeURIComponent(id)),
    lookup: (externalId: string) =>
      request<Receipt & { event?: EventInput; customerIds?: string[] }>("lookup", "POST", {
        externalId,
      }),
    customer: (ref: CustomerRef) =>
      request<{ id: string; name: string }>("customers/lookup", "POST", ref),
    async upload(filename: string, contentType: string, bytes: ArrayBuffer) {
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const sha256 = Array.from(new Uint8Array(digest), (v) =>
        v.toString(16).padStart(2, "0")
      ).join("");
      const { id } = await request<{ id: string }>("attachments", "POST", {
        filename,
        contentType,
        sizeBytes: bytes.byteLength,
        sha256,
      });
      const path = "attachments/" + encodeURIComponent(id);
      await request(path, "PUT", bytes);
      await request(path + "/finalize", "POST");
      return id;
    },
  };
}
