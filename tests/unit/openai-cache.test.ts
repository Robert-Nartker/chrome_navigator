import { describe, expect, it } from "vitest";
import { modelInfo } from "../../src/lib/models";
import { usageOf, withCacheMarks } from "../../src/lib/openai";

const MARK = { mode: "explicit" };

describe("explicit prompt caching (GPT-6.2 Sol, GPT-6.3 Astra)", () => {
  it("is used only for the models that need it", () => {
    expect(modelInfo("gpt-6.2-sol").explicitCache).toBe(true);
    expect(modelInfo("gpt-6.3-astra").explicitCache).toBe(true);
    expect(modelInfo("gpt-6.1-sol").explicitCache).toBeFalsy();
    expect(modelInfo("gpt-6-luna").explicitCache).toBeFalsy();
  });

  it("marks the instructions (as a developer message) and the end of the conversation", () => {
    const items = [
      { role: "user", content: "add the cheapest earbuds to my cart" },
      { type: "function_call", call_id: "c1", name: "click", arguments: "{}" },
      { type: "function_call_output", call_id: "c1", output: "[1] button Add to cart" },
    ];
    const body = withCacheMarks({ model: "gpt-6.2-sol", instructions: "You are Navi.", input: items, prompt_cache_key: "navi" });
    expect(body.instructions).toBeUndefined();
    expect(body.prompt_cache_key).toBe("navi");
    const input = body.input as Record<string, unknown>[];
    expect(input[0]).toEqual({ role: "developer", content: [{ type: "input_text", text: "You are Navi.", prompt_cache_breakpoint: MARK }] });
    // Only the last item is marked; the user's command stays as it was.
    expect(input[1]).toEqual(items[0]);
    expect(input[3]).toEqual({ type: "function_call_output", call_id: "c1", output: [{ type: "input_text", text: "[1] button Add to cart", prompt_cache_breakpoint: MARK }] });
    // The stored conversation isn't changed.
    expect(items[2].output).toBe("[1] button Add to cart");
  });

  it("marks the last item that has text, past items that have none", () => {
    const input = withCacheMarks({
      instructions: "x",
      input: [
        { role: "user", content: [{ type: "input_text", text: "what's this?" }, { type: "input_image", image_url: "data:" }] },
        { type: "reasoning", encrypted_content: "…" },
      ],
    }).input as Record<string, unknown>[];
    expect(input[1]).toEqual({
      role: "user",
      content: [{ type: "input_text", text: "what's this?", prompt_cache_breakpoint: MARK }, { type: "input_image", image_url: "data:" }],
    });
    expect(input[2]).toEqual({ type: "reasoning", encrypted_content: "…" });
  });

  it("turns a plain text input (the quick model's) into a marked message", () => {
    const body = withCacheMarks({ instructions: "route it", input: "scroll down" });
    expect(body.input).toEqual([
      { role: "developer", content: [{ type: "input_text", text: "route it", prompt_cache_breakpoint: MARK }] },
      { role: "user", content: [{ type: "input_text", text: "scroll down", prompt_cache_breakpoint: MARK }] },
    ]);
  });

  it("counts tokens written to the cache apart from plain input", () => {
    const usage = usageOf({ output: [], usage: { input_tokens: 5672, output_tokens: 40, input_tokens_details: { cached_tokens: 1448, cache_write_tokens: 1208 } } });
    expect(usage).toEqual({ input: 3016, cachedInput: 1448, cacheWrite: 1208, output: 40 });
  });
});
