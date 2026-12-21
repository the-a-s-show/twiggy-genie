/**
 * Background order simulator. Each active order advances one step every
 * 10–15 s (PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED) and
 * every change is emitted on `orderEvents` for SSE live tracking.
 *
 * SIMULATOR_MIN_MS / SIMULATOR_MAX_MS override the step delay (e.g. for evals).
 */
import { EventEmitter } from "node:events";
import type { OrderStatus } from "../lib/domain.js";
import { prisma } from "../lib/prisma.js";

export const ORDER_FLOW = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const satisfies readonly OrderStatus[];
export const TERMINAL_STATUSES: readonly OrderStatus[] = ["DELIVERED", "CANCELLED"];

export interface OrderStatusEvent {
  orderId: string;
  userId: string;
  status: OrderStatus;
  previousStatus: OrderStatus | null;
  etaMinutes: number;
  /** Rough minutes left, shrinking as the order moves through the flow. */
  remainingMinutes: number;
  updatedAt: string;
}

/** Emits ORDER_EVENT for every change, and `order:<id>` for that order only. */
export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(0); // one listener per open SSE stream

export const ORDER_EVENT = "order:status";
export const orderEventName = (orderId: string) => `order:${orderId}`;

export function emitOrderEvent(event: OrderStatusEvent): void {
  orderEvents.emit(ORDER_EVENT, event);
  orderEvents.emit(orderEventName(event.orderId), event);
}

/** Listen to one order's updates. Returns an unsubscribe function. */
export function subscribeToOrder(orderId: string, listener: (e: OrderStatusEvent) => void): () => void {
  const name = orderEventName(orderId);
  orderEvents.on(name, listener);
  return () => orderEvents.off(name, listener);
}

/** Minutes left given the status: the ETA scaled by how many steps remain. */
export function remainingMinutes(status: string, etaMinutes: number): number {
  const idx = ORDER_FLOW.indexOf(status as (typeof ORDER_FLOW)[number]);
  if (idx < 0) return 0;
  return Math.round(etaMinutes * (1 - idx / (ORDER_FLOW.length - 1)));
}

function stepDelayMs(): number {
  const min = Number(process.env.SIMULATOR_MIN_MS ?? 10_000);
  const max = Number(process.env.SIMULATOR_MAX_MS ?? 15_000);
  const lo = Number.isFinite(min) && min >= 0 ? min : 10_000;
  const hi = Number.isFinite(max) && max >= lo ? max : lo;
  return lo + Math.random() * (hi - lo);
}

const timers = new Map<string, NodeJS.Timeout>();

/** Schedule the next step for an order (no-op if one is already scheduled). */
export function scheduleOrder(orderId: string): void {
  if (timers.has(orderId)) return;
  const timer = setTimeout(() => void advanceOrder(orderId), stepDelayMs());
  timer.unref(); // never keep a script (seed, evals) alive just for this
  timers.set(orderId, timer);
}

/** Stop simulating an order (e.g. after it was cancelled). */
export function unscheduleOrder(orderId: string): void {
  const timer = timers.get(orderId);
  if (timer) clearTimeout(timer);
  timers.delete(orderId);
}

async function advanceOrder(orderId: string): Promise<void> {
  timers.delete(orderId);
  try {
    const order = await prisma.order.findUnique({ where: { id: orderId } });
    if (!order) return;
    const idx = ORDER_FLOW.indexOf(order.status as (typeof ORDER_FLOW)[number]);
    if (idx < 0 || idx === ORDER_FLOW.length - 1) return; // cancelled or delivered

    const next = ORDER_FLOW[idx + 1];
    // Conditional update: if the order was cancelled meanwhile, do nothing.
    const { count } = await prisma.order.updateMany({
      where: { id: orderId, status: order.status },
      data: { status: next },
    });
    if (count === 0) return;

    emitOrderEvent({
      orderId,
      userId: order.userId,
      status: next,
      previousStatus: order.status as OrderStatus,
      etaMinutes: order.etaMinutes,
      remainingMinutes: remainingMinutes(next, order.etaMinutes),
      updatedAt: new Date().toISOString(),
    });
    if (next !== "DELIVERED") scheduleOrder(orderId);
  } catch (err) {
    console.error(`[simulator] failed to advance order ${orderId}:`, err);
    scheduleOrder(orderId); // retry on the next tick
  }
}

/** Resume every non-terminal order from the DB, e.g. after a server restart. */
export async function startSimulator(): Promise<number> {
  const active = await prisma.order.findMany({
    where: { status: { notIn: [...TERMINAL_STATUSES] } },
    select: { id: true },
  });
  for (const o of active) scheduleOrder(o.id);
  return active.length;
}

export function stopSimulator(): void {
  for (const timer of timers.values()) clearTimeout(timer);
  timers.clear();
}
