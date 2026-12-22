import { useEffect, useRef, useState } from "react";
import { ApiError } from "./api";
import { streamSse } from "./sse";
import type { OrderStatusEvent } from "./types";

/**
 * Follow one order's SSE stream (GET /api/orders/:id/stream) while it is
 * active. Reconnects with backoff if the connection drops before
 * DELIVERED/CANCELLED. App.tsx owns the single subscription and shares the
 * events with the order tracker and the chat's milestone cards.
 */
export function useOrderStream(orderId: string | null, active: boolean, onEvent: (e: OrderStatusEvent) => void) {
  const [live, setLive] = useState(false);
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    if (!orderId || !active) return;
    const abort = new AbortController();
    let finished = false;
    let attempt = 0;

    (async () => {
      while (!finished && !abort.signal.aborted && attempt < 6) {
        try {
          await streamSse(`/api/orders/${encodeURIComponent(orderId)}/stream`, { signal: abort.signal }, ({ event, data }) => {
            setLive(true);
            attempt = 0;
            if (event === "status") handler.current(data as OrderStatusEvent);
            if (event === "done") finished = true;
          });
        } catch (err) {
          // Not found / not allowed will not fix itself; network errors might.
          if (err instanceof ApiError && [401, 403, 404].includes(err.status)) break;
        }
        setLive(false);
        if (finished || abort.signal.aborted) break;
        attempt++;
        await new Promise((r) => setTimeout(r, Math.min(1000 * 2 ** attempt, 15_000)));
      }
    })();

    return () => {
      abort.abort();
      setLive(false);
    };
  }, [orderId, active]);
  return live;
}
