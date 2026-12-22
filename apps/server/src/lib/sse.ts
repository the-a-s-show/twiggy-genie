import type { Response } from "express";

export interface SseStream {
  /** Send one event; JSON-encodes `data`. No-op once the client has gone. */
  send: (event: string, data: unknown) => void;
  /** End the response. */
  close: () => void;
  /** True once the client disconnected or close() was called. */
  readonly closed: boolean;
  /** Fires once when the client disconnects (not on close()). */
  onClientClose: (fn: () => void) => void;
}

/** Start a Server-Sent Events response with a heartbeat comment every 15 s. */
export function startSse(res: Response, heartbeatMs = 15_000): SseStream {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no"); // disable proxy buffering (nginx)
  res.flushHeaders();

  let closed = false;
  const listeners: (() => void)[] = [];
  const heartbeat = setInterval(() => {
    if (!closed) res.write(": ping\n\n");
  }, heartbeatMs);
  heartbeat.unref();

  const finish = () => {
    if (closed) return false;
    closed = true;
    clearInterval(heartbeat);
    return true;
  };
  // "close" on the response fires when the connection ends for any reason.
  res.on("close", () => {
    if (finish()) for (const fn of listeners) fn();
  });

  return {
    send(event, data) {
      if (closed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    close() {
      if (finish()) res.end();
    },
    get closed() {
      return closed;
    },
    onClientClose(fn) {
      listeners.push(fn);
    },
  };
}
