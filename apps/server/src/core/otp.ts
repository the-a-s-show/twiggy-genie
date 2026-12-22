/**
 * Optional one-time-code verification. Never required for signup, login,
 * POST /api/eval/token or /mcp; a verified account just shows a badge.
 *
 * - 6-digit code from crypto.randomInt; only HMAC-SHA256(key, "<challengeId>:<code>")
 *   is stored, compared in constant time.
 * - Valid 5 minutes, at most 5 attempts, single use. A new request replaces
 *   any open code. Requests are also rate limited per user (RATE_LIMIT_OTP).
 * - No SMS or email provider is wired in: outside production the response
 *   carries `devOtpHint` so local demos work; in production the request is
 *   refused (OTP_DELIVERY_NOT_CONFIGURED) rather than issuing a code nobody receives.
 */
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { audit } from "../lib/audit.js";
import { env } from "../lib/env.js";
import { prisma } from "../lib/prisma.js";
import { CommerceError } from "./commerce.js";

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
/** Minimum gap between two codes for one user. */
export const OTP_RESEND_COOLDOWN_MS = 30 * 1000;

/** Separate key from the JWT key, derived from the same secret. */
const otpKey = () => createHmac("sha256", env.JWT_SECRET).update("twiggy-otp-v1").digest();

export const generateOtpCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

export function hashOtp(challengeId: string, code: string, key: Buffer = otpKey()): string {
  return createHmac("sha256", key).update(`${challengeId}:${code}`).digest("hex");
}

export function otpMatches(challengeId: string, code: string, storedHash: string, key: Buffer = otpKey()): boolean {
  const a = Buffer.from(hashOtp(challengeId, code, key), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

const devHints = () => env.NODE_ENV !== "production";

function maskEmail(email: string): string {
  const [local, domain = ""] = email.split("@");
  return `${local.slice(0, 1)}${"*".repeat(Math.max(1, Math.min(local.length - 1, 6)))}@${domain}`;
}

export async function otpStatus(userId: string) {
  const verified = await prisma.otpChallenge.findFirst({
    where: { userId, verifiedAt: { not: null } },
    orderBy: { verifiedAt: "desc" },
    select: { verifiedAt: true },
  });
  return { verified: !!verified, verifiedAt: verified?.verifiedAt?.toISOString() ?? null };
}

export async function requestOtp(user: { id: string; email: string }, now = new Date()) {
  if (!devHints()) {
    throw new CommerceError(
      "OTP_DELIVERY_NOT_CONFIGURED",
      "One-time codes need an SMS or email provider, which this server does not have. OTP is optional; everything else works without it.",
      503,
    );
  }
  const last = await prisma.otpChallenge.findFirst({ where: { userId: user.id }, orderBy: { createdAt: "desc" } });
  if (last && now.getTime() - last.createdAt.getTime() < OTP_RESEND_COOLDOWN_MS) {
    const wait = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now.getTime() - last.createdAt.getTime())) / 1000);
    throw new CommerceError("OTP_COOLDOWN", `Please wait ${wait} s before asking for another code.`, 429, { retryAfterSec: wait });
  }

  const code = generateOtpCode();
  const challenge = await prisma.$transaction(async (tx) => {
    // One open code at a time: retire older ones.
    await tx.otpChallenge.updateMany({ where: { userId: user.id, consumedAt: null }, data: { consumedAt: now } });
    const created = await tx.otpChallenge.create({
      data: { userId: user.id, codeHash: "pending", expiresAt: new Date(now.getTime() + OTP_TTL_MS) },
    });
    // The hash binds the code to this challenge id, so it is set once the id exists.
    return tx.otpChallenge.update({ where: { id: created.id }, data: { codeHash: hashOtp(created.id, code) } });
  });
  audit({ event: "otp_requested", userId: user.id });

  return {
    sent: true,
    channel: "email" as const,
    to: maskEmail(user.email),
    expiresAt: challenge.expiresAt.toISOString(),
    maxAttempts: OTP_MAX_ATTEMPTS,
    ...(devHints() ? { devOtpHint: code, note: "Development only: no email is sent; use devOtpHint." } : {}),
  };
}

export async function verifyOtp(userId: string, rawCode: unknown, now = new Date()) {
  const code = String(rawCode ?? "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(code)) throw new CommerceError("VALIDATION_ERROR", "Enter the 6-digit code.", 400);

  const challenge = await prisma.otpChallenge.findFirst({ where: { userId, consumedAt: null }, orderBy: { createdAt: "desc" } });
  if (!challenge) throw new CommerceError("OTP_NOT_FOUND", "No active code. Ask for a new one.", 404);
  if (challenge.expiresAt.getTime() <= now.getTime()) {
    await prisma.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: now } });
    throw new CommerceError("OTP_EXPIRED", "That code has expired. Ask for a new one.", 410);
  }

  // Count the attempt first, atomically, so parallel guesses can't exceed the limit.
  const counted = await prisma.otpChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) {
    await prisma.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: now } });
    audit({ event: "otp_locked", userId });
    throw new CommerceError("OTP_LOCKED", "Too many wrong codes. Ask for a new one.", 429);
  }
  const attemptsUsed = challenge.attempts + 1;

  if (!otpMatches(challenge.id, code, challenge.codeHash)) {
    const attemptsLeft = Math.max(0, OTP_MAX_ATTEMPTS - attemptsUsed);
    if (attemptsLeft === 0) {
      await prisma.otpChallenge.updateMany({ where: { id: challenge.id, consumedAt: null }, data: { consumedAt: now } });
      audit({ event: "otp_locked", userId });
      throw new CommerceError("OTP_LOCKED", "Too many wrong codes. Ask for a new one.", 429);
    }
    audit({ event: "otp_failed", userId, attemptsLeft });
    throw new CommerceError("OTP_INVALID", `That code is not right. ${attemptsLeft} attempt${attemptsLeft === 1 ? "" : "s"} left.`, 400, { attemptsLeft });
  }

  // Single use: only one request can consume it.
  const consumed = await prisma.otpChallenge.updateMany({
    where: { id: challenge.id, consumedAt: null },
    data: { consumedAt: now, verifiedAt: now },
  });
  if (consumed.count !== 1) throw new CommerceError("OTP_NOT_FOUND", "That code was already used. Ask for a new one.", 409);
  audit({ event: "otp_verified", userId });
  return { verified: true, verifiedAt: now.toISOString() };
}
