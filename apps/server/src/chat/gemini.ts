/** ChatModel backed by Gemini (@google/genai), streaming with function calling. */
import { GoogleGenAI, type Part } from "@google/genai";
import type { ChatModel, ModelCall } from "./agent.js";

/**
 * Merge consecutive plain text chunks from the stream into one part, but keep
 * any part with a thought signature (or other fields) exactly as returned:
 * Gemini needs those echoed back unchanged on the next request.
 */
function compactParts(parts: Part[]): Part[] {
  const out: Part[] = [];
  const plain = (p: Part) => typeof p.text === "string" && Object.keys(p).length === 1;
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last && plain(last) && plain(p)) out[out.length - 1] = { text: last.text! + p.text! };
    else out.push(p);
  }
  return out;
}

export function createGeminiModel(apiKey: string, model: string): ChatModel {
  const ai = new GoogleGenAI({ apiKey });
  return {
    async step({ system, contents, tools, signal, onText }) {
      const stream = await ai.models.generateContentStream({
        model,
        contents,
        config: {
          systemInstruction: system,
          tools: [{ functionDeclarations: tools }],
          temperature: 0.3,
          abortSignal: signal,
        },
      });

      const parts: Part[] = [];
      const calls: ModelCall[] = [];
      let text = "";
      let usage: { inputTokens: number; outputTokens: number } | undefined;
      for await (const chunk of stream) {
        // Cumulative per response; the last chunk carries the final counts.
        const u = chunk.usageMetadata;
        if (u) {
          usage = {
            inputTokens: (u.promptTokenCount ?? 0) + (u.toolUsePromptTokenCount ?? 0),
            outputTokens: (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0),
          };
        }
        for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
          parts.push(part);
          if (part.text && !part.thought) {
            text += part.text;
            onText(part.text);
          }
          if (part.functionCall?.name) {
            calls.push({ id: part.functionCall.id, name: part.functionCall.name, args: part.functionCall.args ?? {} });
          }
        }
      }
      return { text, calls, parts: compactParts(parts), usage };
    },
  };
}
