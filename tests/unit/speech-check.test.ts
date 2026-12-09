import { describe, expect, it } from "vitest";
import { parseCommand } from "../../src/lib/parser";
import { CHECK_PROMPTS, type ModelScore, ranCommand, recommend, scoreModel } from "../../src/speech-check/score";

describe("speech check", () => {
  it("asks only for commands Navi runs at once, so right and wrong are exact", () => {
    for (const p of CHECK_PROMPTS) expect(parseCommand(p), p).not.toBeNull();
  });

  it("counts a command right when what was heard runs it, as Navi reads it", () => {
    expect(ranCommand("scroll down", "Scroll down.")).toBe(true);
    expect(ranCommand("stop", "Stop!")).toBe(true);
    // Mishearings Navi already understands count.
    expect(ranCommand("close tab", "Clothes tab.")).toBe(true);
    expect(ranCommand("up", "Up.")).toBe(true);
    // A different command, or none, doesn't.
    expect(ranCommand("up", "Down.")).toBe(false);
    expect(ranCommand("stop", "")).toBe(false);
    expect(ranCommand("stop", "[BLANK_AUDIO]")).toBe(false);
  });

  it("scores the wait as Navi's pause plus the recognizer's middle time, skipping recordings with no speech", () => {
    const s = scoreModel([
      { said: "stop", heard: "Stop.", ms: 200 },
      { said: "up", heard: "Up.", ms: 400 },
      { said: "down", heard: "Town.", ms: 300 },
      { said: "pause", heard: null, ms: 0 },
    ]);
    expect(s).toEqual({ right: 2, total: 4, waitMs: 350 + 300 });
  });

  const score = (right: number, waitMs: number): ModelScore => ({ right, total: 12, waitMs });

  it("suggests the quickest of those within one command of the best", () => {
    expect(recommend({ parakeet: score(9, 500), cohere: score(11, 900), whisper: score(11, 2400) })).toBe("cohere");
    expect(recommend({ parakeet: score(10, 500), cohere: score(11, 900) })).toBe("parakeet");
  });

  it("doesn't suggest one that feels slow when a quick one is within a command of it", () => {
    expect(recommend({ cohere: score(11, 700), whisper: score(12, 6000) })).toBe("cohere");
    // But hearing far better wins over speed.
    expect(recommend({ parakeet: score(6, 500), whisper: score(11, 2000) })).toBe("whisper");
  });

  it("suggests nothing when none understood anything", () => {
    expect(recommend({ parakeet: score(0, 500) })).toBeUndefined();
    expect(recommend({})).toBeUndefined();
  });

  it("opens by voice, in several phrasings", () => {
    for (const said of ["check my speech", "speech check", "start the speech check", "test my mic", "test the recognizers", "which recognizer is best", "which recognizer should I use", "calibrate my microphone", "compare the speech recognizers"]) {
      expect(parseCommand(said), said).toEqual({ type: "speechCheck" });
    }
    // Not to be confused with asking which one is listening.
    expect(parseCommand("which recognizer are you using")).toEqual({ type: "recognizer" });
    expect(parseCommand("check my email")?.type).not.toBe("speechCheck");
  });
});
