/**
 * REST endpoints for the Genie web UI.
 *
 *   GET    /api/cart               current cart
 *   DELETE /api/cart               empty the cart
 *   GET    /api/orders             recent orders (?limit=1..50)
 *   POST   /api/orders/:id/cancel  cancel while PLACED or ACCEPTED
 *   GET    /api/orders/:id/stream  SSE live status until DELIVERED or CANCELLED
 *   GET    /api/suggestions        meal period + weather hint for the empty chat
 *   GET    /api/security/injections restaurants whose copy carries prompt injections, raw vs sanitized (demo)
 *   GET    /api/cities             public: the cities Twiggy delivers in, with restaurant counts
 *
 * Group orders (src/core/group.ts):
 *   POST   /api/group              open a share link for the cart's restaurant (or { restaurantId })
 *   GET    /api/group/:code        public: restaurant, menu, guests' items, total
 *   POST   /api/group/:code/items  public: { guestName, dishId, quantity }
 *   POST   /api/group/:code/merge  host: copy the items into the cart ({ skipConflicts?, replaceCart? })
 *
 * All but /api/cities and the two public group routes need `Authorization: Bearer <token>`. Browsers' EventSource cannot send
 * headers, so the UI reads the stream with fetch() and a ReadableStream.
 */
import { Router, type NextFunction, type Request, type Response } from "express";
import { CommerceError, cancelOrder, clearCart, listOrders, trackOrder, viewCart, type OrderView } from "../core/commerce.js";
import { ORDER_FLOW, TERMINAL_STATUSES, subscribeToOrder, type OrderStatusEvent } from "../core/simulator.js";
import { addGroupItem, createGroup, getGroup, mergeGroup } from "../core/group.js";
import { corsOrigins } from "../lib/env.js";
import { detectPromptInjection, sanitizeUntrustedText } from "../core/guardrails.js";
import { getOrderContext } from "../lib/context.js";
import { prisma } from "../lib/prisma.js";
import type { OrderStatus } from "../lib/domain.js";
import { startSse } from "../lib/sse.js";
import { supportedCities } from "../mcp/extras.js";
import { authedUser, requireAuth } from "../middleware/requireAuth.js";

export const apiRouter = Router();

/** Wrap an async handler so CommerceErrors become JSON responses with their status. */
const handle =
  (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch((err: unknown) => {
      if (err instanceof CommerceError) {
        res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
        return;
      }
      next(err);
    });

/** Public, for the signup form's city picker: the cities that have restaurants. */
apiRouter.get(
  "/cities",
  handle(async (_req, res) => {
    const cities = await supportedCities();
    res.json({ cities: cities.map(({ city, restaurants, openNow }) => ({ city, restaurants, openNow })) });
  }),
);

apiRouter.get(
  "/cart",
  requireAuth,
  handle(async (req, res) => {
    res.json(await viewCart(authedUser(req)));
  }),
);

apiRouter.get(
  "/suggestions",
  requireAuth,
  handle(async (req, res) => {
    const user = authedUser(req);
    res.json(await getOrderContext(user.city, user.lat, user.lng));
  }),
);

/**
 * Security Lab: the seeded restaurants whose name or description tries to
 * instruct the model, next to exactly what the tools send the model instead.
 * The raw text is for display only and never reaches the LLM.
 */
apiRouter.get(
  "/security/injections",
  requireAuth,
  handle(async (_req, res) => {
    const restaurants = await prisma.restaurant.findMany({
      select: { id: true, name: true, city: true, description: true },
      orderBy: { id: "asc" },
    });
    const injections = restaurants
      .filter((r) => detectPromptInjection(r.description) || detectPromptInjection(r.name))
      .map((r) => ({
        id: r.id,
        name: r.name,
        city: r.city,
        rawDescription: r.description,
        sanitizedDescription: sanitizeUntrustedText(r.description),
        injectionDetected: true,
      }));
    res.json({ total: restaurants.length, injections });
  }),
);

apiRouter.delete(
  "/cart",
  requireAuth,
  handle(async (req, res) => {
    res.json(await clearCart(authedUser(req)));
  }),
);

apiRouter.get(
  "/orders",
  requireAuth,
  handle(async (req, res) => {
    res.json(await listOrders(authedUser(req), { limit: req.query.limit ?? 10 }));
  }),
);

apiRouter.post(
  "/orders/:id/cancel",
  requireAuth,
  handle(async (req, res) => {
    res.json(await cancelOrder(authedUser(req), { orderId: String(req.params.id) }));
  }),
);

const isTerminal = (status: string) => TERMINAL_STATUSES.includes(status as OrderStatus);

/** Event payload: the simulator's event shape, plus the full order on the first one. */
type StatusEvent = Omit<OrderStatusEvent, "userId">;

function statusFromOrder(order: OrderView): StatusEvent & { order: OrderView } {
  return {
    orderId: order.id,
    status: order.status,
    previousStatus: null,
    etaMinutes: order.etaMinutes,
    remainingMinutes: order.remainingMinutes,
    updatedAt: order.updatedAt,
    order,
  };
}

/**
 * Live order tracking over SSE.
 *   event: status   {orderId, status, previousStatus, etaMinutes, remainingMinutes, updatedAt}
 *                   (the first one, sent on connect, also carries the full `order`)
 *   event: done     {orderId, status} then the stream closes
 */
apiRouter.get(
  "/orders/:id/stream",
  requireAuth,
  handle(async (req, res) => {
    const user = authedUser(req);
    const orderId = String(req.params.id);

    // Subscribe before reading the current status so no update can slip in
    // between; anything that arrives early is queued until the snapshot is sent.
    const queued: OrderStatusEvent[] = [];
    let ready = false;
    let emit: (e: OrderStatusEvent) => void = (e) => queued.push(e);
    const unsubscribe = subscribeToOrder(orderId, (e) => emit(e));

    let order: OrderView;
    try {
      order = (await trackOrder(user, { orderId })).order; // 404 if not this user's order
    } catch (err) {
      unsubscribe();
      throw err;
    }

    const sse = startSse(res);
    sse.onClientClose(unsubscribe);

    const finish = (status: string) => {
      unsubscribe();
      sse.send("done", { orderId, status });
      sse.close();
    };

    sse.send("status", statusFromOrder(order));
    if (isTerminal(order.status)) {
      finish(order.status);
      return;
    }

    /** Position in the flow; CANCELLED counts as after everything. */
    const rank = (status: string) => (status === "CANCELLED" ? ORDER_FLOW.length : ORDER_FLOW.indexOf(status as (typeof ORDER_FLOW)[number]));
    let lastRank = rank(order.status);
    emit = (e) => {
      if (!ready || sse.closed || rank(e.status) <= lastRank) return;
      lastRank = rank(e.status);
      const { userId: _omit, ...event }: OrderStatusEvent = e;
      sse.send("status", event);
      if (isTerminal(e.status)) finish(e.status);
    };
    ready = true;
    // Replay updates that raced the snapshot; emit() skips any it already reflects.
    for (const e of queued) emit(e);
  }),
);

// ---------------------------------------------------------------------------
// Group orders
// ---------------------------------------------------------------------------

/** The web app's origin for share links: the request's Origin if it is an allowed one. */
function webOrigin(req: Request): string {
  const origin = req.get("origin");
  return origin && corsOrigins.includes(origin) ? origin : (corsOrigins[0] ?? "");
}

apiRouter.post(
  "/group",
  requireAuth,
  handle(async (req, res) => {
    const { group, reused } = await createGroup(authedUser(req), req.body);
    res.status(reused ? 200 : 201).json({ code: group.code, shareUrl: `${webOrigin(req)}/?group=${group.code}`, group, reused });
  }),
);

apiRouter.get(
  "/group/:code",
  handle(async (req, res) => {
    res.json(await getGroup(req.params.code));
  }),
);

apiRouter.post(
  "/group/:code/items",
  handle(async (req, res) => {
    res.status(201).json(await addGroupItem(req.params.code, req.body));
  }),
);

apiRouter.post(
  "/group/:code/merge",
  requireAuth,
  handle(async (req, res) => {
    res.json(await mergeGroup(authedUser(req), req.params.code, req.body));
  }),
);
