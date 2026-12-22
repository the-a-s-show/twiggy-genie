import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { audit, auditToolResult, captureAudit, maskId, redact } from "./audit.js";

describe("redact", () => {
  it("drops secret keys and masks secret-looking values", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNDUifQ.c2lnbmF0dXJlLXBhcnQ";
    const out = redact({
      password: "hunter2",
      token: "abc",
      headers: { authorization: "Bearer xyz" },
      devOtpHint: "123456",
      note: `user sent ${jwt} and Bearer abc.def and AIzaSyA1234567890abcdefghijklmn`,
      nested: { apiKey: "k", ok: 1 },
    }) as Record<string, any>;
    assert.equal(out.password, "[redacted]");
    assert.equal(out.token, "[redacted]");
    assert.equal(out.headers.authorization, "[redacted]");
    assert.equal(out.devOtpHint, "[redacted]");
    assert.equal(out.nested.apiKey, "[redacted]");
    assert.equal(out.nested.ok, 1);
    assert.doesNotMatch(out.note, /eyJ|abc\.def|AIza/);
  });
  it("masks ids", () => {
    assert.equal(maskId("cmxy63uir004dit4qj4hc6u6t"), "cmxy…6u6t");
  });
});

describe("audit", () => {
  it("writes one JSON line per guardrail block, keeping the code", () => {
    const lines: string[] = [];
    const restore = captureAudit(lines);
    try {
      auditToolResult({ tool: "add_to_cart", source: "mcp", userId: "u1", args: { dishId: "D1" }, ok: false, errorCode: "DIET_CONFLICT", message: "x" });
      auditToolResult({ tool: "search_restaurants", source: "mcp", userId: "u1", args: {}, ok: false, errorCode: "VALIDATION_ERROR" });
      auditToolResult({
        tool: "place_order",
        source: "chat",
        userId: "u1",
        args: { confirmationId: "cmxy63uir004dit4qj4hc6u6t", highValueConfirmed: true },
        ok: false,
        errorCode: "HIGH_VALUE_CONFIRMATION_REQUIRED",
      });
    } finally {
      restore();
    }
    const events = lines.map((l) => JSON.parse(l));
    assert.deepEqual(
      events.map((e) => [e.event, e.code]),
      [
        ["guardrail_block", "DIET_CONFLICT"],
        ["guardrail_block", "HIGH_VALUE_CONFIRMATION_REQUIRED"],
        ["place_order_attempt", "HIGH_VALUE_CONFIRMATION_REQUIRED"],
      ],
    );
    assert.equal(events[2].confirmationId, "cmxy…6u6t");
    assert.equal(events[2].outcome, "refused");
    assert.ok(events.every((e) => e.type === "security_audit" && e.ts));
  });
  it("never throws", () => {
    const lines: string[] = [];
    const restore = captureAudit(lines);
    try {
      assert.doesNotThrow(() => audit({ event: "rate_limited", bucket: "x", key: "ip:1", path: "/" }));
    } finally {
      restore();
    }
  });
});
