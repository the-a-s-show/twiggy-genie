import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(3001),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
  JWT_EXPIRES_IN: z.string().default("7d"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  /**
   * Optional: a built web app (apps/web/dist) to serve from this server, so one
   * container answers the app, /api, /mcp and /.well-known (see the root
   * Dockerfile). Unset in development and in docker-compose, where Vite or
   * nginx serves the app.
   */
  WEB_DIST_DIR: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined)),
  /** Optional: without it the server runs and POST /api/chat answers 503. */
  GEMINI_API_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined)),
  GEMINI_MODEL: z.string().min(1).default("gemini-3.8-flash"),
  /** Comma list tried in order when GEMINI_MODEL is out of quota, overloaded or retired. */
  GEMINI_FALLBACK_MODELS: z
    .string()
    .default("gemini-3.1-flash-lite,gemini-3.5-flash")
    .transform((v) => v.split(",").map((m) => m.trim()).filter(Boolean)),
  /**
   * Optional second provider: Groq (OpenAI-compatible). Tried when every
   * Gemini model is out of quota, overloaded or stalled, or used alone when
   * GEMINI_API_KEY is unset.
   */
  GROQ_API_KEY: z
    .string()
    .optional()
    .transform((v) => (v && v.trim() ? v.trim() : undefined)),
  GROQ_MODEL: z.string().min(1).default("openai/gpt-oss-120b"),
  /** Speech-to-text fallback for voice input when Gemini can't transcribe. */
  GROQ_TRANSCRIBE_MODEL: z.string().min(1).default("whisper-large-v3-turbo"),
  /** A model call that sends nothing for this long is cancelled and the next model is tried. */
  GEMINI_STALL_TIMEOUT_SEC: z.coerce.number().positive().max(600).default(20),

  // --- Security ----------------------------------------------------------
  /** Express "trust proxy": set to 1 (or a subnet) behind nginx/a load balancer so rate limits see client IPs. */
  TRUST_PROXY: z.string().optional(),
  /** Set to "false" to switch off rate limiting (e.g. load tests). */
  RATE_LIMIT_ENABLED: z
    .string()
    .default("true")
    .transform((v) => !/^(false|0|off|no)$/i.test(v.trim())),
  /** "<max>/<window>", window in s, m or h. Mutating /api/auth/* requests per client IP. */
  RATE_LIMIT_AUTH: z.string().default("50/15m"),
  /** OTP codes requested per user. */
  RATE_LIMIT_OTP: z.string().default("5/15m"),
  /** /api/chat and /api/transcribe turns per user. */
  RATE_LIMIT_CHAT: z.string().default("30/1m"),
  /** /mcp requests per bearer token (per IP without one). Generous so evaluators are never throttled. */
  RATE_LIMIT_MCP: z.string().default("600/1m"),
  /** Structured security audit lines on stdout: "on" (default) or "off". */
  AUDIT_LOG: z.enum(["on", "off"]).default("on"),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment configuration:");
  for (const issue of parsed.error.issues) {
    console.error(`  ${issue.path.join(".")}: ${issue.message}`);
  }
  process.exit(1);
}

if (parsed.data.NODE_ENV === "production" && parsed.data.JWT_SECRET.startsWith("change-me")) {
  console.error("Refusing to start in production with the example JWT_SECRET.");
  process.exit(1);
}

export const env = parsed.data;
export const corsOrigins = env.CORS_ORIGIN.split(",").map((o) => o.trim()).filter(Boolean);
