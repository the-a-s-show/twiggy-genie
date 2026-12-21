import { authHeaders, toApiError } from "./api";

export interface SseEvent {
  event: string;
  data: unknown;
}

/**
 * Read a Server-Sent Events response with fetch() + ReadableStream, so the
 * request can carry an Authorization header (EventSource cannot).
 * Resolves when the stream ends; rejects with ApiError on a non-2xx response.
 * Aborting `signal` stops reading and resolves quietly.
 */
export async function streamSse(
  url: string,
  init: { method?: string; body?: unknown; signal?: AbortSignal },
  onEvent: (e: SseEvent) => void,
): Promise<void> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? "GET",
      headers: {
        ...authHeaders(),
        Accept: "text/event-stream",
        ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: init.signal,
    });
  } catch (err) {
    if (init.signal?.aborted) return;
    throw err;
  }
  if (!res.ok) throw await toApiError(res);
  if (!res.body) return;

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  const dispatch = (block: string) => {
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue; // comment / heartbeat
      const colon = line.indexOf(":");
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
    }
    if (data.length === 0) return;
    const raw = data.join("\n");
    let parsed: unknown = raw;
    try {
      parsed = JSON.parse(raw);
    } catch {
      // keep as text
    }
    onEvent({ event, data: parsed });
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        dispatch(buffer.slice(0, idx));
        buffer = buffer.slice(idx + 2);
      }
    }
    if (buffer.trim()) dispatch(buffer);
  } catch (err) {
    if (init.signal?.aborted) return;
    throw err;
  } finally {
    reader.releaseLock();
  }
}
