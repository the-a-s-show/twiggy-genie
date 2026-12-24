import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyGeminiError, createGeminiModel, createGeminiTranscriber, GeminiStallError, isNetworkError, LlmUnavailableError } from "./gemini.js";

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

describe("stall timeout", () => {
  type Behaviour = "ok" | "stall-first" | "stall-after-text";
  const textChunk = (text: string) => ({ candidates: [{ content: { parts: [{ text }] } }] });

  /** Fake @google/genai client: each model behaves as told and records whether it was aborted. */
  function fakeClient(behaviour: Record<string, Behaviour>) {
    const aborted: string[] = [];
    const never = (signal: AbortSignal, model: string) =>
      new Promise<never>((_, reject) => signal.addEventListener("abort", () => (aborted.push(model), reject(signal.reason)), { once: true }));
    const client = {
      models: {
        generateContentStream: (async ({ model, config }: { model: string; config: { abortSignal: AbortSignal } }) => {
          const mode = behaviour[model];
          if (mode === "stall-first") await never(config.abortSignal, model);
          return (async function* () {
            yield textChunk(`hello from ${model}`);
            if (mode === "stall-after-text") await never(config.abortSignal, model);
          })();
        }) as never,
      },
    };
    return { client, aborted };
  }
  const step = (model: ReturnType<typeof createGeminiModel>, texts: string[] = [], signal = new AbortController().signal) =>
    model.step({ system: "", contents: [], tools: [], signal, onText: (t) => texts.push(t) });

  it("cancels a model that sends nothing and answers with the next one", async () => {
    const { client, aborted } = fakeClient({ a: "stall-first", b: "ok" });
    const model = createGeminiModel("k", ["a", "b"], { client, stallTimeoutMs: 50 });
    const out = await step(model);
    assert.equal(out.text, "hello from b");
    assert.equal(out.model, "b");
    assert.deepEqual(aborted, ["a"]);
  });

  it("reports overloaded when every model stalls, instead of hanging", async () => {
    const { client } = fakeClient({ a: "stall-first", b: "stall-first" });
    const model = createGeminiModel("k", ["a", "b"], { client, stallTimeoutMs: 50 });
    await assert.rejects(step(model), (err: unknown) => err instanceof LlmUnavailableError && err.reason === "overloaded");
  });

  it("does not repeat text on another model when the stream stalls mid-reply", async () => {
    const { client, aborted } = fakeClient({ a: "stall-after-text", b: "ok" });
    const model = createGeminiModel("k", ["a", "b"], { client, stallTimeoutMs: 50 });
    const texts: string[] = [];
    await assert.rejects(step(model, texts), GeminiStallError);
    assert.deepEqual(texts, ["hello from a"]);
    assert.deepEqual(aborted, ["a"]);
  });

  it("leaves a normal stream alone", async () => {
    const { client, aborted } = fakeClient({ a: "ok" });
    const model = createGeminiModel("k", ["a"], { client, stallTimeoutMs: 50 });
    assert.equal((await step(model)).text, "hello from a");
    assert.deepEqual(aborted, []);
  });

  it("classifies a stall as overloaded", () => {
    assert.deepEqual(classifyGeminiError(new GeminiStallError("a", 45_000)), { reason: "overloaded", cooldownSec: 30 });
  });
});

describe("network errors", () => {
  /** What undici throws when DNS fails: TypeError("fetch failed") with the system error as its cause. */
  const dnsFailure = () => {
    const cause = Object.assign(new Error("getaddrinfo ENOTFOUND generativelanguage.googleapis.com"), { code: "ENOTFOUND" });
    return new TypeError("fetch failed", { cause });
  };

  it("recognises DNS, connection and socket failures", () => {
    assert.equal(isNetworkError(dnsFailure()), true);
    assert.equal(isNetworkError(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" })), true);
    assert.equal(isNetworkError(new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "UND_ERR_SOCKET" }) })), true);
    assert.equal(isNetworkError(new Error("wrapped", { cause: dnsFailure() })), true);
  });

  it("does not treat API or programming errors as network errors", () => {
    assert.equal(isNetworkError(apiError(400)), false);
    assert.equal(isNetworkError(new TypeError("Cannot read properties of undefined")), false);
    assert.equal(isNetworkError(undefined), false);
  });

  it("classifies a network failure as a short overload", () => {
    assert.deepEqual(classifyGeminiError(dnsFailure()), { reason: "overloaded", cooldownSec: 10 });
  });

  it("moves to the next model when one cannot be reached, and reports unavailable when none can", async () => {
    const calls: string[] = [];
    const client = {
      models: {
        generateContentStream: (async ({ model }: { model: string }) => {
          calls.push(model);
          if (model === "a" || model === "c") throw dnsFailure();
          return (async function* () {
            yield { candidates: [{ content: { parts: [{ text: `hello from ${model}` }] } }] };
          })();
        }) as never,
      },
    };
    const step = (models: string[]) =>
      createGeminiModel("k", models, { client }).step({ system: "", contents: [], tools: [], signal: new AbortController().signal, onText: () => {} });
    assert.equal((await step(["a", "b"])).text, "hello from b");
    await assert.rejects(step(["c"]), (err: unknown) => err instanceof LlmUnavailableError && err.reason === "overloaded");
  });
});

describe("transcription time limit", () => {
  /** Fake client: "hang" models never answer (until aborted); others return their name as the transcript. */
  function fakeClient(hang: string[]) {
    const aborted: string[] = [];
    const client = {
      models: {
        generateContent: (async ({ model, config }: { model: string; config: { abortSignal: AbortSignal } }) => {
          if (hang.includes(model)) {
            await new Promise<never>((_, reject) =>
              config.abortSignal.addEventListener("abort", () => (aborted.push(model), reject(config.abortSignal.reason)), { once: true }),
            );
          }
          return { text: `heard by ${model}` };
        }) as never,
      },
    };
    return { client, aborted };
  }
  const audio = Buffer.alloc(2000);

  it("cancels a model that does not answer and uses the next one", async () => {
    const { client, aborted } = fakeClient(["a"]);
    const t = createGeminiTranscriber("k", ["a", "b"], { client, stallTimeoutMs: 50 });
    const started = Date.now();
    assert.equal(await t.transcribe(audio, "audio/wav"), "heard by b");
    assert.deepEqual(aborted, ["a"]);
    assert.ok(Date.now() - started < 1000);
  });

  it("reports overloaded when every model hangs, so the Groq fallback can take over", async () => {
    const { client } = fakeClient(["a", "b"]);
    const t = createGeminiTranscriber("k", ["a", "b"], { client, stallTimeoutMs: 50 });
    await assert.rejects(t.transcribe(audio, "audio/wav"), (err: unknown) => err instanceof LlmUnavailableError && err.reason === "overloaded");
  });

  it("leaves a normal answer alone", async () => {
    const { client, aborted } = fakeClient([]);
    const t = createGeminiTranscriber("k", ["a"], { client, stallTimeoutMs: 50 });
    assert.equal(await t.transcribe(audio, "audio/wav"), "heard by a");
    assert.deepEqual(aborted, []);
  });
});
