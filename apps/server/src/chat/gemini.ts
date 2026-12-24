/** ChatModel backed by Gemini (@google/genai), streaming with function calling. */
import { GoogleGenAI, type Part } from "@google/genai";
import type { ChatModel, ModelCall } from "./agent.js";

/**
 * Merge consecutive plain text chunks from the stream into one part, but keep
 * any part with a thought signature (or other fields) exactly as returned:
 * Gemini needs those echoed back unchanged on the next request.
 */
function compactParts(parts: Part[]): Part[] {
  const out: Part[] = [];
  const plain = (p: Part) => typeof p.text === "string" && Object.keys(p).length === 1;
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && plain(last) && plain(p)) out[out.length - 1] = { text: last.text! + p.text! };
    else out.push(p);
  }
  return out;
}

/** Why a model could not answer: out of quota, overloaded, or not offered to this key. */
export type UnavailableReason = "quota" | "overloaded" | "not_found";

/** Every configured model is unavailable right now. */
export class LlmUnavailableError extends Error {
  constructor(
    readonly reason: UnavailableReason,
    /** Seconds until the soonest model is expected back, when known. */
    readonly retryAfterSec: number | undefined,
    cause: unknown,
  ) {
    super(`All Gemini models unavailable (${reason})`, { cause });
    this.name = "LlmUnavailableError";
  }
}

/** A model call sent nothing for longer than the stall timeout. */
export class GeminiStallError extends Error {
  constructor(readonly model: string, readonly afterMs: number) {
    super(`${model} sent nothing for ${Math.round(afterMs / 1000)}s`);
    this.name = "GeminiStallError";
  }
}

/**
 * Wait for `promise`, but give up when `ms` pass without it settling: abort
 * `controller` (cancelling the HTTP request) and reject with GeminiStallError.
 */
function withinStallTimeout<T>(promise: Promise<T>, ms: number, model: string, controller: AbortController): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err = new GeminiStallError(model, ms);
      controller.abort(err);
      reject(err);
    }, ms);
  });
  return Promise.race([promise, stalled]).finally(() => clearTimeout(timer));
}

const NETWORK_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "ENETUNREACH", "EHOSTUNREACH"]);

/** True when a fetch failed before any HTTP response: DNS, connection or socket errors. */
export function isNetworkError(err: unknown): boolean {
  for (let e = err as { name?: string; message?: string; code?: string; cause?: unknown } | undefined, i = 0; e && i < 4; e = e.cause as typeof e, i++) {
    if (typeof e.code === "string" && (NETWORK_CODES.has(e.code) || e.code.startsWith("UND_ERR_"))) return true;
    if (e.name === "TypeError" && /fetch failed/i.test(String(e.message))) return true;
  }
  return false;
}

/** Classify an API error as one worth falling back on, with how long to rest the model. */
export function classifyGeminiError(err: unknown): { reason: UnavailableReason; cooldownSec: number } | null {
  // A stalled stream is treated like an overloaded model: rest it, try the next.
  if (err instanceof GeminiStallError) return { reason: "overloaded", cooldownSec: 30 };
  // The request never reached Google (DNS failure, dropped connection): rest
  // briefly and fall back like an overload instead of failing the turn.
  if (isNetworkError(err)) return { reason: "overloaded", cooldownSec: 10 };
  const e = err as { status?: number; message?: string } | undefined;
  const msg = String(e?.message ?? "");
  const code = e?.status ?? Number(msg.match(/"code"\s*:\s*(\d{3})/)?.[1]);
  const retry = Number(msg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/)?.[1]);
  if (code === 429 || /RESOURCE_EXHAUSTED|exceeded your current quota/i.test(msg)) {
    return { reason: "quota", cooldownSec: Number.isFinite(retry) && retry > 0 ? retry : 60 };
  }
  if (code === 503 || /UNAVAILABLE|high demand|overloaded/i.test(msg)) return { reason: "overloaded", cooldownSec: 30 };
  if (code === 404 || /NOT_FOUND|no longer available/i.test(msg)) return { reason: "not_found", cooldownSec: 24 * 3600 };
  return null;
}

/**
 * `models` is tried in order. A model that answers 429 (quota), 503 (overloaded)
 * or 404 (retired) is rested for a while and the next one is used, so one
 * exhausted free-tier quota does not take the chat down. Fallback only happens
 * before any text has been streamed to the user.
 *
 * A call that sends nothing for `stallTimeoutMs` (before the first chunk or
 * between chunks) is cancelled and handled like an overloaded model, so a
 * hung stream can't leave the chat waiting forever.
 */
export interface GeminiModelOptions {
  /** Default 20 s. */
  stallTimeoutMs?: number;
  /**
   * When every model is resting, still try them once (default true). Set false
   * when another provider follows (createFallbackModel), so it is used at once.
   */
  tryRestingModels?: boolean;
  /** For tests: stands in for the @google/genai client. */
  client?: { models: Pick<GoogleGenAI["models"], "generateContentStream"> };
}

export function createGeminiModel(apiKey: string, models: string | string[], options: GeminiModelOptions = {}): ChatModel {
  const ai = options.client ?? new GoogleGenAI({ apiKey });
  const stallMs = options.stallTimeoutMs ?? 20_000;
  const list = [...new Set((Array.isArray(models) ? models : [models]).map((m) => m.trim()).filter(Boolean))];
  if (list.length === 0) throw new Error("createGeminiModel: no model given");
  const restUntil = new Map<string, number>();
  let lastReason: UnavailableReason | undefined;

  async function stepWith(model: string, args: Parameters<ChatModel["step"]>[0], emitted: { any: boolean }) {
    const { system, contents, tools, signal, onText } = args;
    // Cancelled by the caller (client went away) or by the stall timer.
    const local = new AbortController();
    const abortSignal = signal ? AbortSignal.any([signal, local.signal]) : local.signal;
    const stream = await withinStallTimeout(
      ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: system,
          tools: [{ functionDeclarations: tools }],
          temperature: 0.3,
          abortSignal,
        },
      }),
      stallMs,
      model,
      local,
    );

    const parts: Part[] = [];
    const calls: ModelCall[] = [];
    let text = "";
    let usage: { inputTokens: number; outputTokens: number } | undefined;
    const chunks = stream[Symbol.asyncIterator]();
    for (;;) {
      const next = await withinStallTimeout(chunks.next(), stallMs, model, local);
      if (next.done) break;
      const chunk = next.value;
      // Cumulative per response; the last chunk carries the final counts.
      const u = chunk.usageMetadata;
      if (u) {
        usage = {
          inputTokens: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
          outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
        };
      }
      for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
        parts.push(part);
        if (part.text && !part.thought) {
          text += part.text;
          emitted.any = true;
          onText(part.text);
        }
        if (part.functionCall?.name) {
          calls.push({ id: part.functionCall.id, name: part.functionCall.name, args: part.functionCall.args ?? {} });
        }
      }
    }
    return { text, calls, parts: compactParts(parts), usage, model };
  }

  return {
    async step(args) {
      const now = Date.now();
      // Rested models go last (soonest back first) rather than being skipped:
      // if everything is resting, still try once before giving up.
      const ready = list.filter((m) => (restUntil.get(m) ?? 0) <= now);
      const resting = list.filter((m) => (restUntil.get(m) ?? 0) > now).sort((a, b) => restUntil.get(a)! - restUntil.get(b)!);
      let last: { reason: UnavailableReason; err: unknown } | undefined;
      if (ready.length === 0 && options.tryRestingModels === false) {
        const soonest = restUntil.get(resting[0])!;
        throw new LlmUnavailableError(lastReason ?? "overloaded", Math.max(0, Math.round((soonest - now) / 1000)), new Error("all Gemini models resting"));
      }

      for (const model of [...ready, ...resting]) {
        const emitted = { any: false };
        try {
          const out = await stepWith(model, args, emitted);
          restUntil.delete(model);
          return out;
        } catch (err) {
          const kind = args.signal?.aborted || emitted.any ? null : classifyGeminiError(err);
          if (!kind) throw err;
          restUntil.set(model, Date.now() + kind.cooldownSec * 1000);
          console.warn(`[gemini] ${model} unavailable (${kind.reason}); resting ${Math.round(kind.cooldownSec)}s`);
          // Quota beats overloaded beats not_found when reporting why nothing worked.
          if (!last || kind.reason === "quota" || (kind.reason === "overloaded" && last.reason === "not_found")) {
            last = { reason: kind.reason, err };
          }
          lastReason = last.reason;
        }
      }
      const soonest = Math.min(...list.map((m) => restUntil.get(m) ?? Date.now()));
      throw new LlmUnavailableError(last!.reason, Math.max(0, Math.round((soonest - Date.now()) / 1000)), last!.err);
    },
  };
}

// ---------------------------------------------------------------------------
// Speech to text (voice input fallback)
// ---------------------------------------------------------------------------

export interface Transcriber {
  transcribe(audio: Buffer, mimeType: string, signal?: AbortSignal): Promise<string>;
}

const TRANSCRIBE_PROMPT =
  "Transcribe this voice message to a food ordering assistant exactly as spoken. " +
  "It may be English, Hindi or Hinglish: write Hindi words in Latin script (e.g. \"kuch spicy chahiye\"), " +
  "and numbers as digits (\"₹300\", \"2 plates\"). Output only the transcript, with no quotes or notes. " +
  "If there is no speech, output nothing.";

/**
 * Transcribes recorded audio with Gemini, for browsers whose built-in speech
 * recognition is missing or cannot reach its cloud service. Uses the same
 * model fallback as chat.
 */
export function createGeminiTranscriber(
  apiKey: string,
  models: string[],
  options: {
    tryRestingModels?: boolean;
    /** A model that has not answered after this long is cancelled and the next one is tried. Default 20 s. */
    stallTimeoutMs?: number;
    /** For tests: a stand-in for the @google/genai client. */
    client?: { models: Pick<GoogleGenAI["models"], "generateContent"> };
  } = {},
): Transcriber {
  const ai = options.client ?? new GoogleGenAI({ apiKey });
  const stallMs = options.stallTimeoutMs ?? 20_000;
  const list = [...new Set(models.map((m) => m.trim()).filter(Boolean))];
  const restUntil = new Map<string, number>();
  let lastReason: UnavailableReason = "overloaded";
  return {
    async transcribe(audio, mimeType, signal) {
      const now = Date.now();
      const ready = list.filter((m) => (restUntil.get(m) ?? 0) <= now);
      // With another transcriber behind this one, don't retry resting models.
      if (ready.length === 0 && options.tryRestingModels === false) {
        const soonest = Math.min(...list.map((m) => restUntil.get(m)!));
        throw new LlmUnavailableError(lastReason, Math.max(0, Math.round((soonest - now) / 1000)), new Error("all Gemini models resting"));
      }
      const order = [...ready, ...list.filter((m) => (restUntil.get(m) ?? 0) > now)];
      let last: { reason: UnavailableReason; err: unknown } | undefined;
      for (const model of order) {
        try {
          // Cancelled by the caller (client went away) or by the stall timer,
          // so a hung request moves on instead of waiting for Google.
          const local = new AbortController();
          const res = await withinStallTimeout(
            ai.models.generateContent({
              model,
              contents: [{ role: "user", parts: [{ inlineData: { mimeType, data: audio.toString("base64") } }, { text: TRANSCRIBE_PROMPT }] }],
              config: { temperature: 0, abortSignal: signal ? AbortSignal.any([signal, local.signal]) : local.signal },
            }),
            stallMs,
            model,
            local,
          );
          restUntil.delete(model);
          return (res.text ?? "").trim().replace(/^["“]|["”]$/g, "");
        } catch (err) {
          const kind = signal?.aborted ? null : classifyGeminiError(err);
          if (!kind) throw err;
          restUntil.set(model, Date.now() + kind.cooldownSec * 1000);
          if (!last || kind.reason === "quota") last = { reason: kind.reason, err };
          lastReason = last.reason;
        }
      }
      const soonest = Math.min(...list.map((m) => restUntil.get(m) ?? Date.now()));
      throw new LlmUnavailableError(last!.reason, Math.max(0, Math.round((soonest - Date.now()) / 1000)), last!.err);
    },
  };
}
