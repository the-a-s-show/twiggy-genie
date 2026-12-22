/**
 * Thin wrappers over the browser's Web Speech API (no backend, no keys).
 * Recognition is Chrome/Edge/Safari only (often prefixed); synthesis is broadly
 * available. Everything here degrades to "unsupported" instead of throwing.
 */

// Minimal typings: SpeechRecognition is not in TypeScript's DOM lib.
interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}
export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: { length: number; [i: number]: SpeechRecognitionResultLike };
}
export interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognition(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export const canSpeak = () => typeof window !== "undefined" && "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;

/** The full transcript so far (final and interim parts) from a recognition event. */
export function transcriptOf(e: SpeechRecognitionEventLike): string {
  let text = "";
  for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
  return text.trim();
}

/**
 * Markdown reply -> plain sentences for text-to-speech: drops code, tables,
 * URLs, JSON blobs and emphasis markers, and reads "₹2,610" as "2,610 rupees".
 */
export function toSpeakable(markdown: string): string {
  return markdown
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    .filter((line) => !/^\s*\|/.test(line) && !/^\s*[-:| ]+$/.test(line)) // table rows / separators
    .filter((line) => !/^\s*[[{]/.test(line)) // raw JSON / tool payloads
    .map((line) => line.replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s*)/, ""))
    .join(". ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links/images -> their text
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__|\*|_|~~)/g, "")
    .replace(/₹\s?([\d,]+(?:\.\d+)?)/g, "$1 rupees")
    .replace(/\s*\.\s*(\.\s*)+/g, ". ")
    .replace(/([!?:;])\./g, "$1")
    .replace(/\s{2,}/g, " ")
    .replace(/^[.\s]+/, "")
    .trim();
}

let cachedVoice: SpeechSynthesisVoice | null | undefined;

/** Prefer an Indian English voice, then any English one; voices load lazily in some browsers. */
function pickVoice(): SpeechSynthesisVoice | null {
  if (cachedVoice) return cachedVoice;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;
  const norm = (v: SpeechSynthesisVoice) => v.lang.replace("_", "-").toLowerCase();
  cachedVoice = voices.find((v) => norm(v) === "en-in") ?? voices.find((v) => norm(v).startsWith("en")) ?? null;
  return cachedVoice;
}

export function speak(text: string) {
  if (!canSpeak()) return;
  const clean = toSpeakable(text);
  if (!clean) return;
  window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = "en-IN";
  const voice = pickVoice();
  if (voice) u.voice = voice;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (canSpeak()) window.speechSynthesis.cancel();
}
