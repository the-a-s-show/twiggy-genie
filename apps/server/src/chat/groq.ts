/**
 * ChatModel backed by Groq's OpenAI-compatible Chat Completions API, streaming
 * with tool calls. It is a second provider: the chat tries Gemini first and
 * falls back to Groq (see createFallbackModel), or uses Groq alone when no
 * Gemini key is set.
 *
 * The agent keeps the conversation in Gemini's shape (Content[] with text,
 * functionCall and functionResponse parts), so this adapter converts it to
 * OpenAI messages on every step, and returns its own reply in Gemini's shape.
 */
import type { Content, Part } from "@google/genai";
import type { ChatModel, ModelCall, ModelStep, ToolDeclaration } from "./agent.js";
import { GeminiStallError, LlmUnavailableError, type Transcriber, type UnavailableReason } from "./gemini.js";

export const GROQ_BASE_URL = "https://api.groq.com/openai/v1";

type OpenAIToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type OpenAIMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: OpenAIToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

/**
 * Gemini Content[] -> OpenAI messages. Tool calls without an id (Gemini often
 * omits them) get one from their position, and the function responses that
 * follow are matched to them in order, so a turn that started on Gemini can
 * continue on Groq. Thought parts are internal to Gemini and are dropped.
 */
export function toOpenAIMessages(system: string, contents: Content[]): OpenAIMessage[] {
  const out: OpenAIMessage[] = [{ role: "system", content: system }];
  let pending: string[] = [];
  contents.forEach((c, ci) => {
    const parts = (c.parts ?? []).filter((p) => !p.thought);
    if (c.role === "model") {
      const text = parts.map((p) => p.text ?? "").join("");
      const calls = parts.filter((p) => p.functionCall?.name);
      pending = calls.map((p, j) => p.functionCall!.id ?? `call_${ci}_${j}`);
      out.push({
        role: "assistant",
        content: text || null,
        ...(calls.length
          ? {
              tool_calls: calls.map((p, j) => ({
                id: pending[j],
                type: "function" as const,
                function: { name: p.functionCall!.name!, arguments: JSON.stringify(p.functionCall!.args ?? {}) },
              })),
            }
          : {}),
      });
      return;
    }
    const responses = parts.filter((p) => p.functionResponse);
    responses.forEach((p, j) => {
      const fr = p.functionResponse!;
      out.push({ role: "tool", tool_call_id: fr.id ?? pending[j] ?? `call_${ci}_${j}`, content: JSON.stringify(fr.response ?? {}) });
    });
    const text = parts.map((p) => p.text ?? "").join("");
    if (text) out.push({ role: "user", content: text });
  });
  return out;
}

export function toOpenAITools(tools: ToolDeclaration[]) {
  return tools.map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.parametersJsonSchema } }));
}

/** Classify a Groq HTTP failure like classifyGeminiError does for Gemini. */
export function classifyGroqStatus(status: number, retryAfter: string | null): { reason: UnavailableReason; cooldownSec: number } | null {
  const retry = Number(retryAfter);
  if (status === 429) return { reason: "quota", cooldownSec: Number.isFinite(retry) && retry > 0 ? retry : 60 };
  if (status === 503 || status === 502 || status === 500) return { reason: "overloaded", cooldownSec: 30 };
  if (status === 404) return { reason: "not_found", cooldownSec: 24 * 3600 };
  return null;
}

export interface GroqModelOptions {
  /** Default 20 s, as for Gemini. */
  stallTimeoutMs?: number;
  baseUrl?: string;
  /** For tests: stands in for fetch. */
  fetch?: typeof fetch;
}

/** How long Groq asks us to wait, from the retry-after header or its error text ("try again in 11.5s" / "562.5ms"). */
export function groqRetryAfterSec(retryAfter: string | null, body: string): number | undefined {
  const header = Number(retryAfter);
  if (Number.isFinite(header) && header > 0) return header;
  const m = body.match(/try again in ([\d.]+ms|(?:\d+h)?(?:\d+m(?!s))?(?:[\d.]+s)?)/i);
  if (!m) return undefined;
  const t = m[1];
  if (/^[\d.]+ms$/i.test(t)) return Number.parseFloat(t) / 1000;
  const h = Number(t.match(/(\d+)h/)?.[1] ?? 0), min = Number(t.match(/(\d+)m(?!s)/)?.[1] ?? 0), sec = Number(t.match(/([\d.]+)s/)?.[1] ?? 0);
  const total = h * 3600 + min * 60 + sec;
  return total > 0 ? total : undefined;
}

export interface GroqRetryOptions {
  /** A 429 asking to wait at most this long is waited out and retried. Default 20 s. */
  maxWaitSec?: number;
  /** Retries per step. Default 2. */
  maxRetries?: number;
  /** For tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const sleepFor = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), reject(signal.reason)), { once: true });
  });

export function createGroqModel(apiKey: string, model: string, options: GroqModelOptions & GroqRetryOptions = {}): ChatModel {
  const once = createGroqModelOnce(apiKey, model, options);
  const maxWait = options.maxWaitSec ?? 20;
  const maxRetries = options.maxRetries ?? 2;
  const sleep = options.sleep ?? sleepFor;
  return {
    async step(args) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await once.step(args);
        } catch (err) {
          // Groq's free tier counts tokens per minute: a short wait is cheaper than failing the turn.
          const wait = err instanceof LlmUnavailableError && err.reason === "quota" ? err.retryAfterSec : undefined;
          if (wait === undefined || wait > maxWait || attempt >= maxRetries || args.signal?.aborted) throw err;
          console.warn(`[groq] ${model} rate limited; waiting ${wait.toFixed(1)}s`);
          await sleep(Math.ceil(wait * 1000) + 250, args.signal);
        }
      }
    },
  };
}

function createGroqModelOnce(apiKey: string, model: string, options: GroqModelOptions = {}): ChatModel {
  const doFetch = options.fetch ?? fetch;
  const stallMs = options.stallTimeoutMs ?? 20_000;
  const url = `${options.baseUrl ?? GROQ_BASE_URL}/chat/completions`;
  let restUntil = 0;

  return {
    async step({ system, contents, tools, signal, onText }): Promise<ModelStep> {
      const local = new AbortController();
      const abortSignal = signal ? AbortSignal.any([signal, local.signal]) : local.signal;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => local.abort(new GeminiStallError(model, stallMs)), stallMs);
      };
      const stalled = () => local.signal.aborted && local.signal.reason instanceof GeminiStallError;
      arm();
      try {
        let res: Response;
        try {
          res = await doFetch(url, {
            method: "POST",
            headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
            body: JSON.stringify({
              model,
              messages: toOpenAIMessages(system, contents),
              tools: toOpenAITools(tools),
              tool_choice: "auto",
              temperature: 0.3,
              stream: true,
              stream_options: { include_usage: true },
            }),
            signal: abortSignal,
          });
        } catch (err) {
          if (stalled()) throw unavailable("overloaded", 30, local.signal.reason);
          throw err;
        }
        if (!res.ok) {
          const body = await res.text().catch(() => "");
          const wait = groqRetryAfterSec(res.headers.get("retry-after"), body);
          const kind = classifyGroqStatus(res.status, wait === undefined ? null : String(wait));
          const err = new Error(`Groq ${res.status}: ${body.slice(0, 300)}`);
          if (kind && !signal?.aborted) throw unavailable(kind.reason, kind.cooldownSec, err);
          throw err;
        }

        let text = "";
        let usage: ModelStep["usage"];
        const calls = new Map<number, { id?: string; name: string; args: string }>();
        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          arm();
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try {
            chunk = await reader.read();
          } catch (err) {
            // A stall after text was shown can't fall back: report it as a stall.
            if (stalled()) throw text ? local.signal.reason : unavailable("overloaded", 30, local.signal.reason);
            throw err;
          }
          if (chunk.done) break;
          buffer += decoder.decode(chunk.value, { stream: true });
          let nl: number;
          while ((nl = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") continue;
            const event = JSON.parse(data) as {
              choices?: { delta?: { content?: string | null; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] } }[];
              usage?: { prompt_tokens?: number; completion_tokens?: number };
              x_groq?: { usage?: { prompt_tokens?: number; completion_tokens?: number } };
            };
            const u = event.usage ?? event.x_groq?.usage;
            if (u) usage = { inputTokens: u.prompt_tokens ?? 0, outputTokens: u.completion_tokens ?? 0 };
            const delta = event.choices?.[0]?.delta;
            if (delta?.content) {
              text += delta.content;
              onText(delta.content);
            }
            for (const tc of delta?.tool_calls ?? []) {
              const call = calls.get(tc.index) ?? { name: "", args: "" };
              if (tc.id) call.id = tc.id;
              if (tc.function?.name) call.name += tc.function.name;
              if (tc.function?.arguments) call.args += tc.function.arguments;
              calls.set(tc.index, call);
            }
          }
        }
        restUntil = 0;

        const modelCalls: ModelCall[] = [...calls.entries()]
          .sort(([a], [b]) => a - b)
          .map(([i, c]) => ({ id: c.id ?? `groq_${i}`, name: c.name, args: parseArgs(c.args) }));
        const parts: Part[] = [
          ...(text ? [{ text }] : []),
          ...modelCalls.map((c) => ({ functionCall: { id: c.id, name: c.name, args: c.args } })),
        ];
        return { text, calls: modelCalls, parts, usage, model: `groq:${model}` };
      } finally {
        clearTimeout(timer);
      }
    },
  };

  function unavailable(reason: UnavailableReason, cooldownSec: number, cause: unknown) {
    restUntil = Date.now() + cooldownSec * 1000;
    console.warn(`[groq] ${model} unavailable (${reason}); resting ${Math.round(cooldownSec)}s`);
    return new LlmUnavailableError(reason, cooldownSec, cause);
  }
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    // Malformed arguments reach the tool, whose validation explains the problem to the model.
    return { _raw: raw };
  }
}

/**
 * Try each provider in order for every step. A provider whose models are all
 * unavailable (quota, overload, retired, stalled) is skipped for that step, as
 * long as it has not streamed any text yet; otherwise its error stands.
 *
 * Within one turn (one `contents` array) a fallback is sticky: once a later
 * provider has answered, earlier ones are not tried again until the next turn.
 * Gemini 3 rejects a history whose tool calls lack its own thought signatures,
 * which another provider's calls never have.
 */
export function createFallbackModel(providers: ChatModel[]): ChatModel {
  if (providers.length === 1) return providers[0];
  const answeredBy = new WeakMap<object, number>();
  return {
    async step(args) {
      let lastErr: unknown;
      const from = answeredBy.get(args.contents) ?? 0;
      for (let i = from; i < providers.length; i++) {
        const provider = providers[i];
        let emitted = false;
        try {
          const out = await provider.step({
            ...args,
            onText: (t) => {
              emitted = true;
              args.onText(t);
            },
          });
          if (i > 0) answeredBy.set(args.contents, i);
          return out;
        } catch (err) {
          if (emitted || args.signal?.aborted || !(err instanceof LlmUnavailableError || err instanceof GeminiStallError)) throw err;
          lastErr = err;
        }
      }
      throw lastErr;
    },
  };
}

// ---------------------------------------------------------------------------
// Speech to text: Groq Whisper, as a fallback for Gemini transcription
// ---------------------------------------------------------------------------

/**
 * Whisper takes a short "prompt" as a style example rather than instructions:
 * this one nudges Hinglish towards Latin script, digits and rupee amounts, as
 * the Gemini transcriber is asked to write them.
 */
const WHISPER_PROMPT = "Order 2 paneer biryani under ₹400. Mujhe ek masala dosa chahiye, budget ₹300. Yes, place it.";

const EXTENSIONS: Record<string, string> = {
  "audio/webm": "webm", "audio/ogg": "ogg", "audio/mp4": "m4a", "audio/mpeg": "mp3",
  "audio/wav": "wav", "audio/x-wav": "wav", "audio/aac": "m4a", "audio/flac": "flac",
};

/** Whisper's prompt: the catalog's restaurant-name words as vocabulary, then the style example. */
export function whisperPrompt(vocabulary: string[]): string {
  const words = [...new Set(vocabulary)].slice(0, 60);
  return words.length ? `Restaurants: ${words.join(", ")}. ${WHISPER_PROMPT}` : WHISPER_PROMPT;
}

export interface GroqTranscriberOptions extends Pick<GroqModelOptions, "baseUrl" | "fetch"> {
  /**
   * Words to spell correctly, such as restaurant names ("Chaat", "Darbar"),
   * which Whisper otherwise mishears ("Chart Tabar"). Loaded once.
   */
  vocabulary?: () => Promise<string[]>;
}

export function createGroqTranscriber(apiKey: string, model: string, options: GroqTranscriberOptions = {}): Transcriber {
  const doFetch = options.fetch ?? fetch;
  const url = `${options.baseUrl ?? GROQ_BASE_URL}/audio/transcriptions`;
  let prompt: Promise<string> | undefined;
  const getPrompt = () =>
    (prompt ??= (options.vocabulary ? options.vocabulary() : Promise.resolve([])).then(whisperPrompt, (err) => {
      prompt = undefined; // try again next time
      console.warn("[groq] could not load the transcription vocabulary:", err);
      return WHISPER_PROMPT;
    }));
  return {
    async transcribe(audio, mimeType, signal) {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(audio)], { type: mimeType }), `clip.${EXTENSIONS[mimeType] ?? "webm"}`);
      form.append("model", model);
      form.append("prompt", await getPrompt());
      form.append("temperature", "0");
      form.append("response_format", "json");
      const res = await doFetch(url, { method: "POST", headers: { authorization: `Bearer ${apiKey}` }, body: form, signal });
      const body = await res.text();
      if (!res.ok) {
        const wait = groqRetryAfterSec(res.headers.get("retry-after"), body);
        const kind = classifyGroqStatus(res.status, wait === undefined ? null : String(wait));
        const err = new Error(`Groq ${res.status}: ${body.slice(0, 300)}`);
        if (kind && !signal?.aborted) throw new LlmUnavailableError(kind.reason, kind.cooldownSec, err);
        throw err;
      }
      const text = String((JSON.parse(body) as { text?: string }).text ?? "").trim();
      return text.replace(/^["“]|["”]$/g, "");
    },
  };
}

/** Try each transcriber in order; move on only when one is unavailable (quota, overload, retired). */
export function createFallbackTranscriber(transcribers: Transcriber[]): Transcriber {
  if (transcribers.length === 1) return transcribers[0];
  return {
    async transcribe(audio, mimeType, signal) {
      let lastErr: unknown;
      for (const t of transcribers) {
        try {
          return await t.transcribe(audio, mimeType, signal);
        } catch (err) {
          if (signal?.aborted || !(err instanceof LlmUnavailableError)) throw err;
          lastErr = err;
        }
      }
      throw lastErr;
    },
  };
}
