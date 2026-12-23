import { afterEach, describe, expect, it, vi } from "vitest";
import { releaseNano, runNano } from "../../src/lib/nano";

afterEach(() => {
  releaseNano();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Gemini Nano that never answers", () => {
  it("gives up after the time given, and the next request starts a fresh session instead of the stuck one", async () => {
    vi.useFakeTimers();
    let created = 0;
    const destroyed: number[] = [];
    vi.stubGlobal("LanguageModel", {
      availability: async () => "available",
      create: async () => {
        const id = ++created;
        return {
          destroy: () => void destroyed.push(id),
          clone: async () => ({ destroy: () => undefined, prompt: () => (id === 1 ? new Promise(() => undefined) : Promise.resolve("hi")) }),
        };
      },
    });
    const stuck = expect(runNano({ system: "s", text: "t", answerMs: 10_000 })).rejects.toThrow("didn't answer in time");
    await vi.advanceTimersByTimeAsync(10_500);
    await stuck;
    expect(destroyed).toEqual([1]);
    const next = runNano({ system: "s", text: "t" });
    await vi.advanceTimersByTimeAsync(10);
    await expect(next).resolves.toBe("hi");
    expect(created).toBe(2);
  });
});
