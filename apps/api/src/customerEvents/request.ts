import { EventError } from "./contract";

export async function readJson(request: Request, max: number) {
  if (
    !request.body ||
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
  )
    throw new EventError("json_required", 415);
  const reader = request.body.getReader(),
    decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel();
        throw new EventError("request_too_large", 413);
      }
      body += decoder.decode(value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } catch (error) {
    if (error instanceof EventError) throw error;
    throw new EventError("invalid_json", 400);
  } finally {
    reader.releaseLock();
  }
}
