/**
 * OAuth 2.0 Protected Resource Metadata (RFC 9728) for the MCP endpoint, so
 * MCP clients that get a 401 can discover how to authenticate. This server has
 * no OAuth authorization server: tokens are plain bearer JWTs from
 * POST /api/eval/token (or /api/auth/login), which the metadata documents.
 */
import type { Request } from "express";

export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
/** RFC 9728 §3.1: metadata for a resource with a path lives at the well-known URI plus that path. */
export const MCP_PROTECTED_RESOURCE_PATH = `${PROTECTED_RESOURCE_PATH}/mcp`;

/** Origin the client used to reach us (honours X-Forwarded-* only when Express is told to trust the proxy). */
export function baseUrlOf(req: Request): string {
  return `${req.protocol}://${req.get("host") ?? "localhost"}`;
}

export function protectedResourceMetadata(baseUrl: string) {
  const base = baseUrl.replace(/\/+$/, "");
  return {
    resource: `${base}/mcp`,
    resource_name: "Twiggy Genie MCP server",
    bearer_methods_supported: ["header"],
    // No authorization_servers: there is no OAuth server; get a token from the eval contract instead.
    documentation:
      `Send "Authorization: Bearer <token>". Get a token with POST ${base}/api/eval/token ` +
      `and body {"diet","allergens","city","budget"} (or POST ${base}/api/auth/login).`,
  };
}

/** WWW-Authenticate value for 401s from /mcp (RFC 6750 + RFC 9728 §5.1). */
export function wwwAuthenticate(baseUrl: string): string {
  return `Bearer realm="twiggy-genie", resource_metadata="${baseUrl.replace(/\/+$/, "")}${PROTECTED_RESOURCE_PATH}"`;
}
