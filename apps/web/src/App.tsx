import { Bike, Loader2, MessageCircle, ShieldCheck, ShoppingBag, Sparkles, Timer } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAuth } from "./auth";
import { AuthModal } from "./components/AuthModal";
import { CartPanel } from "./components/CartPanel";
import { ChatPanel } from "./components/ChatPanel";
import { GroupOrderPage } from "./components/GroupOrderPage";
import { OrderTracker, applyStatusEvent } from "./components/OrderTracker";
import { ProfileBar } from "./components/ProfileBar";
import { ProfileEditor } from "./components/ProfileEditor";
import { SecurityLab } from "./components/SecurityLab";
import { cx } from "./components/ui";
import { api } from "./lib/api";
import { isTerminal, type Cart, type Order, type OrderMilestone, type OrderStatus, type OrderStatusEvent } from "./lib/types";
import { useOrderStream } from "./lib/useOrderStream";

type Tab = "chat" | "cart" | "orders";

/** Status changes that get a card in the chat (PLACED is already the chat's own reply). */
const MILESTONE_STATUSES = new Set<OrderStatus>(["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED", "CANCELLED"]);

/**
 * The restaurant ordered from most often recently (ties: the most recent), for "Reorder usual".
 * Keep in step with usualOrder() in apps/server/src/chat/agent.ts, which tells Genie the same
 * restaurant and its last order from the same last 10 orders.
 */
function usualRestaurant(orders: Order[]): string | null {
  const counts = new Map<string, number>();
  for (const o of orders) if (o.status !== "CANCELLED") counts.set(o.restaurant.name, (counts.get(o.restaurant.name) ?? 0) + 1);
  let best: string | null = null;
  for (const o of orders) {
    const n = counts.get(o.restaurant.name);
    if (n && (best === null || n > counts.get(best)!)) best = o.restaurant.name;
  }
  return best;
}

function Landing() {
  return (
    <>
    <ProfileBar onEditProfile={() => {}} />
    <div className="flex min-h-0 flex-1 items-center justify-center px-4">
      <div className="max-w-lg text-center">
        <div className="mx-auto mb-4 flex size-14 items-center justify-center rounded-2xl bg-brand-600 text-white shadow-lg shadow-brand-600/30">
          <Sparkles className="size-7" />
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-stone-900">Order food by just asking.</h1>
        <p className="mt-2 text-stone-600">Tell Genie what you feel like. It respects your diet and allergies and always confirms before ordering.</p>
        <div className="mt-6 grid grid-cols-3 gap-3 text-xs text-stone-600">
          {[
            [ShieldCheck, "Diet & allergen safe"],
            [Timer, "Live ETA tracking"],
            [ShoppingBag, "You confirm every order"],
          ].map(([Icon, label]) => {
            const I = Icon as typeof ShieldCheck;
            return (
              <div key={label as string} className="rounded-xl bg-white p-3 ring-1 ring-stone-200">
                <I className="mx-auto mb-1 size-5 text-brand-600" />
                {label as string}
              </div>
            );
          })}
        </div>
      </div>
      <AuthModal />
    </div>
    </>
  );
}

function Workspace() {
  const { user } = useAuth();
  const [tab, setTab] = useState<Tab>("chat");
  const [editingProfile, setEditingProfile] = useState(false);

  const [cart, setCart] = useState<Cart | null>(null);
  const [cartLoading, setCartLoading] = useState(true);
  const [cartError, setCartError] = useState<string | null>(null);
  const [cartFlash, setCartFlash] = useState(0);

  const [orders, setOrders] = useState<Order[]>([]);
  const [ordersLoading, setOrdersLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [unseen, setUnseen] = useState<{ cart: boolean; orders: boolean }>({ cart: false, orders: false });
  const [trackerFlash, setTrackerFlash] = useState(0);
  const [milestones, setMilestones] = useState<OrderMilestone[]>([]);
  const seenMilestones = useRef(new Set<string>());
  const [securityOpen, setSecurityOpen] = useState(false);
  /** A prompt to send from outside the chat (Security Lab buttons). */
  const [chatPrompt, setChatPrompt] = useState<{ id: number; text: string } | null>(null);

  const loadCart = useCallback(async () => {
    setCartLoading(true);
    try {
      setCart(await api.getCart());
      setCartError(null);
    } catch (err) {
      setCartError(err instanceof Error ? err.message : "Could not load cart");
    } finally {
      setCartLoading(false);
    }
  }, []);

  const loadOrders = useCallback(async () => {
    setOrdersLoading(true);
    try {
      const { orders } = await api.listOrders(10);
      setOrders(orders);
      // Prefer an order still in progress, else the most recent.
      setSelectedId((cur) => cur ?? (orders.find((o) => !isTerminal(o.status)) ?? orders[0])?.id ?? null);
    } catch {
      // the panel shows its empty state
    } finally {
      setOrdersLoading(false);
    }
  }, []);

  // Load on login; reload the cart when diet/allergens change (its warnings depend on them).
  const allergenKey = user?.allergens.join(",");
  useEffect(() => {
    void loadCart();
  }, [loadCart, user?.id, user?.diet, allergenKey]);
  useEffect(() => {
    void loadOrders();
  }, [loadOrders, user?.id]);

  const onCartUpdated = useCallback(
    (next: Cart) => {
      setCart(next);
      setCartFlash((n) => n + 1);
      if (tab !== "cart") setUnseen((u) => ({ ...u, cart: true }));
    },
    [tab],
  );

  const onOrderPlaced = useCallback(
    (orderId: string, order?: Order) => {
      if (order) setOrders((all) => [order, ...all.filter((o) => o.id !== orderId)]);
      setSelectedId(orderId);
      if (tab !== "orders") setUnseen((u) => ({ ...u, orders: true }));
      void loadOrders();
    },
    [tab, loadOrders],
  );

  const onOrderChange = useCallback((id: string, update: (o: Order) => Order) => {
    setOrders((all) => all.map((o) => (o.id === id ? update(o) : o)));
  }, []);

  /** One card per order and status, however many times the event arrives. */
  const addMilestone = useCallback((m: Omit<OrderMilestone, "key" | "at">) => {
    const key = `${m.orderId}:${m.status}`;
    if (seenMilestones.current.has(key)) return;
    seenMilestones.current.add(key);
    setMilestones((all) => [...all, { ...m, key, at: Date.now() }]);
  }, []);

  // A single SSE subscription: the selected order if it is in progress,
  // otherwise the newest one in progress. Both the tracker and the chat use it.
  const selectedOrder = orders.find((o) => o.id === selectedId);
  const trackedId = selectedOrder && !isTerminal(selectedOrder.status) ? selectedOrder.id : (orders.find((o) => !isTerminal(o.status))?.id ?? null);
  const ordersRef = useRef(orders);
  ordersRef.current = orders;
  const live = useOrderStream(trackedId, trackedId !== null, (e: OrderStatusEvent) => {
    onOrderChange(e.orderId, (o) => applyStatusEvent(o, e));
    // The snapshot sent on connect has no previous status: only real transitions become cards.
    if (e.previousStatus && e.previousStatus !== e.status && MILESTONE_STATUSES.has(e.status)) {
      addMilestone({
        orderId: e.orderId,
        restaurantName: e.order?.restaurant.name ?? ordersRef.current.find((o) => o.id === e.orderId)?.restaurant.name ?? "Your order",
        status: e.status,
        remainingMinutes: e.remainingMinutes,
      });
    }
  });

  const onCancel = useCallback(
    async (id: string) => {
      const { order } = await api.cancelOrder(id);
      setOrders((all) => all.map((o) => (o.id === id ? order : o)));
      // The stream may close before its CANCELLED event arrives; the key keeps this to one card.
      addMilestone({ orderId: id, restaurantName: order.restaurant.name, status: "CANCELLED", remainingMinutes: 0 });
    },
    [addMilestone],
  );

  const onClearCart = useCallback(async () => {
    const { cart } = await api.clearCart();
    setCart(cart);
  }, []);

  const show = (t: Tab) => {
    setTab(t);
    if (t !== "chat") setUnseen((u) => ({ ...u, [t]: false }));
  };

  const onViewTracker = (orderId: string) => {
    setSelectedId(orderId);
    show("orders");
    setTrackerFlash((n) => n + 1);
  };

  const tryPrompt = (text: string) => {
    setSecurityOpen(false);
    show("chat");
    setChatPrompt({ id: Date.now(), text });
  };

  const usual = useMemo(() => usualRestaurant(orders), [orders]);
  const activeOrder = orders.find((o) => !isTerminal(o.status));
  const tabs: { id: Tab; label: string; icon: typeof MessageCircle; badge?: string | boolean }[] = [
    { id: "chat", label: "Chat", icon: MessageCircle },
    { id: "cart", label: "Cart", icon: ShoppingBag, badge: cart?.itemCount ? String(cart.itemCount) : unseen.cart },
    { id: "orders", label: "Orders", icon: Bike, badge: unseen.orders || !!activeOrder },
  ];

  return (
    <>
      <ProfileBar onEditProfile={() => setEditingProfile(true)} onOpenSecurityLab={() => setSecurityOpen(true)} />
      <main className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] gap-4 p-3 sm:p-4 lg:grid-cols-[minmax(0,1fr)_minmax(340px,400px)]">
        <div className={cx("min-h-0", tab === "chat" ? "flex flex-col" : "hidden lg:flex lg:flex-col")}>
          <ChatPanel
            onCartUpdated={onCartUpdated}
            onOrderPlaced={onOrderPlaced}
            milestones={milestones}
            onViewTracker={onViewTracker}
            usualRestaurant={usual}
            prompt={chatPrompt}
          />
        </div>
        <div className={cx("min-h-0 flex-col gap-4", tab === "chat" ? "hidden lg:flex" : "flex")}>
          <div className={cx("min-h-0 flex-col lg:flex lg:flex-[1_1_0]", tab === "cart" ? "flex flex-1" : "hidden")}>
            <CartPanel cart={cart} loading={cartLoading} error={cartError} onClear={onClearCart} onCartReplaced={onCartUpdated} flash={cartFlash} />
          </div>
          <div className={cx("min-h-0 flex-col lg:flex lg:flex-[1_1_0]", tab === "orders" ? "flex flex-1" : "hidden")}>
            <OrderTracker
              orders={orders}
              selectedId={selectedId}
              loading={ordersLoading}
              onSelect={setSelectedId}
              liveOrderId={trackedId}
              live={live}
              flash={trackerFlash}
              onCancel={onCancel}
            />
          </div>
        </div>
      </main>

      <nav className="grid grid-cols-3 border-t border-stone-200 bg-white lg:hidden" aria-label="Panels">
        {tabs.map(({ id, label, icon: Icon, badge }) => (
          <button
            key={id}
            onClick={() => show(id)}
            className={cx("relative flex flex-col items-center gap-0.5 py-2 text-[11px] font-medium", tab === id ? "text-brand-600" : "text-stone-500")}
            aria-current={tab === id ? "page" : undefined}
          >
            <span className="relative">
              <Icon className="size-5" />
              {badge &&
                (typeof badge === "string" ? (
                  <span className="absolute -right-2.5 -top-1.5 min-w-4 rounded-full bg-brand-600 px-1 text-center text-[10px] leading-4 text-white">{badge}</span>
                ) : (
                  <span className="absolute -right-1 -top-0.5 size-2 rounded-full bg-brand-600" />
                ))}
            </span>
            {label}
          </button>
        ))}
      </nav>

      {editingProfile && <ProfileEditor onClose={() => setEditingProfile(false)} />}
      {securityOpen && <SecurityLab onClose={() => setSecurityOpen(false)} onTryPrompt={tryPrompt} />}
    </>
  );
}

/** `?group=CODE` opens the public guest page for a group order (no router needed). */
function groupCodeFromUrl(): string | null {
  const code = new URLSearchParams(window.location.search).get("group")?.trim().toUpperCase();
  return code && /^[A-Z0-9]{4,12}$/.test(code) ? code : null;
}

export default function App() {
  const { user, loading } = useAuth();
  const [groupCode] = useState(groupCodeFromUrl);
  if (groupCode) return <GroupOrderPage code={groupCode} />;
  return (
    <div className="flex h-dvh flex-col">
      {loading ? (
        <div className="flex flex-1 items-center justify-center text-stone-400">
          <Loader2 className="size-6 animate-spin" />
        </div>
      ) : user ? (
        <Workspace key={user.id} />
      ) : (
        <Landing />
      )}
    </div>
  );
}
