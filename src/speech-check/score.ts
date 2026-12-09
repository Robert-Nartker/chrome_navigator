// The speech check's scoring: did the command meant run, and how long after the user stopped talking.
// No browser APIs, so it's unit-tested (tests/unit/speech-check.test.ts).

import { parseCommand } from "../lib/parser";
import { cleanTranscript } from "../voice/parakeet-langs";
import { DEFAULT_TUNING } from "../voice/phrases";

/**
 * What the user says: the single words that are hardest to hear (through a headset above all), the
 * commands said most, and a few longer ones. Each one is a built-in command, so "right" is exact.
 */
export const CHECK_PROMPTS = [
  "stop", "scroll down", "go back", "pause", "up", "next tab",
  "down", "zoom in", "close tab", "open YouTube", "read this page", "click 5",
];

/** Whether what a recognizer wrote runs the command that was meant, the way Navi would read it. */
export function ranCommand(said: string, heard: string): boolean {
  const meant = parseCommand(said);
  const got = parseCommand(cleanTranscript(heard));
  return !!meant && !!got && JSON.stringify(got) === JSON.stringify(meant);
}

export interface ClipResult {
  /** The prompt. */
  said: string;
  /** What the recognizer wrote ("" for nothing; null when the speech detector found no phrase). */
  heard: string | null;
  /** How long the recognizer took for this phrase. */
  ms: number;
}

export interface ModelScore {
  right: number;
  total: number;
  /** Median time from the end of speech until the command runs: Navi's pause plus the recognizer. */
  waitMs: number;
}

export function scoreModel(clips: ClipResult[]): ModelScore {
  const right = clips.filter((c) => c.heard !== null && ranCommand(c.said, c.heard)).length;
  const times = clips
    .filter((c) => c.heard !== null)
    .map((c) => c.ms)
    .sort((a, b) => a - b);
  const median = times.length ? times[Math.floor(times.length / 2)] : 0;
  return { right, total: clips.length, waitMs: Math.round(DEFAULT_TUNING.hangMs + median) };
}

/** A wait this long after speaking feels slow: it's suggested only if nothing quicker hears as well. */
export const SLOW_MS = 1500;

/**
 * The recognizer to suggest: among those within one command of the best, the quickest; and none that
 * feels slow if one that doesn't is within one command of it.
 */
export function recommend(scores: Record<string, ModelScore>): string | undefined {
  const entries = Object.entries(scores).filter(([, s]) => s.total > 0);
  if (!entries.length) return undefined;
  const best = Math.max(...entries.map(([, s]) => s.right));
  if (best === 0) return undefined;
  let near = entries.filter(([, s]) => s.right >= best - 1);
  const quick = near.filter(([, s]) => s.waitMs < SLOW_MS);
  if (quick.length) near = quick;
  near.sort((a, b) => a[1].waitMs - b[1].waitMs || b[1].right - a[1].right);
  return near[0][0];
}
