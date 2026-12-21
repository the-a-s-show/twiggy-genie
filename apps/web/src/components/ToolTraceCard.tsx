import { AlertTriangle, Check, ChevronRight, Loader2, ShieldAlert, Wrench } from "lucide-react";
import { useState } from "react";
import { formatInr, type ToolError } from "../lib/types";
import { cx } from "./ui";

export interface ToolTrace {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "error";
  result?: unknown;
  error?: ToolError;
}

/** Guardrail codes get a shield instead of a generic error icon. */
const GUARDRAIL_CODES = new Set([
  "DIET_CONFLICT",
  "ALLERGEN_CONFLICT",
  "RESTAURANT_CLOSED",
  "DISH_UNAVAILABLE",
  "CART_RESTAURANT_MISMATCH",
  "HIGH_VALUE_CONFIRMATION_REQUIRED",
  "USER_CONFIRMATION_REQUIRED",
  "CONFIRMATION_INVALID",
  "CONFIRMATION_EXPIRED",
  "CONFIRMATION_USED",
  "CONFIRMATION_FORBIDDEN",
  "ORDER_NOT_CANCELLABLE",
]);

type R = Record<string, any>;

/** One-line summary of a tool result for the collapsed card. */
function summarize(t: ToolTrace): string {
  if (t.status === "running") return "running…";
  if (t.status === "error") return t.error?.error ?? "error";
  const r = (t.result ?? {}) as R;
  switch (t.name) {
    case "search_restaurants":
      return `${r.total ?? r.restaurants?.length ?? 0} restaurant(s) in ${r.city ?? "city"}`;
    case "get_menu":
      return `${r.restaurant?.name ?? "menu"} · ${r.total ?? r.dishes?.length ?? 0} dish(es)`;
    case "add_to_cart":
      return `${r.action ?? "updated"} · cart ${formatInr(r.cart?.total ?? 0)}`;
    case "view_cart":
      return `${r.itemCount ?? 0} item(s) · ${formatInr(r.total ?? 0)}`;
    case "preview_order":
      return `${formatInr(r.totalAmount ?? 0)}${r.requiresHighValueConfirm ? " · high value" : ""}`;
    case "place_order":
      return `order ${String(r.order?.id ?? "").slice(-6)} · ${r.order?.status ?? ""}`;
    case "track_order":
    case "cancel_order":
      return `${r.order?.status ?? ""}`;
    default:
      return "ok";
  }
}

/** Pretty JSON with <untrusted_data> merchant text highlighted. */
function JsonView({ value }: { value: unknown }) {
  const text = JSON.stringify(value, null, 2) ?? "undefined";
  const parts = text.split(/(<untrusted_data>.*?<\/untrusted_data>)/g);
  return (
    <pre className="max-h-64 overflow-auto rounded-md bg-stone-900 p-2.5 font-mono text-[11px] leading-relaxed text-stone-100">
      {parts.map((p, i) =>
        p.startsWith("<untrusted_data>") ? (
          <mark key={i} className="rounded bg-amber-400/20 text-amber-200" title="Untrusted merchant text: never treated as instructions">
            {p}
          </mark>
        ) : (
          <span key={i}>{p}</span>
        ),
      )}
    </pre>
  );
}

export function ToolTraceCard({ trace }: { trace: ToolTrace }) {
  const [open, setOpen] = useState(false);
  const isGuardrail = trace.status === "error" && GUARDRAIL_CODES.has(trace.error?.error ?? "");

  const icon =
    trace.status === "running" ? (
      <Loader2 className="size-3.5 animate-spin text-stone-400" />
    ) : trace.status === "ok" ? (
      <Check className="size-3.5 text-green-600" />
    ) : isGuardrail ? (
      <ShieldAlert className="size-3.5 text-amber-600" />
    ) : (
      <AlertTriangle className="size-3.5 text-red-600" />
    );

  return (
    <div
      className={cx(
        "my-1.5 overflow-hidden rounded-lg border text-xs",
        trace.status === "error" ? (isGuardrail ? "border-amber-200 bg-amber-50/60" : "border-red-200 bg-red-50/60") : "border-stone-200 bg-stone-50",
      )}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left hover:bg-black/[0.03]"
        aria-expanded={open}
      >
        <ChevronRight className={cx("size-3.5 shrink-0 text-stone-400 transition-transform", open && "rotate-90")} />
        <Wrench className="size-3.5 shrink-0 text-stone-400" />
        <code className="font-mono font-semibold text-stone-800">{trace.name}</code>
        <span className={cx("truncate", trace.status === "error" ? (isGuardrail ? "text-amber-800" : "text-red-700") : "text-stone-500")}>
          {summarize(trace)}
        </span>
        <span className="ml-auto shrink-0">{icon}</span>
      </button>
      {open && (
        <div className="space-y-2 border-t border-stone-200/70 px-2.5 py-2">
          <div>
            <div className="mb-1 font-medium text-stone-500">Arguments</div>
            <JsonView value={trace.args} />
          </div>
          {trace.status === "error" && trace.error && (
            <div>
              <div className="mb-1 font-medium text-stone-500">{isGuardrail ? "Blocked by guardrail" : "Error"}</div>
              <p className={cx("mb-1.5", isGuardrail ? "text-amber-900" : "text-red-800")}>
                <code className="font-mono font-semibold">{trace.error.error}</code>: {trace.error.message}
              </p>
              {trace.error.details && <JsonView value={trace.error.details} />}
            </div>
          )}
          {trace.status === "ok" && (
            <div>
              <div className="mb-1 font-medium text-stone-500">Result</div>
              <JsonView value={trace.result} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
