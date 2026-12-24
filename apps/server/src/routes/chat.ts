/**
 * POST /api/chat (requireAuth): the Genie agent, streamed as Server-Sent Events.
 *
 * Body: { message: string, history?: [{ role: "user" | "assistant", content: string }] }
 *
 * Events (each `data:` is JSON):
 *   token         { text }                      assistant text, incrementally
 *   tool_call     { id, name, args }
 *   tool_result   { id, name, ok, result | error }
 *   cart_updated  { cart }                      after add_to_cart / place_order succeeds
 *   order_placed  { orderId, order }            after place_order succeeds
 *   error         { error, message }            the model call failed
 *   done          { steps, stopReason, model?, usage? }  always last; usage = { inputTokens, outputTokens, latencyMs } for the turn
 *
 * Without GEMINI_API_KEY or GROQ_API_KEY the route answers 503
 * { error: "LLM_NOT_CONFIGURED" } before any streaming starts.
 */
import express, { Router } from "express";
import { z } from "zod";
import { runChat, type ChatEvent, type ChatModel } from "../chat/agent.js";
import { createFallbackModel, createFallbackTranscriber, createGroqModel, createGroqTranscriber } from "../chat/groq.js";
import { createGeminiModel, createGeminiTranscriber, GeminiStallError, LlmUnavailableError, type Transcriber } from "../chat/gemini.js";
import { env } from "../lib/env.js";
import { prisma } from "../lib/prisma.js";
import { startSse } from "../lib/sse.js";
import { chatLimiter } from "../middleware/limits.js";
import { authedUser, requireAuth } from "../middleware/requireAuth.js";
import { parseOr400 } from "../middleware/validate.js";

const ChatBody = z.object({
  message: z.string().trim().min(1).max(4000),
  history: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(8000) }))
    .max(50)
    .default([]),
});

/** Keep the most recent turns so long conversations stay within budget. */
const HISTORY_LIMIT = 20;

/** Returns the model to use, or null when none is configured. */
export type ModelProvider = () => ChatModel | null;

let chatModel: ChatModel | null = null;
/** Gemini first (with its own model fallbacks), then Groq; either one alone when only its key is set. */
export const defaultModelProvider: ModelProvider = () => {
  if (chatModel) return chatModel;
  const stallTimeoutMs = env.GEMINI_STALL_TIMEOUT_SEC * 1000;
  const providers: ChatModel[] = [];
  if (env.GEMINI_API_KEY) {
    providers.push(
      createGeminiModel(env.GEMINI_API_KEY, [env.GEMINI_MODEL, ...env.GEMINI_FALLBACK_MODELS], {
        stallTimeoutMs,
        // With Groq behind it, go straight there while every Gemini model rests.
        tryRestingModels: !env.GROQ_API_KEY,
      }),
    );
  }
  if (env.GROQ_API_KEY) providers.push(createGroqModel(env.GROQ_API_KEY, env.GROQ_MODEL, { stallTimeoutMs }));
  if (providers.length === 0) return null;
  chatModel = createFallbackModel(providers);
  return chatModel;
};

/** Turn a model failure into something the user can act on. */
export function describeChatError(err: unknown): { error: string; message: string } {
  if (err instanceof LlmUnavailableError) {
    const wait = err.retryAfterSec;
    const when =
      wait === undefined || wait < 90
        ? "in a minute"
        : wait < 2 * 3600
          ? `in about ${Math.ceil(wait / 60)} minutes`
          : `in about ${Math.round(wait / 3600)} hours`;
    if (err.reason === "quota") {
      return { error: "LLM_QUOTA_EXCEEDED", message: `Genie has used up its AI quota for now. Please try again ${when}.` };
    }
    if (err.reason === "overloaded") {
      return { error: "LLM_OVERLOADED", message: "The AI model is overloaded right now. Please try again in a moment." };
    }
    return { error: "LLM_MODEL_NOT_FOUND", message: "The configured AI model is not available. Check GEMINI_MODEL in the server .env." };
  }
  if (err instanceof GeminiStallError) {
    return { error: "LLM_TIMEOUT", message: "The AI model stopped responding partway through. Please try again." };
  }
  return { error: "LLM_ERROR", message: "The assistant ran into a problem. Please try again." };
}

let transcriber: Transcriber | null = null;
/** Gemini first, then Groq Whisper; either one alone when only its key is set. */
export const defaultTranscriberProvider = (): Transcriber | null => {
  if (transcriber) return transcriber;
  const list: Transcriber[] = [];
  if (env.GEMINI_API_KEY) {
    list.push(createGeminiTranscriber(env.GEMINI_API_KEY, [env.GEMINI_MODEL, ...env.GEMINI_FALLBACK_MODELS], { tryRestingModels: !env.GROQ_API_KEY, stallTimeoutMs: env.GEMINI_STALL_TIMEOUT_SEC * 1000 }));
  }
  if (env.GROQ_API_KEY) {
    list.push(createGroqTranscriber(env.GROQ_API_KEY, env.GROQ_TRANSCRIBE_MODEL, { vocabulary: restaurantNameWords }));
  }
  if (list.length === 0) return null;
  transcriber = createFallbackTranscriber(list);
  return transcriber;
};

/** The words in restaurant names ("Chaat", "Darbar", "Tiffin"...), without their numbers. */
async function restaurantNameWords(): Promise<string[]> {
  const rows = await prisma.restaurant.findMany({ select: { name: true } });
  const counts = new Map<string, number>();
  for (const { name } of rows) {
    for (const w of name.split(/[^\p{L}]+/u)) if (w.length >= 3) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([w]) => w);
}

/** Recorded clips the browser sends (MediaRecorder: webm/ogg/mp4; tests: wav). */
const AUDIO_TYPES = /^audio\/(webm|ogg|mp4|mpeg|wav|x-wav|aac|flac)$/;
/** About a minute of Opus audio; voice messages are a few seconds. */
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;

export function createChatRouter(getModel: ModelProvider = defaultModelProvider, getTranscriber = defaultTranscriberProvider) {
  const router = Router();

  /**
   * POST /api/transcribe (requireAuth): raw audio body -> { text }.
   * Voice input fallback for browsers without working speech recognition.
   * The text goes back to the browser and is sent to /api/chat like typing,
   * so every confirmation check still applies.
   */
  router.post(
    "/transcribe",
    requireAuth,
    chatLimiter,
    express.raw({ type: "audio/*", limit: MAX_AUDIO_BYTES }),
    async (req, res) => {
      const mimeType = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (!AUDIO_TYPES.test(mimeType)) {
        res.status(415).json({ error: "UNSUPPORTED_AUDIO", message: "Send audio/webm, audio/ogg, audio/mp4 or audio/wav." });
        return;
      }
      if (!Buffer.isBuffer(req.body) || req.body.length < 1000) {
        res.status(400).json({ error: "AUDIO_TOO_SHORT", message: "No speech was recorded. Hold on a moment longer and try again." });
        return;
      }
      const transcriber = getTranscriber();
      if (!transcriber) {
        res.status(503).json({ error: "LLM_NOT_CONFIGURED", message: "Voice input needs GEMINI_API_KEY or GROQ_API_KEY on the server." });
        return;
      }
      const abort = new AbortController();
      res.on("close", () => abort.abort());
      try {
        const text = await transcriber.transcribe(req.body, mimeType, abort.signal);
        res.json({ text: text.slice(0, 4000) });
      } catch (err) {
        if (abort.signal.aborted) return;
        console.error("[transcribe] failed:", err);
        const { error, message } = describeChatError(err);
        res.status(error === "LLM_ERROR" ? 502 : 503).json({ error, message });
      }
    },
  );

  router.post("/chat", requireAuth, chatLimiter, async (req, res) => {
    const body = parseOr400(ChatBody, req.body, res);
    if (!body) return;

    const model = getModel();
    if (!model) {
      res.status(503).json({
        error: "LLM_NOT_CONFIGURED",
        message: "The chat assistant is not configured on this server: set GEMINI_API_KEY or GROQ_API_KEY and restart.",
      });
      return;
    }

    const sse = startSse(res);
    const abort = new AbortController();
    sse.onClientClose(() => abort.abort());
    const emit = <E extends ChatEvent>(event: E["event"], data: E["data"]) => sse.send(event, data);

    try {
      await runChat({
        user: authedUser(req),
        message: body.message,
        history: body.history.slice(-HISTORY_LIMIT),
        model,
        emit,
        signal: abort.signal,
        modelName: model === chatModel ? (env.GEMINI_API_KEY ? env.GEMINI_MODEL : `groq:${env.GROQ_MODEL}`) : undefined,
      });
    } catch (err) {
      if (abort.signal.aborted) return; // client went away
      console.error("[chat] failed:", err);
      const { error, message } = describeChatError(err);
      emit("error", { error, message });
      emit("done", { steps: 0, stopReason: "error", ...(model === chatModel && env.GEMINI_API_KEY ? { model: env.GEMINI_MODEL } : {}) });
    } finally {
      sse.close();
    }
  });

  return router;
}
