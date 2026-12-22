import { Loader2, X } from "lucide-react";
import { useEffect, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { Diet } from "../lib/types";

export function cx(...classes: (string | false | null | undefined)[]) {
  return classes.filter(Boolean).join(" ");
}

type Variant = "primary" | "secondary" | "ghost" | "danger";

const VARIANTS: Record<Variant, string> = {
  primary: "bg-brand-600 text-white hover:bg-brand-700 disabled:bg-brand-200",
  secondary: "bg-white text-stone-700 ring-1 ring-stone-300 hover:bg-stone-50 disabled:text-stone-400",
  ghost: "text-stone-600 hover:bg-stone-100 disabled:text-stone-300",
  danger: "bg-white text-red-700 ring-1 ring-red-200 hover:bg-red-50 disabled:text-red-300",
};

export function Button({
  variant = "primary",
  size = "md",
  loading,
  className,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md"; loading?: boolean }) {
  return (
    <button
      {...props}
      disabled={props.disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-lg font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:cursor-not-allowed",
        size === "sm" ? "px-2.5 py-1 text-xs" : "px-3.5 py-2 text-sm",
        VARIANTS[variant],
        className,
      )}
    >
      {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

/** Open modals, newest last. */
const openModals: symbol[] = [];

export function Modal({ title, onClose, children }: { title: string; onClose?: () => void; children: ReactNode }) {
  useEffect(() => {
    if (!onClose) return;
    // Only the top-most modal closes on Escape (the OTP modal can open over the profile modal).
    const id = Symbol("modal");
    openModals.push(id);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && openModals[openModals.length - 1] === id && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      openModals.splice(openModals.indexOf(id), 1);
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/40 p-4 backdrop-blur-sm" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl bg-white shadow-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-stone-100 px-5 py-4">
          <h2 className="text-lg font-semibold text-stone-900">{title}</h2>
          {onClose && (
            <button onClick={onClose} className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600" aria-label="Close">
              <X className="size-5" />
            </button>
          )}
        </div>
        <div className="px-5 py-4">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-stone-700">{label}</span>
      {children}
      {error ? <span className="mt-1 block text-xs text-red-600">{error}</span> : hint && <span className="mt-1 block text-xs text-stone-500">{hint}</span>}
    </label>
  );
}

export const inputClass =
  "w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-400 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200";

const DIET_STYLE: Record<Diet, { label: string; className: string; dot: string }> = {
  jain: { label: "Jain", className: "bg-emerald-50 text-emerald-800 ring-emerald-200", dot: "bg-emerald-600" },
  veg: { label: "Veg", className: "bg-green-50 text-green-800 ring-green-200", dot: "bg-green-600" },
  eggetarian: { label: "Egg", className: "bg-amber-50 text-amber-800 ring-amber-200", dot: "bg-amber-500" },
  nonveg: { label: "Non-veg", className: "bg-red-50 text-red-800 ring-red-200", dot: "bg-red-600" },
};

export function DietBadge({ diet }: { diet: Diet }) {
  const s = DIET_STYLE[diet] ?? DIET_STYLE.nonveg;
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", s.className)}>
      <span className={cx("size-1.5 rounded-full", s.dot)} aria-hidden />
      {s.label}
    </span>
  );
}

export function AllergenBadge({ allergen, conflict }: { allergen: string; conflict?: boolean }) {
  return (
    <span
      className={cx(
        "inline-flex rounded-full px-2 py-0.5 text-[11px] font-medium ring-1",
        conflict ? "bg-red-100 text-red-800 ring-red-300" : "bg-stone-100 text-stone-600 ring-stone-200",
      )}
      title={conflict ? "You are allergic to this" : "Contains"}
    >
      {allergen}
    </span>
  );
}

export function PanelHeader({ icon, title, action }: { icon: ReactNode; title: string; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-stone-100 px-4 py-3">
      <h2 className="flex items-center gap-2 text-sm font-semibold text-stone-900">
        <span className="text-brand-600">{icon}</span>
        {title}
      </h2>
      {action}
    </div>
  );
}
