/**
 * Defense-in-depth headers for every API response. The API only serves JSON
 * and SSE, so it is never meant to be framed, sniffed or to leak referrers.
 * (The web container's nginx sets the page headers; see apps/web/nginx.conf.)
 */
import type { NextFunction, Request, Response } from "express";

export function securityHeaders(_req: Request, res: Response, next: NextFunction) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Resource-Policy", "same-site");
  next();
}
