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
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { message: "Rate limit reached for requests" } }), { status: 429 })));
    await expect(createResponse("sk-test", {}, new AbortController().signal, 5000)).rejects.toThrow("OpenAI error 429: Rate limit reached for requests");
  });
});
