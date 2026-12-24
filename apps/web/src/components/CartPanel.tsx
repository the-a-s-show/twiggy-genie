import { AlertTriangle, Check, Copy, Link2, RefreshCw, ShoppingBag, Store, Trash2, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "../auth";
import { ApiError, api } from "../lib/api";
import { OTP_AVAILABLE, OtpBadge } from "./OtpVerify";
import { formatInr, type Cart, type GroupMergeResult, type GroupView } from "../lib/types";
import { AllergenBadge, Button, DietBadge, PanelHeader, cx } from "./ui";

export function CartPanel({
  cart,
  loading,
  error,
  onClear,
  onCartReplaced,
  flash,
}: {
  cart: Cart | null;
  loading: boolean;
  error: string | null;
  onClear: () => Promise<void>;
  /** A group merge changed the cart outside chat. */
  onCartReplaced: (cart: Cart) => void;
  /** Changes whenever the cart is updated from chat, to pulse the panel. */
  flash: number;
}) {
  const { user } = useAuth();
  const [clearing, setClearing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const allergies = new Set(user?.allergens ?? []);
  const empty = !cart || cart.items.length === 0;

  async function clear() {
    setClearing(true);
    try {
      await onClear();
    } finally {
      setClearing(false);
      setConfirming(false);
    }
  }

  return (
    <section
      className="relative flex min-h-0 flex-1 flex-col rounded-2xl bg-white shadow-sm ring-1 ring-stone-200"
    >
      {/* The highlight restarts by remounting only this ring, so the panel keeps its state. */}
      {flash > 0 && <span key={flash} aria-hidden className="pointer-events-none absolute inset-0 rounded-2xl animate-[cart-flash_0.8s_ease-out]" />}
      <PanelHeader
        icon={<ShoppingBag className="size-4" />}
        title={cart && cart.itemCount > 0 ? `Cart · ${cart.itemCount} item${cart.itemCount === 1 ? "" : "s"}` : "Cart"}
        action={
          !empty &&
          (confirming ? (
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
                Keep
              </Button>
              <Button size="sm" variant="danger" loading={clearing} onClick={() => void clear()}>
                Clear cart
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label="Clear cart">
              <Trash2 className="size-3.5" />
              Clear
            </Button>
          ))
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading && !cart ? (
          <div className="space-y-2 p-4">
            {[0, 1].map((i) => (
              <div key={i} className="h-12 animate-pulse rounded-lg bg-stone-100" />
            ))}
          </div>
        ) : error ? (
          <p className="m-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
        ) : empty ? (
          <div className="px-4 py-8 text-center text-sm text-stone-500">
            <ShoppingBag className="mx-auto mb-2 size-6 text-stone-300" />
            Your cart is empty. Ask Genie to add something.
          </div>
        ) : (
          <>
            {cart.aboveHighValueThreshold && (
              <div role="alert" className="mx-3 mt-3 flex gap-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900 ring-1 ring-amber-300">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
                <div>
                  <p className="font-semibold">High-value order: {formatInr(cart.total)}</p>
                  <p className="text-xs text-amber-800">
                    Above {formatInr(cart.highValueThreshold)}. Genie will ask you to confirm this amount before placing the order.
                  </p>
                </div>
              </div>
            )}
            {cart.restaurant && (
              <div className="flex items-center gap-1.5 px-4 pt-3 text-xs text-stone-500">
                <Store className="size-3.5" />
                <span className="font-medium text-stone-700">{cart.restaurant.name}</span>
                {!cart.restaurant.isOpen && <span className="rounded bg-red-50 px-1.5 text-red-700">closed</span>}
              </div>
            )}
            <ul className="divide-y divide-stone-100 px-4">
              {cart.items.map((item) => (
                <li key={item.dishId} className="flex gap-3 py-2.5">
                  <span className="flex h-6 min-w-6 items-center justify-center rounded-md bg-stone-100 px-1 text-xs font-semibold text-stone-700">
                    {item.quantity}×
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-stone-900">{item.name}</p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      <DietBadge diet={item.diet} />
                      {item.allergens.map((a) => (
                        <AllergenBadge key={a} allergen={a} conflict={allergies.has(a)} />
                      ))}
                    </div>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-medium tabular-nums text-stone-900">{formatInr(item.lineTotal)}</p>
                    {item.quantity > 1 && <p className="text-[11px] tabular-nums text-stone-400">{formatInr(item.price)} each</p>}
                  </div>
                </li>
              ))}
            </ul>
            {cart.warnings.length > 0 && (
              <ul className="mx-4 mb-2 space-y-1 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700">
                {cart.warnings.map((w, i) => (
                  <li key={i}>{w.message}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>

      {!empty && <GroupShare onCartReplaced={onCartReplaced} />}

      {!empty && (
        <dl className="space-y-1 border-t border-stone-100 px-4 py-3 text-sm">
          <div className="flex justify-between text-stone-600">
            <dt>Subtotal</dt>
            <dd className="tabular-nums">{formatInr(cart.subtotal)}</dd>
          </div>
          <div className="flex justify-between text-stone-600">
            <dt>Delivery</dt>
            <dd className="tabular-nums">{formatInr(cart.deliveryFee)}</dd>
          </div>
          <div className={cx("flex justify-between pt-1 text-base font-semibold", cart.aboveHighValueThreshold ? "text-amber-700" : "text-stone-900")}>
            <dt>Total</dt>
            <dd className="tabular-nums">{formatInr(cart.total)}</dd>
          </div>
          {user && user.defaultBudget > 0 && <BudgetMeter total={cart.total} budget={user.defaultBudget} />}
          {OTP_AVAILABLE && (
            <div className="flex justify-end pt-1.5">
              <OtpBadge compact />
            </div>
          )}
        </dl>
      )}
    </section>
  );
}

type Conflict = { name: string; guests: string[]; message: string };

/**
 * "Share group link": friends add dishes from the cart's restaurant at
 * /?group=CODE without logging in; "Merge group items" copies them into this
 * cart. The merge uses the same cart rules as chat, and the order is still
 * previewed and confirmed with Genie as usual.
 */
function GroupShare({ onCartReplaced }: { onCartReplaced: (cart: Cart) => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [view, setView] = useState<GroupView | null>(null);
  const [busy, setBusy] = useState<"share" | "merge" | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null);
  const [result, setResult] = useState<GroupMergeResult | null>(null);
  const link = code ? `${window.location.origin}/?group=${code}` : "";

  const refresh = useCallback(async (c: string) => {
    try {
      setView(await api.getGroup(c));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load the group");
    }
  }, []);

  // Watch for friends' additions while the group is open.
  useEffect(() => {
    if (!code || view?.status === "MERGED") return;
    const t = window.setInterval(() => void refresh(code), 8000);
    return () => window.clearInterval(t);
  }, [code, view?.status, refresh]);

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setCopied(false); // the link stays visible to copy by hand
    }
  }

  async function share() {
    setBusy("share");
    setError(null);
    setResult(null);
    setConflicts(null);
    try {
      const { code } = await api.createGroup();
      setCode(code);
      await copy(`${window.location.origin}/?group=${code}`);
      await refresh(code);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not create a group link");
    } finally {
      setBusy(null);
    }
  }

  async function merge(skipConflicts = false) {
    if (!code) return;
    setBusy("merge");
    setError(null);
    try {
      const r = await api.mergeGroup(code, { skipConflicts });
      setResult(r);
      setConflicts(null);
      onCartReplaced(r.cart);
      await refresh(code);
    } catch (err) {
      const list = err instanceof ApiError ? (err.details?.conflicts as Conflict[] | undefined) : undefined;
      if (list?.length) setConflicts(list);
      else setError(err instanceof Error ? err.message : "Could not merge");
    } finally {
      setBusy(null);
    }
  }

  if (!code) {
    return (
      <div className="border-t border-stone-100 px-4 py-2.5">
        <Button variant="secondary" size="sm" className="w-full" loading={busy === "share"} onClick={() => void share()}>
          <Link2 className="size-3.5" />
          Share group link
        </Button>
        {error && <p className="mt-1.5 text-xs text-red-600">{error}</p>}
      </div>
    );
  }

  const guests = view?.guests.length ?? 0;
  const merged = view?.status === "MERGED";
  return (
    <div className="space-y-2 border-t border-stone-100 bg-brand-50/50 px-4 py-3 text-sm" role="status">
      <div className="flex items-center justify-between gap-2">
        <p className="flex items-center gap-1.5 font-medium text-stone-900">
          <Users className="size-4 text-brand-600" />
          Group order <span className="font-mono text-xs text-stone-500">{code}</span>
        </p>
        {!merged && (
          <button onClick={() => void refresh(code)} className="rounded p-1 text-stone-400 hover:bg-white hover:text-stone-600" aria-label="Refresh group">
            <RefreshCw className="size-3.5" />
          </button>
        )}
      </div>

      {!merged && (
        <div className="flex items-center gap-1.5">
          <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} className="min-w-0 flex-1 rounded-md bg-white px-2 py-1 font-mono text-xs text-stone-600 ring-1 ring-stone-200" aria-label="Group link" />
          <Button size="sm" variant="secondary" onClick={() => void copy(link)} aria-label="Copy link">
            {copied ? <Check className="size-3.5 text-green-600" /> : <Copy className="size-3.5" />}
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      )}
      {copied && <p className="text-xs text-green-700">Link copied. Send it to friends: no login needed.</p>}

      {view && !merged && (
        <p className="text-xs text-stone-600">
          {view.itemCount === 0
            ? "Waiting for friends to add dishes…"
            : `${view.itemCount} item${view.itemCount === 1 ? "" : "s"} from ${guests} friend${guests === 1 ? "" : "s"} · ${formatInr(view.subtotal)}`}
        </p>
      )}

      {conflicts && (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800 ring-1 ring-red-200">
          <p className="font-medium">Some group items can't go in your cart:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {conflicts.map((c) => (
              <li key={c.name}>
                {c.message} <span className="text-red-600">({c.guests.join(", ")})</span>
              </li>
            ))}
          </ul>
          <Button size="sm" variant="danger" className="mt-2" loading={busy === "merge"} onClick={() => void merge(true)}>
            Merge the rest
          </Button>
        </div>
      )}

      {result ? (
        <p className="text-xs text-green-800">
          Merged {result.merged.reduce((s, l) => s + l.quantity, 0)} item(s) into your cart
          {result.skipped.length > 0 && `, skipped ${result.skipped.length}`}. Ask Genie to preview and place the order.
        </p>
      ) : (
        !merged &&
        !conflicts && (
          <Button size="sm" className="w-full" loading={busy === "merge"} disabled={!view || view.itemCount === 0} onClick={() => void merge()}>
            <Users className="size-3.5" />
            Merge group items
          </Button>
        )
      )}
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

/**
 * Cart total against the user's default budget: green under 80%, amber at
 * 80–100%, red over. A thin bar so it doesn't read like the ₹2,000
 * high-value banner, which is about confirmation, not budget.
 */
function BudgetMeter({ total, budget }: { total: number; budget: number }) {
  const ratio = total / budget;
  const tone = ratio > 1 ? "red" : ratio >= 0.8 ? "amber" : "green";
  const bar = { green: "bg-emerald-500", amber: "bg-amber-400", red: "bg-red-500" }[tone];
  const text = { green: "text-emerald-700", amber: "text-amber-700", red: "text-red-700" }[tone];
  const left = budget - total;
  return (
    <div className="pt-2">
      <div className="flex items-center justify-between text-[11px]">
        <span className="text-stone-500">Budget {formatInr(budget)}</span>
        <span className={cx("font-medium tabular-nums", text)}>
          {left >= 0 ? `${formatInr(left)} left` : `${formatInr(-left)} over`} · {Math.round(ratio * 100)}%
        </span>
      </div>
      <div
        className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-100"
        role="meter"
        aria-label="Cart total against your budget"
        aria-valuemin={0}
        aria-valuemax={budget}
        aria-valuenow={total}
      >
        <div className={cx("h-full rounded-full transition-[width] duration-500", bar)} style={{ width: `${Math.min(ratio, 1) * 100}%` }} />
      </div>
    </div>
  );
}
