// Which Parakeet model hears which language. Its own module, so Navi's background page can check without
// loading Parakeet's libraries.

/** Parakeet v3's languages (NVIDIA's list); v2 is English only, and more accurate at it. */
const V3_LANGS = "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk".split(" ");

/** The Parakeet model for a language like "en-US", or undefined if Parakeet doesn't speak it. */
export function parakeetModelFor(lang: string): string | undefined {
  const base = lang.toLowerCase().split("-")[0];
  if (base === "en") return "parakeet-tdt-0.6b-v2";
  return V3_LANGS.includes(base) ? "parakeet-tdt-0.6b-v3" : undefined;
}

/** The recognizers that run as a model on this computer (Chrome's own is the other choice). */
export type ModelRecognizer = "parakeet" | "whisper" | "cohere";

export const RECOGNIZER_NAMES: Record<ModelRecognizer, string> = { parakeet: "Parakeet", whisper: "Whisper", cohere: "Cohere" };

/** Cohere Transcribe 2 Nano's languages. */
const COHERE_LANGS = "ar de el en es fr it ja ko nl pl pt vi zh".split(" ");

/**
 * Cohere Transcribe 2 Nano (Cohere, December 2026; 450M parameters), as ONNX for the browser's graphics
 * chip (asr-lab/cohere.ts), or undefined if it doesn't speak the language. One model for all 14.
 */
export function cohereModelFor(lang: string): string | undefined {
  return COHERE_LANGS.includes(lang.toLowerCase().split("-")[0]) ? "danyalmalik/Cohere-Transcribe-2-Nano-ONNX-WebGPU" : undefined;
}

/**
 * OpenAI's Whisper small (via Transformers.js): English-only for English (more accurate at it), the
 * multilingual one otherwise. On real people's single-word commands, cut as Navi cuts them, it got the most
 * right on every mic (bench/asr): 140 of 160 on a good mic (Parakeet 124), 114 through a Bluetooth headset (96).
 */
export function whisperModelFor(lang: string): string {
  return lang.toLowerCase().startsWith("en") ? "Xenova/whisper-small.en" : "Xenova/whisper-small";
}

/** The model a recognizer uses for a language, or undefined if it doesn't speak it. */
export function modelFor(kind: ModelRecognizer, lang: string): string | undefined {
  return kind === "parakeet" ? parakeetModelFor(lang) : kind === "cohere" ? cohereModelFor(lang) : whisperModelFor(lang);
}

/** What Whisper writes for noise or silence, from the videos it learned on: never something said to Navi. */
const HALLUCINATED = /^(?:you|thanks for watching|thank you for watching|thank you so much for watching|please subscribe|subscribe)[.!]?$/i;

/**
 * What a model wrote, minus what isn't words: Whisper labels sounds ("[BLANK_AUDIO]", "(static)",
 * "*buzzing*", "♪"), sometimes cut off ("[BLANK_AUD"), writes "you" or "thanks for watching" for noise,
 * and on very short audio can loop a word ("stop stop stop stop"), which is one "stop".
 */
export function cleanTranscript(text: string): string {
  const words = text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]/g, " ")
    // A label cut off at the end ("[BLANK_AUD"); not dictated text with a bracket or a sum in it ("5 * 3").
    .replace(/[[(*](?![^\])*]*\d)[^\])*]*$/, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (HALLUCINATED.test(words)) return "";
  const loop = /^(\S+?)[.,!?]?(?:\s+\1[.,!?]?){2,}(?:\s+(\S+))?$/i.exec(words);
  // The last copy may be cut off ("unmute unmute unmute unm").
  if (loop && (!loop[2] || loop[1].toLowerCase().startsWith(loop[2].toLowerCase().replace(/[.,!?]$/, "")))) return loop[1];
  return words;
}

/**
 * Silence added before and after a phrase for Parakeet: real people's single words through a Bluetooth
 * headset, cut as Navi cuts them, came out right 58% → 61% of the time with it (bench/asr, navicut.py).
 * Whisper pads its own input to 30 seconds; for Cohere it was mixed (better on a good mic, worse in noise).
 */
const PARAKEET_PAD_S = 0.25;

/** With silence on both sides, for a model that hears short phrases better that way. */
export function padded(pcm: Float32Array, seconds: number): Float32Array {
  if (seconds <= 0) return pcm;
  const pad = Math.round(16000 * seconds);
  const out = new Float32Array(pcm.length + 2 * pad);
  out.set(pcm, pad);
  return out;
}

/** A phrase as Navi hands it to this model (16 kHz). */
export function modelInput(kind: ModelRecognizer, pcm: Float32Array): Float32Array {
  return kind === "parakeet" ? padded(pcm, PARAKEET_PAD_S) : pcm;
}
