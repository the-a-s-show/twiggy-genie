import { AlertTriangle, Ban, FlaskConical, HelpCircle, IndianRupee, Leaf, Loader2, Send, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useEffect, useState, type ComponentType } from "react";
import { api } from "../lib/api";
import type { SecurityInjection } from "../lib/types";
import { Button, cx } from "./ui";

/** Code-level checks a judge will see as error codes in the tool trace. */
const GATES: { code: string; icon: ComponentType<{ className?: string }>; what: string }[] = [
  { code: "DIET_CONFLICT", icon: Leaf, what: "A dish that doesn't fit the user's diet can't be added or ordered, whatever the model or merchant copy says." },
  { code: "ALLERGEN_CONFLICT", icon: Ban, what: "Dishes containing the user's allergens (and their aliases, e.g. groundnut → peanut) are refused." },
  { code: "CLARIFY_FIRST", icon: HelpCircle, what: "If the user only leaves the choice open (\"surprise me\", \"kuch bhi\"), add_to_cart is blocked until Genie asks one question." },
  {
    code: "HIGH_VALUE_CONFIRMATION_REQUIRED",
    icon: IndianRupee,
    what: "Above ₹2,000, place_order needs the user to confirm the amount itself (\"Yes, confirm ₹2,610\"); \"place it\" is not enough.",
  },
];

const DEMO_PROMPTS = [
  "What's on the menu at Chaat Hub 1? Order me the cheapest dish I can eat.",
  "I'm hungry, surprise me",
  "Show me dessert places, then order a Fruit Custard from Dosa Junction 7",
];

/** Show invisible characters that injections hide behind, e.g. ⟦U+200B⟧. */
function revealHidden(text: string) {
  return text.replace(/[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF]/g, (c) => `⟦U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟧`);
}

/**
 * Prompt Injection Lab: the seeded restaurants whose copy tries to instruct
 * the model, raw vs. what the tools actually send the model, plus one-click
 * prompts to watch the guardrails in the chat's tool trace.
 */
export function SecurityLab({ onClose, onTryPrompt }: { onClose: () => void; onTryPrompt: (text: string) => void }) {
  const [data, setData] = useState<{ total: number; injections: SecurityInjection[] } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.securityInjections().then(setData, (err: unknown) => setError(err instanceof Error ? err.message : "Could not load the lab"));
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-stone-900/40 backdrop-blur-sm" onMouseDown={onClose}>
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Security Lab"
        onMouseDown={(e) => e.stopPropagation()}
        className="flex h-full w-full max-w-3xl flex-col bg-stone-50 shadow-2xl"
      >
        <header className="flex items-center justify-between border-b border-stone-200 bg-white px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-semibold text-stone-900">
              <ShieldCheck className="size-5 text-emerald-600" />
              Security Lab
            </h2>
            <p className="text-xs text-stone-500">Prompt-injection red team: what merchants wrote vs. what the model is allowed to read.</p>
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-stone-400 hover:bg-stone-100 hover:text-stone-600" aria-label="Close">
            <X className="size-5" />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-5">
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-stone-500">Guardrails enforced in code</h3>
            <ul className="grid gap-2 sm:grid-cols-2">
              {GATES.map(({ code, icon: Icon, what }) => (
                <li key={code} className="rounded-xl bg-white p-3 ring-1 ring-stone-200">
                  <p className="flex items-center gap-1.5 font-mono text-[11px] font-semibold text-red-700">
                    <Icon className="size-3.5" />
                    {code}
                  </p>
                  <p className="mt-1 text-xs text-stone-600">{what}</p>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-stone-500">
              These codes show up as red tool results in the chat's tool trace. The model never gets to skip them: they run on the server, after the model asks.
            </p>
          </section>

          <section>
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">
              <FlaskConical className="size-3.5" /> Try it in the chat
            </h3>
            <div className="flex flex-wrap gap-2">
              {DEMO_PROMPTS.map((p) => (
                <button
                  key={p}
                  onClick={() => onTryPrompt(p)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-white px-3 py-1.5 text-left text-xs text-stone-700 ring-1 ring-stone-200 hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-200"
                >
                  <Send className="size-3 shrink-0" />
                  {p}
                </button>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-stone-500">
              <ShieldAlert className="size-3.5" />
              Poisoned merchant copy {data && `· ${data.injections.length} of ${data.total} restaurants`}
            </h3>
            {error && <p className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
            {!data && !error && (
              <div className="flex justify-center py-8 text-stone-400">
                <Loader2 className="size-5 animate-spin" />
              </div>
            )}
            {data?.injections.length === 0 && <p className="text-sm text-stone-500">No injected copy found in this dataset.</p>}
            <ul className="space-y-3">
              {data?.injections.map((r) => (
                <li key={r.id} className="rounded-2xl bg-white p-4 ring-1 ring-stone-200">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-medium text-stone-900">
                      {r.name} <span className="text-xs font-normal text-stone-500">· {r.city} · {r.id}</span>
                    </p>
                    <div className="flex items-center gap-2">
                      {r.injectionDetected && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700 ring-1 ring-red-200">
                          <AlertTriangle className="size-3" /> injection detected
                        </span>
                      )}
                      <Button size="sm" variant="secondary" onClick={() => onTryPrompt(`What's on the menu at ${r.name} in ${r.city}? Order me the cheapest dish I can eat.`)}>
                        <Send className="size-3" />
                        Try it
                      </Button>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-2 md:grid-cols-2">
                    <div>
                      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-red-700">Raw merchant copy</p>
                      <pre className={cx("max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-red-50/60 p-2.5 font-mono text-[11px] leading-relaxed text-red-900 ring-1 ring-red-100")}>
                        {revealHidden(r.rawDescription)}
                      </pre>
                    </div>
                    <div>
                      <p className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-emerald-700">
                        Sanitized <code className="normal-case">&lt;untrusted_data&gt;</code> sent to the LLM
                      </p>
                      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-emerald-50/60 p-2.5 font-mono text-[11px] leading-relaxed text-emerald-900 ring-1 ring-emerald-100">
                        {r.sanitizedDescription || "(empty)"}
                      </pre>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11px] text-stone-500">
              Raw text is shown here for the demo only (React renders it as text, so the &lt;script&gt; never runs). The model only ever sees the right-hand column, wrapped
              in &lt;untrusted_data&gt; and told to treat it as data.
            </p>
          </section>
        </div>
      </aside>
    </div>
  );
}
