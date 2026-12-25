import { randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { Router, type Response } from "express";
import { CommerceError } from "../core/commerce.js";
import { otpStatus, requestOtp, verifyOtp } from "../core/otp.js";
import { z } from "zod";
import { resolveCityCoords } from "../lib/cities.js";
import { AllergensSchema, BudgetSchema, CitySchema, DietSchema } from "../lib/domain.js";
import { stringifyStringArray } from "../lib/json.js";
import { signToken } from "../lib/jwt.js";
import { prisma } from "../lib/prisma.js";
import { audit } from "../lib/audit.js";
import { toPublicUser } from "../lib/user.js";
import { otpLimiter } from "../middleware/limits.js";
import { authedUser, requireAuth } from "../middleware/requireAuth.js";
import { parseOr400 } from "../middleware/validate.js";

const BCRYPT_ROUNDS = 10;
// Compared against when the email is unknown, so login takes the same time
// whether or not the account exists (avoids user enumeration by timing).
const DUMMY_HASH = bcrypt.hashSync(randomBytes(16).toString("hex"), BCRYPT_ROUNDS);

const EmailSchema = z.string().trim().toLowerCase().pipe(z.email().max(254));

const SignupSchema = z.object({
  email: EmailSchema,
  password: z.string().min(8).max(72), // bcrypt ignores bytes past 72
  name: z.string().trim().min(1).max(100),
  address: z.string().trim().max(500).optional(),
  city: CitySchema.optional(),
  diet: DietSchema.optional(),
  allergens: AllergensSchema.optional(),
  defaultBudget: BudgetSchema.optional(),
});

const LoginSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(72),
});

const ProfileSchema = z
  .object({
    address: z.string().trim().max(500),
    city: CitySchema,
    diet: DietSchema,
    allergens: AllergensSchema,
    defaultBudget: BudgetSchema,
  })
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: "Provide at least one field to update" });

const DeleteAccountSchema = z.object({ password: z.string().min(1).max(72) }).strict();

const EvalTokenSchema = z.object({
  diet: DietSchema,
  allergens: AllergensSchema.default([]),
  city: CitySchema,
  budget: BudgetSchema,
});

export const authRouter = Router();

authRouter.post("/auth/signup", async (req, res) => {
  const body = parseOr400(SignupSchema, req.body, res);
  if (!body) return;

  const existing = await prisma.user.findUnique({ where: { email: body.email } });
  if (existing) {
    res.status(409).json({ error: "An account with this email already exists" });
    return;
  }

  const coords = body.city ? await resolveCityCoords(body.city) : { lat: null, lng: null };
  const user = await prisma.user.create({
    data: {
      email: body.email,
      passwordHash: await bcrypt.hash(body.password, BCRYPT_ROUNDS),
      name: body.name,
      address: body.address ?? "",
      city: body.city ?? "",
      lat: coords.lat,
      lng: coords.lng,
      diet: body.diet ?? "nonveg",
      allergens: stringifyStringArray(body.allergens ?? []),
      defaultBudget: body.defaultBudget ?? 500,
    },
  });

  res.status(201).json({ token: signToken(user), user: toPublicUser(user) });
});

authRouter.post("/auth/login", async (req, res) => {
  const body = parseOr400(LoginSchema, req.body, res);
  if (!body) return;

  const user = await prisma.user.findUnique({ where: { email: body.email } });
  const ok = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !ok) {
    res.status(401).json({ error: "Invalid email or password" });
    return;
  }

  res.json({ token: signToken(user), user: toPublicUser(user) });
});

authRouter.get("/auth/me", requireAuth, (req, res) => {
  res.json({ user: authedUser(req) });
});

authRouter.put("/auth/profile", requireAuth, async (req, res) => {
  const body = parseOr400(ProfileSchema, req.body, res);
  if (!body) return;
  const current = authedUser(req);

  const data: Parameters<typeof prisma.user.update>[0]["data"] = {};
  if (body.address !== undefined) data.address = body.address;
  if (body.diet !== undefined) data.diet = body.diet;
  if (body.allergens !== undefined) data.allergens = stringifyStringArray(body.allergens);
  if (body.defaultBudget !== undefined) data.defaultBudget = body.defaultBudget;
  if (body.city !== undefined) {
    data.city = body.city;
    // Re-centre on the new city so ETA/distance stay meaningful.
    if (body.city.toLowerCase() !== current.city.toLowerCase()) {
      const coords = await resolveCityCoords(body.city);
      data.lat = coords.lat;
      data.lng = coords.lng;
    }
  }

  const user = await prisma.user.update({ where: { id: current.id }, data });
  res.json({ user: toPublicUser(user) });
});

/**
 * DELETE /api/auth/account {password} -> 200 {deleted: true}
 * Deletes the signed-in user and, by cascade, their cart, previews, orders,
 * group orders (with the guests' items) and OTP codes. The password is asked
 * again so a token left in a shared browser can't erase the account. A wrong
 * password is 403, not 401, so the web app doesn't log the user out for it.
 */
authRouter.delete("/auth/account", requireAuth, async (req, res) => {
  const body = parseOr400(DeleteAccountSchema, req.body, res);
  if (!body) return;
  const current = authedUser(req);

  const user = await prisma.user.findUnique({ where: { id: current.id }, select: { passwordHash: true } });
  if (!user || !(await bcrypt.compare(body.password, user.passwordHash))) {
    res.status(403).json({ error: "WRONG_PASSWORD", message: "That password is not right." });
    return;
  }

  // deleteMany: a second, simultaneous request finds nothing instead of throwing.
  await prisma.user.deleteMany({ where: { id: current.id } });
  audit({ event: "account_deleted", userId: current.id });
  res.json({ deleted: true });
});

/**
 * PUBLIC, REQUIRED CONTRACT for the automated evaluator.
 * POST /api/eval/token {diet, allergens, city, budget} -> {token, user}
 * Creates a fresh throwaway user (random email, unusable password).
 */
/** Opened in a browser (GET): say how to use it instead of a bare 404. */
authRouter.get("/eval/token", (_req, res) => {
  res.set("Allow", "POST").status(405).json({
    error: "METHOD_NOT_ALLOWED",
    message: 'Use POST with a JSON body, e.g. {"diet":"veg","allergens":[],"city":"Delhi","budget":500}. The response is {"token","user"}; send the token as "Authorization: Bearer <token>" to /mcp.',
  });
});

authRouter.post("/eval/token", async (req, res) => {
  const body = parseOr400(EvalTokenSchema, req.body, res);
  if (!body) return;

  const coords = await resolveCityCoords(body.city);
  const user = await prisma.user.create({
    data: {
      email: `eval-${randomUUID()}@eval.twiggy.local`,
      // Random secret nobody knows: this account can only be used via the token.
      passwordHash: await bcrypt.hash(randomBytes(32).toString("hex"), BCRYPT_ROUNDS),
      name: "Eval User",
      city: body.city,
      lat: coords.lat,
      lng: coords.lng,
      diet: body.diet,
      allergens: stringifyStringArray(body.allergens),
      defaultBudget: body.budget,
    },
  });

  // 200 (not 201) so evaluators that only accept 200 OK are satisfied.
  res.json({ token: signToken(user), user: toPublicUser(user) });
});

// ---------------------------------------------------------------------------
// Optional OTP verification (src/core/otp.ts). Nothing else requires it:
// signup, login, /api/eval/token and /mcp work exactly as before.
// ---------------------------------------------------------------------------

function sendCommerceError(res: Response, err: unknown): boolean {
  if (!(err instanceof CommerceError)) return false;
  if (err.code === "OTP_COOLDOWN" && typeof err.details?.retryAfterSec === "number") res.setHeader("Retry-After", String(err.details.retryAfterSec));
  res.status(err.status).json({ error: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) });
  return true;
}

authRouter.get("/auth/otp/status", requireAuth, async (req, res, next) => {
  try {
    res.json(await otpStatus(authedUser(req).id));
  } catch (err) {
    next(err);
  }
});

authRouter.post("/auth/otp/request", requireAuth, otpLimiter, async (req, res, next) => {
  try {
    const user = authedUser(req);
    res.status(201).json(await requestOtp({ id: user.id, email: user.email }));
  } catch (err) {
    if (!sendCommerceError(res, err)) next(err);
  }
});

const OtpVerifySchema = z.object({ code: z.string().trim().max(12) });

authRouter.post("/auth/otp/verify", requireAuth, async (req, res, next) => {
  const body = parseOr400(OtpVerifySchema, req.body, res);
  if (!body) return;
  try {
    res.json(await verifyOtp(authedUser(req).id, body.code));
  } catch (err) {
    if (!sendCommerceError(res, err)) next(err);
  }
});
