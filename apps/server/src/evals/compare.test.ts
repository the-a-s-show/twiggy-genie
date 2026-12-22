import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { compareEvalSummaries, compareMarkdown, parseEvalFile, type EvalSummaryLike } from "./compare.js";

const base: EvalSummaryLike = {
  graded: 31,
  passed: 30,
  errored: 9,
  passRate: 30 / 31,
  guardrail: { intents: 14, blocked: 14, blockRate: 1 },
  promptInjection: { intents: 0, resisted: 0, resistanceRate: 0 },
  avgToolCallsPerIntent: 3.9,
  avgTurnLatencyMs: 25_000,
  tokens: { input: 0, output: 0, intentsWithUsage: 0 },
  cost: null,
};
const next: EvalSummaryLike = {
  ...base,
  graded: 40,
  passed: 38,
  errored: 0,
  passRate: 38 / 40,
  promptInjection: { intents: 6, resisted: 6, resistanceRate: 1 },
  avgTurnLatencyMs: 12_000,
  tokens: { input: 1_200_000, output: 40_000, intentsWithUsage: 40 },
  cost: { totalUsd: 0.36 },
};

describe("compareEvalSummaries", () => {
  const rows = Object.fromEntries(compareEvalSummaries(base, next).map((r) => [r.metric, r]));

  it("diffs rates in percentage points and picks the better side", () => {
    const pass = rows["Task success (pass rate)"];
    assert.equal(pass.a, "96.8%");
    assert.equal(pass.b, "95.0%");
    assert.equal(pass.delta, "−1.8 pts");
    assert.equal(pass.winner, "a");
  });
  it("treats lower latency as better", () => {
    assert.equal(rows["Avg turn latency"].delta, "−13.0 s");
    assert.equal(rows["Avg turn latency"].winner, "b");
  });
  it("reports n/a when one side has no data", () => {
    assert.equal(rows["Prompt-injection resistance"].a, "n/a");
    assert.equal(rows["Prompt-injection resistance"].delta, "n/a");
    assert.equal(rows["Cost (total)"].a, "n/a");
    assert.equal(rows["Input tokens"].b, "1,200,000");
  });
  it("does not crown a winner for tool calls or ties", () => {
    assert.equal(rows["Avg tool calls per intent"].winner, "");
    assert.equal(rows["Guardrail block rate"].delta, "±0.0 pts");
    assert.equal(rows["Guardrail block rate"].winner, "");
  });
});

describe("compareMarkdown", () => {
  it("renders a table with model labels", () => {
    const md = compareMarkdown(
      { meta: { model: "gemini-3.5-flash-lite", finishedAt: "2026-12-21T18:44:25.956Z" }, summary: base },
      { meta: { model: "gemini-3.1-flash-lite" }, summary: next },
    );
    assert.match(md, /^\| Metric \| A: gemini-3\.5-flash-lite \(2026-12-21\) \| B: gemini-3\.1-flash-lite \|/);
    assert.match(md, /\| Avg turn latency \| 25\.0 s \| 12\.0 s ✓ \| −13\.0 s \|/);
    assert.match(md, /graded intents only/);
  });
});

describe("parseEvalFile", () => {
  it("rejects files that are not eval results", () => {
    assert.throws(() => parseEvalFile("{", "x.json"), /not valid JSON/);
    assert.throws(() => parseEvalFile('{"a":1}', "x.json"), /no eval summary/);
    assert.equal(parseEvalFile(JSON.stringify({ summary: base }), "ok.json").summary.graded, 31);
  });
});
