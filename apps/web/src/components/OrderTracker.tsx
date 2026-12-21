import { Bike, Check, ChefHat, CircleCheckBig, ClipboardCheck, Clock, PackageCheck, Receipt, X, XCircle } from "lucide-react";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { ApiError } from "../lib/api";
import { streamSse } from "../lib/sse";
import { ORDER_FLOW, formatInr, isTerminal, type Order, type OrderStatus, type OrderStatusEvent } from "../lib/types";
import { Button, PanelHeader, cx } from "./ui";

const STEPS: { status: (typeof ORDER_FLOW)[number]; label: string; icon: ComponentType<{ className?: string }> }[] = [
  { status: "PLACED", label: "Placed", icon: Receipt },
  { status: "ACCEPTED", label: "Accepted", icon: ClipboardCheck },
  { status: "PREPARING", label: "Preparing", icon: ChefHat },
  { status: "OUT_FOR_DELIVERY", label: "On the way", icon: Bike },
  { status: "DELIVERED", label: "Delivered", icon: PackageCheck },
];

const STATUS_LABEL: Record<OrderStatus, string> = {
  PLACED: "Placed",
  ACCEPTED: "Accepted",
  PREPARING: "Preparing",
  OUT_FOR_DELIVERY: "On the way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
};

const STATUS_PILL: Record<OrderStatus, string> = {
  PLACED: "bg-blue-50 text-blue-700",
  ACCEPTED: "bg-blue-50 text-blue-700",
  PREPARING: "bg-amber-50 text-amber-700",
  OUT_FOR_DELIVERY: "bg-brand-50 text-brand-700",
  DELIVERED: "bg-green-50 text-green-700",
  CANCELLED: "bg-stone-100 text-stone-500",
};

/** Merge a status event into the order. */
export function applyStatusEvent(order: Order, e: OrderStatusEvent): Order {
  if (e.order) return e.order;
  return {
    ...order,
    status: e.status,
    remainingMinutes: e.remainingMinutes,
    updatedAt: e.updatedAt,
    cancellable: e.status === "PLACED" || e.status === "ACCEPTED",
  };
}

/**
 * Follow one order's SSE stream while it is active. Reconnects with backoff if
 * the connection drops before DELIVERED/CANCELLED.
 */
function useOrderStream(orderId: string | null, active: boolean, onEvent: (e: OrderStatusEvent) => void) {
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

function Stepper({ status }: { status: OrderStatus }) {
  const cancelled = status === "CANCELLED";
  const current = cancelled ? -1 : ORDER_FLOW.indexOf(status);
  return (
    <ol className="relative flex items-start justify-between" aria-label="Order progress">
      {/* track */}
      <div className="absolute left-[10%] right-[10%] top-4 h-1 rounded-full bg-stone-200" aria-hidden />
      <div
        className={cx("absolute left-[10%] top-4 h-1 rounded-full transition-[width] duration-700 ease-out", cancelled ? "bg-stone-300" : "bg-brand-500")}
        style={{ width: `${(Math.max(current, 0) / (STEPS.length - 1)) * 80}%` }}
        aria-hidden
      />
      {STEPS.map((step, i) => {
        const done = !cancelled && i < current;
        const now = !cancelled && i === current;
        const Icon = done ? Check : step.icon;
        return (
          <li key={step.status} className="relative z-10 flex w-1/5 flex-col items-center gap-1.5" aria-current={now ? "step" : undefined}>
            <span
              className={cx(
                "flex size-9 items-center justify-center rounded-full ring-4 ring-white transition-all duration-500",
                done && "bg-brand-500 text-white",
                now && (step.status === "DELIVERED" ? "bg-green-600 text-white" : "scale-110 bg-brand-600 text-white shadow-lg shadow-brand-500/30"),
                !done && !now && "bg-stone-100 text-stone-400",
              )}
            >
              {now && step.status !== "DELIVERED" && <span className="absolute size-9 animate-ping rounded-full bg-brand-400 opacity-30" aria-hidden />}
              <Icon className="relative size-4" />
            </span>
            <span className={cx("text-center text-[11px] leading-tight", now ? "font-semibold text-stone-900" : done ? "text-stone-600" : "text-stone-400")}>
              {step.label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function ActiveOrder({ order, live, onCancel }: { order: Order; live: boolean; onCancel: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const eta = new Date(order.estimatedDeliveryAt);

  async function cancel() {
    setBusy(true);
    setError(null);
    try {
      await onCancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 px-4 py-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-stone-900">{order.restaurant.name}</p>
          <p className="text-xs text-stone-500">
            #{order.id.slice(-6).toUpperCase()} · {formatInr(order.totalAmount)}
          </p>
        </div>
        {order.status === "DELIVERED" ? (
          <span className="flex items-center gap-1 text-sm font-semibold text-green-700">
            <CircleCheckBig className="size-4" /> Delivered
          </span>
        ) : order.status === "CANCELLED" ? (
          <span className="flex items-center gap-1 text-sm font-semibold text-stone-500">
            <XCircle className="size-4" /> Cancelled
          </span>
        ) : (
          <div className="text-right">
            <p className="flex items-center justify-end gap-1 text-lg font-bold tabular-nums text-stone-900">
              <Clock className="size-4 text-brand-600" />~{order.remainingMinutes} min
            </p>
            <p className="text-[11px] text-stone-500">by {eta.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</p>
          </div>
        )}
      </div>

      <Stepper status={order.status} />

      <ul className="space-y-0.5 text-xs text-stone-600">
        {order.items.map((i) => (
          <li key={i.dishId} className="flex justify-between">
            <span>
              {i.quantity}× {i.name}
            </span>
            <span className="tabular-nums">{formatInr(i.lineTotal)}</span>
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[11px] text-stone-400">
          {!isTerminal(order.status) && (
            <>
              <span className={cx("size-1.5 rounded-full", live ? "animate-pulse bg-green-500" : "bg-stone-300")} />
              {live ? "Live" : "Connecting…"}
            </>
          )}
        </span>
        {order.cancellable && (
          <Button size="sm" variant="danger" loading={busy} onClick={() => void cancel()}>
            <X className="size-3.5" />
            Cancel order
          </Button>
        )}
      </div>
      {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">{error}</p>}
    </div>
  );
}

export function OrderTracker({
  orders,
  selectedId,
  loading,
  onSelect,
  onOrderChange,
  onCancel,
}: {
  orders: Order[];
  selectedId: string | null;
  loading: boolean;
  onSelect: (id: string) => void;
  onOrderChange: (id: string, update: (o: Order) => Order) => void;
  onCancel: (id: string) => Promise<void>;
}) {
  const selected = orders.find((o) => o.id === selectedId) ?? null;
  const live = useOrderStream(selected?.id ?? null, !!selected && !isTerminal(selected.status), (e) =>
    onOrderChange(e.orderId, (o) => applyStatusEvent(o, e)),
  );

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-2xl bg-white shadow-sm ring-1 ring-stone-200">
      <PanelHeader icon={<Bike className="size-4" />} title="Orders" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && orders.length === 0 ? (
          <div className="m-4 h-24 animate-pulse rounded-lg bg-stone-100" />
        ) : !selected ? (
          <div className="px-4 py-8 text-center text-sm text-stone-500">
            <Bike className="mx-auto mb-2 size-6 text-stone-300" />
            No orders yet. Your live order shows up here.
          </div>
        ) : (
          <ActiveOrder key={selected.id} order={selected} live={live} onCancel={() => onCancel(selected.id)} />
        )}

        {orders.length > 1 && (
          <div className="border-t border-stone-100 px-2 py-2">
            <p className="px-2 pb-1 text-[11px] font-medium uppercase tracking-wide text-stone-400">Recent</p>
            <ul>
              {orders.slice(0, 6).map((o) => (
                <li key={o.id}>
                  <button
                    onClick={() => onSelect(o.id)}
                    className={cx(
                      "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-stone-50",
                      o.id === selectedId && "bg-stone-50 ring-1 ring-stone-200",
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate font-medium text-stone-700">{o.restaurant.name}</span>
                    <span className="tabular-nums text-stone-500">{formatInr(o.totalAmount)}</span>
                    <span className={cx("rounded-full px-1.5 py-0.5 text-[10px] font-medium", STATUS_PILL[o.status])}>{STATUS_LABEL[o.status]}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
