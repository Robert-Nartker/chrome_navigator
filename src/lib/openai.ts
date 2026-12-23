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

/** Waits before another try after a transient failure: 0.6 s, then 1.8 s (or what the server asks, up to 5 s). */
const RETRY_WAITS_MS = [600, 1800];

export async function createResponse(
  apiKey: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
  timeoutMs: number,
  /** Tries after the first, for failures that usually pass (none where a quick "no answer" is better). */
  retries = RETRY_WAITS_MS.length,
): Promise<OpenAIResponse> {
  const payload = JSON.stringify({ store: false, ...(modelInfo(String(body.model)).explicitCache ? withCacheMarks(body) : body) });
  const deadline = AbortSignal.timeout(timeoutMs);
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(RESPONSES_URL, {
        method: "POST",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: payload,
        signal: AbortSignal.any([signal, deadline]),
      });
    } catch (err) {
      if (signal.aborted) throw err;
      if (deadline.aborted) throw new OpenAIError("OpenAI took too long to answer. Try again in a moment.", 0);
      // A dropped connection (Wi-Fi blip, sleep): try again before giving up.
      if (attempt < retries) {
        await pause(RETRY_WAITS_MS[attempt], signal);
        continue;
      }
      throw new OpenAIError("Couldn't reach OpenAI. Check the internet connection, then try again.", 0);
    }
    if (res.ok) return (await res.json()) as OpenAIResponse;
    const detail = ((await res.json().catch(() => null)) as { error?: { message?: string; code?: string; type?: string } } | null)?.error;
    if (res.status === 401) throw new OpenAIError("OpenAI rejected the API key. Check it in Navi's settings.", 401);
    const credit = res.status === 429 || detail?.code === "insufficient_quota" ? outOfCreditMessage(`${detail?.code ?? ""} ${detail?.message ?? ""}`) : null;
    if (credit) throw new OpenAIError(credit, 429);
    // Busy or a hiccup on OpenAI's side: these usually pass in a second.
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      const asked = Number(res.headers.get("retry-after")) * 1000;
      await pause(Number.isFinite(asked) && asked > 0 ? Math.min(asked, 5000) : RETRY_WAITS_MS[attempt], signal);
      continue;
    }
    throw new OpenAIError(openaiErrorMessage(res.status, detail), res.status);
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason instanceof Error ? signal.reason : new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });
}

/** An OpenAI error in plain words, with the details after (they're in the log for anyone debugging). */
export function openaiErrorMessage(status: number, detail?: { message?: string; code?: string } | null): string {
  const said = detail?.message ? ` (OpenAI said: ${detail.message.slice(0, 200)})` : "";
  if (detail?.code === "context_length_exceeded" || /context (?:length|window)|too many tokens/i.test(detail?.message ?? ""))
    return `This conversation got too long for the AI. Say “new thread” to start a fresh one.${said}`;
  if (status === 429) return `OpenAI is getting too many requests from this key right now. Wait a minute and try again.${said}`;
  if (status >= 500) return `OpenAI had a problem on its side (error ${status}). Try again in a moment.${said}`;
  if (status === 403) return `OpenAI says this key isn't allowed to do that, often because the model needs a verified organization. Check the key's project settings at platform.openai.com.${said}`;
  if (status === 404) return `OpenAI doesn't offer the chosen model to this key. Choose another model in Navi's settings.${said}`;
  return `OpenAI couldn't handle that request (error ${status}).${said}`;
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
