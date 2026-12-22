import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { buildOrderContext, clearWeatherCache, describeWeather, getOrderContext, istHour, mealPeriodFor } from "./context.js";

describe("mealPeriodFor", () => {
  it("maps IST hours to meal periods", () => {
    const at = (h: number) => mealPeriodFor(h);
    assert.deepEqual([6, 11, 12, 15, 16, 19, 20, 23, 0, 5].map(at), [
      "breakfast", "breakfast", "lunch", "lunch", "evening snacks", "evening snacks", "dinner", "dinner", "late night", "late night",
    ]);
  });
  it("reads the hour in Asia/Kolkata", () => {
    assert.equal(istHour(new Date("2026-12-22T12:30:00Z")), 18); // 18:00 IST
  });
});

describe("describeWeather", () => {
  it("classifies rain, heat and cold", () => {
    assert.equal(describeWeather(63, 24).kind, "rain");
    assert.equal(describeWeather(0, 36).kind, "hot");
    assert.equal(describeWeather(1, 12).kind, "cold");
    assert.equal(describeWeather(3, 25).summary, "cloudy, 25°C");
  });
});

describe("buildOrderContext", () => {
  it("leads with the weather when it matters", () => {
    const c = buildOrderContext("Bengaluru", 17, describeWeather(61, 22));
    assert.equal(c.label, "Rainy evening in Bengaluru? Try hot pakoras or masala chai");
    assert.equal(c.mealPeriod, "evening snacks");
    assert.match(c.suggestedPrompt, /pakoras/);
  });
  it("falls back to the meal period", () => {
    const c = buildOrderContext("Mumbai", 8, null);
    assert.equal(c.weatherSummary, null);
    assert.match(c.label, /^Breakfast time in Mumbai\? Try dosa/);
  });
});

describe("getOrderContext", () => {
  beforeEach(() => clearWeatherCache());
  const now = new Date("2026-12-22T12:30:00Z");

  it("uses Open-Meteo and caches per city", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls++;
      return new Response(JSON.stringify({ current: { temperature_2m: 23.4, weather_code: 61 } }));
    }) as typeof fetch;
    const a = await getOrderContext("Bengaluru", null, null, { now, fetchImpl });
    const b = await getOrderContext("Bengaluru", 12.9, 77.6, { now, fetchImpl });
    assert.equal(a.weatherSummary, "rain, 23°C");
    assert.equal(b.label, a.label);
    assert.equal(calls, 1);
  });
  it("degrades to time of day when the fetch fails", async () => {
    const fetchImpl = (async () => {
      throw new Error("offline");
    }) as typeof fetch;
    const c = await getOrderContext("Pune", 18.5, 73.8, { now, fetchImpl });
    assert.equal(c.weatherSummary, null);
    assert.equal(c.mealPeriod, "evening snacks");
  });
  it("skips the weather without coordinates for an unknown city", async () => {
    const fetchImpl = (async () => assert.fail("should not fetch")) as typeof fetch;
    const c = await getOrderContext("Atlantis", null, null, { now, fetchImpl });
    assert.equal(c.weatherSummary, null);
  });
});
