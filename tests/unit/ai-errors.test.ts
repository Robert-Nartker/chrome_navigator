import { afterEach, describe, expect, it, vi } from "vitest";
import { outOfCreditMessage } from "../../src/lib/ai-errors";
import { createResponse } from "../../src/lib/openai";

describe("an AI account out of credit", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("says so plainly, with what still works, for both providers", () => {
    const openai = outOfCreditMessage("OpenAI error 429: You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/settings");
    expect(openai).toBe("Your OpenAI account is out of credit, so the AI can't answer. Built-in commands still work; add credit at platform.openai.com to use the AI again.");
    expect(outOfCreditMessage("insufficient_quota You exceeded your current quota")).toBe(openai);
    expect(outOfCreditMessage('400 {"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API."}}')).toContain("Your Anthropic account is out of credit");
    // Other errors stay as they are; a rate limit isn't a lack of credit.
    expect(outOfCreditMessage("OpenAI error 429: Rate limit reached for requests")).toBeNull();
    expect(outOfCreditMessage("OpenAI error 500: The server had an error")).toBeNull();
  });

  it("the OpenAI client turns today's 429 into that message, whatever the error code", async () => {
    const reply = (code: string | null) =>
      new Response(JSON.stringify({ error: { message: "You have no credits remaining. Add credits to continue using the API.", code } }), { status: 429 });
    for (const code of [null, "insufficient_quota", "billing_hard_limit_reached"]) {
      vi.stubGlobal("fetch", vi.fn(async () => reply(code)));
      await expect(createResponse("sk-test", {}, new AbortController().signal, 5000)).rejects.toThrow(/Your OpenAI account is out of credit/);
    }
  });

  it("tries again after a busy or failing server, or a dropped connection, then explains in plain words", async () => {
    vi.useFakeTimers();
    try {
      const ok = new Response(JSON.stringify({ output: [], usage: {} }), { status: 200 });
      // A 503, then a dropped connection, then an answer.
      const fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: "Service unavailable" } }), { status: 503 }))
        .mockRejectedValueOnce(new TypeError("Failed to fetch"))
        .mockResolvedValueOnce(ok);
      vi.stubGlobal("fetch", fetch);
      const answered = createResponse("sk-test", { model: "gpt-6-luna" }, new AbortController().signal, 30_000);
      await vi.runAllTimersAsync();
      await expect(answered).resolves.toMatchObject({ output: [] });
      expect(fetch).toHaveBeenCalledTimes(3);

      // A rate limit that doesn't pass: three tries, then plain words.
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Rate limit reached for requests" } }), { status: 429 })));
      const limited = createResponse("sk-test", {}, new AbortController().signal, 30_000);
      const failed = expect(limited).rejects.toThrow(/too many requests from this key right now.*Rate limit reached/);
      await vi.runAllTimersAsync();
      await failed;
      expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(3);

      // A request OpenAI can't take isn't tried again.
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Too long", code: "context_length_exceeded" } }), { status: 400 })));
      await expect(createResponse("sk-test", {}, new AbortController().signal, 30_000)).rejects.toThrow(/Say “new thread”/);
      expect(vi.mocked(globalThis.fetch)).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
