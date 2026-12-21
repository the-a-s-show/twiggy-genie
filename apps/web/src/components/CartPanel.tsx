import { AlertTriangle, ShoppingBag, Store, Trash2 } from "lucide-react";
import { useState } from "react";
import { useAuth } from "../auth";
import { formatInr, type Cart } from "../lib/types";
import { AllergenBadge, Button, DietBadge, PanelHeader, cx } from "./ui";

export function CartPanel({
  cart,
  loading,
  error,
  onClear,
  flash,
}: {
  cart: Cart | null;
  loading: boolean;
  error: string | null;
  onClear: () => Promise<void>;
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
      key={flash}
      className={cx("flex min-h-0 flex-1 flex-col rounded-2xl bg-white shadow-sm ring-1 ring-stone-200", flash > 0 && "animate-[cart-flash_0.8s_ease-out]")}
    >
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
        </dl>
      )}
    </section>
  );
}
