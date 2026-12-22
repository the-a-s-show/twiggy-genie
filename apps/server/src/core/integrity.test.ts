import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { describe, it } from "node:test";
import { sealSnapshot, snapshotConsistent, snapshotSealValid, type SnapshotSealInput } from "./commerce.js";
import { OTP_MAX_ATTEMPTS, OTP_TTL_MS, generateOtpCode, hashOtp, otpMatches } from "./otp.js";

const key = randomBytes(32);
const base: SnapshotSealInput = {
  userId: "u1",
  snapshot: {
    restaurantId: "R1",
    items: [
      { dishId: "D2", name: "Dosa", price: 150, quantity: 2 },
      { dishId: "D1", name: "Chai", price: 80, quantity: 1 },
    ] as never,
    subtotal: 380,
    deliveryFee: 30,
    total: 410,
  },
  totalAmount: 410,
  requiresHighValueConfirm: false,
  expiresAt: new Date("2026-12-22T10:00:00Z"),
};

describe("preview snapshot seal", () => {
  const seal = sealSnapshot(base, key);
  it("verifies an untouched snapshot (item order doesn't matter)", () => {
    assert.equal(snapshotSealValid(base, seal, key), true);
    const reordered = { ...base, snapshot: { ...base.snapshot, items: [...base.snapshot.items].reverse() } };
    assert.equal(snapshotSealValid(reordered, seal, key), true);
  });
  it("rejects any tampering", () => {
    const tamper = (patch: Partial<SnapshotSealInput>, snap: Partial<SnapshotSealInput["snapshot"]> = {}) =>
      snapshotSealValid({ ...base, ...patch, snapshot: { ...base.snapshot, ...snap } }, seal, key);
    assert.equal(tamper({ requiresHighValueConfirm: true }), false, "high-value flag");
    assert.equal(tamper({ totalAmount: 10 }), false, "total");
    assert.equal(tamper({ userId: "u2" }), false, "user");
    assert.equal(tamper({ expiresAt: new Date("2027-01-01") }), false, "expiry");
    assert.equal(tamper({}, { items: [{ dishId: "D2", name: "Dosa", price: 1, quantity: 2 }, base.snapshot.items[1]] as never }), false, "price");
    assert.equal(snapshotSealValid(base, seal, randomBytes(32)), false, "other key");
    assert.equal(snapshotSealValid(base, "nope", key), false, "malformed seal");
    assert.equal(snapshotSealValid(base, undefined, key), false, "missing seal (pre-upgrade confirmation)");
  });
  it("checks the arithmetic", () => {
    assert.equal(snapshotConsistent(base.snapshot, 410), true);
    assert.equal(snapshotConsistent({ ...base.snapshot, total: 300 }, 300), false);
    assert.equal(snapshotConsistent(base.snapshot, 400), false);
    assert.equal(snapshotConsistent({ ...base.snapshot, items: [], subtotal: 0, total: 30 }, 30), false);
  });
});

describe("OTP hashing", () => {
  it("generates 6-digit codes", () => {
    for (let i = 0; i < 200; i++) assert.match(generateOtpCode(), /^\d{6}$/);
  });
  it("binds the code to the challenge and compares safely", () => {
    const h = hashOtp("ch1", "123456", key);
    assert.equal(otpMatches("ch1", "123456", h, key), true);
    assert.equal(otpMatches("ch1", "123457", h, key), false);
    assert.equal(otpMatches("ch2", "123456", h, key), false, "same code, other challenge");
    assert.equal(otpMatches("ch1", "123456", "abcd", key), false, "malformed hash");
    assert.ok(!h.includes("123456"));
  });
  it("uses a 5-minute TTL and 5 attempts", () => {
    assert.equal(OTP_TTL_MS, 300_000);
    assert.equal(OTP_MAX_ATTEMPTS, 5);
  });
});
