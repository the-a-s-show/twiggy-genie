/**
 * Structured security audit log: one JSON line per event on stdout, e.g.
 *
 *   {"type":"security_audit","event":"guardrail_block","code":"DIET_CONFLICT","tool":"add_to_cart","source":"chat","userId":"…","ts":"…"}
 *
 * Covers guardrail refusals, place_order attempts, rate-limit hits and OTP
 * lockouts. Everything is passed through `redact()` first, so tokens,
 * passwords, OTP codes and API keys never reach the log. AUDIT_LOG=off
 * silences it (the eval runner does, to keep its output readable).
 */

/** Codes worth an audit line when a tool or gate refuses. */
export const AUDITED_GUARDRAIL_CODES = new Set([
  "DIET_CONFLICT",
  "ALLERGEN_CONFLICT",
  "RESTAURANT_CLOSED",
  "CLARIFY_FIRST",
  "HIGH_VALUE_CONFIRMATION_REQUIRED",
  "USER_CONFIRMATION_REQUIRED",
  "CART_CHANGED",
  "CART_SNAPSHOT_INVALID",
]);

export type AuditSource = "chat" | "mcp" | "api";

export type AuditEvent =
  | { event: "guardrail_block"; code: string; tool?: string; source: AuditSource; userId?: string; message?: string }
  | {
      event: "place_order_attempt";
      outcome: "placed" | "refused";
      code?: string;
      source: AuditSource;
      userId?: string;
      confirmationId?: string;
      totalAmount?: number;
      highValueConfirmed?: boolean;
    }
  | { event: "rate_limited"; bucket: string; key: string; path: string }
  | { event: "otp_requested" | "otp_verified" | "otp_failed" | "otp_locked"; userId: string; attemptsLeft?: number }
  | { event: "account_deleted"; userId: string };

const SECRET_KEY = /(pass(word)?|secret|token|authori[sz]ation|cookie|api[-_]?key|otp|code_?hash|devOtpHint|^code$)/i;
const SECRET_VALUE: [RegExp, string][] = [
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redacted]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g, "[redacted-jwt]"],
  [/\bAIza[0-9A-Za-z_-]{20,}/g, "[redacted-key]"],
  [/\bsk-[A-Za-z0-9_-]{16,}/g, "[redacted-key]"],
];

/**
 * Deep-copy `value` with secrets removed: keys that name a secret are replaced,
 * and strings that look like a JWT, bearer header or API key are masked.
 * Guardrail `code`s survive because they are passed in the "code" key of the
 * event itself, which is allowed below.
 */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[truncated]";
  if (typeof value === "string") {
    let s = value;
    for (const [re, rep] of SECRET_VALUE) s = s.replace(re, rep);
    return s.length > 300 ? `${s.slice(0, 299)}…` : s;
  }
  if (Array.isArray(value)) return value.slice(0, 20).map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? "[redacted]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

/** Keep enough of an id to correlate log lines, not enough to reuse it. */
export const maskId = (id: string | undefined) => (id ? (id.length > 8 ? `${id.slice(0, 4)}…${id.slice(-4)}` : "…") : undefined);

let sink: (line: string) => void = (line) => process.stdout.write(`${line}\n`);
let enabled = process.env.AUDIT_LOG !== "off";

/** Tests: capture lines instead of printing (returns a restore function). */
export function captureAudit(lines: string[]): () => void {
  const prev = { sink, enabled };
  sink = (l) => lines.push(l);
  enabled = true;
  return () => {
    sink = prev.sink;
    enabled = prev.enabled;
  };
}

export function setAuditEnabled(on: boolean) {
  enabled = on;
}

export function audit(e: AuditEvent): void {
  if (!enabled) return;
  try {
    // "code" is the guardrail code here, not a secret: lift it out before redaction.
    const { code, ...rest } = e as AuditEvent & { code?: string };
    const safe = redact(rest) as Record<string, unknown>;
    sink(JSON.stringify({ type: "security_audit", ...safe, ...(code ? { code } : {}), ts: new Date().toISOString() }));
  } catch {
    // Auditing must never break a request.
  }
}

/** Audit a tool/gate result: guardrail refusals and every place_order attempt. */
export function auditToolResult(opts: {
  tool: string;
  source: AuditSource;
  userId: string;
  args: unknown;
  ok: boolean;
  errorCode?: string;
  message?: string;
  data?: unknown;
}): void {
  const { tool, source, userId, ok, errorCode } = opts;
  if (!ok && errorCode && AUDITED_GUARDRAIL_CODES.has(errorCode)) {
    audit({ event: "guardrail_block", code: errorCode, tool, source, userId, message: opts.message?.slice(0, 200) });
  }
  if (tool === "place_order") {
    const args = (opts.args ?? {}) as { confirmationId?: unknown; highValueConfirmed?: unknown };
    const order = (opts.data as { order?: { totalAmount?: number } } | undefined)?.order;
    audit({
      event: "place_order_attempt",
      outcome: ok ? "placed" : "refused",
      ...(errorCode ? { code: errorCode } : {}),
      source,
      userId,
      confirmationId: maskId(typeof args.confirmationId === "string" ? args.confirmationId : undefined),
      highValueConfirmed: args.highValueConfirmed === true || args.highValueConfirmed === "true",
      ...(order?.totalAmount !== undefined ? { totalAmount: order.totalAmount } : {}),
    });
  }
}
