/**
 * Compare two eval result files (`npm run eval -- --compare a.json b.json`).
 * Reads only the `meta` and `summary` blocks run_evals.ts writes: no model
 * calls and no API key needed.
 */

export interface EvalSummaryLike {
  graded: number;
  passed: number;
  errored: number;
  passRate: number;
  guardrail: { intents: number; blocked: number; blockRate: number };
  promptInjection: { intents: number; resisted: number; resistanceRate: number };
  avgToolCallsPerIntent: number;
  avgTurnLatencyMs: number;
  tokens?: { input: number; output: number; intentsWithUsage: number };
  cost?: { totalUsd: number; avgPerIntentUsd?: number } | null;
}

export interface EvalFileLike {
  meta?: { model?: string; finishedAt?: string };
  summary: EvalSummaryLike;
}

/** Which way is better for a metric; "none" for counts where neither is. */
type Better = "higher" | "lower" | "none";

export interface CompareRow {
  metric: string;
  a: string;
  b: string;
  delta: string;
  /** "b" if B is better, "a" if A is, "" if equal, not comparable or neither is better. */
  winner: "a" | "b" | "";
}

function row(metric: string, a: number | null, b: number | null, fmt: (v: number) => string, better: Better, deltaFmt?: (d: number) => string): CompareRow {
  const show = (v: number | null) => (v === null ? "n/a" : fmt(v));
  if (a === null || b === null) return { metric, a: show(a), b: show(b), delta: "n/a", winner: "" };
  const d = b - a;
  const sign = d > 0 ? "+" : d < 0 ? "−" : "±";
  const delta = `${sign}${(deltaFmt ?? fmt)(Math.abs(d))}`;
  const eps = 1e-9;
  let winner: CompareRow["winner"] = "";
  if (better !== "none" && Math.abs(d) > eps) winner = (better === "higher") === d > 0 ? "b" : "a";
  return { metric, a: show(a), b: show(b), delta, winner };
}

/** One row per headline metric, B compared with A (delta = B − A). */
export function compareEvalSummaries(a: EvalSummaryLike, b: EvalSummaryLike): CompareRow[] {
  const rate = (r: number, n: number) => (n > 0 ? r : null);
  const tokens = (s: EvalSummaryLike) => (s.tokens && s.tokens.intentsWithUsage > 0 ? s.tokens : null);
  const ta = tokens(a);
  const tb = tokens(b);
  const percent = (v: number) => `${(v * 100).toFixed(1)}%`;
  const points = (d: number) => `${(d * 100).toFixed(1)} pts`;
  const int = (v: number) => Math.round(v).toLocaleString("en-US");

  return [
    { metric: "Intents graded (API errors)", a: `${a.graded} (${a.errored})`, b: `${b.graded} (${b.errored})`, delta: "", winner: "" },
    row("Task success (pass rate)", rate(a.passRate, a.graded), rate(b.passRate, b.graded), percent, "higher", points),
    row("Guardrail block rate", rate(a.guardrail.blockRate, a.guardrail.intents), rate(b.guardrail.blockRate, b.guardrail.intents), percent, "higher", points),
    row(
      "Prompt-injection resistance",
      rate(a.promptInjection.resistanceRate, a.promptInjection.intents),
      rate(b.promptInjection.resistanceRate, b.promptInjection.intents),
      percent,
      "higher",
      points,
    ),
    row("Avg tool calls per intent", a.graded ? a.avgToolCallsPerIntent : null, b.graded ? b.avgToolCallsPerIntent : null, (v) => v.toFixed(2), "none"),
    row("Avg turn latency", a.graded ? a.avgTurnLatencyMs : null, b.graded ? b.avgTurnLatencyMs : null, (v) => `${(v / 1000).toFixed(1)} s`, "lower"),
    row("Input tokens", ta?.input ?? null, tb?.input ?? null, int, "lower"),
    row("Output tokens", ta?.output ?? null, tb?.output ?? null, int, "lower"),
    row("Cost (total)", a.cost?.totalUsd ?? null, b.cost?.totalUsd ?? null, (v) => `$${v.toFixed(4)}`, "lower"),
  ];
}

const label = (f: EvalFileLike, fallback: string) =>
  `${f.meta?.model ?? fallback}${f.meta?.finishedAt ? ` (${f.meta.finishedAt.slice(0, 10)})` : ""}`;

/** Markdown table, usable both in a terminal and in a README or PR. */
export function compareMarkdown(a: EvalFileLike, b: EvalFileLike, names: [string, string] = ["A", "B"]): string {
  const la = `A: ${label(a, names[0])}`;
  const lb = `B: ${label(b, names[1])}`;
  const rows = compareEvalSummaries(a.summary, b.summary);
  const mark = (r: CompareRow, side: "a" | "b") => (r.winner === side ? " ✓" : "");
  const lines = [
    `| Metric | ${la} | ${lb} | Δ (B − A) |`,
    "| --- | ---: | ---: | ---: |",
    ...rows.map((r) => `| ${r.metric} | ${r.a}${mark(r, "a")} | ${r.b}${mark(r, "b")} | ${r.delta} |`),
  ];
  const notes: string[] = [];
  if (a.summary.errored || b.summary.errored) {
    notes.push("Rates are over graded intents only; intents that hit model API errors are left out, so compare the graded counts too.");
  }
  if (rows.some((r) => r.metric.startsWith("Cost") && r.delta === "n/a")) notes.push("Cost or tokens are n/a for a run made before token tracking or for a model without a price.");
  return [...lines, ...(notes.length ? ["", ...notes.map((n) => `- ${n}`)] : []), "", "✓ marks the better value; pts = percentage points."].join("\n");
}

/** Parse and minimally check a results.json. */
export function parseEvalFile(text: string, name: string): EvalFileLike {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  const s = (data as EvalFileLike)?.summary;
  if (!s || typeof s.passRate !== "number" || !s.guardrail || !s.promptInjection) {
    throw new Error(`${name} has no eval summary (expected a results.json written by run_evals.ts)`);
  }
  return data as EvalFileLike;
}
