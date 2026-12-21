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
 *   done          { steps, stopReason }         always last
 *
 * Without GEMINI_API_KEY the route answers 503 { error: "LLM_NOT_CONFIGURED" }
 * before any streaming starts.
 */
import { Router } from "express";
import { z } from "zod";
import { runChat, type ChatEvent, type ChatModel } from "../chat/agent.js";
import { createGeminiModel } from "../chat/gemini.js";
import { env } from "../lib/env.js";
import { startSse } from "../lib/sse.js";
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

let geminiModel: ChatModel | null = null;
export const defaultModelProvider: ModelProvider = () => {
  if (!env.GEMINI_API_KEY) return null;
  geminiModel ??= createGeminiModel(env.GEMINI_API_KEY, env.GEMINI_MODEL);
  return geminiModel;
};

export function createChatRouter(getModel: ModelProvider = defaultModelProvider) {
  const router = Router();

  router.post("/chat", requireAuth, async (req, res) => {
    const body = parseOr400(ChatBody, req.body, res);
    if (!body) return;

    const model = getModel();
    if (!model) {
      res.status(503).json({
        error: "LLM_NOT_CONFIGURED",
        message: "The chat assistant is not configured on this server: set GEMINI_API_KEY and restart.",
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
      });
    } catch (err) {
      if (abort.signal.aborted) return; // client went away
      console.error("[chat] failed:", err);
      emit("error", { error: "LLM_ERROR", message: "The assistant ran into a problem. Please try again." });
      emit("done", { steps: 0, stopReason: "error" });
    } finally {
      sse.close();
    }
  });

  return router;
}
