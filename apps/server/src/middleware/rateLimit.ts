/**
 * Fixed-window rate limiting, in memory (one server process; use a shared
 * store such as Redis if you run several). Configured per bucket from env as
 * "<max>/<window>", e.g. "30/1m". Sends RateLimit-* headers on every response
 * and Retry-After on 429.
 *
 * Buckets (src/lib/env.ts): auth (per IP), otp and chat (per user), mcp (per
 * bearer token, so each evaluator user gets its own allowance). POST
 * /api/eval/token is deliberately not limited.
 */
import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { audit } from "../lib/audit.js";

export interface RateRule {
  max: number;
  windowMs: number;
}

const UNIT_MS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000 };

/** "30/1m" -> { max: 30, windowMs: 60000 }. Throws on nonsense so misconfiguration fails at startup. */
export function parseRateRule(spec: string): RateRule {
  const m = /^\s*(\d+)\s*\/\s*(\d+)?\s*([smh])\s*$/i.exec(spec);
  if (!m) throw new Error(`Invalid rate limit "${spec}": use "<max>/<window>", e.g. "30/1m"`);
  const max = Number(m[1]);
  const windowMs = Number(m[2] ?? 1) * UNIT_MS[m[3].toLowerCase()];
  if (max < 1 || windowMs < 1000) throw new Error(`Invalid rate limit "${spec}": max must be ≥ 1 and window ≥ 1s`);
  return { max, windowMs };
}

export class FixedWindowLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(readonly rule: RateRule) {}

  /** Count one request for `key` and say whether it is allowed. */
  take(key: string, now = Date.now()): { allowed: boolean; remaining: number; resetAt: number } {
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.rule.windowMs };
      this.hits.set(key, entry);
    }
    entry.count++;
    if (this.hits.size > 50_000) this.sweep(now);
    return { allowed: entry.count <= this.rule.max, remaining: Math.max(0, this.rule.max - entry.count), resetAt: entry.resetAt };
  }

  sweep(now = Date.now()) {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}

/** Stable, non-reversible key for a bearer token (never keep raw tokens in memory maps or logs). */
export const tokenKey = (token: string) => `tok:${createHash("sha256").update(token).digest("hex").slice(0, 32)}`;

export function bearerOf(req: Request): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? "");
  return m ? m[1] : null;
}

export const keyByIp = (req: Request) => `ip:${req.ip ?? req.socket.remoteAddress ?? "unknown"}`;
/** After requireAuth: per user; otherwise per IP. */
export const keyByUser = (req: Request) => (req.user ? `user:${req.user.id}` : keyByIp(req));
/** Per bearer token when present (each MCP client/evaluator user), else per IP. */
export const keyByToken = (req: Request) => {
  const t = bearerOf(req);
  return t ? tokenKey(t) : keyByIp(req);
};

export function rateLimit(opts: {
  bucket: string;
  rule: RateRule;
  enabled?: boolean;
  key: (req: Request) => string;
  /** Only count requests this returns true for (default: all). */
  when?: (req: Request) => boolean;
  /** Body for 429 (JSON-RPC for /mcp). */
  reject?: (res: Response, retryAfterSec: number) => void;
}) {
  const limiter = new FixedWindowLimiter(opts.rule);
  const sweeper = setInterval(() => limiter.sweep(), Math.max(opts.rule.windowMs, 60_000));
  sweeper.unref();

  const middleware = (req: Request, res: Response, next: NextFunction) => {
    if (opts.enabled === false || req.method === "OPTIONS" || (opts.when && !opts.when(req))) return next();
    const key = opts.key(req);
    const { allowed, remaining, resetAt } = limiter.take(key);
    const resetSec = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
    res.setHeader("RateLimit-Limit", String(opts.rule.max));
    res.setHeader("RateLimit-Remaining", String(remaining));
    res.setHeader("RateLimit-Reset", String(resetSec));
    if (allowed) return next();

    res.setHeader("Retry-After", String(resetSec));
    // The key is an IP, a user id or a token hash: never the token itself.
    audit({ event: "rate_limited", bucket: opts.bucket, key, path: req.originalUrl.split("?")[0] });
    if (opts.reject) opts.reject(res, resetSec);
    else res.status(429).json({ error: "RATE_LIMITED", message: `Too many requests. Try again in ${resetSec} s.` });
  };
  return Object.assign(middleware, { limiter });
}
