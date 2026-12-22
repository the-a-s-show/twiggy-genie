/** The app's rate limiters, configured from env (see src/lib/env.ts). */
import type { Response } from "express";
import { env } from "../lib/env.js";
import { keyByIp, keyByToken, keyByUser, parseRateRule, rateLimit } from "./rateLimit.js";

const enabled = env.RATE_LIMIT_ENABLED;

/** Mutating /api/auth/* calls (signup, login, profile, OTP) per client IP. GET /api/auth/me is not counted. */
export const authLimiter = rateLimit({
  bucket: "auth",
  rule: parseRateRule(env.RATE_LIMIT_AUTH),
  enabled,
  key: keyByIp,
  when: (req) => req.method !== "GET",
});

/** OTP codes per user, on top of the auth limit. */
export const otpLimiter = rateLimit({ bucket: "otp", rule: parseRateRule(env.RATE_LIMIT_OTP), enabled, key: keyByUser });

/** Chat turns and transcriptions per user: each one costs model calls. */
export const chatLimiter = rateLimit({ bucket: "chat", rule: parseRateRule(env.RATE_LIMIT_CHAT), enabled, key: keyByUser });

/** /mcp per bearer token. JSON-RPC error body so MCP clients can show it. */
export const mcpLimiter = rateLimit({
  bucket: "mcp",
  rule: parseRateRule(env.RATE_LIMIT_MCP),
  enabled,
  key: keyByToken,
  reject: (res: Response, retryAfterSec: number) =>
    res.status(429).json({ jsonrpc: "2.0", error: { code: -32000, message: `Rate limit exceeded. Retry in ${retryAfterSec} s.` }, id: null }),
});
