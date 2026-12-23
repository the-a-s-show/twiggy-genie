import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ChatModel } from "./agent.js";
import { LlmUnavailableError } from "./gemini.js";
import { createFallbackModel, createFallbackTranscriber, createGroqModel, createGroqTranscriber, groqRetryAfterSec, toOpenAIMessages, whisperPrompt } from "./groq.js";

const sse = (events: unknown[]) =>
  new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n", {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
const stepArgs = (onText: (t: string) => void = () => {}) => ({
  system: "sys",
  contents: [{ role: "user", parts: [{ text: "hi" }] }],
  tools: [{ name: "view_cart", description: "Cart", parametersJsonSchema: { type: "object", properties: {} } }],
  signal: new AbortController().signal,
  onText,
});

describe("toOpenAIMessages", () => {
  it("converts text, tool calls and their responses, matching ids", () => {
    const msgs = toOpenAIMessages("sys", [
      { role: "user", parts: [{ text: "add a dosa" }] },
      { role: "model", parts: [{ text: "", thought: true }, { functionCall: { id: "c1", name: "add_to_cart", args: { dishId: "D1" } } }] },
      { role: "user", parts: [{ functionResponse: { id: "c1", name: "add_to_cart", response: { result: { ok: 1 } } } }] },
      { role: "model", parts: [{ text: "Added." }] },
    ]);
    assert.deepEqual(msgs, [
      { role: "system", content: "sys" },
      { role: "user", content: "add a dosa" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "add_to_cart", arguments: '{"dishId":"D1"}' } }] },
      { role: "tool", tool_call_id: "c1", content: '{"result":{"ok":1}}' },
      { role: "assistant", content: "Added." },
    ]);
  });
  it("gives id-less Gemini calls positional ids and matches the responses in order", () => {
    const msgs = toOpenAIMessages("s", [
      { role: "model", parts: [{ functionCall: { name: "a", args: {} } }, { functionCall: { name: "b", args: {} } }] },
      { role: "user", parts: [{ functionResponse: { name: "a", response: {} } }, { functionResponse: { name: "b", response: {} } }] },
    ]);
    const ids = (msgs[1] as { tool_calls: { id: string }[] }).tool_calls.map((t) => t.id);
    assert.deepEqual(ids, ["call_0_0", "call_0_1"]);
    assert.deepEqual(msgs.slice(2).map((m) => (m as { tool_call_id: string }).tool_call_id), ids);
  });
});

describe("createGroqModel", () => {
  it("streams text and assembles tool calls split across chunks", async () => {
    let body: { model: string; tools: unknown[]; stream: boolean } | undefined;
    const fetchStub = (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return sse([
        { choices: [{ delta: { content: "Let me " } }] },
        { choices: [{ delta: { content: "check." } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "t1", function: { name: "view_", arguments: '{"a":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "cart", arguments: "1}" } }] } }] },
        { choices: [], usage: { prompt_tokens: 120, completion_tokens: 9 } },
      ]);
    }) as unknown as typeof fetch;
    const seen: string[] = [];
    const out = await createGroqModel("k", "openai/gpt-oss-120b", { fetch: fetchStub }).step(stepArgs((t) => seen.push(t)));
    assert.equal(body?.model, "openai/gpt-oss-120b");
    assert.equal(body?.stream, true);
    assert.equal(body?.tools.length, 1);
    assert.deepEqual(seen, ["Let me ", "check."]);
    assert.equal(out.text, "Let me check.");
    assert.deepEqual(out.calls, [{ id: "t1", name: "view_cart", args: { a: 1 } }]);
    assert.deepEqual(out.parts, [{ text: "Let me check." }, { functionCall: { id: "t1", name: "view_cart", args: { a: 1 } } }]);
    assert.deepEqual(out.usage, { inputTokens: 120, outputTokens: 9 });
    assert.equal(out.model, "groq:openai/gpt-oss-120b");
  });
  it("reports a long 429 as quota with the retry-after delay", async () => {
    const fetchStub = (async () => new Response("rate limited", { status: 429, headers: { "retry-after": "12" } })) as unknown as typeof fetch;
    await assert.rejects(createGroqModel("k", "m", { fetch: fetchStub, maxWaitSec: 5 }).step(stepArgs()), (err: unknown) => {
      assert.ok(err instanceof LlmUnavailableError);
      assert.equal(err.reason, "quota");
      assert.ok(err.retryAfterSec! >= 11 && err.retryAfterSec! <= 12);
      return true;
    });
  });
  it("waits out a short per-minute limit and retries", async () => {
    let calls = 0;
    const waits: number[] = [];
    const fetchStub = (async () =>
      ++calls === 1
        ? new Response('{"error":{"message":"Rate limit reached ... Please try again in 2.5s."}}', { status: 429 })
        : sse([{ choices: [{ delta: { content: "ok" } }] }])) as unknown as typeof fetch;
    const out = await createGroqModel("k", "m", { fetch: fetchStub, sleep: async (ms) => void waits.push(ms) }).step(stepArgs());
    assert.equal(out.text, "ok");
    assert.equal(calls, 2);
    assert.deepEqual(waits, [2750]);
  });
  it("reads Groq's wait from its error text", () => {
    assert.equal(groqRetryAfterSec(null, "Please try again in 11.505s. Need more"), 11.505);
    assert.equal(groqRetryAfterSec(null, "Please try again in 562.5ms."), 0.5625);
    assert.equal(groqRetryAfterSec(null, "Please try again in 2m30s."), 150);
    assert.equal(groqRetryAfterSec("7", "whatever"), 7);
    assert.equal(groqRetryAfterSec(null, "no hint"), undefined);
  });
  it("does not treat a bad key (401) as a reason to fall back", async () => {
    const fetchStub = (async () => new Response("invalid api key", { status: 401 })) as unknown as typeof fetch;
    await assert.rejects(createGroqModel("k", "m", { fetch: fetchStub }).step(stepArgs()), (err: unknown) => !(err instanceof LlmUnavailableError));
  });
});

describe("createFallbackModel", () => {
  const ok = (name: string): ChatModel => ({ step: async ({ onText }) => (onText(name), { text: name, calls: [], parts: [{ text: name }], model: name }) });
  const down = (afterText = false): ChatModel => ({
    step: async ({ onText }) => {
      if (afterText) onText("partial");
      throw new LlmUnavailableError("quota", 60, new Error("429"));
    },
  });
  it("uses the second provider when the first is unavailable", async () => {
    const out = await createFallbackModel([down(), ok("groq")]).step(stepArgs());
    assert.equal(out.model, "groq");
  });
  it("keeps the first provider's error once it has streamed text", async () => {
    await assert.rejects(createFallbackModel([down(true), ok("groq")]).step(stepArgs()), LlmUnavailableError);
  });
  it("does not fall back on other errors", async () => {
    const broken: ChatModel = { step: async () => { throw new Error("bug"); } };
    await assert.rejects(createFallbackModel([broken, ok("groq")]).step(stepArgs()), /bug/);
  });
  it("stays on the fallback for the rest of the turn, and starts over next turn", async () => {
    let geminiCalls = 0;
    let geminiUp = false;
    const gemini: ChatModel = {
      step: async (a) => {
        geminiCalls++;
        if (!geminiUp) throw new LlmUnavailableError("quota", 60, new Error("429"));
        return ok("gemini").step(a);
      },
    };
    const model = createFallbackModel([gemini, ok("groq")]);
    const turn = stepArgs();
    assert.equal((await model.step(turn)).model, "groq");
    geminiUp = true;
    assert.equal((await model.step(turn)).model, "groq"); // same turn: Gemini not retried
    assert.equal(geminiCalls, 1);
    assert.equal((await model.step(stepArgs())).model, "gemini"); // next turn
  });
  it("throws the last unavailable error when every provider is down", async () => {
    await assert.rejects(createFallbackModel([down(), down()]).step(stepArgs()), LlmUnavailableError);
  });
});

describe("createGeminiModel with tryRestingModels: false", () => {
  it("skips Gemini entirely while every model rests, so the next provider answers at once", async () => {
    const { createGeminiModel } = await import("./gemini.js");
    let calls = 0;
    const client = {
      models: {
        generateContentStream: async () => {
          calls++;
          throw Object.assign(new Error("quota"), { status: 429 });
        },
      },
    };
    const gemini = createGeminiModel("k", ["a", "b"], { client: client as never, tryRestingModels: false });
    await assert.rejects(gemini.step(stepArgs()), LlmUnavailableError); // both tried, both rest
    assert.equal(calls, 2);
    await assert.rejects(gemini.step(stepArgs()), (err: unknown) => err instanceof LlmUnavailableError && err.reason === "quota");
    assert.equal(calls, 2); // not tried again while resting
  });
});

describe("createGroqTranscriber", () => {
  it("posts the clip to Whisper as multipart form data and returns the text", async () => {
    let form: FormData | undefined;
    let url = "";
    const fetchStub = (async (u: string, init: RequestInit) => {
      url = u;
      form = init.body as FormData;
      return new Response(JSON.stringify({ text: " Order 2 idli sambar. " }), { status: 200 });
    }) as unknown as typeof fetch;
    const text = await createGroqTranscriber("k", "whisper-large-v3-turbo", { fetch: fetchStub }).transcribe(Buffer.from("RIFFxxxx"), "audio/wav");
    assert.equal(text, "Order 2 idli sambar.");
    assert.match(url, /\/audio\/transcriptions$/);
    assert.equal(form?.get("model"), "whisper-large-v3-turbo");
    const file = form?.get("file") as File;
    assert.equal(file.name, "clip.wav");
    assert.equal(file.type, "audio/wav");
  });
  it("reports 429 as unavailable (quota)", async () => {
    const fetchStub = (async () => new Response("limit", { status: 429, headers: { "retry-after": "30" } })) as unknown as typeof fetch;
    await assert.rejects(createGroqTranscriber("k", "m", { fetch: fetchStub }).transcribe(Buffer.from("x"), "audio/webm"), LlmUnavailableError);
  });
});

describe("createFallbackTranscriber", () => {
  const down = { transcribe: async () => { throw new LlmUnavailableError("quota", 60, new Error("429")); } };
  const works = (t: string) => ({ transcribe: async () => t });
  it("uses Groq when Gemini is out of quota", async () => {
    assert.equal(await createFallbackTranscriber([down, works("hello")]).transcribe(Buffer.from("x"), "audio/webm"), "hello");
  });
  it("does not fall back on other errors", async () => {
    const broken = { transcribe: async () => { throw new Error("bad audio"); } };
    await assert.rejects(createFallbackTranscriber([broken, works("hello")]).transcribe(Buffer.from("x"), "audio/webm"), /bad audio/);
  });
});

describe("Whisper vocabulary", () => {
  it("puts restaurant-name words before the style example, once each", () => {
    const p = whisperPrompt(["Chaat", "Darbar", "Chaat", "Tiffin"]);
    assert.match(p, /^Restaurants: Chaat, Darbar, Tiffin\. /);
    assert.equal(whisperPrompt([]).startsWith("Restaurants"), false);
  });
  it("loads the vocabulary once and sends it as the prompt", async () => {
    let loads = 0;
    const prompts: unknown[] = [];
    const fetchStub = (async (_u: string, init: RequestInit) => {
      prompts.push((init.body as FormData).get("prompt"));
      return new Response(JSON.stringify({ text: "ok" }), { status: 200 });
    }) as unknown as typeof fetch;
    const t = createGroqTranscriber("k", "m", { fetch: fetchStub, vocabulary: async () => (loads++, ["Chaat", "Darbar"]) });
    await t.transcribe(Buffer.from("x"), "audio/webm");
    await t.transcribe(Buffer.from("x"), "audio/webm");
    assert.equal(loads, 1);
    assert.match(String(prompts[1]), /^Restaurants: Chaat, Darbar\./);
  });
});
