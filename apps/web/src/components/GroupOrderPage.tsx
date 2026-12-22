import { AlertCircle, Clock, Flame, Loader2, Plus, ShoppingBag, Sparkles, Star, Store, Users } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api } from "../lib/api";
import { formatInr, type GroupDish, type GroupView } from "../lib/types";
import { AllergenBadge, Button, DietBadge, cx, inputClass } from "./ui";

const NAME_KEY = "twiggy.guestName";

function minutesLeft(iso: string): number {
  return Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60_000));
}

/**
 * Public guest view for /?group=CODE: no login. Friends enter a name, pick
 * dishes from the host's restaurant, and see what everyone added. The host
 * merges these into their cart and confirms the order with Genie.
 */
export function GroupOrderPage({ code }: { code: string }) {
  const [view, setView] = useState<GroupView | null>(null);
  const [loadError, setLoadError] = useState<{ status: number; message: string } | null>(null);
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? "");
  const [adding, setAdding] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await api.getGroup(code));
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof ApiError ? { status: err.status, message: err.message } : { status: 0, message: "Could not reach Twiggy Genie." });
    }
  }, [code]);

  useEffect(() => {
    void load();
  }, [load]);

  // Others add dishes too: keep the list fresh while the group is open.
  useEffect(() => {
    if (view?.status !== "OPEN") return;
    const t = window.setInterval(() => void load(), 6000);
    return () => window.clearInterval(t);
  }, [view?.status, load]);

  async function add(dish: GroupDish) {
    const guestName = name.trim();
    if (!guestName) {
      setNotice({ kind: "error", text: "Enter your name first, so the host knows whose dish it is." });
      document.getElementById("guest-name")?.focus();
      return;
    }
    localStorage.setItem(NAME_KEY, guestName);
    setAdding(dish.id);
    setNotice(null);
    try {
      setView(await api.addGroupItem(code, { guestName, dishId: dish.id, quantity: 1 }));
      setNotice({ kind: "ok", text: `Added ${dish.name}.` });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not add that dish." });
      if (err instanceof ApiError && (err.status === 409 || err.status === 410)) void load();
    } finally {
      setAdding(null);
    }
  }

  const header = (
    <header className="flex items-center justify-between border-b border-stone-200 bg-white px-4 py-3">
      <a href="/" className="flex items-center gap-2 font-semibold text-stone-900">
        <span className="flex size-8 items-center justify-center rounded-lg bg-brand-600 text-white">
          <Sparkles className="size-4" />
        </span>
        Twiggy <span className="text-brand-600">Genie</span>
      </a>
      <span className="flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">
        <Users className="size-3.5" /> Group order
      </span>
    </header>
  );

  if (!view) {
    return (
      <div className="flex h-dvh flex-col">
        {header}
        <div className="flex flex-1 items-center justify-center p-6 text-center">
          {loadError ? (
            <div className="max-w-sm">
              <AlertCircle className="mx-auto mb-2 size-8 text-stone-300" />
              <h1 className="text-lg font-semibold text-stone-900">
                {loadError.status === 410 ? "This group link has expired" : loadError.status === 404 ? "Group not found" : "Something went wrong"}
              </h1>
              <p className="mt-1 text-sm text-stone-500">{loadError.message}</p>
            </div>
          ) : (
            <Loader2 className="size-6 animate-spin text-stone-400" />
          )}
        </div>
      </div>
    );
  }

  const r = view.restaurant;
  const open = view.status === "OPEN" && !view.expired;
  const mine = view.guests.find((g) => g.guestName === name.trim());

  return (
    <div className="flex h-dvh flex-col">
      {header}
      <main className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto grid max-w-5xl gap-4 p-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section className="space-y-4">
            <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
              <p className="text-xs font-medium uppercase tracking-wide text-brand-600">{view.hostFirstName}'s group order</p>
              <h1 className="mt-1 flex items-center gap-2 text-xl font-bold text-stone-900">
                <Store className="size-5 text-stone-400" />
                {r.name}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-stone-500">
                <span>{r.cuisine}</span>
                <span className="flex items-center gap-1">
                  <Star className="size-3.5 fill-amber-400 text-amber-400" />
                  {r.rating.toFixed(1)}
                </span>
                <span className={cx("rounded px-1.5 text-xs font-medium", r.isOpen ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700")}>
                  {r.isOpen ? "Open" : `Closed · ${r.opensAt}–${r.closesAt}`}
                </span>
                {open && (
                  <span className="flex items-center gap-1 text-xs">
                    <Clock className="size-3.5" />
                    link open {minutesLeft(view.expiresAt)} more min
                  </span>
                )}
              </div>
              {r.description && <p className="mt-2 text-sm text-stone-600">{r.description}</p>}
              <p className="mt-3 flex items-center gap-1.5 text-xs text-stone-500">
                This group is <DietBadge diet={view.groupDiet} />: dishes that don't fit the host's diet or allergies can't be added.
              </p>
            </div>

            {!open && (
              <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 ring-1 ring-amber-200">
                {view.status === "MERGED"
                  ? `${view.hostFirstName} has collected everyone's picks and is placing the order. Enjoy!`
                  : "This group link has expired. Ask the host for a new one."}
              </div>
            )}

            {open && (
              <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-stone-200">
                <label htmlFor="guest-name" className="mb-1 block text-sm font-medium text-stone-700">
                  Your name
                </label>
                <input
                  id="guest-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={40}
                  placeholder="e.g. Priya"
                  className={inputClass}
                  autoComplete="given-name"
                />
              </div>
            )}

            {notice && (
              <p
                role={notice.kind === "error" ? "alert" : "status"}
                className={cx("rounded-lg px-3 py-2 text-sm", notice.kind === "ok" ? "bg-green-50 text-green-800" : "bg-red-50 text-red-700")}
              >
                {notice.text}
              </p>
            )}

            <ul className="divide-y divide-stone-100 overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-stone-200">
              {view.dishes.map((d) => (
                <li key={d.id} className={cx("flex gap-3 p-4", !d.orderable && "opacity-60")}>
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-stone-900">{d.name}</p>
                    {d.description && <p className="mt-0.5 line-clamp-2 text-sm text-stone-500">{d.description}</p>}
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <DietBadge diet={d.diet} />
                      {d.spiceLevel !== "none" && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-orange-50 px-2 py-0.5 text-[11px] font-medium text-orange-700 ring-1 ring-orange-200">
                          <Flame className="size-3" />
                          {d.spiceLevel}
                        </span>
                      )}
                      {d.allergens.map((a) => (
                        <AllergenBadge key={a} allergen={a} />
                      ))}
                    </div>
                    {d.blockedReason && <p className="mt-1 text-xs text-red-600">{d.blockedReason}</p>}
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <span className="text-sm font-semibold tabular-nums text-stone-900">{formatInr(d.price)}</span>
                    {open && (
                      <Button size="sm" variant="secondary" disabled={!d.orderable} loading={adding === d.id} onClick={() => void add(d)} aria-label={`Add ${d.name}`}>
                        <Plus className="size-3.5" />
                        Add
                      </Button>
                    )}
                  </div>
                </li>
              ))}
              {view.dishes.length === 0 && <li className="p-6 text-center text-sm text-stone-500">No dishes available right now.</li>}
            </ul>
          </section>

          <aside className="lg:sticky lg:top-4 lg:self-start">
            <div className="rounded-2xl bg-white shadow-sm ring-1 ring-stone-200">
              <h2 className="flex items-center gap-2 border-b border-stone-100 px-4 py-3 text-sm font-semibold text-stone-900">
                <ShoppingBag className="size-4 text-brand-600" />
                Everyone's picks · {view.itemCount}
              </h2>
              {view.guests.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-stone-500">Nobody has added anything yet. Be the first!</p>
              ) : (
                <ul className="divide-y divide-stone-100">
                  {view.guests.map((g) => (
                    <li key={g.guestName} className={cx("px-4 py-3", g === mine && "bg-brand-50/50")}>
                      <p className="flex justify-between text-sm font-medium text-stone-900">
                        <span>
                          {g.guestName}
                          {g === mine && <span className="ml-1 text-xs font-normal text-brand-600">(you)</span>}
                        </span>
                        <span className="tabular-nums">{formatInr(g.subtotal)}</span>
                      </p>
                      <ul className="mt-1 space-y-0.5 text-xs text-stone-600">
                        {g.items.map((i) => (
                          <li key={i.id} className="flex justify-between">
                            <span>
                              {i.quantity}× {i.name}
                            </span>
                            <span className="tabular-nums">{formatInr(i.lineTotal)}</span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              )}
              {view.itemCount > 0 && (
                <dl className="space-y-1 border-t border-stone-100 px-4 py-3 text-sm">
                  <div className="flex justify-between text-stone-600">
                    <dt>Subtotal</dt>
                    <dd className="tabular-nums">{formatInr(view.subtotal)}</dd>
                  </div>
                  <div className="flex justify-between text-stone-600">
                    <dt>Delivery</dt>
                    <dd className="tabular-nums">{formatInr(view.deliveryFee)}</dd>
                  </div>
                  <div className="flex justify-between pt-1 font-semibold text-stone-900">
                    <dt>Total</dt>
                    <dd className="tabular-nums">{formatInr(view.total)}</dd>
                  </div>
                </dl>
              )}
            </div>
            <p className="mt-2 px-1 text-xs text-stone-500">
              {view.hostFirstName} reviews the order and confirms it with Genie before anything is placed.
            </p>
          </aside>
        </div>
      </main>
    </div>
  );
}
