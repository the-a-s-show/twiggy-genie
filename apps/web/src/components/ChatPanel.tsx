import { ArrowUp, Bike, CloudSun, Gauge, Loader2, MessageSquarePlus, Mic, MicOff, RotateCcw, Sparkles, Square, Volume2, VolumeX } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { ApiError, api } from "../lib/api";
import {
  canRecord,
  canSpeak,
  getSpeechRecognition,
  recorderPreferred,
  speak,
  startRecording,
  stopSpeaking,
  transcriptOf,
  type Recording,
  type SpeechRecognitionLike,
} from "../lib/speech";
import { streamSse } from "../lib/sse";
import type { Cart, Order, OrderContext, OrderMilestone, ToolError, TurnTelemetry } from "../lib/types";
import { Markdown } from "./Markdown";
import { STATUS_LABEL, STATUS_PILL } from "./OrderTracker";
import { ToolTraceCard, type ToolTrace } from "./ToolTraceCard";
import { Button, PanelHeader, cx } from "./ui";

type Segment = { kind: "text"; text: string } | { kind: "tool"; trace: ToolTrace };

interface Message {
  id: string;
  role: "user" | "assistant";
  segments: Segment[];
  status: "streaming" | "done" | "error";
  error?: string;
  /** Creation time (ms), to place order milestone cards in the thread. */
  at: number;
}

type ThreadItem = { kind: "message"; at: number; message: Message } | { kind: "milestone"; at: number; milestone: OrderMilestone };

const QUICK_PROMPTS = [
  "Something spicy under ₹300 in 30 mins",
  "Kuch spicy veg ₹300 ke andar, 30 min mein",
  "Order my usual",
  "Jain dinner for two under ₹600",
  "Best biryani near me",
  "What's in my cart?",
  "Track my order",
];

const HISTORY_LIMIT = 20;

/** Browser speech support, detected once (Chrome/Edge/Safari have recognition; most have synthesis). */
const SpeechRecognition = getSpeechRecognition();
/** Without (working) recognition, record and transcribe on the server instead. */
const CAN_RECORD = canRecord();
const VOICE_IN = !!SpeechRecognition || CAN_RECORD;
const SPEECH_OUT = canSpeak();
/** Recognizer errors meaning its cloud service is unreachable or disabled in this browser. */
const RECOGNIZER_UNREACHABLE = new Set(["network", "service-not-allowed", "language-not-supported"]);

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
  milestones = [],
  onViewTracker,
  usualRestaurant,
  prompt,
}: {
  onCartUpdated: (cart: Cart) => void;
  onOrderPlaced: (orderId: string, order?: Order) => void;
  /** Live order status changes (App.tsx owns the stream), shown inline as cards. */
  milestones?: OrderMilestone[];
  onViewTracker: (orderId: string) => void;
  /** Most frequent recent restaurant, for the "Reorder usual" chip. */
  usualRestaurant?: string | null;
  /** A prompt sent from outside the chat (Security Lab); sent once per id. */
  prompt?: { id: number; text: string } | null;
}) {
  const [messages, setMessages] = useState<Message[]>([]);
  /** "New chat" hides cards from before it. */
  const [clearedAt, setClearedAt] = useState(0);
  const [telemetry, setTelemetry] = useState<TurnTelemetry | null>(null);
  const [input, setInput] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  const [suggestion, setSuggestion] = useState<OrderContext | null>(null);
  const suggestionAsked = useRef(false);
  // Voice: mic input (auto-sends when speech ends) and spoken replies (off by default).
  const [listening, setListening] = useState(false);
  const [speakerOn, setSpeakerOn] = useState(false);
  const speakerRef = useRef(false);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const heardRef = useRef("");
  const discardSpeechRef = useRef(false);
  const fallBackRef = useRef(false);
  const recordingRef = useRef<Recording | null>(null);
  const transcribeAbortRef = useRef<AbortController | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const sendRef = useRef<(text: string) => Promise<void>>(async () => {});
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

  useEffect(
    () => () => {
      abortRef.current?.abort();
      discardSpeechRef.current = true;
      recRef.current?.abort();
      recordingRef.current?.cancel();
      transcribeAbortRef.current?.abort();
      stopSpeaking();
    },
    [],
  );

  // One contextual hint (meal time + weather) for the empty chat. Best effort: no banner on failure.
  useEffect(() => {
    if (messages.length > 0 || suggestionAsked.current) return;
    suggestionAsked.current = true;
    api.suggestions().then(setSuggestion, () => {});
  }, [messages.length]);

  // Messages and order milestone cards, in the order they happened.
  const thread = useMemo<ThreadItem[]>(
    () =>
      [
        ...messages.map((message): ThreadItem => ({ kind: "message", at: message.at, message })),
        ...milestones.filter((m) => m.at > clearedAt).map((milestone): ThreadItem => ({ kind: "milestone", at: milestone.at, milestone })),
      ].sort((a, b) => a.at - b.at),
    [messages, milestones, clearedAt],
  );

  // New cards should scroll into view like new messages.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight;
  }, [milestones.length]);

  /** Apply a change to the assistant message being streamed. */
  const patch = (id: string, fn: (m: Message) => Message) => setMessages((all) => all.map((m) => (m.id === id ? fn(m) : m)));

  async function send(text: string) {
    const message = text.trim();
    if (!message || streaming) return;
    setInput("");
    setNotice(null);
    stopSpeaking();
    let reply = "";
    let failed = false;
    stickToBottom.current = true;

    const history = messages
      .filter((m) => m.status !== "error")
      .map((m) => ({ role: m.role, content: textOf(m) }))
      .filter((m) => m.content)
      .slice(-HISTORY_LIMIT);

    const now = Date.now();
    const userMsg: Message = { id: newId(), role: "user", segments: [{ kind: "text", text: message }], status: "done", at: now };
    const botId = newId();
    setMessages((all) => [...all, userMsg, { id: botId, role: "assistant", segments: [], status: "streaming", at: now + 1 }]);

    const abort = new AbortController();
    abortRef.current = abort;

    try {
      await streamSse("/api/chat", { method: "POST", body: { message, history }, signal: abort.signal }, ({ event, data }) => {
        const d = data as Record<string, any>;
        switch (event) {
          case "token":
            reply += d.text;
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
            reply += "\n";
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
            failed = true;
            patch(botId, (m) => ({ ...m, status: "error", error: d.message }));
            break;
          case "done":
            patch(botId, (m) => (m.status === "streaming" ? { ...m, status: "done" } : m));
            if (d.model || d.usage) setTelemetry({ model: d.model, usage: d.usage });
            // Only the reply text is spoken; tool traces live in their own segments.
            if (speakerRef.current && !failed && !abort.signal.aborted) speak(reply);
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

  sendRef.current = send;

  // Prompts from outside the chat (Security Lab "Try it"): send once each; if a
  // reply is still streaming, leave it in the box instead of dropping it.
  const lastPromptId = useRef<number | null>(null);
  useEffect(() => {
    if (!prompt || prompt.id === lastPromptId.current) return;
    lastPromptId.current = prompt.id;
    if (streaming) setInput(prompt.text);
    else void sendRef.current(prompt.text);
  }, [prompt, streaming]);

  function toggleSpeaker() {
    const next = !speakerOn;
    setSpeakerOn(next);
    speakerRef.current = next;
    if (!next) stopSpeaking();
  }

  function stopStreaming() {
    abortRef.current?.abort();
    stopSpeaking();
  }

  function toggleMic() {
    if (streaming || transcribing) return;
    if (recRef.current) {
      recRef.current.stop(); // onend sends what was heard
      return;
    }
    if (recordingRef.current) {
      void finishRecording();
      return;
    }
    stopSpeaking(); // don't let Genie hear itself
    if (SpeechRecognition && !recorderPreferred.get()) startNative();
    else if (CAN_RECORD) void startRecorder();
  }

  /** The browser's own recognizer: live words in the box, sent when speech ends. */
  function startNative() {
    if (!SpeechRecognition) return;
    const rec = new SpeechRecognition();
    rec.lang = "en-IN"; // Indian English; copes with Hinglish too
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    heardRef.current = "";
    discardSpeechRef.current = false;
    fallBackRef.current = false;
    rec.onresult = (e) => {
      heardRef.current = transcriptOf(e);
      setInput(heardRef.current);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") {
        setNotice("Microphone access is blocked. Allow it in the browser's site settings to talk to Genie.");
      } else if (RECOGNIZER_UNREACHABLE.has(e.error) && CAN_RECORD) {
        // The recognizer needs its vendor's cloud service, which this browser
        // can't reach (Brave, Arc, Opera...). Record and transcribe on our server instead, from now on.
        recorderPreferred.set();
        fallBackRef.current = true;
      } else if (e.error !== "no-speech" && e.error !== "aborted") {
        setNotice(`Voice input stopped (${e.error}). You can still type.`);
      }
    };
    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      const heard = heardRef.current.trim();
      heardRef.current = "";
      if (fallBackRef.current && !discardSpeechRef.current) {
        fallBackRef.current = false;
        void startRecorder();
        return;
      }
      // Same path as typing: "yes" / "place it" still meets every confirmation gate.
      if (heard && !discardSpeechRef.current) void sendRef.current(heard);
    };
    recRef.current = rec;
    setNotice(null);
    setListening(true);
    try {
      rec.start();
    } catch {
      recRef.current = null;
      setListening(false);
    }
  }

  /** Fallback: record a clip (stops by itself on a pause), transcribe it on the server, then send it. */
  async function startRecorder() {
    setNotice(null);
    discardSpeechRef.current = false;
    try {
      recordingRef.current = await startRecording(() => void finishRecording());
      setListening(true);
    } catch (err) {
      const denied = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
      setNotice(
        denied
          ? "Microphone access is blocked. Allow it in the browser's site settings to talk to Genie."
          : "Couldn't start the microphone. Check that one is connected, or type instead.",
      );
    }
  }

  async function finishRecording() {
    const recording = recordingRef.current;
    if (!recording) return;
    recordingRef.current = null;
    setListening(false);
    const clip = await recording.stop();
    if (discardSpeechRef.current) return;
    if (clip.size === 0) {
      setNotice("Didn't catch that. Tap the mic and speak a little louder.");
      return;
    }
    const abort = new AbortController();
    transcribeAbortRef.current = abort;
    setTranscribing(true);
    try {
      const { text } = await api.transcribe(clip, abort.signal);
      if (text.trim()) void sendRef.current(text);
      else setNotice("Didn't catch that. Tap the mic and try again.");
    } catch (err) {
      if (!abort.signal.aborted) setNotice(err instanceof Error ? err.message : "Couldn't transcribe that. You can still type.");
    } finally {
      transcribeAbortRef.current = null;
      setTranscribing(false);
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

  const renderMessage = (m: Message) =>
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
          );

  return (
    <section className="flex h-full min-h-0 flex-col rounded-2xl bg-white shadow-sm ring-1 ring-stone-200">
      <PanelHeader
        icon={<Sparkles className="size-4" />}
        title="Genie"
        action={
          <div className="flex items-center gap-1">
            {SPEECH_OUT && (
              <Button
                variant="ghost"
                size="sm"
                onClick={toggleSpeaker}
                aria-pressed={speakerOn}
                aria-label={speakerOn ? "Stop reading replies aloud" : "Read replies aloud"}
                title={speakerOn ? "Voice replies on" : "Voice replies off"}
                className={cx(speakerOn && "bg-brand-50 text-brand-700 hover:bg-brand-100")}
              >
                {speakerOn ? <Volume2 className="size-3.5" /> : <VolumeX className="size-3.5" />}
              </Button>
            )}
            {telemetry && <TelemetryPill t={telemetry} />}
            {thread.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  stopSpeaking();
                  setMessages([]);
                  setClearedAt(Date.now());
                }}
                disabled={streaming}
              >
                <MessageSquarePlus className="size-3.5" />
                New chat
              </Button>
            )}
          </div>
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
        {thread.length === 0 && (
          <div className="mx-auto flex max-w-md flex-col items-center pt-8 text-center sm:pt-16">
            <div className="mb-3 rounded-2xl bg-brand-50 p-3 text-brand-600">
              <Sparkles className="size-7" />
            </div>
            <h3 className="text-lg font-semibold text-stone-900">What are you craving?</h3>
            <p className="mt-1 text-sm text-stone-500">Ask in plain words. Genie checks your diet and allergens, and always shows the total before ordering.</p>
            {suggestion && (
              <button
                type="button"
                onClick={() => void send(suggestion.suggestedPrompt)}
                disabled={streaming}
                title={suggestion.weatherSummary ? `Weather: ${suggestion.weatherSummary}` : undefined}
                className="mt-5 inline-flex items-center gap-2 rounded-full bg-amber-50 px-3.5 py-1.5 text-sm text-amber-900 ring-1 ring-amber-200 transition-colors hover:bg-amber-100 disabled:opacity-50"
              >
                <CloudSun className="size-4 shrink-0 text-amber-600" aria-hidden />
                {suggestion.label}
              </button>
            )}
          </div>
        )}

        {thread.map((item) =>
          item.kind === "milestone" ? <MilestoneCard key={item.milestone.key} m={item.milestone} onView={onViewTracker} /> : renderMessage(item.message),
        )}
      </div>

      <div className="border-t border-stone-100 p-3">
        {notice && <p className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-200">{notice}</p>}
        <div className="mb-2 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none]">
          {usualRestaurant && (
            <button
              type="button"
              onClick={() =>
                void send(
                  `Reorder my usual from ${usualRestaurant}: add the same items as my last order there to my cart and show me the order preview. Don't place it until I confirm.`,
                )
              }
              disabled={streaming}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-brand-50 px-3 py-1 text-xs font-medium text-brand-700 ring-1 ring-brand-200 transition-colors hover:bg-brand-100 disabled:opacity-50"
              title="Genie rebuilds your last order from here and shows the preview; nothing is placed until you confirm"
            >
              <RotateCcw className="size-3" />
              Reorder usual: {usualRestaurant}
            </button>
          )}
          {(usualRestaurant ? QUICK_PROMPTS.filter((p) => p !== "Order my usual") : QUICK_PROMPTS).map((p) => (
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
            placeholder={
              listening ? "Listening… speak now" : transcribing ? "Transcribing…" : "Ask Genie… e.g. “paneer biryani under ₹350”"
            }
            className="max-h-32 min-h-10 flex-1 resize-none rounded-xl border border-stone-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200 field-sizing-content"
            aria-label="Message Genie"
          />
          {VOICE_IN && (
            <Button
              type="button"
              variant={listening ? "primary" : "secondary"}
              onClick={toggleMic}
              disabled={streaming || transcribing}
              aria-pressed={listening}
              aria-label={listening ? "Stop listening" : "Speak to Genie"}
              title={listening ? "Listening… click to stop" : "Speak (English or Hinglish)"}
              className={cx("relative size-10 !p-0", listening && "!bg-red-500 hover:!bg-red-600")}
            >
              {listening && <span className="absolute inset-0 animate-ping rounded-lg bg-red-400 opacity-60" aria-hidden />}
              {transcribing ? (
                <Loader2 className="size-4 animate-spin" aria-label="Transcribing" />
              ) : listening ? (
                <MicOff className="relative size-4" />
              ) : (
                <Mic className="size-4" />
              )}
            </Button>
          )}
          {streaming ? (
            <Button type="button" variant="secondary" onClick={stopStreaming} aria-label="Stop" className="size-10 !p-0">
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

const shortId = (id: string) => `#${id.slice(-6).toUpperCase()}`;
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** Inline card for a placed order's status change (from the shared order stream). */
function MilestoneCard({ m, onView }: { m: OrderMilestone; onView: (orderId: string) => void }) {
  const terminal = m.status === "DELIVERED" || m.status === "CANCELLED";
  return (
    <div className="flex justify-center" role="status">
      <div className="flex w-full max-w-md items-center gap-3 rounded-xl bg-stone-50 px-3 py-2 text-xs ring-1 ring-stone-200">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-white text-brand-600 ring-1 ring-stone-200">
          <Bike className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span className="truncate font-medium text-stone-900">{m.restaurantName}</span>
            <span className="text-stone-400">{shortId(m.orderId)}</span>
            <span className={cx("rounded-full px-1.5 py-0.5 text-[10px] font-medium", STATUS_PILL[m.status])}>{STATUS_LABEL[m.status]}</span>
          </p>
          <p className="text-[11px] text-stone-500">
            {terminal ? (m.status === "DELIVERED" ? "Enjoy your meal!" : "This order was cancelled.") : `~${m.remainingMinutes} min to go`} · {clock(m.at)}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => onView(m.orderId)} className="shrink-0">
          View tracker
        </Button>
      </div>
    </div>
  );
}

/** Model, latency and tokens of the last turn (from the chat's `done` event). */
function TelemetryPill({ t }: { t: TurnTelemetry }) {
  const tokens = t.usage ? t.usage.inputTokens + t.usage.outputTokens : 0;
  const title = [
    t.model && `Model: ${t.model}`,
    t.usage && `Last turn: ${(t.usage.latencyMs / 1000).toFixed(1)} s`,
    t.usage && tokens > 0 && `${t.usage.inputTokens.toLocaleString()} input + ${t.usage.outputTokens.toLocaleString()} output tokens`,
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span
      className="hidden items-center gap-1 rounded-full bg-stone-50 px-2 py-0.5 font-mono text-[10px] text-stone-500 ring-1 ring-stone-200 sm:inline-flex"
      title={title}
      aria-label={title.replace(/\n/g, ", ")}
    >
      <Gauge className="size-3" />
      {t.model && <span className="max-w-32 truncate">{t.model.replace(/^gemini-/, "")}</span>}
      {t.usage && <span>· {(t.usage.latencyMs / 1000).toFixed(1)}s</span>}
      {tokens > 0 && <span>· {tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : tokens} tok</span>}
    </span>
  );
}
