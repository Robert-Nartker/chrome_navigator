// Shared by the e2e specs: which Chromium to run, and a tiny web server for the test pages.

import type { BrowserContext, Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import path from "node:path";

/** Cloud sandboxes link their preinstalled Chromium here, whatever its version. */
const SANDBOX_CHROMIUM = "/opt/pw-browsers/chromium";
/** Playwright's own Chromium unless NAVI_CHROMIUM (or the sandbox build) is present. */
export const CHROMIUM = process.env.NAVI_CHROMIUM ?? (existsSync(SANDBOX_CHROMIUM) ? SANDBOX_CHROMIUM : undefined);

/** The build, and the copy of it the tests load (see global-setup.ts). */
export const REAL_DIST = path.resolve("dist");
export const DIST = path.resolve(".navi-test-build");

const FIXTURES = path.resolve("tests/fixtures");

/** Serves tests/fixtures/*.html on localhost (any other path is a 404). */
export function startServer(): Promise<{ server: Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = createServer(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      try {
        const body = await readFile(path.join(FIXTURES, path.basename(file)));
        res.writeHead(200, { "content-type": "text/html" }).end(body);
      } catch {
        res.writeHead(404).end("not found");
      }
    });
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://localhost:${port}` });
    });
  });
}

/**
 * A tab that opens from now on and reaches an address `matches` accepts. Newer Chrome reports a tab
 * before its address is set, so checking the address when the tab appears can miss it.
 */
export async function openedPage(context: BrowserContext, matches: (url: string) => boolean, timeoutMs = 10_000): Promise<Page> {
  const before = new Set(context.pages());
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const page = context.pages().find((p) => !before.has(p) && matches(p.url()));
    if (page) return page;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("No new tab reached the address the test expected.");
}

type Part = { type?: string; text?: string; prompt_cache_breakpoint?: unknown };
type Item = { role?: string; type?: string; content?: unknown; output?: unknown };
const isMarked = (v: unknown): v is Part[] => Array.isArray(v) && v.some((p: Part) => p?.prompt_cache_breakpoint);
/** Parts without their cache mark; a single marked text was a plain string before it was marked. */
const plain = (parts: Part[]) =>
  parts.length === 1 && parts[0].type === "input_text" ? parts[0].text : parts.map(({ prompt_cache_breakpoint: _, ...p }) => p);

/**
 * An OpenAI request body as Navi built it, before openai.ts added the cache marks that newer models need
 * (the instructions moved into a marked developer message, the last text marked), so specs can read
 * `instructions` and `input` the same way for every model. Other bodies come back unchanged.
 */
export function unmarked<T>(body: T): T {
  const b = body as { instructions?: unknown; input?: unknown };
  if (!b || !Array.isArray(b.input)) return body;
  const input = [...(b.input as Item[])];
  let instructions = b.instructions;
  if (input[0]?.role === "developer" && isMarked(input[0].content)) instructions = (input.shift()!.content as Part[]).map((p) => p.text).join("");
  const items = input.map((item) =>
    isMarked(item.content) ? { ...item, content: plain(item.content) } : isMarked(item.output) ? { ...item, output: plain(item.output) } : item,
  );
  return { ...b, instructions, input: items } as T;
}
