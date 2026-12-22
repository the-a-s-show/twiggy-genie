import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FixedWindowLimiter, parseRateRule, tokenKey } from "./rateLimit.js";

describe("parseRateRule", () => {
  it("parses <max>/<window>", () => {
    assert.deepEqual(parseRateRule("30/1m"), { max: 30, windowMs: 60_000 });
    assert.deepEqual(parseRateRule("5/15m"), { max: 5, windowMs: 900_000 });
    assert.deepEqual(parseRateRule("600/m"), { max: 600, windowMs: 60_000 });
    assert.deepEqual(parseRateRule("100/1h"), { max: 100, windowMs: 3_600_000 });
  });
  it("rejects nonsense", () => {
    for (const bad of ["", "abc", "0/1m", "10/0s", "10 per minute"]) assert.throws(() => parseRateRule(bad), /Invalid rate limit/, bad);
  });
});

describe("FixedWindowLimiter", () => {
  it("allows max per window per key, then resets", () => {
    const l = new FixedWindowLimiter({ max: 2, windowMs: 1000 });
    assert.equal(l.take("a", 0).allowed, true);
    assert.equal(l.take("a", 10).allowed, true);
    const third = l.take("a", 20);
    assert.equal(third.allowed, false);
    assert.equal(third.remaining, 0);
    assert.equal(l.take("b", 20).allowed, true, "keys are independent");
    assert.equal(l.take("a", 1000).allowed, true, "new window");
  });
});

describe("tokenKey", () => {
  it("hashes tokens instead of keeping them", () => {
    const k = tokenKey("eyJsecret.token.value");
    assert.match(k, /^tok:[0-9a-f]{32}$/);
    assert.ok(!k.includes("secret"));
  });
});
