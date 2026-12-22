import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import { corsOrigins, env } from "./lib/env.js";
import { MCP_PROTECTED_RESOURCE_PATH, PROTECTED_RESOURCE_PATH, baseUrlOf, protectedResourceMetadata } from "./lib/resourceMetadata.js";
import { mcpCors, mcpRouter } from "./mcp/server.js";
import { apiRouter } from "./routes/api.js";
import { authRouter } from "./routes/auth.js";
import { createChatRouter, type ModelProvider } from "./routes/chat.js";
import { authLimiter, mcpLimiter } from "./middleware/limits.js";
import { securityHeaders } from "./middleware/securityHeaders.js";

export interface AppOptions {
  /** Chat model override (tests); defaults to Gemini when GEMINI_API_KEY is set. */
  chatModel?: ModelProvider;
}

export function createApp(options: AppOptions = {}) {
  const app = express();
  app.disable("x-powered-by");
  // Behind nginx / a load balancer, TRUST_PROXY=1 makes req.ip the client's
  // address (for rate limits) and req.protocol https (for RFC 9728 URLs).
  if (env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY === "true" ? true : env.TRUST_PROXY);
  app.use(securityHeaders);
  // /mcp takes bearer tokens from any origin (MCP Inspector, other clients);
  // the REST API stays limited to CORS_ORIGIN.
  const apiCors = cors({ origin: corsOrigins });
  const openCors = (path: string) => path === "/mcp" || path.startsWith("/mcp/") || path.startsWith("/.well-known/");
  app.use((req, res, next) => (openCors(req.path) ? mcpCors : apiCors)(req, res, next));
  app.use(express.json({ limit: "100kb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  // RFC 9728 discovery for MCP clients (public; the 401 from /mcp points here).
  app.get([PROTECTED_RESOURCE_PATH, MCP_PROTECTED_RESOURCE_PATH], (req, res) => {
    res.json(protectedResourceMetadata(baseUrlOf(req)));
  });

  app.use("/api/auth", authLimiter);
  app.use("/api", authRouter);
  app.use("/api", apiRouter);
  app.use("/api", createChatRouter(options.chatModel));
  app.use("/mcp", mcpLimiter, mcpRouter);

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
