// Minimal OpenAI Responses API client (fetch only, so it runs in Navi's background worker).
// store:false keeps responses out of OpenAI's 30-day conversation storage; Navi keeps
// the conversation itself and sends it back each step.

import { outOfCreditMessage } from "./ai-errors";
import { modelInfo, type Usage } from "./models";

const RESPONSES_URL = "https://api.openai.com/v1/responses";

export interface FunctionCallItem {
  type: "function_call";
  id?: string;
  call_id: string;
  name: string;
  arguments: string;
}

export interface OutputMessageItem {
  type: "message";
  role: "assistant";
  content: ({ type: "output_text"; text: string } | { type: "refusal"; refusal: string })[];
}

/** Items Navi sends or receives; anything else (e.g. reasoning) is passed back as-is. */
export type ResponseItem =
  | FunctionCallItem
  | OutputMessageItem
  | { type: "function_call_output"; call_id: string; output: string }
  | {
      type?: "message";
      role: "user";
      content: string | ({ type: "input_text"; text: string } | { type: "input_image"; image_url: string })[];
    }
  | { type: string; [key: string]: unknown };

export interface OpenAIResponse {
  status?: string;
  output: ResponseItem[];
  incomplete_details?: { reason?: string } | null;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  };
}

const BREAKPOINT = { mode: "explicit" };
type Part = { type: string; text?: string; [key: string]: unknown };

/** The item with a cache mark on its last text, or null if it has no text to mark. */
function marked(item: Record<string, unknown>): Record<string, unknown> | null {
  const key = item.type === "function_call_output" ? "output" : item.role === "user" || item.role === "developer" ? "content" : "";
  if (!key) return null;
  const value = item[key];
  const parts: Part[] = typeof value === "string" ? [{ type: "input_text", text: value }] : Array.isArray(value) ? [...(value as Part[])] : [];
  let i = parts.length - 1;
  while (i >= 0 && !(parts[i].type === "input_text" && parts[i].text)) i--;
  if (i < 0) return null;
  parts[i] = { ...parts[i], prompt_cache_breakpoint: BREAKPOINT };
  return { ...item, [key]: parts };
}

/**
 * Newer OpenAI models (GPT-6.2 Sol, GPT-6.3 Astra) cache a prompt only up to a marked point, where older
 * ones cached every request's start on their own. Marks two points: the instructions, which never change
 * (moved into a developer message, since the instructions field can't be marked), and the end of the
 * conversation, so each step of a task reuses the steps before it. The stored conversation isn't changed.
 */
export function withCacheMarks(body: Record<string, unknown>): Record<string, unknown> {
  const { instructions, input, ...rest } = body;
  const items: Record<string, unknown>[] =
    typeof input === "string" ? [{ role: "user", content: input }] : Array.isArray(input) ? [...(input as Record<string, unknown>[])] : [];
  for (let i = items.length - 1; i >= 0; i--) {
    const m = marked(items[i]);
    if (m) {
      items[i] = m;
      break;
    }
  }
  const first =
    typeof instructions === "string" && instructions
      ? [{ role: "developer", content: [{ type: "input_text", text: instructions, prompt_cache_breakpoint: BREAKPOINT }] }]
      : [];
  return { ...rest, input: [...first, ...items] };
}

class OpenAIError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function createResponse(
  apiKey: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<OpenAIResponse> {
  const res = await fetch(RESPONSES_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ store: false, ...(modelInfo(String(body.model)).explicitCache ? withCacheMarks(body) : body) }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
  });
  if (!res.ok) {
    const detail = ((await res.json().catch(() => null)) as { error?: { message?: string; code?: string } } | null)?.error;
    if (res.status === 401) throw new OpenAIError("OpenAI rejected the API key. Check it in Navi's settings.", 401);
    const credit = res.status === 429 || detail?.code === "insufficient_quota" ? outOfCreditMessage(`${detail?.code ?? ""} ${detail?.message ?? ""}`) : null;
    if (credit) throw new OpenAIError(credit, 429);
    throw new OpenAIError(`OpenAI error ${res.status}: ${detail?.message ?? res.statusText}`, res.status);
  }
  return (await res.json()) as OpenAIResponse;
}

export function usageOf(response: OpenAIResponse): Usage {
  const total = response.usage?.input_tokens ?? 0;
  const cached = response.usage?.input_tokens_details?.cached_tokens ?? 0;
  // Tokens written to the cache (newer models) are part of input_tokens, and priced on their own.
  const written = response.usage?.input_tokens_details?.cache_write_tokens ?? 0;
  return { input: total - cached - written, cachedInput: cached, cacheWrite: written, output: response.usage?.output_tokens ?? 0 };
}

/** The assistant's text, and whether it refused. */
export function outputText(response: OpenAIResponse): { text: string; refused: boolean } {
  let text = "";
  let refused = false;
  for (const item of response.output) {
    if (item.type !== "message") continue;
    for (const part of (item as OutputMessageItem).content) {
      if (part.type === "output_text") text += part.text;
      else if (part.type === "refusal") refused = true;
    }
  }
  return { text: text.trim(), refused };
}

export function functionCalls(response: OpenAIResponse): FunctionCallItem[] {
  return response.output.filter((item): item is FunctionCallItem => item.type === "function_call");
}
