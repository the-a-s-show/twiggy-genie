import { Check, MapPin } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api } from "../lib/api";
import { SUPPORTED_CITIES, type CityOption } from "../lib/types";
import { cx } from "./ui";

/** Loaded once per page: GET /api/cities, else the built-in list (without counts). */
let cache: Promise<CityOption[]> | null = null;
function loadCities(): Promise<CityOption[]> {
  cache ??= api.cities().then(
    (r) => (r.cities.length ? r.cities : fallback()),
    () => {
      cache = null; // try again next time
      return fallback();
    },
  );
  return cache;
}
const fallback = (): CityOption[] => SUPPORTED_CITIES.map((city) => ({ city, restaurants: 0, openNow: 0 }));

export function useSupportedCities(): CityOption[] {
  const [cities, setCities] = useState<CityOption[]>(fallback);
  useEffect(() => {
    let live = true;
    void loadCities().then((c) => live && setCities(c));
    return () => {
      live = false;
    };
  }, []);
  return cities;
}

/**
 * Pick one of the cities Twiggy delivers in, as a radio group of tiles.
 * `unsupported` is a city the user had before that Twiggy has no restaurants in.
 */
export function CityPicker({
  value,
  onChange,
  error,
  unsupported,
}: {
  value: string;
  onChange: (city: string) => void;
  error?: string;
  unsupported?: string | null;
}) {
  const cities = useSupportedCities();
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const selected = cities.findIndex((c) => c.city === value);
  // Roving focus: the selected tile (or the first) is the one Tab lands on.
  const focusable = selected >= 0 ? selected : 0;

  function onKey(e: KeyboardEvent, i: number) {
    const cols = 3;
    const step = { ArrowRight: 1, ArrowDown: cols, ArrowLeft: -1, ArrowUp: -cols }[e.key];
    if (step === undefined) return;
    e.preventDefault();
    const next = (i + step + cities.length) % cities.length;
    onChange(cities[next].city);
    refs.current[next]?.focus();
  }

  return (
    <fieldset>
      <legend className="mb-1 block text-sm font-medium text-stone-700">City</legend>
      {unsupported && !value && (
        <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
          Twiggy doesn't deliver in {unsupported} yet. Choose one of these cities.
        </p>
      )}
      <div role="radiogroup" aria-label="City" aria-invalid={!!error} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {cities.map((c, i) => {
          const on = c.city === value;
          return (
            <button
              key={c.city}
              ref={(el) => {
                refs.current[i] = el;
              }}
              type="button"
              role="radio"
              aria-checked={on}
              tabIndex={i === focusable ? 0 : -1}
              onClick={() => onChange(c.city)}
              onKeyDown={(e) => onKey(e, i)}
              className={cx(
                "relative flex flex-col items-start rounded-lg px-3 py-2 text-left ring-1 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500",
                on ? "bg-brand-50 text-brand-800 ring-brand-500" : "bg-white text-stone-700 ring-stone-200 hover:bg-stone-50",
                error && !value && "ring-red-300",
              )}
            >
              <span className="flex items-center gap-1 text-sm font-medium">
                <MapPin className={cx("size-3.5", on ? "text-brand-600" : "text-stone-400")} aria-hidden />
                {c.city}
              </span>
              {c.restaurants > 0 && (
                <span className={cx("mt-0.5 text-[11px]", on ? "text-brand-700" : "text-stone-500")}>
                  {c.openNow} of {c.restaurants} open
                </span>
              )}
              {on && <Check className="absolute right-2 top-2 size-3.5 text-brand-600" aria-hidden />}
            </button>
          );
        })}
      </div>
      {error ? (
        <p className="mt-1 text-xs text-red-600">{error}</p>
      ) : (
        <p className="mt-1 text-xs text-stone-500">Twiggy delivers in these {cities.length} cities.</p>
      )}
    </fieldset>
  );
}
