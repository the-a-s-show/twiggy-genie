import jwt, { type SignOptions } from "jsonwebtoken";
import { env } from "./env.js";

const ALGORITHM = "HS256" as const;
const ISSUER = "twiggy-genie";

export interface TokenClaims {
  sub: string;
  email: string;
}

export function signToken(user: { id: string; email: string }): string {
  return jwt.sign({ email: user.email }, env.JWT_SECRET, {
    algorithm: ALGORITHM,
    subject: user.id,
    issuer: ISSUER,
    expiresIn: env.JWT_EXPIRES_IN as SignOptions["expiresIn"],
  });
}

/** Throws if the token is invalid, expired, or signed with another algorithm. */
export function verifyToken(token: string): TokenClaims {
  const payload = jwt.verify(token, env.JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: ISSUER,
  });
  if (typeof payload === "string" || typeof payload.sub !== "string") {
    throw new Error("Malformed token payload");
  }
  return { sub: payload.sub, email: String(payload.email ?? "") };
}
