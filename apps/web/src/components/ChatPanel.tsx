import { ArrowUp, MessageSquarePlus, Sparkles, Square } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError } from "../lib/api";
import { streamSse } from "../lib/sse";
import type { Cart, Order, ToolError } from "../lib/types";
import { Markdown } from "./Markdown";
import { ToolTraceCard, type ToolTrace } from "./ToolTraceCard";
import { Button, PanelHeader, cx } from "./ui";

type Segment = { kind: "text"; text: string } | { kind: "tool"; trace: ToolTrace };

interface Message {
  id: string;
  role: "user" | "assistant";
  segments: Segment[];
  status: "streaming" | "done" | "error";
  error?: string;
}

const QUICK_PROMPTS = [
  "Something spicy under ₹300 in 30 mins",
  "Order my usual",
  "Jain dinner for two under ₹600",
  "Best biryani near me",
  "What's in my cart?",
  "Track my order",
];

const HISTORY_LIMIT = 20;

let seq = 0;
const newId = () => `m${Date.now().toString(36)}${(seq++).toString(36)}`;

const textOf = (m: Message) =>
  m.segments
    .filter((s): s is Extract<Segment, { kind: "text" }> => s.kind === "text")
    .map((s) => s.text)
    .join("")
    .trim();

export function ChatPanel({
  onCartUpdated,
  onOrderPlaced,
}: {
  onCartUpdated: (cart: Cart) => void;
  onOrderPlaced: (orderId: string, order?: Order) => void;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const streaming = messages.some((m) => m.status === "streaming");

  // Follow the stream unless the user has scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => () => abortRef.current?.abort(), []);

  /** Apply a change to the assistant message being streamed. */
  const patch = (id: string, fn: (m: Message) => Message) => setMessages((all) => all.map((m) => (m.id === id ? fn(m) : m)));

  async function send(text: string) {
    const message = text.trim();
    if (!message || streaming) return;
    setInput("");
    setNotice(null);
    stickToBottom.current = true;

    const history = messages
      .filter((m) => m.status !== "error")
      .map((m) => ({ role: m.role, content: textOf(m) }))
      .filter((m) => m.content)
      .slice(-HISTORY_LIMIT);

    const userMsg: Message = { id: newId(), role: "user", segments: [{ kind: "text", text: message }], status: "done" };
    const botId = newId();
    setMessages((all) => [...all, userMsg, { id: botId, role: "assistant", segments: [], status: "streaming" }]);

    const abort = new AbortController();
    abortRef.current = abort;

    try {
      await streamSse("/api/chat", { method: "POST", body: { message, history }, signal: abort.signal }, ({ event, data }) => {
        const d = data as Record<string, any>;
        switch (event) {
          case "token":
            patch(botId, (m) => {
              const last = m.segments[m.segments.length - 1];
              const segments =
                last?.kind === "text"
                  ? [...m.segments.slice(0, -1), { kind: "text" as const, text: last.text + d.text }]
                  : [...m.segments, { kind: "text" as const, text: d.text }];
              return { ...m, segments };
            });
            break;
          case "tool_call":
            patch(botId, (m) => ({
              ...m,
              segments: [...m.segments, { kind: "tool", trace: { id: d.id, name: d.name, args: d.args ?? {}, status: "running" } }],
            }));
            break;
          case "tool_result":
            patch(botId, (m) => ({
              ...m,
              segments: m.segments.map((s) =>
                s.kind === "tool" && s.trace.id === d.id
                  ? { kind: "tool", trace: { ...s.trace, status: d.ok ? "ok" : "error", result: d.result, error: d.error as ToolError } }
                  : s,
              ),
            }));
            break;
          case "cart_updated":
            onCartUpdated(d.cart as Cart);
            break;
          case "order_placed":
            onOrderPlaced(d.orderId, d.order as Order);
            break;
          case "error":
            patch(botId, (m) => ({ ...m, status: "error", error: d.message }));
            break;
          case "done":
            patch(botId, (m) => (m.status === "streaming" ? { ...m, status: "done" } : m));
            break;
        }
      });
      patch(botId, (m) => (m.status === "streaming" ? { ...m, status: "done" } : m));
    } catch (err) {
      const msg =
        err instanceof ApiError && err.code === "LLM_NOT_CONFIGURED"
          ? "The chat assistant isn't configured on the server yet (GEMINI_API_KEY is missing). The cart and order panels still work."
          : err instanceof Error
            ? err.message
            : "Could not reach the assistant.";
      if (err instanceof ApiError && err.code === "LLM_NOT_CONFIGURED") {
        setNotice(msg);
        setMessages((all) => all.filter((m) => m.id !== botId));
      } else patch(botId, (m) => ({ ...m, status: "error", error: msg }));
    } finally {
      if (abort.signal.aborted) patch(botId, (m) => (m.status === "streaming" ? { ...m, status: "done" } : m));
      abortRef.current = null;
      inputRef.current?.focus();
    }
  }

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void send(input);
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(input);
    }
  };

  return (
    <section className="flex h-full min-h-0 flex-col rounded-2xl bg-white shadow-sm ring-1 ring-stone-200">
      <PanelHeader
        icon={<Sparkles className="size-4" />}
        title="Genie"
        action={
          messages.length > 0 && (
            <Button variant="ghost" size="sm" onClick={() => setMessages([])} disabled={streaming}>
              <MessageSquarePlus className="size-3.5" />
              New chat
            </Button>
          )
        }
      />

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4"
        aria-live="polite"
      >
        {messages.length === 0 && (
          <div className="mx-auto flex max-w-md flex-col items-center pt-8 text-center sm:pt-16">
            <div className="mb-3 rounded-2xl bg-brand-50 p-3 text-brand-600">
              <Sparkles className="size-7" />
            </div>
            <h3 className="text-lg font-semibold text-stone-900">What are you craving?</h3>
            <p className="mt-1 text-sm text-stone-500">Ask in plain words. Genie checks your diet and allergens, and always shows the total before ordering.</p>
          </div>
        )}

        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-brand-600 px-3.5 py-2 text-sm text-white">{textOf(m)}</div>
            </div>
          ) : (
            <div key={m.id} className="flex gap-2.5">
              <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                <Sparkles className="size-3.5" />
              </div>
              <div className="min-w-0 max-w-[90%] flex-1">
                {m.segments.map((s, i) =>
                  s.kind === "text" ? (
                    <Markdown key={i} text={s.text} streaming={m.status === "streaming" && i === m.segments.length - 1} />
                  ) : (
                    <ToolTraceCard key={s.trace.id} trace={s.trace} />
                  ),
                )}
                {m.status === "streaming" && m.segments.length === 0 && (
                  <div className="flex gap-1 py-2" aria-label="Genie is thinking">
                    {[0, 150, 300].map((d) => (
                      <span key={d} className="size-1.5 animate-bounce rounded-full bg-stone-300" style={{ animationDelay: `${d}ms` }} />
                    ))}
                  </div>
                )}
                {m.status === "error" && <p className="mt-1 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">{m.error}</p>}
              </div>
            </div>
          ),
        )}
      </div>

      <div className="border-t border-stone-100 p-3">
        {notice && <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-200">{notice}</p>}
        <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
          {QUICK_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => void send(p)}
              disabled={streaming}
              className="shrink-0 rounded-full bg-stone-50 px-3 py-1 text-xs text-stone-700 ring-1 ring-stone-200 transition-colors hover:bg-brand-50 hover:text-brand-700 hover:ring-brand-200 disabled:opacity-50"
            >
              {p}
            </button>
          ))}
        </div>
        <form onSubmit={onSubmit} className="flex items-end gap-2">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={onKey}
            rows={1}
            maxLength={4000}
            placeholder="Ask Genie… e.g. “paneer biryani under ₹350”"
            className="max-h-32 min-h-10 flex-1 resize-none rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200 field-sizing-content"
            aria-label="Message Genie"
          />
          {streaming ? (
            <Button type="button" variant="secondary" onClick={() => abortRef.current?.abort()} aria-label="Stop" className="size-10 !p-0">
              <Square className="size-4 fill-current" />
            </Button>
          ) : (
            <Button type="submit" disabled={!input.trim()} aria-label="Send" className={cx("size-10 !p-0")}>
              <ArrowUp className="size-4" />
            </Button>
          )}
        </form>
      </div>
    </section>
  );
}
