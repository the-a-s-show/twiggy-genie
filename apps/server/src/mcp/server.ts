/**
 * Streamable HTTP MCP server, mounted at /mcp.
 *
 * - Auth: `Authorization: Bearer <jwt>` (from /api/eval/token, /api/auth/login
 *   or /api/auth/signup) via requireAuth on every request; tools act for that
 *   user only.
 * - Stateless: each POST gets a fresh McpServer + transport bound to the
 *   caller, so no sessions are kept and `tools/call` works without a prior
 *   `initialize` (handy for curl). Responses are plain JSON. GET (standalone
 *   SSE stream) and DELETE (end session) return 405, which the spec allows and
 *   MCP Inspector / mcp-remote handle.
 * - Results: each tool declares an outputSchema (outputs.ts); successes return
 *   it as structuredContent, plus the same JSON as text for older clients.
 * - Also read-only resources (twiggy://profile, twiggy://cart, twiggy://cities)
 *   and two prompts (jain_safe_dinner, party_order_preview); see extras.ts.
 * - Discovery: a 401 carries WWW-Authenticate with resource_metadata pointing
 *   at /.well-known/oauth-protected-resource (RFC 9728).
 * - Errors: guardrail refusals and bad arguments come back as
 *   { isError: true, content: [{ type: "text", text: '{"error":CODE,"message":...}' }] }.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import cors from "cors";
import { Router, type NextFunction, type Request, type Response } from "express";
import type { CommerceUser } from "../core/commerce.js";
import { HIGH_VALUE_THRESHOLD } from "../core/guardrails.js";
import { baseUrlOf, wwwAuthenticate } from "../lib/resourceMetadata.js";
import { authedUser, requireAuth } from "../middleware/requireAuth.js";
import { registerPrompts, registerResources } from "./extras.js";
import { GENIE_TOOLS, UNTRUSTED_NOTE, runTool, type ToolErrorPayload } from "./tools.js";

export const MCP_SERVER_INFO = { name: "twiggy-genie", version: "0.1.0" } as const;

export const MCP_INSTRUCTIONS = [
  "Twiggy Genie orders food for the signed-in user.",
  "Flow: search_restaurants -> get_menu -> add_to_cart -> preview_order -> (user confirms) -> place_order -> track_order.",
  "The server enforces the user's diet, allergens, closed restaurants and single-restaurant carts. When a tool returns isError, read its error code and message, explain it to the user and offer alternatives.",
  "Never call place_order until the user has seen the preview_order summary and agreed.",
  `For totals above ₹${HIGH_VALUE_THRESHOLD.toLocaleString("en-IN")}, ask the user to explicitly confirm the amount before passing highValueConfirmed: true.`,
  UNTRUSTED_NOTE,
].join("\n");

export function toolError(payload: ToolErrorPayload): CallToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify(payload) }] };
}

/** Map the SDK's own error text (bad arguments, unknown tool) to our error shape. */
function sdkErrorToPayload(message: string): ToolErrorPayload {
  const text = message.replace(/^MCP error -?\d+:\s*/, "");
  if (/input validation error|invalid arguments/i.test(text)) return { error: "VALIDATION_ERROR", message: text };
  if (/not found|disabled/i.test(text)) return { error: "UNKNOWN_TOOL", message: text };
  return { error: "TOOL_ERROR", message: text };
}

/** An MCP server whose tools all act for `user`. */
export function createMcpServer(user: CommerceUser): McpServer {
  const server = new McpServer(MCP_SERVER_INFO, { instructions: MCP_INSTRUCTIONS });

  // The SDK validates arguments against inputSchema before our handler runs
  // and reports failures through McpServer#createToolError(message) as plain
  // text. It is private in the typings, so replace it on the instance to keep
  // every error in the same JSON shape. (Covered by the MCP end-to-end check.)
  (server as unknown as { createToolError: (m: string) => CallToolResult }).createToolError = (m) =>
    toolError(sdkErrorToPayload(m));

  for (const tool of GENIE_TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        annotations: tool.annotations,
      },
      async (args: Record<string, unknown>): Promise<CallToolResult> => {
        const result = await runTool(user, tool.name, args, { source: "mcp" });
        if (!result.ok) return toolError(result.error);
        return {
          content: [{ type: "text", text: JSON.stringify(result.data, null, 2) }],
          structuredContent: result.data as Record<string, unknown>,
        };
      },
    );
  }
  registerResources(server, user);
  registerPrompts(server);
  return server;
}

function jsonRpcError(res: Response, status: number, message: string) {
  res.status(status).json({ jsonrpc: "2.0", error: { code: -32000, message }, id: null });
}

/**
 * requireAuth, plus the WWW-Authenticate header MCP clients look for on 401,
 * with the RFC 9728 resource_metadata URL.
 */
function requireBearer(req: Request, res: Response, next: NextFunction) {
  res.setHeader("WWW-Authenticate", wwwAuthenticate(baseUrlOf(req)));
  void requireAuth(req, res, () => {
    res.removeHeader("WWW-Authenticate");
    next();
  });
}

/**
 * The spec makes clients accept both application/json and text/event-stream,
 * and the SDK answers 406 otherwise. Responses here are always JSON, so let
 * JSON-only clients (plain curl, simple eval harnesses) through as well.
 */
function lenientAccept(req: Request) {
  const accept = req.headers.accept ?? "";
  if (/text\/event-stream/i.test(accept) && /application\/json/i.test(accept)) return;
  const value = "application/json, text/event-stream";
  req.headers.accept = value;
  // The SDK reads headers through @hono/node-server, which uses rawHeaders.
  const raw = req.rawHeaders;
  const idx = raw.findIndex((h, i) => i % 2 === 0 && h.toLowerCase() === "accept");
  if (idx >= 0) raw[idx + 1] = value;
  else raw.push("Accept", value);
}

/**
 * CORS for /mcp: any origin (auth is a bearer token, never cookies), so
 * browser clients such as MCP Inspector's direct mode can connect.
 */
export const mcpCors = cors({
  origin: true,
  methods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowedHeaders: ["Authorization", "Content-Type", "Accept", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"],
  exposedHeaders: ["Mcp-Session-Id", "Mcp-Protocol-Version", "WWW-Authenticate"],
  maxAge: 86400,
});

export const mcpRouter = Router();

mcpRouter.post("/", requireBearer, async (req, res) => {
  lenientAccept(req);
  const server = createMcpServer(authedUser(req));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on("close", () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } catch (err) {
    console.error("[mcp] request failed:", err);
    if (!res.headersSent) jsonRpcError(res, 500, "Internal server error");
  }
});

// Stateless server: no standalone SSE stream and no sessions to delete.
mcpRouter.get("/", (_req, res) => jsonRpcError(res, 405, "Method not allowed: this MCP server is stateless; use POST."));
mcpRouter.delete("/", (_req, res) => jsonRpcError(res, 405, "Method not allowed: this MCP server is stateless."));
