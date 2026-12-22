import type { NextFunction, Request, Response } from "express";
import { verifyToken } from "../lib/jwt.js";
import { prisma } from "../lib/prisma.js";
import { toPublicUser, type PublicUser } from "../lib/user.js";

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: PublicUser;
    }
  }
}

/**
 * Verifies `Authorization: Bearer <jwt>`, loads the user from the DB (so
 * deleted users are rejected even with a still-valid token) and attaches
 * it to `req.user`.
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) {
    res.status(401).json({ error: "Missing or malformed Authorization header" });
    return;
  }

  let userId: string;
  try {
    userId = verifyToken(match[1]).sub;
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
    return;
  }

  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) {
    res.status(401).json({ error: "User no longer exists" });
    return;
  }

  req.user = toPublicUser(user);
  next();
}

/** Narrowing helper for handlers mounted behind requireAuth. */
export function authedUser(req: Request): PublicUser {
  if (!req.user) throw new Error("authedUser() used on a route without requireAuth");
  return req.user;
}
