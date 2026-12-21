import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { corsOrigins } from "./lib/env.js";
import { mcpCors, mcpRouter } from "./mcp/server.js";
import { apiRouter } from "./routes/api.js";
import { authRouter } from "./routes/auth.js";
import { createChatRouter, type ModelProvider } from "./routes/chat.js";

export interface AppOptions {
  /** Chat model override (tests); defaults to Gemini when GEMINI_API_KEY is set. */
  chatModel?: ModelProvider;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  app.disable("x-powered-by");
  // /mcp takes bearer tokens from any origin (MCP Inspector, other clients);
  // the REST API stays limited to CORS_ORIGIN.
  const apiCors = cors({ origin: corsOrigins });
  app.use((req, res, next) => (req.path === "/mcp" || req.path.startsWith("/mcp/") ? mcpCors : apiCors)(req, res, next));
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  app.use("/api", authRouter);
  app.use("/api", apiRouter);
  app.use("/api", createChatRouter(options.chatModel));
  app.use("/mcp", mcpRouter);

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err?.type === "entity.parse.failed") {
      res.status(400).json({ error: "Malformed JSON body" });
      return;
    }
    if (err?.type === "entity.too.large") {
      res.status(413).json({ error: "Request body too large" });
      return;
    }
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(errorHandler);

  return app;
}
