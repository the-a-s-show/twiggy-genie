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

// ---------------------------------------------------------------------------
// Recording fallback: when the browser has no speech recognition, or its
// recognizer cannot reach its cloud service (Brave, Arc, Opera and other
// Chromium browsers report "network"), record the clip and let the server
// transcribe it (POST /api/transcribe).
// ---------------------------------------------------------------------------

export const canRecord = () =>
  typeof window !== "undefined" && !!navigator.mediaDevices?.getUserMedia && typeof window.MediaRecorder !== "undefined";

const FALLBACK_KEY = "twiggy.voice.useRecorder";
/** Remembered once the browser's recognizer has failed with a network error. */
export const recorderPreferred = {
  get: () => localStorage.getItem(FALLBACK_KEY) === "1",
  set: () => localStorage.setItem(FALLBACK_KEY, "1"),
};

function pickMimeType(): string | undefined {
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
  return types.find((t) => MediaRecorder.isTypeSupported(t));
}

export interface Recording {
  /** Stop and get the clip (empty Blob if nothing was said). */
  stop(): Promise<Blob>;
  /** Stop and throw the clip away. */
  cancel(): void;
}

/**
 * Record from the microphone until `stop()`, or until the speaker pauses
 * (≈1.5 s of quiet after some speech), nobody speaks for 8 s, or 30 s pass;
 * then `onAutoStop` fires and the caller should call `stop()`.
 */
export async function startRecording(onAutoStop: () => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const mimeType = pickMimeType();
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);

  // Silence detection on the live input level.
  const AudioCtx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  const ctx = AudioCtx ? new AudioCtx() : null;
  const analyser = ctx?.createAnalyser();
  if (ctx && analyser) {
    analyser.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(analyser);
  }
  const samples = new Float32Array(analyser?.fftSize ?? 0);
  const started = Date.now();
  let spoke = false;
  let lastLoud = started;
  let done = false;
  const timer = window.setInterval(() => {
    const now = Date.now();
    if (analyser) {
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(samples.reduce((s, v) => s + v * v, 0) / samples.length);
      if (rms > 0.02) {
        spoke = true;
        lastLoud = now;
      }
    }
    const pause = spoke && now - lastLoud > 1500;
    const nobody = !spoke && now - started > 8000;
    if (pause || nobody || now - started > 30_000) {
      window.clearInterval(timer);
      if (!done) onAutoStop();
    }
  }, 100);

  const release = () => {
    done = true;
    window.clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    void ctx?.close().catch(() => {});
  };

  recorder.start(250);
  return {
    stop: () =>
      new Promise<Blob>((resolve) => {
        if (recorder.state === "inactive") {
          release();
          resolve(new Blob(spoke ? chunks : [], { type: recorder.mimeType }));
          return;
        }
        recorder.onstop = () => {
          release();
          // Nothing above the noise floor: don't spend a transcription on silence.
          resolve(new Blob(spoke || !analyser ? chunks : [], { type: recorder.mimeType || mimeType || "audio/webm" }));
        };
        recorder.stop();
      }),
    cancel: () => {
      recorder.onstop = null;
      if (recorder.state !== "inactive") recorder.stop();
      release();
    },
  };
}
