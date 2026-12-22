import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyGeminiError, LlmUnavailableError } from "./gemini.js";

const apiError = (code: number, extra = "") =>
  new Error(`{"error":{"code":${code},"message":"x"${extra}}}`);

describe("classifyGeminiError", () => {
  it("reads the quota retry delay from a 429", () => {
    const e = apiError(429, `,"details":[{"retryDelay":"18735s"}]`);
    assert.deepEqual(classifyGeminiError(e), { reason: "quota", cooldownSec: 18735 });
  });
  it("uses the status field when present", () => {
    assert.equal(classifyGeminiError(Object.assign(new Error("boom"), { status: 503 }))?.reason, "overloaded");
  });
  it("treats a retired model as not_found", () => {
    assert.equal(classifyGeminiError(apiError(404))?.reason, "not_found");
  });
  it("does not fall back on other errors", () => {
    assert.equal(classifyGeminiError(apiError(400)), null);
    assert.equal(classifyGeminiError(new Error("network down")), null);
  });
});

describe("LlmUnavailableError", () => {
  it("keeps the API error as its cause", () => {
    const cause = apiError(429);
    const err = new LlmUnavailableError("quota", 60, cause);
    assert.equal(err.cause, cause);
    assert.equal(err.reason, "quota");
  });
});
