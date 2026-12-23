// The side panel's view: live caption, command cards with collapsible steps, labels, and the log restore.
// Set NAVI_SCREENSHOTS=1 to also save the screenshots in docs/screenshots/.

import { type BrowserContext, type Page, type Route, chromium, expect, test as base } from "@playwright/test";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";

import { tmpdir } from "node:os";
import path from "node:path";

import { installFakeRecognizer } from "./fake-speech";
import { DIST, CHROMIUM, startServer, unmarked } from "./helpers";

const SCREENSHOTS = path.resolve("docs/screenshots");

type Fixtures = {
  context: BrowserContext;
  extensionId: string;
  baseUrl: string;
  site: Page;
  panel: Page;
  /** Give Chromium a fake microphone (a test tone) that's allowed without a prompt. */
  fakeMic: boolean;
  /** Replace Chrome's speech recognizer in extension pages with a scripted one (see `hear`). */
  fakeSpeech: boolean;
  /** With fakeMic: the microphone plays this WAV file once instead of a tone. */
  micFile: string | undefined;
};

const test = base.extend<Fixtures>({
  fakeMic: [false, { option: true }],
  fakeSpeech: [false, { option: true }],
  micFile: [undefined, { option: true }],
  baseUrl: async ({}, use) => {
    const { server, baseUrl } = await startServer();
    await use(baseUrl);
    server.close();
  },
  context: async ({ fakeMic, fakeSpeech, micFile, deviceScaleFactor }, use) => {
    const userDataDir = await mkdtemp(path.join(tmpdir(), "navi-e2e-"));
    const media = fakeMic
      ? [
          "--use-fake-device-for-media-stream",
          "--use-fake-ui-for-media-stream",
          ...(micFile ? [`--use-file-for-fake-audio-capture=${micFile}%noloop`] : []),
        ]
      : [];
    const context = await chromium.launchPersistentContext(userDataDir, {
      executablePath: CHROMIUM,
      headless: true,
      deviceScaleFactor,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, ...media],
    });
    if (fakeSpeech) await context.addInitScript(installFakeRecognizer, "available");
    // Navi's on-device voice downloads its model from Hugging Face; tests never do.
    await context.route("https://huggingface.co/**", (route) => route.abort());
    await use(context);
    await context.close();
    // Each test's Chrome profile is a few hundred MB.
    await rm(userDataDir, { recursive: true, force: true });
  },
  extensionId: async ({ context }, use) => {
    let [worker] = context.serviceWorkers();
    worker ??= await context.waitForEvent("serviceworker");
    await use(new URL(worker.url()).host);
  },
  site: async ({ context, baseUrl }, use) => {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(`${baseUrl}/index.html`);
    await use(page);
  },
  panel: async ({ context, extensionId, site }, use) => {
    // The setup tab opens on install; close it so it doesn't count as a web tab.
    for (const p of context.pages()) if (p.url().includes("setup.html")) await p.close();
    await site.bringToFront();
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await panel.waitForFunction(() => "navi" in window);
    await use(panel);
  },
});

type Hooks = {
  navi: {
    run(t: string, source?: "typed" | "voice"): Promise<void>;
    lastReply(): string;
    startListening(): Promise<void>;
    stopListening(): void;
    lastSaid: Promise<string>;
    speaker: { busy: boolean };
  };
};

/** Navi on and asleep, listening for “wake up” (as Start when Chrome opens leaves it). */
const onAsleep = (panel: Page) => panel.evaluate(() => chrome.runtime.sendMessage({ type: "navi:test", action: "asleep" }));

const lastSaid = (panel: Page) => panel.evaluate(() => (window as unknown as Hooks).navi.lastSaid);

/** A command as if spoken (these cards come from the voice pipeline: router, then the AI). */
async function run(panel: Page, command: string) {
  await panel.evaluate((text) => (window as unknown as Hooks).navi.run(text, "voice"), command);
}

/** Navi's background page (offscreen document), where the mic and recognizer run. */
async function earsPage(panel: Page): Promise<Page> {
  const isEars = (p: Page) => p.url().endsWith("/offscreen.html");
  return panel.context().pages().find(isEars) ?? (await panel.context().waitForEvent("page", { predicate: isEars }));
}

/** Whether the fake recognizer is started (Navi ignores one it has stopped). */
async function recognizerLive(panel: Page): Promise<boolean> {
  return (await earsPage(panel)).evaluate(() => !!(window as unknown as { __recognition?: { live: boolean } }).__recognition?.live);
}

/** Whether a recognizer is listening right now (false if Navi's background page has closed, as it does when off). */
async function micOpen(panel: Page): Promise<boolean> {
  const ears = panel.context().pages().find((p) => p.url().endsWith("/offscreen.html"));
  if (!ears) return false;
  return ears.evaluate(() => !!(window as unknown as { __recognition?: { live: boolean } }).__recognition?.live).catch(() => false);
}

/** Speech from the fake recognizer: interim words, or a final phrase (with its other guesses). */
async function hear(panel: Page, transcript: string, isFinal = false, others: string[] = []) {
  // Navi ignores a recognizer it has stopped: speak once its current one has started.
  await expect.poll(() => recognizerLive(panel)).toBe(true);
  await (await earsPage(panel)).evaluate(
    ([text, final, alts]) => (window as unknown as { __hear(t: string, f: boolean, o: string[]): void }).__hear(text, final, alts),
    [transcript, isFinal, others] as const,
  );
}

/**
 * Mocks Claude: the quick router model sends everything to the agent, unless `routed` maps the phrase to a
 * command. The agent clicks Subscribe, then answers `reply`. `hold` delays the agent's final answer.
 */
async function mockClaude(
  context: BrowserContext,
  opts: { reply?: string; routed?: Record<string, string>; hold?: Promise<void> } = {},
) {
  await context.route("https://api.anthropic.com/**", async (route: Route) => {
    const body = unmarked(route.request().postDataJSON()) as {
      model: string;
      messages: { role: string; content: unknown }[];
      output_config?: { format?: unknown };
    };
    let content: unknown[];
    // The quick router asks for structured JSON.
    if (body.output_config?.format) {
      // Only what was just heard counts, not the recent commands listed before it.
      const said = JSON.stringify(body.messages).match(/Heard: \\"(.*?)\\"/)?.[1] ?? "";
      const hit = Object.entries(opts.routed ?? {}).find(([phrase]) => said.includes(phrase));
      content = [{ type: "text", text: JSON.stringify(hit ? { route: "command", command: hit[1] } : { route: "agent", command: "" }) }];
    } else if (body.messages.length === 1) {
      const id = Number(String(body.messages[0].content).match(/\[(\d+)\] button "Subscribe"/)?.[1]);
      content = [{ type: "tool_use", id: "toolu_1", name: "click", input: { element_id: id } }];
    } else {
      await opts.hold;
      content = [{ type: "text", text: opts.reply ?? "Subscribed." }];
    }
    // (A cancelled command has already dropped the request.)
    await route
      .fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          id: "msg", type: "message", role: "assistant", model: body.model, stop_sequence: null,
          usage: { input_tokens: 900, output_tokens: 40 },
          stop_reason: (content[0] as { type: string }).type === "tool_use" ? "tool_use" : "end_turn",
          content,
        }),
      })
      .catch(() => undefined);
  });
}

async function useClaude(panel: Page, routerModel = "off") {
  await panel.evaluate(
    (router) => chrome.storage.local.set({ settings: { apiKey: "sk-ant-test", model: "claude-opus-5-5", routerModel: router } }),
    routerModel,
  );
  await panel.waitForFunction(() => document.getElementById("key-banner")?.hidden === true);
}

test("an AI command is one card: what you said, its steps in one collapsed row, and the reply", async ({ panel, site, context }) => {
  await mockClaude(context);
  await useClaude(panel);
  await run(panel, "hit the subscribe thing for me");
  await expect(site.locator("#subs")).toHaveText("1");

  const card = panel.locator("#log > li.turn").last();
  await expect(card.locator("li.user")).toContainText("hit the subscribe thing for me");
  await expect(card.locator("li.navi")).toContainText("Subscribed.");
  await expect(card.locator("li.navi .meta")).toContainText(/AI · 2 steps/);
  // Every step sits in the card's single step row, collapsed: in the page, but hidden.
  await expect(card.locator(".trace")).toHaveCount(1);
  await expect(card.locator("li.step")).toHaveText(["Thinking…", /^Clicking .*Subscribe/, "Step 2…"]);
  await expect(card.locator("li.step").first()).toBeHidden();
  const summary = card.locator(".trace summary");
  await expect(summary).toContainText("3 steps");
  await expect(card.locator(".trace")).toHaveAttribute("data-state", "ok");
  expect(await panel.evaluate(() => (window as unknown as Hooks).navi.lastReply())).toBe("Subscribed.");

  // Keyboard: Enter opens the row, Space closes it.
  await summary.focus();
  await panel.keyboard.press("Enter");
  await expect(card.locator("details")).toHaveAttribute("open", "");
  await expect(card.locator("li.step").nth(1)).toBeVisible();
  await panel.keyboard.press("Space");
  await expect(card.locator("details")).not.toHaveAttribute("open", "");
  await expect(card.locator("li.step").nth(1)).toBeHidden();

  // Screen readers hear the reply, not the steps.
  const spoken = await panel.locator("#announcer").textContent();
  expect(spoken).toContain("Subscribed.");
  expect(spoken).not.toContain("Thinking");
  await expect(panel.locator("#log")).not.toHaveAttribute("aria-live", /.+/);
});

test("a reply that only confirms is shown with a chime, not read aloud; an answer is read aloud", async ({ panel, site, context }) => {
  await mockClaude(context, { reply: "[done] Subscribed to the channel." });
  await useClaude(panel);
  await run(panel, "hit the subscribe thing for me");
  await expect(site.locator("#subs")).toHaveText("1");
  const reply = panel.locator("#log > li.turn").last().locator("li.navi");
  await expect(reply).toContainText("Subscribed to the channel.");
  await expect(reply).not.toContainText("[done]");
  await panel.waitForTimeout(300);
  expect(await lastSaid(panel)).not.toContain("Subscribed");

  await context.unroute("https://api.anthropic.com/**");
  await mockClaude(context, { reply: "Done, and you now follow 2 channels." });
  await run(panel, "hit the subscribe thing again");
  await expect.poll(() => lastSaid(panel)).toContain("you now follow 2 channels");
});

test("while Navi works, the card shows a spinner with the latest step and the caption follows it", async ({ panel, context }) => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  await mockClaude(context, { hold });
  await useClaude(panel);
  const done = run(panel, "hit the subscribe thing for me");

  const card = panel.locator("#log > li.turn").last();
  await expect(card).toHaveAttribute("data-state", "working");
  await expect(card.locator(".trace")).toHaveAttribute("data-state", "working");
  await expect(card.locator(".trace-label")).toHaveText("Step 2…");
  await expect(card.locator(".trace-time")).toHaveText(/\d/);
  await expect(panel.locator("#status-text")).toHaveText("Working");
  await expect(panel.locator("#voice")).toHaveAttribute("data-state", "working");
  await expect(panel.locator("#caption-hint")).toHaveText("Step 2…");

  release();
  await done;
  await expect(card).toHaveAttribute("data-state", "done");
  await expect(card.locator(".trace-label")).toHaveText("3 steps");
  await expect(panel.locator("#status-text")).toHaveText("Off");
});

test("“stop” mid-task ends it, and the card says so", async ({ panel, context }) => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  await mockClaude(context, { hold });
  await useClaude(panel);
  const first = run(panel, "hit the subscribe thing for me");
  const card = panel.locator("#log > li.turn").filter({ hasText: "hit the subscribe thing" });
  await expect(card.locator(".trace-label")).toHaveText("Step 2…");

  await run(panel, "stop");
  await first;
  await expect(card.locator("li.info").last()).toContainText("Cancelled.");
  await expect(card).toHaveAttribute("data-state", "done");
  await expect(card.locator(".trace")).not.toHaveAttribute("data-state", "working");
  // "stop" is its own card after the cancelled one.
  const cards = panel.locator("#log > li.turn");
  await expect(cards.last().locator("li.user")).toContainText("stop");
  await expect(panel.locator("#status-text")).toHaveText("Off");
  release();
});

test("fast commands and unrecognized ones stay compact; notes sit between cards", async ({ panel }) => {
  // The greeting is a standalone note, not a card.
  await expect(panel.locator("#log > li.info").filter({ hasText: "keeps listening" })).toHaveCount(1);

  await run(panel, "scroll down");
  const fast = panel.locator("#log > li.turn").last();
  await expect(fast.locator("li.navi")).toContainText("Scrolling down");
  await expect(fast.locator("li.step")).toHaveCount(1);
  await expect(fast.locator("li.step")).toContainText("Fast path");
  // Quick commands are just what you said and the result: no steps row.
  await expect(fast).toHaveAttribute("data-kind", "quick");
  await expect(fast.locator(".trace")).toBeHidden();

  // No AI key, and Chrome's on-device AI can't run here: Navi says so once...
  await run(panel, "flibbertigibbet the wobbly thing");
  await expect(panel.locator("#log li.navi").last()).toContainText("on-device AI isn't working here");
  // ...then no match is just the step itself, shown without opening the row.
  await run(panel, "flibbertigibbet the wobbly thing");
  const unknown = panel.locator("#log > li.turn").last();
  await expect(unknown.locator("li.navi")).toHaveCount(0);
  await expect(unknown.locator(".trace-label")).toBeVisible();
  await expect(unknown.locator(".trace-label")).toContainText("Not a built-in command");
  // Not understood: one faint line rather than a card.
  await expect(unknown).toHaveAttribute("data-kind", "quiet");
});

test("opening Navi after a break starts a fresh thread; the earlier one is still in the thread menu", async ({ panel, context, extensionId }) => {
  await run(panel, "what time is it");
  await expect(panel.locator("#log li.navi .text").last()).toHaveText(/^It's \d/);
  await panel.waitForTimeout(500);
  await panel.close();
  // (A break of any length, for the test.)
  const reopened = await context.newPage();
  await reopened.goto(`chrome-extension://${extensionId}/sidepanel.html?freshAfterMs=0`);
  await reopened.waitForFunction(() => "navi" in window);
  await expect.poll(() => reopened.evaluate(async () => ((await chrome.runtime.sendMessage({ type: "navi:hello" })) as { threads: { threads: unknown[] } }).threads.threads.length)).toBe(2);
  await expect(reopened.locator("#log li.user")).toHaveCount(0);
  // Reloading the same panel keeps it on that fresh thread (no third one).
  await reopened.reload();
  await reopened.waitForFunction(() => "navi" in window);
  await reopened.waitForTimeout(500);
  expect(await reopened.evaluate(async () => ((await chrome.runtime.sendMessage({ type: "navi:hello" })) as { threads: { threads: unknown[] } }).threads.threads.length)).toBe(2);
});

test("reopening the panel rebuilds the same cards", async ({ panel, site, context }) => {
  await mockClaude(context, { routed: { "smash that sub": "click subscribe" } });
  await useClaude(panel, "claude-sonnet-5-5");
  // (Not a scroll: a smooth scroll still moving could carry Subscribe off screen before the AI looks.)
  await run(panel, "what time is it");
  await run(panel, "yo smash that sub thingy");
  await run(panel, "hit the subscribe thing for me");
  await expect(site.locator("#subs")).toHaveText("2");
  await expect(panel.locator("#log li.navi .text").last()).toContainText("Subscribed.");

  const url = panel.url();
  await panel.waitForTimeout(500); // the log is saved shortly after each entry
  await panel.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  await reopened.waitForFunction(() => "navi" in window);

  const cards = reopened.locator("#log > li.turn");
  await expect(cards).toHaveCount(3);
  await expect(reopened.locator("#log > li.info").filter({ hasText: "keeps listening" })).toHaveCount(1);
  const routed = cards.nth(1);
  await expect(routed.locator("li.user")).toContainText("yo smash that sub thingy");
  await expect(routed.locator("li.step").first()).toContainText("Understood as “click subscribe”");
  // A routed command shows what the router made of the speech, and no steps row.
  await expect(routed.locator("li.heard")).toHaveText("heard as “click subscribe”");
  await expect(routed.locator(".trace")).toBeHidden();
  const ai = cards.nth(2);
  await expect(ai.locator("li.user")).toContainText("hit the subscribe thing for me");
  await expect(ai.locator("li.step")).toHaveCount(3);
  await expect(ai.locator("li.step").first()).toBeHidden();
  await expect(ai.locator(".trace-label")).toHaveText("3 steps");
  await expect(ai.locator(".trace-time")).toHaveText(/\d/);
  await expect(ai.locator("li.navi")).toContainText("Subscribed.");
  expect(await reopened.evaluate(() => (window as unknown as Hooks).navi.lastReply())).toBe("Subscribed.");

  // The rebuilt row still opens and closes.
  await ai.locator(".trace summary").click();
  await expect(ai.locator("li.step").first()).toBeVisible();

  // New commands after the restore start their own card.
  await run(reopened, "scroll up");
  await expect(cards).toHaveCount(4);
  await expect(cards.last().locator("li.navi")).toContainText("Scrolling up");
});

test("a log saved before cards existed is grouped by order, and survives the worker restarting", async ({ panel, context }) => {
  await panel.waitForTimeout(500); // let the greeting's save go first
  await panel.evaluate(() =>
    chrome.storage.local.set({
      panelLog: [
        { kind: "info", text: "Hi! Old greeting." },
        { kind: "user", text: "open the news" },
        { kind: "step", text: "Thinking…" },
        { kind: "step", text: "Opening example.com" },
        { kind: "navi", text: "Opened the news.", meta: "AI · 2 steps · 3.1s · $0.002" },
        { kind: "info", text: "Went to sleep." },
      ],
    }),
  );
  // Chrome stops idle workers; the next one loads the saved log.
  const cdp = await context.newCDPSession(panel);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  const reopened = await context.newPage();
  await reopened.goto(panel.url());
  await panel.close();
  await reopened.waitForFunction(() => "navi" in window);
  const card = reopened.locator("#log > li.turn");
  await expect(card).toHaveCount(1);
  await expect(card.locator("li.step")).toHaveCount(2);
  await expect(card.locator(".trace-label")).toHaveText("2 steps");
  await expect(card.locator("li.navi")).toContainText("Opened the news.");
  await expect(reopened.locator("#log > li.info")).toHaveText(["Hi! Old greeting.", "Went to sleep."]);
});

test.describe("threads", () => {
  type Chat = { asked: string; users: string[] };
  /**
   * Mocks Claude as a chat: it answers "Answer to: <what was asked>", and records each request's user
   * messages. Answers to questions containing `slow` wait for `hold`.
   */
  async function mockChat(context: BrowserContext, opts: { slow?: string; hold?: Promise<void> } = {}) {
    const chats: Chat[] = [];
    await context.route("https://api.anthropic.com/**", async (route: Route) => {
      const body = unmarked(route.request().postDataJSON()) as { model: string; messages: { role: string; content: unknown }[] };
      const text = (c: unknown) =>
        typeof c === "string" ? c : Array.isArray(c) ? c.map((b: { text?: string }) => b.text ?? "").join("") : "";
      const users = body.messages.filter((m) => m.role === "user").map((m) => text(m.content)).filter(Boolean);
      const asked = /(?:Typed message|Command): "(.*)"/.exec(users.at(-1) ?? "")?.[1] ?? "";
      chats.push({ asked, users });
      if (opts.slow && asked.includes(opts.slow)) await opts.hold;
      await route
        .fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            id: "msg", type: "message", role: "assistant", model: body.model, stop_sequence: null, stop_reason: "end_turn",
            usage: { input_tokens: 900, output_tokens: 20 },
            content: [{ type: "text", text: `Answer to: ${asked}` }],
          }),
        })
        .catch(() => undefined);
    });
    return chats;
  }
  const type = (panel: Page, text: string) => panel.evaluate((t) => (window as unknown as Hooks).navi.run(t, "typed"), text);
  const feedText = (panel: Page) => panel.locator("#log").innerText();

  test("a key saved a moment ago is used by the very next command", async ({ panel, context }) => {
    const chats = await mockChat(context);
    // No waiting for the change to reach Navi's background: the command right after uses the key.
    await panel.evaluate(() => chrome.storage.local.set({ settings: { apiKey: "sk-ant-test", model: "claude-opus-5-5", routerModel: "off" } }));
    await type(panel, "what's a good name for a cat");
    expect(chats).toHaveLength(1);
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Answer to: what's a good name for a cat");
  });

  test("each thread has its own feed and AI conversation: new thread, back by name, list", async ({ panel, context }) => {
    const chats = await mockChat(context);
    await useClaude(panel);
    await type(panel, "my favorite color is green");
    await expect(panel.locator("#thread-title")).toHaveText("My favorite color is green");

    // A new thread starts empty, with a fresh conversation (said, so no AI call for the command itself).
    await run(panel, "new thread");
    await expect(panel.locator("#thread-title")).toHaveText("New thread");
    await expect(panel.locator("#log > li")).toHaveCount(0);
    await expect(panel.locator("#feed-empty")).toBeVisible();
    expect(chats).toHaveLength(1);
    await type(panel, "what's my favorite color?");
    expect(chats[1].users).toHaveLength(1);
    expect(chats[1].users[0]).not.toContain("green");
    await expect(panel.locator("#feed-empty")).toBeHidden();
    expect(await feedText(panel)).not.toContain("my favorite color is green");

    // Back by name: its feed, and the same conversation continues.
    await run(panel, "go back to the favorite color thread");
    await expect(panel.locator("#thread-title")).toHaveText("My favorite color is green");
    await expect(panel.locator("#log li.user .text")).toHaveText(["my favorite color is green"]);
    await type(panel, "and my favorite food is pizza");
    expect(chats[2].users.map((u) => /"(.*)"/.exec(u)?.[1])).toEqual(["my favorite color is green", "and my favorite food is pizza"]);

    // "Previous thread" goes to the one used before; asking for an unknown one lists them.
    await run(panel, "previous thread");
    await expect(panel.locator("#thread-title")).toHaveText("What's my favorite color");
    await run(panel, "switch to the taxes thread");
    await expect(panel.locator("#log > li.solo.navi .text").last()).toHaveText(
      "I couldn't tell which thread you meant by “taxes”. Your threads: What's my favorite color, My favorite color is green.",
    );
    await expect.poll(() => lastSaid(panel)).toContain("I couldn't tell which thread");
    await run(panel, "list my threads");
    await expect(panel.locator("#log > li.solo.navi .text").last()).toHaveText(
      "You have 2 threads: What's my favorite color (this one), My favorite color is green.",
    );
    await run(panel, "rename this thread to quiz");
    await expect(panel.locator("#thread-title")).toHaveText("Quiz");

    // Once a thread's conversation has expired, the AI gets a recap of it instead.
    await run(panel, "go to the first thread");
    await panel.evaluate(() => (window as unknown as { navi: { resetConversation(): Promise<void> } }).navi.resetConversation());
    await type(panel, "what did I tell you?");
    const recap = chats.at(-1)!;
    expect(recap.users).toHaveLength(1);
    expect(recap.users[0]).toContain("Earlier in this thread (“My favorite color is green”), oldest first:\nUser: my favorite color is green\nNavi: Answer to: my favorite color is green\nUser: and my favorite food is pizza");
  });

  test("a task keeps running in its own thread while you start another; something asked there takes over at once", async ({ panel, context }) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    const chats = await mockChat(context, { slow: "research standing desks", hold });
    await useClaude(panel);
    const first = type(panel, "research standing desks");
    await expect(panel.locator("#log > li.turn")).toHaveAttribute("data-state", "working");

    // "New thread" said while it works: it doesn't wait. The running task is named, and can't be deleted.
    await run(panel, "new thread");
    await expect(panel.locator("#thread-title")).toHaveText("New thread");
    await expect(panel.locator("#thread-running")).toHaveText("Working in “Research standing desks”");
    await panel.locator("#thread-current").click();
    const menu = panel.locator("#thread-list li");
    await expect(menu).toHaveCount(2);
    await expect(menu.filter({ hasText: "Research standing desks" }).locator(".when")).toHaveText("working");
    await expect(menu.filter({ hasText: "Research standing desks" }).getByRole("button", { name: /^Delete/ })).toBeDisabled();
    await panel.keyboard.press("Escape");
    await expect(panel.locator("#thread-menu")).toBeHidden();

    // Typed here meanwhile: Navi stops the research and answers this, here, right away.
    const second = type(panel, "what time is it in tokyo");
    await first;
    await expect.poll(() => chats.length).toBe(2);
    release();
    await second;
    await panel.locator("#thread-current").click();
    await panel.locator(".thread-pick", { hasText: "Research standing desks" }).click();
    await expect(panel.locator("#log > li.turn")).toHaveAttribute("data-state", "done");
    await expect(panel.locator("#log li.info").last()).toHaveText("Stopped for what you said next.");
    expect(await feedText(panel)).not.toContain("tokyo");
    expect(chats[1]).toMatchObject({ asked: "what time is it in tokyo" });
    // A fresh conversation: nothing from the desk research.
    expect(chats[1].users).toHaveLength(1);
    expect(chats[1].users[0]).not.toContain("desks");
    await expect(panel.locator("#thread-running")).toBeHidden();

    await panel.locator("#thread-current").click();
    await panel.locator(".thread-pick", { hasText: "What time is it in tokyo" }).click();
    await expect(panel.locator("#thread-menu")).toBeHidden();
    await expect(panel.locator("#log li.navi .text")).toHaveText(["Answer to: what time is it in tokyo"]);
  });

  test("threads and their feeds survive the worker restarting and the panel reopening; deleting one forgets its feed", async ({ panel, context }) => {
    await mockChat(context);
    await useClaude(panel);
    await type(panel, "plan a trip to denver");
    // The panel's + starts a thread too.
    await panel.locator("#thread-new").click();
    await expect(panel.locator("#thread-title")).toHaveText("New thread");
    await expect(panel.locator("#command-input")).toBeFocused();
    await run(panel, "rename this thread to taxes");
    await expect(panel.locator("#thread-title")).toHaveText("Taxes");
    await type(panel, "when are taxes due");
    await panel.waitForTimeout(500); // saves are batched

    const cdp = await context.newCDPSession(panel);
    await cdp.send("ServiceWorker.enable");
    await cdp.send("ServiceWorker.stopAllWorkers");
    const reopened = await context.newPage();
    await reopened.goto(panel.url());
    await panel.close();
    await reopened.waitForFunction(() => "navi" in window);
    await expect(reopened.locator("#thread-title")).toHaveText("Taxes");
    await expect(reopened.locator("#log li.user .text")).toHaveText(["when are taxes due"]);

    await reopened.locator("#thread-current").click();
    await reopened.getByRole("button", { name: "Delete thread Taxes" }).click();
    await expect(reopened.locator("#thread-title")).toHaveText("Plan a trip to denver");
    await expect(reopened.locator("#log li.user .text")).toHaveText(["plan a trip to denver"]);
    await expect(reopened.locator("#thread-list li")).toHaveCount(1);
    await reopened.waitForTimeout(500);
    const saved = await reopened.evaluate(async () => (await chrome.storage.local.get("panelLog")).panelLog as { text: string }[]);
    expect(saved.map((e) => e.text)).not.toContain("when are taxes due");
  });
});

test("labels: the on/off switch, Stay awake, and the Flags and Grid toggles", async ({ panel }) => {
  // Navi starts off: the power button says so, and a screen reader hears “Navi, switch, off”.
  await expect(panel.getByRole("switch", { name: "Navi" })).toHaveAttribute("aria-checked", "false");
  await expect(panel.locator("#status-text")).toHaveText("Off");
  await expect(panel.locator("#stay-awake")).toHaveAttribute("aria-pressed", "false");
  await expect(panel.locator("#ptt-hint")).toHaveText(/^(?:Ctrl\+Space: one command)?$/);
  await expect(panel.locator("#toggle-numbers")).toHaveText("Flags");
  await expect(panel.locator("#toggle-grid")).toHaveText("Grid");
  await run(panel, "show numbers");
  await expect(panel.locator("#toggle-numbers")).toHaveText("Hide flags");
  await expect(panel.locator("#toggle-numbers")).toHaveAttribute("data-on", "true");
  await run(panel, "hide numbers");
  await expect(panel.locator("#toggle-numbers")).toHaveText("Flags");
});

test.describe("live caption", () => {
  test.use({ fakeMic: true, fakeSpeech: true });

  test("a headset mic (AirPods) gets a short note under the caption that goes away, not a long error", async ({ panel, context }) => {
    // The system's name for AirPods' mic, and a built-in one beside it, in Navi's listening page (from the start:
    // turning Navi off can close that page, and a new one opens).
    await context.addInitScript(() => {
      if (!location.href.endsWith("/offscreen.html")) return;
      const devices = [
        { kind: "audioinput", deviceId: "default", label: "Default - Headset (AirPods Pro Hands-Free AG Audio)", groupId: "a" },
        { kind: "audioinput", deviceId: "mic2", label: "Microphone Array (Realtek(R) Audio)", groupId: "b" },
      ];
      navigator.mediaDevices.enumerateDevices = async () => devices as unknown as MediaDeviceInfo[];
    });
    // Listening starts: the mic is checked.
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    const hint = panel.locator("#caption-hint");
    await expect(hint).toHaveText("Headset mics like AirPods can make Navi mishear you. “Microphone Array (Realtek(R) Audio)” works better (Settings → Listening).");
    await expect(panel.locator("#log li.error")).toHaveCount(0);
    // It passes on its own.
    await expect(hint).not.toContainText("Headset mics", { timeout: 15_000 });
  });

  test("shows what Navi hears in large type, with a clear asleep / listening / off state", async ({ panel }) => {
    await onAsleep(panel);
    const voice = panel.locator("#voice");
    await expect(voice).toHaveAttribute("data-state", "sleeping");
    await expect(panel.locator("#status-text")).toHaveText("Asleep");
    await expect(panel.locator("#caption-hint")).toHaveText("Asleep: say “wake up”");
    await expect(panel.locator("#mic")).toHaveAttribute("aria-checked", "true");

    // Before the wake word nothing is shown (or acted on).
    await hear(panel, "so I told my friend");
    await expect(panel.locator("#interim")).toHaveText("");
    await expect(panel.locator("#caption-hint")).toBeVisible();
    // A finished phrase without the name shows briefly, so a missed "Hey Navi" is easy to spot.
    await hear(panel, "so I told my friend", true);
    await expect(panel.locator("#caption-hint")).toHaveText("Heard “so I told my friend”. Say “wake up” first.");
    await expect(panel.locator("#log li.user .text").filter({ hasText: "so I told my friend" })).toHaveCount(0);

    await hear(panel, "hey navi", true);
    await expect(voice).toHaveAttribute("data-state", "awake");
    await expect(panel.locator("#status-text")).toHaveText("Listening");
    await expect(panel.locator("#voice .bars")).toBeVisible();

    await hear(panel, "scroll down a");
    await expect(panel.locator("#interim")).toHaveText("scroll down a");
    await expect(panel.locator("#interim")).toBeVisible();
    await expect(panel.locator("#caption-hint")).toBeHidden();
    const size = await panel.locator("#interim").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    expect(size).toBeGreaterThanOrEqual(18);

    // The final phrase becomes a command card, and the caption clears.
    await hear(panel, "scroll down a little", true);
    await expect(panel.locator("#interim")).toHaveText("");
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toContainText("scroll down a little");

    await panel.evaluate(() => (window as unknown as Hooks).navi.stopListening());
    await expect(voice).toHaveAttribute("data-state", "off");
    await expect(panel.locator("#status-text")).toHaveText("Off");
    await expect(panel.locator("#mic")).toHaveAttribute("aria-checked", "false");
    await expect(panel.locator("#caption-hint")).toContainText("Navi is off: the mic is closed and nothing is loaded.");
    // Turned on with the power button, Navi is awake: just talk.
    await panel.locator("#mic").click();
    await expect(voice).toHaveAttribute("data-state", "awake");
    await expect(panel.locator("#caption-hint")).toHaveText("Listening: just say a command");
    await hear(panel, "scroll up a little", true);
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toContainText("scroll up a little");
  });

  test("the name wakes Navi before the phrase ends; a phrase the recognizer holds on to still runs; “wake up” works", async ({ panel }) => {
    await onAsleep(panel);
    const voice = panel.locator("#voice");
    await expect(voice).toHaveAttribute("data-state", "sleeping");
    // Words still being spoken: Navi is awake as soon as it hears its name.
    await hear(panel, "hey navi what time");
    await expect(voice).toHaveAttribute("data-state", "awake");
    await hear(panel, "hey navi what time is it");
    // The caption shows the command, without the name.
    await expect(panel.locator("#interim")).toHaveText("what time is it");
    // The recognizer never finishes the phrase: after a short pause Navi does, and runs it.
    const card = panel.locator("#log > li.turn").last();
    await expect(card.locator("li.user")).toHaveText(/what time is it/, { timeout: 4000 });
    await expect(card.locator("li.navi .text")).toHaveText(/^It's \d/);
    await expect(panel.locator("#interim")).toHaveText("");

    await hear(panel, "go to sleep", true);
    await expect(voice).toHaveAttribute("data-state", "sleeping");
    await hear(panel, "wake up", true);
    await expect(voice).toHaveAttribute("data-state", "awake");

    // Chrome splits a phrase at a short pause: the pieces run as one ("8 thousand", not "8").
    await hear(panel, "type 8", true);
    await hear(panel, "thousand", true);
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toHaveText(/type 8 thousand/);

    // The recognizer's best guess isn't a command, but its runner-up is: that runs.
    await hear(panel, "what time isn't", true, ["what time is it"]);
    const last = panel.locator("#log > li.turn").last();
    await expect(last.locator("li.user")).toHaveText(/what time is it/);
    await expect(last.locator("li.step").filter({ hasText: "Heard “what time isn't”, which sounds like “what time is it”" })).toHaveCount(1);
    // A runner-up said in so many words beats a best guess that only loosely sounds like a command.
    await hear(panel, "scroll the page a little", true, ["scroll up a little"]);
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toHaveText(/scroll up a little/);
    // Never one that closes something.
    const tabs = await panel.evaluate(async () => (await chrome.tabs.query({})).length);
    await hear(panel, "close the door", true, ["close tab"]);
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toHaveText(/close the door/);
    expect(await panel.evaluate(async () => (await chrome.tabs.query({})).length)).toBe(tabs);
  });

  test("the start of a command waits for the rest when Chrome ends the phrase too soon (“scroll to the” … “top”)", async ({ panel }) => {
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "awake");
    await hear(panel, "scroll to the", true);
    // Chrome finished the first words; the rest comes a second later.
    await panel.waitForTimeout(1000);
    await hear(panel, "top", true);
    const said = panel.locator("#log li.user .text");
    await expect(said.last()).toHaveText(/scroll to the top/);
    await panel.waitForTimeout(500);
    await expect(said).toHaveCount(1);
  });

  test("“stop” on its own ends a task any time, even asleep and without the name", async ({ panel, context }) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    await mockClaude(context, { hold });
    await useClaude(panel);
    await onAsleep(panel);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    const working = run(panel, "hit the subscribe thing for me");
    const card = panel.locator("#log > li.turn").last();
    await expect(card.locator(".trace-label")).toHaveText("Step 2…");
    await hear(panel, "Stop.", true);
    await working;
    await expect(card.locator("li.info").last()).toContainText("Cancelled.");
    await expect(card).toHaveAttribute("data-state", "done");
    release();
  });

  test("while Navi works, a Stop button in the panel stops it", async ({ panel, context }) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    await mockClaude(context, { hold });
    await useClaude(panel);
    const stop = panel.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeHidden();
    const working = run(panel, "hit the subscribe thing for me");
    const card = panel.locator("#log > li.turn").filter({ hasText: "hit the subscribe thing" });
    await expect(card.locator(".trace-label")).toHaveText("Step 2…");
    await expect(stop).toBeVisible();
    await stop.click();
    await working;
    await expect(card.locator("li.info").last()).toContainText("Cancelled.");
    await expect(stop).toBeHidden();
    release();
  });

  test("asleep, “Wake-up.” (as Whisper writes it, with a hyphen) wakes Navi", async ({ panel }) => {
    await onAsleep(panel);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    await hear(panel, "Wake-up.", true);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "awake");
  });

  test("asleep, “Wake ups.” (as both models sometimes write it) wakes Navi, with nothing left over to run", async ({ panel }) => {
    await onAsleep(panel);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    await hear(panel, "Wake ups.", true);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "awake");
    // Just woken: the "s" isn't left over as a command of its own ("ups.").
    await panel.waitForTimeout(800);
    await expect(panel.locator("#log li.user .text")).toHaveCount(0);
  });

  test("recording your mic in the recognizer tester turns Navi off meanwhile, then back on asleep as it was", async ({ panel, context, extensionId }) => {
    await onAsleep(panel);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    const lab = await context.newPage();
    await lab.goto(`chrome-extension://${extensionId}/asr-lab.html?clipSeconds=0.05`);
    const download = lab.waitForEvent("download");
    await lab.getByRole("button", { name: "Start recording" }).click();
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "off");
    await download;
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
  });

  test("a burst of commands, built-in and AI, said over each other: Navi ends idle, on the last one, with nothing stuck", async ({ panel, context }) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    await mockClaude(context, { hold });
    await useClaude(panel);
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    const said = [
      "hit the subscribe thing for me", "scroll down", "hit the subscribe thing for me", "what time is it", "stop",
      "subscribe to this channel for me", "scroll up", "hit the subscribe thing again", "new thread", "hit the subscribe thing for me",
      "what time is it",
    ];
    const runs: Promise<void>[] = [];
    for (const text of said) {
      runs.push(run(panel, text));
      await panel.waitForTimeout(120);
    }
    release();
    await Promise.all(runs);
    const busy = () => panel.evaluate(() => chrome.runtime.sendMessage({ type: "navi:test", action: "busy" }));
    await expect.poll(busy).toBe(false);
    // Not stuck on "Working", no step still spinning, no failure; the last command is the one answered.
    await expect(panel.locator("#status-text")).not.toHaveText("Working");
    await expect(panel.locator("#log .trace-label").filter({ hasText: /…$/ })).toHaveCount(0);
    await expect(panel.locator("#log li.error").filter({ hasText: /went wrong/i })).toHaveCount(0);
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toContainText("what time is it");
    await expect(panel.locator("#log > li.turn").last().locator("li.navi .text")).toHaveText(/^It's \d/);
    // And the next command still works normally.
    await run(panel, "scroll down");
    await expect(panel.locator("#log > li.turn").last().locator("li.navi .text")).toHaveText("Scrolling down");
  });

  test("turning Navi off stops what it's doing, and “stop” works however the recognizer spells it", async ({ panel, context }) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    await mockClaude(context, { hold });
    await useClaude(panel);
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    const task = (text: string) => panel.locator("#log > li.turn").filter({ hasText: text });

    const first = run(panel, "hit the subscribe thing for me");
    await expect(task("hit the subscribe thing").locator(".trace-label")).toHaveText("Step 2…");
    await panel.getByRole("switch", { name: "Navi" }).click();
    await first;
    await expect(task("hit the subscribe thing").locator("li.info").last()).toContainText("Cancelled.");
    await expect(panel.locator("#status-text")).toHaveText("Off");

    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    const second = run(panel, "subscribe to this channel for me");
    await expect(task("subscribe to this channel").locator(".trace-label")).toHaveText("Step 2…");
    await hear(panel, "St O P.", true);
    await second;
    await expect(task("subscribe to this channel").locator("li.info").last()).toContainText("Cancelled.");
    release();
  });

  test("a new command while Navi works takes over at once, and the AI hears what it had done (“no, the other one”)", async ({ panel, context }) => {
    let release = () => {};
    const hold = new Promise<void>((resolve) => (release = resolve));
    await mockClaude(context, { hold });
    await useClaude(panel);
    // What the AI is sent.
    const asked: string[] = [];
    await context.route("https://api.anthropic.com/**", (route) => {
      asked.push(JSON.stringify(unmarked(route.request().postDataJSON())));
      return route.fallback();
    });
    const task = (text: string) => panel.locator("#log > li.turn").filter({ hasText: text });

    const first = run(panel, "hit the subscribe thing for me");
    await expect(task("hit the subscribe thing").locator(".trace-label")).toHaveText("Step 2…");
    const second = run(panel, "no the other one");
    // No waiting in line: the first stops, the second is already being worked on.
    await expect(task("hit the subscribe thing").locator("li.info").last()).toHaveText("Stopped for what you said next.");
    // The stopped card's summary doesn't still read "Step 2…", as if it were working.
    await expect(task("hit the subscribe thing").locator(".trace-label")).toHaveText(/^\d+ steps?$/);
    await expect(task("no the other one").locator(".trace-label")).toHaveText("Step 2…");
    await expect(panel.locator("#log li.info").filter({ hasText: /^Next:/ })).toHaveCount(0);
    // The AI was told what the interrupted task had done, so it can carry on from there.
    const start = asked.filter((b) => b.includes("no the other one")).at(0) ?? "";
    expect(start).toContain('hit the subscribe thing for me\\" → interrupted by the next command, after: ');
    release();
    await Promise.all([first, second]);
  });

  test("talking over Navi cuts its reply short, but its own voice coming back through the mic doesn't", async ({ panel, context }) => {
    const answer =
      "Your inbox has three new emails: one from Sarah about the study session on Thursday, one from Professor Pritchard about the case analysis, and one from Mike about rides to the game on Saturday.";
    await mockClaude(context, { reply: answer });
    await useClaude(panel);
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await hear(panel, "hey navi", true);
    const busy = () => panel.evaluate(() => (window as unknown as Hooks).navi.speaker.busy);
    await run(panel, "hit the subscribe thing for me");
    await expect.poll(busy).toBe(true);
    // Its own words: ignored.
    await hear(panel, "one from Sarah about the study session");
    expect(await busy()).toBe(true);
    // The user: Navi stops talking right away (the reply alone lasts several seconds) and runs the new command.
    await hear(panel, "scroll down a");
    await expect.poll(busy, { timeout: 500 }).toBe(false);
    await hear(panel, "scroll down a little", true);
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toContainText("scroll down a little");
  });

  test("saying “turn off” turns Navi off (not just asleep) and says how to turn it back on", async ({ panel }) => {
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "awake");
    await run(panel, "turn off");
    await expect(panel.locator("#status-text")).toHaveText("Off");
    await expect(panel.locator("#log li.navi .text").last()).toHaveText(
      /click the power button in Navi's panel, or press (?:Ctrl\+Space|the push-to-talk shortcut) and say “turn on”\.$/,
    );
    expect(await lastSaid(panel)).toContain("turn it back on");
    expect(await panel.evaluate(async () => (await chrome.storage.local.get("naviOff")).naviOff)).toBe(true);
    await expect.poll(() => micOpen(panel)).toBe(false);
  });

  test("respects reduced motion", async ({ panel }) => {
    await panel.emulateMedia({ reducedMotion: "reduce" });
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await hear(panel, "hey navi", true);
    await hear(panel, "open");
    await expect(panel.locator("#voice .bars")).toBeVisible();
    const moving = await panel.evaluate(() =>
      [...document.querySelectorAll("#voice .bars i, #voice .mic-halo, #status .dot")].filter(
        (el) => getComputedStyle(el).animationName !== "none",
      ).length,
    );
    expect(moving).toBe(0);
  });

  test("push to talk hears one command, awake, asleep or off, and leaves Navi as it was", async ({ panel }) => {
    const voice = panel.locator("#voice");
    const shortcut = () => panel.evaluate(() => chrome.runtime.sendMessage({ type: "navi:test", action: "wake" }));
    const user = panel.locator("#log > li.turn").last().locator("li.user");
    // Asleep: the shortcut takes one command without “wake up”, and Navi stays asleep.
    await onAsleep(panel);
    await expect(voice).toHaveAttribute("data-state", "sleeping");
    await shortcut();
    await expect(voice).toHaveAttribute("data-state", "awake");
    await expect(panel.locator("#caption-hint")).toHaveText("Listening for one command…");
    await hear(panel, "scroll down a little", true);
    await expect(user).toContainText("scroll down a little");
    await expect(voice).toHaveAttribute("data-state", "sleeping");
    // The next words aren't a command: asleep again.
    await hear(panel, "what time is it", true);
    await expect(user).toContainText("scroll down a little");

    // Off: the mic opens for one command and closes again, and Navi stays off.
    await panel.evaluate(() => (window as unknown as Hooks).navi.stopListening());
    await expect(voice).toHaveAttribute("data-state", "off");
    await expect.poll(() => micOpen(panel)).toBe(false);
    await shortcut();
    await expect.poll(() => recognizerLive(panel)).toBe(true);
    await expect(voice).toHaveAttribute("data-state", "awake");
    await hear(panel, "what time is it", true);
    await expect(user).toContainText("what time is it");
    await expect.poll(() => micOpen(panel)).toBe(false);
    await expect(voice).toHaveAttribute("data-state", "off");
    expect(await panel.evaluate(async () => (await chrome.storage.local.get("naviOff")).naviOff)).toBe(true);

    // Pressed again while it waits: it stops waiting.
    await shortcut();
    await expect.poll(() => recognizerLive(panel)).toBe(true);
    await shortcut();
    await expect.poll(() => micOpen(panel)).toBe(false);
    await expect(voice).toHaveAttribute("data-state", "off");

    // Pressed again after talking, as with a walkie-talkie: the command is done and runs now, though the
    // recognizer is still holding the words (a phrase that isn't a whole command waits seconds for more).
    await shortcut();
    await expect.poll(() => recognizerLive(panel)).toBe(true);
    await hear(panel, "open the email from Sarah");
    await shortcut();
    await expect(user).toContainText("open the email from Sarah", { timeout: 1500 });
    await expect.poll(() => micOpen(panel)).toBe(false);
    await expect(voice).toHaveAttribute("data-state", "off");

    // “Turn on” (or “wake up”) through push to talk turns Navi on, awake.
    await shortcut();
    await expect.poll(() => recognizerLive(panel)).toBe(true);
    await hear(panel, "turn on", true);
    await expect(voice).toHaveAttribute("data-state", "awake");
    await expect(panel.locator("#mic")).toHaveAttribute("aria-checked", "true");
    await expect(panel.locator("#caption-hint")).toHaveText("Listening: just say a command");
    expect(await panel.evaluate(async () => (await chrome.storage.local.get("naviOff")).naviOff)).toBe(false);
  });

  test("Navi falls asleep after a quiet spell, unless Stay awake is on (by voice or the button)", async ({ panel }) => {
    const voice = panel.locator("#voice");
    // A short quiet spell, so the test doesn't wait two minutes.
    await panel.evaluate(async () => {
      const { settings } = await chrome.storage.local.get("settings");
      await chrome.storage.local.set({ settings: { ...(settings as object), sessionTimeoutSec: 2 } });
    });
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(voice).toHaveAttribute("data-state", "awake");
    await expect(voice).toHaveAttribute("data-state", "sleeping", { timeout: 6000 });

    await hear(panel, "wake up", true);
    await expect(voice).toHaveAttribute("data-state", "awake");
    await hear(panel, "stay awake", true);
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Staying awake: I'll keep listening until you say “go to sleep” or turn me off.");
    await expect(panel.locator("#stay-awake")).toHaveAttribute("aria-pressed", "true");
    await panel.waitForTimeout(4000);
    await expect(voice).toHaveAttribute("data-state", "awake");
    await expect(panel.locator("#session-bar")).toBeHidden();
    // “Go to sleep” still works.
    await hear(panel, "go to sleep", true);
    await expect(voice).toHaveAttribute("data-state", "sleeping");
    // The button turns it off again: awake, Navi falls asleep after the quiet spell.
    await panel.locator("#stay-awake").click();
    await expect(panel.locator("#stay-awake")).toHaveAttribute("aria-pressed", "false");
    await hear(panel, "wake up", true);
    await expect(voice).toHaveAttribute("data-state", "awake");
    await expect(voice).toHaveAttribute("data-state", "sleeping", { timeout: 6000 });
  });

  test("dictation: the chat box's mic types what you say instead of running it", async ({ panel }) => {
    const input = panel.locator("#command-input");
    const dictate = panel.locator("#dictate");
    // Asleep: dictation borrows the mic, then Navi goes back to waiting for “wake up”.
    await onAsleep(panel);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    await input.fill("remind me to");
    await dictate.click();
    await expect(dictate).toHaveAttribute("aria-pressed", "true");
    await expect(panel.locator("#caption-hint")).toHaveText("Dictating into the chat box…");
    await hear(panel, "scroll down");
    await expect(input).toHaveValue("remind me to scroll down");
    await hear(panel, "scroll down the page", true);
    await expect(input).toHaveValue("remind me to scroll down the page");
    await expect(dictate).toHaveAttribute("aria-pressed", "false");
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    // Nothing ran: dictated words aren't commands.
    await expect(panel.locator("#log li.user .text")).toHaveCount(0);

    // Mic off: dictation turns it on for one phrase, then off again.
    await panel.evaluate(() => (window as unknown as Hooks).navi.stopListening());
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "off");
    await input.fill("");
    await dictate.click();
    await expect(dictate).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => recognizerLive(panel)).toBe(true);
    await hear(panel, "what is on this page", true);
    await expect(input).toHaveValue("what is on this page");
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "off");
    await expect(input).toBeFocused();
    await expect(panel.locator("#log li.user .text")).toHaveCount(0);
  });

  test("with the panel closed, Navi says what it did (“Scrolling down”), not just a chime; with it open, a chime", async ({ panel, site }) => {
    await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    const ears = await earsPage(panel);
    const hear = (words: string) => ears.evaluate((t) => (window as unknown as { __hear(t: string, f: boolean): void }).__hear(t, true), words);
    const lastSaid = () =>
      ears.evaluate(() => chrome.runtime.sendMessage({ type: "navi:test", action: "ears", ears: { type: "ears:test", action: "lastSaid" } }));
    const sounds = () => ears.evaluate(() => chrome.runtime.sendMessage({ type: "navi:test", action: "ears", ears: { type: "ears:test", action: "sounds" } })) as Promise<string[]>;
    await expect.poll(() => recognizerLive(panel)).toBe(true);
    // Open: the panel shows it, and a short chime says it's done.
    await hear("scroll down");
    await expect.poll(async () => (await sounds()).filter((s) => s === "done").length).toBe(1);
    expect(await lastSaid()).not.toBe("Scrolling down");
    // Closed: nothing on screen shows it, so Navi says it.
    await panel.close();
    await site.bringToFront();
    await hear("scroll up");
    await expect.poll(lastSaid).toBe("Scrolling up");
    expect((await sounds()).filter((s) => s === "done")).toHaveLength(1);
  });

  test("with the panel closed, Navi still listens, and a pill on the page shows what it hears and says", async ({
    panel,
    site,
    context,
    extensionId,
  }) => {
    // On and asleep (as Start when Chrome opens leaves it); then close the panel.
    await onAsleep(panel);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    const ears = await earsPage(panel);
    await panel.close();
    await site.bringToFront();
    const pill = site.locator("[data-navi=pill] .pill");
    const text = site.locator("[data-navi=pill] .text");
    const badge = () =>
      context.serviceWorkers().find((w) => w.url().includes(extensionId))!.evaluate(() => chrome.action.getBadgeText({}));

    // Asleep: nothing on the page; the toolbar badge says it's waiting.
    await expect.poll(badge).toBe("zz");
    await expect(pill).toHaveCount(0);
    const hear = (words: string, final = false) =>
      ears.evaluate(([t, f]) => (window as unknown as { __hear(t: string, f: boolean): void }).__hear(t, f), [words, final] as const);

    await hear("wake up", true);
    await expect(pill).toHaveAttribute("data-shown", "true");
    await expect(text).toHaveText("Listening…");
    await expect.poll(badge).toBe("ON");

    await hear("what time");
    await expect(text).toHaveText("what time");
    await hear("what time is it", true);
    await expect(pill).toHaveAttribute("data-kind", "reply");
    await expect(text).toHaveText(/It's \d/);
    // The pill never takes clicks, and the AI never sees it.
    expect(await pill.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe("none");
    // It passes the same accessibility checks as Navi's pages (contrast, names), in its shadow root.
    await site.evaluate(readFileSync(path.resolve("node_modules/axe-core/axe.min.js"), "utf8"));
    const pillProblems = await site.evaluate(async () => {
      const axe = (window as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { target: unknown[] }[] }[] }> } }).axe;
      const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
      return r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} at ${JSON.stringify(n.target)}`)).filter((p) => p.includes("data-navi"));
    });
    expect(pillProblems).toEqual([]);

    // Reopening the panel shows the same command.
    const reopened = await context.newPage();
    await reopened.goto(`chrome-extension://${extensionId}/sidepanel.html`);
    await expect(reopened.locator("#log > li.turn").last().locator("li.user")).toContainText("what time is it");
    await expect(reopened.locator("#voice")).toHaveAttribute("data-state", "awake");
  });
});

test.describe("on and off across Chrome restarts", () => {
  /** Chrome with Navi and a fake microphone, on one profile that survives a restart. */
  async function launch(dir: string) {
    const context = await chromium.launchPersistentContext(dir, {
      executablePath: CHROMIUM,
      headless: true,
      args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`, "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
    });
    await context.route("https://huggingface.co/**", (route) => route.abort());
    const isNavi = (w: import("@playwright/test").Worker) => w.url().startsWith("chrome-extension://") && w.url().endsWith("/background.js");
    const worker = context.serviceWorkers().find(isNavi) ?? (await context.waitForEvent("serviceworker", { predicate: isNavi }));
    // Chrome attaches the extension APIs a moment after the worker starts.
    await expect.poll(() => worker.evaluate(() => typeof chrome !== "undefined" && !!chrome.runtime?.sendMessage).catch(() => false)).toBe(true);
    return { context, worker, id: new URL(worker.url()).host };
  }
  const openPanel = async (context: BrowserContext, id: string) => {
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${id}/sidepanel.html`);
    await panel.waitForFunction(() => "navi" in window);
    return panel;
  };
  const listening = (worker: import("@playwright/test").Worker) =>
    worker.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT" as chrome.runtime.ContextType] })).length > 0);

  test("Chrome starts with Navi off (nothing loaded) unless Start when Chrome opens is on; then it starts asleep, with no clicks", async () => {
    test.setTimeout(120_000);
    const dir = await mkdtemp(path.join(tmpdir(), "navi-restart-"));

    // First run: once the mic is allowed (setup does this), Navi turns on by itself.
    let chrome1 = await launch(dir);
    // (From a page, as setup sends it: Chrome doesn't deliver the worker's own messages back to it.)
    const setup = await openPanel(chrome1.context, chrome1.id);
    await setup.evaluate(() => chrome.runtime.sendMessage({ type: "navi:mic-granted" }).catch(() => undefined));
    await expect.poll(() => listening(chrome1.worker), { timeout: 15_000 }).toBe(true);
    await chrome1.context.close();

    // Chrome starts again: Navi is off, and opening the panel doesn't turn it on.
    chrome1 = await launch(dir);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await listening(chrome1.worker)).toBe(false);
    const panel = await openPanel(chrome1.context, chrome1.id);
    await panel.waitForTimeout(1500);
    await expect(panel.locator("#status-text")).toHaveText("Off");
    expect(await listening(chrome1.worker)).toBe(false);
    // The switch turns it on, awake.
    // (This Chrome has no on-device speech, so the status says “Download needed”; the switch says on.)
    await panel.getByRole("switch", { name: "Navi" }).click();
    await expect(panel.getByRole("switch", { name: "Navi" })).toHaveAttribute("aria-checked", "true");
    await expect.poll(() => listening(chrome1.worker)).toBe(true);
    // Start when Chrome opens, by voice (typed here).
    await panel.evaluate(() => (window as unknown as { navi: { run(t: string, s: string): Promise<void> } }).navi.run("start when chrome opens", "typed"));
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("When Chrome opens, I'll start asleep, listening for “wake up”.");
    // Even turned off, the next Chrome start listens: the setting decides.
    await panel.getByRole("switch", { name: "Navi" }).click();
    await expect(panel.locator("#status-text")).toHaveText("Off");
    await expect.poll(() => listening(chrome1.worker), { timeout: 10_000 }).toBe(false);
    await chrome1.context.close();

    const chrome2 = await launch(dir);
    await expect.poll(() => listening(chrome2.worker), { timeout: 15_000 }).toBe(true);
    const panel2 = await openPanel(chrome2.context, chrome2.id);
    await expect(panel2.getByRole("switch", { name: "Navi" })).toHaveAttribute("aria-checked", "true");
    // And off again by default.
    await panel2.evaluate(() => (window as unknown as { navi: { run(t: string, s: string): Promise<void> } }).navi.run("start off when chrome opens", "typed"));
    await expect(panel2.locator("#log li.navi .text").last()).toHaveText(/^When Chrome opens, I'll start off/);
    await chrome2.context.close();
    const chrome3 = await launch(dir);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await listening(chrome3.worker)).toBe(false);
    await chrome3.context.close();
    await rm(dir, { recursive: true, force: true });
  });
});

test.describe("Parakeet recognizer", () => {
  test.use({ fakeMic: true, fakeSpeech: true, micFile: path.resolve("tests/fixtures/speech/three-commands-fan.wav") });

  const ears = (panel: Page, e: Record<string, unknown>) =>
    panel.evaluate((e) => chrome.runtime.sendMessage({ type: "navi:test", action: "ears", ears: { type: "ears:test", ...e } }), e);
  const useParakeet = (panel: Page) =>
    panel.evaluate(() => chrome.storage.local.set({ settings: { recognizer: "parakeet", stayAwake: true } }));

  test("its speech detector splits the mic into phrases, and each one Parakeet hears runs (model stubbed)", async ({ panel }) => {
    // Hugging Face is out of reach here, so a stub stands in for the model; the mic, the speech detector,
    // live captions and commands are all real. The file: three commands over air-conditioner noise.
    await ears(panel, { action: "fakeParakeet", phrases: ["Scroll down a little.", "Scroll down.", "Go to the top."] });
    await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
    // Switched by voice, as for comparing the two recognizers.
    await run(panel, "use parakeet");
    await expect(panel.locator("#log li.navi .text").last()).toContainText("Switching to Parakeet.");
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#engine-label")).toContainText("Hears: Parakeet (on-device, test model)");
    const said = panel.locator("#log li.user .text");
    await expect(said.filter({ hasText: /Scroll down a little|Scroll down\.|Go to the top/ })).toHaveText([/Scroll down a little/, /Scroll down\./, /Go to the top/], {
      timeout: 20_000,
    });
    await panel.waitForTimeout(1500);
    await expect(said.filter({ hasText: /Scroll|Go to the top/ })).toHaveCount(3);
    // The usage log says Parakeet heard them, with how long each was spoken and how long until it ran.
    type Row = { heard?: string; recognizer?: string; ending?: string; speechMs?: number; waitMs?: number };
    const rows = (await panel.evaluate(async () => ((await chrome.storage.local.get("metrics")).metrics ?? []) as Row[])).filter((r) => r.heard);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      expect(r).toMatchObject({ recognizer: "parakeet", ending: "pause" });
      expect(r.speechMs).toBeGreaterThan(0);
      expect(r.waitMs).toBeGreaterThanOrEqual(350);
    }
  });

  test("a phrase Parakeet can't make words of gets the short “didn't catch that” sound, not silence (model stubbed)", async ({ panel }) => {
    // The first command comes out empty (as short ones often do through a headset); the others are heard.
    await ears(panel, { action: "fakeParakeet", phrases: ["", "Scroll down.", "Go to the top."] });
    await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
    await run(panel, "use parakeet");
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#engine-label")).toContainText("Hears: Parakeet (on-device, test model)");
    const said = panel.locator("#log li.user .text");
    await expect(said.filter({ hasText: /Scroll down\.|Go to the top/ })).toHaveText([/Scroll down\./, /Go to the top/], { timeout: 20_000 });
    const sounds = (await ears(panel, { action: "sounds" })) as string[];
    expect(sounds.filter((s) => s === "unknown")).toHaveLength(1);
  });

  test("Whisper as the recognizer, chosen by voice: its sound labels aren't words, and the usage log says Whisper heard it (model stubbed)", async ({ panel }) => {
    await ears(panel, { action: "fakeParakeet", phrases: ["[BLANK_AUDIO]", "Scroll down.", "Go to the top."] });
    await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
    await run(panel, "use whisper");
    await expect(panel.locator("#log li.navi .text").last()).toContainText("Switching to Whisper.");
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#engine-label")).toContainText("Hears: Whisper (on-device, test model)");
    const said = panel.locator("#log li.user .text");
    await expect(said.filter({ hasText: /Scroll down\.|Go to the top/ })).toHaveText([/Scroll down\./, /Go to the top/], { timeout: 20_000 });
    await expect(said.filter({ hasText: /BLANK/ })).toHaveCount(0);
    expect(((await ears(panel, { action: "sounds" })) as string[]).filter((x) => x === "unknown")).toHaveLength(1);
    type Row = { heard?: string; recognizer?: string };
    const rows = (await panel.evaluate(async () => ((await chrome.storage.local.get("metrics")).metrics ?? []) as Row[])).filter((r) => r.heard);
    expect(rows.map((r) => r.recognizer)).toEqual(["whisper", "whisper"]);
    await run(panel, "which recognizer are you using");
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Whisper is hearing you.");
  });

  test("Cohere Transcribe as the recognizer, chosen by voice as speech recognition writes it: it hears, and the usage log says Cohere heard it (model stubbed)", async ({ panel }) => {
    await ears(panel, { action: "fakeParakeet", phrases: ["Scroll down.", "Go to the top."] });
    await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
    await run(panel, "use co here");
    await expect(panel.locator("#log li.navi .text").last()).toContainText("Switching to Cohere.");
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#engine-label")).toContainText("Hears: Cohere (on-device, test model)");
    const said = panel.locator("#log li.user .text");
    await expect(said.filter({ hasText: /Scroll down\.|Go to the top/ })).toHaveText([/Scroll down\./, /Go to the top/], { timeout: 20_000 });
    type Row = { heard?: string; recognizer?: string };
    const rows = (await panel.evaluate(async () => ((await chrome.storage.local.get("metrics")).metrics ?? []) as Row[])).filter((r) => r.heard);
    expect(rows.map((r) => r.recognizer)).toEqual(["cohere", "cohere"]);
    await run(panel, "which recognizer are you using");
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Cohere is hearing you.");
  });

  test("Cohere Transcribe in a language it doesn't speak: Chrome's recognizer hears, and Navi says so", async ({ panel }) => {
    await panel.evaluate(() => chrome.storage.local.set({ settings: { recognizer: "cohere", lang: "sv-SE" } }));
    await run(panel, "which recognizer are you using");
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Cohere doesn't recognize sv-SE, so Chrome's recognizer is hearing you.");
  });

  test.describe("speech check", () => {
    // A voice saying "stop" every 1.5 s, so Navi's speech detector finds a phrase in each recording.
    test.use({ micFile: path.resolve("tests/fixtures/speech/stop-repeated.wav") });

    test("“check my speech” opens it in Navi's window, started", async ({ panel, context }) => {
      await run(panel, "check my speech");
      await expect(panel.locator("#log li.navi .text").last()).toContainText("Opening the speech check.");
      await expect.poll(() => context.pages().map((p) => p.url()).find((u) => u.includes("speech-check.html"))).toContain("speech-check.html?start=1");
    });

    test("the user repeats commands with Navi paused; each recognizer is scored on them; the suggestion is the quickest that hears best, and can be chosen and saved (models stubbed)", async ({ panel, context, extensionId }) => {
      // Stand-ins: Parakeet misses two commands; Whisper hears all but takes 3 s each; Cohere hears all quickly.
      await context.addInitScript(() => {
        (globalThis as { __naviFakeRecognizer?: unknown }).__naviFakeRecognizer = (kind: string, said: string) =>
          kind === "parakeet" && (said === "go back" || said === "pause") ? "" : `${said}.`;
      });
      await panel.evaluate(() => chrome.storage.local.set({ naviOff: false }));
      const naviOff = () => panel.evaluate(async () => (await chrome.storage.local.get("naviOff")).naviOff);
      const page = await context.newPage();
      await page.goto(`chrome-extension://${extensionId}/speech-check.html?start=1&count=4&clipSeconds=2`);
      await expect(page.locator("#prompt")).toHaveText("“stop”");
      // Navi doesn't act on the commands while they're recorded.
      await expect.poll(naviOff).toBe(true);
      await expect(page.locator("#verdict")).toContainText("Cohere suits you best", { timeout: 60_000 });
      // And it's back on afterwards.
      await expect.poll(naviOff).toBe(false);
      const row = (name: string) => page.locator("#scores tr").filter({ hasText: name });
      await expect(row("Cohere")).toContainText("(suggested)");
      await expect(row("Cohere")).toContainText("of 4");
      await expect(row("Whisper")).toContainText("3.4 s");
      await expect(page.locator("#verdict")).toContainText("Say “use Cohere”");
      // The results pass the same accessibility checks as Navi's pages (contrast, names, table headers).
      await page.locator("details summary").click();
      await page.evaluate(readFileSync(path.resolve("node_modules/axe-core/axe.min.js"), "utf8"));
      const problems = await page.evaluate(async () => {
        const axe = (window as unknown as { axe: { run(c: unknown, o: unknown): Promise<{ violations: { id: string; nodes: { target: unknown[] }[] }[] }> } }).axe;
        const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } });
        return r.violations.flatMap((v) => v.nodes.map((n) => `${v.id} at ${JSON.stringify(n.target)}`));
      });
      expect(problems).toEqual([]);
      await page.getByRole("button", { name: "Use Cohere" }).click();
      await expect(page.locator("#saved")).toHaveText("Navi now uses Cohere.");
      expect(await page.evaluate(async () => ((await chrome.storage.local.get("settings")).settings as { recognizer: string }).recognizer)).toBe("cohere");
      await expect(page.getByRole("button", { name: "Cohere is in use" })).toBeDisabled();
      // The results file, with the recordings for the benchmark.
      await page.getByLabel("Include my recordings").check();
      const download = page.waitForEvent("download");
      await page.getByRole("button", { name: "Save results" }).click();
      const saved = JSON.parse(readFileSync(await (await download).path(), "utf8")) as {
        kind: string;
        suggested: string;
        recognizers: { kind: string; clips: { said: string; heard: string | null }[] }[];
        clips: { text: string; wav: string }[];
      };
      expect(saved.kind).toBe("navi-mic-recording");
      expect(saved.suggested).toBe("cohere");
      expect(saved.recognizers.map((r) => r.kind)).toEqual(["parakeet", "whisper", "cohere"]);
      expect(saved.recognizers[0].clips.map((c) => c.said)).toEqual(["stop", "scroll down", "go back", "pause"]);
      expect(saved.clips).toHaveLength(4);
      expect(Buffer.from(saved.clips[0].wav, "base64").toString("ascii", 0, 4)).toBe("RIFF");
    });
  });

  test.describe("faint phrases", () => {
    // Two short words with little clear voice (40 ms of tone: 2 to 4 detector frames once Chrome has processed
    // the mic, about what a short word has through a Bluetooth headset),
    // each followed by a clear one. Split by loudness, so where the phrases fall is exact.
    test.use({ micFile: path.resolve("tests/fixtures/speech/faint-word-tones.wav") });
    const start = async (panel: Page, phrases: string[]) => {
      await ears(panel, { action: "fakeParakeet", phrases, loudness: true });
      await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
      await run(panel, "use parakeet");
      await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
      await expect(panel.locator("#engine-label")).toContainText("Hears: Parakeet (on-device, test model)");
    };

    test("a short word with little clear voice still reaches the recognizer and runs (model stubbed)", async ({ panel }) => {
      await start(panel, ["Scroll down.", "Scroll down a little.", "Go to the top.", "Scroll up."]);
      const said = panel.locator("#log li.user .text").filter({ hasText: /Scroll|Go to the top|Uh/ });
      await expect(said).toHaveText([/Scroll down\./, /Scroll down a little/, /Go to the top/, /Scroll up/], { timeout: 20_000 });
    });

    test("a faint phrase with no words in it, or only “uh”, is dropped without the “didn't catch that” sound (model stubbed)", async ({ panel }) => {
      await start(panel, ["", "Scroll down.", "Uh.", "Go to the top."]);
      const said = panel.locator("#log li.user .text").filter({ hasText: /Scroll|Go to the top|Uh/ });
      await expect(said).toHaveText([/Scroll down\./, /Go to the top/], { timeout: 20_000 });
      await panel.waitForTimeout(1000);
      await expect(said).toHaveCount(2);
      expect(((await ears(panel, { action: "sounds" })) as string[]).filter((s) => s === "unknown")).toEqual([]);
    });

    test("asleep, a faint phrase isn't shown as heard, but a faint “Navi, …” still wakes it and runs (model stubbed)", async ({ panel }) => {
      await ears(panel, { action: "fakeParakeet", phrases: ["Okay.", "Hello there.", "Navi, scroll down.", ""], loudness: true });
      await run(panel, "use parakeet");
      // Every caption hint shown while it listens.
      await panel.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { __hints: string[] }).__hints = seen;
        const hint = document.getElementById("caption-hint")!;
        new MutationObserver(() => seen.push(hint.textContent ?? "")).observe(hint, { childList: true, characterData: true, subtree: true });
      });
      await onAsleep(panel);
      await expect(panel.locator("#log li.user .text").filter({ hasText: /scroll down/ })).toHaveCount(1, { timeout: 20_000 });
      const hints = await panel.evaluate(() => (window as unknown as { __hints: string[] }).__hints);
      expect(hints).toContain("Heard “Hello there.”. Say “wake up” first.");
      expect(hints.filter((h) => h.includes("Okay"))).toEqual([]);
    });

    test("a faint phrase that isn't a command (“Okay.” for a clatter) is left alone, and kept in the usage log as faint (model stubbed)", async ({ panel }) => {
      await start(panel, ["Okay.", "Scroll down.", "Yeah.", "Go to the top."]);
      const said = panel.locator("#log li.user .text").filter({ hasText: /Scroll|Go to the top|Okay|Yeah/ });
      await expect(said).toHaveText([/Scroll down\./, /Go to the top/], { timeout: 20_000 });
      await panel.waitForTimeout(1000);
      await expect(said).toHaveCount(2);
      expect(((await ears(panel, { action: "sounds" })) as string[]).filter((s) => s === "unknown")).toEqual([]);
      type Row = { heard?: string; intent?: string; faint?: boolean };
      const rows = (await panel.evaluate(async () => ((await chrome.storage.local.get("metrics")).metrics ?? []) as Row[])).filter((r) => r.heard);
      expect(rows.map((r) => [r.heard, r.intent, !!r.faint])).toEqual([
        ["Okay.", "faint", true],
        ["Scroll down.", "scroll", false],
        ["Yeah.", "faint", true],
        ["Go to the top.", "scroll", false],
      ]);
    });
  });

  test.describe("push to talk", () => {
    // A second of silence, then one sound for eight seconds: a phrase still going on when the key is pressed again.
    test.use({ micFile: path.resolve("tests/fixtures/speech/one-long-phrase-tone.wav") });

    test("pressed again while the phrase goes on, it runs at once instead of being dropped (model stubbed)", async ({ panel }) => {
      await ears(panel, { action: "fakeParakeet", phrases: ["Scroll down a little."], loudness: true });
      await run(panel, "use parakeet");
      await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
      await expect(panel.locator("#engine-label")).toContainText("Hears: Parakeet (on-device, test model)");
      await onAsleep(panel);
      await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
      const shortcut = () => panel.evaluate(() => chrome.runtime.sendMessage({ type: "navi:test", action: "wake" }));
      // Into the sound: the phrase has started. Then the key, a moment of talking, and the key again.
      await panel.waitForTimeout(1800);
      await shortcut();
      await panel.waitForTimeout(700);
      await shortcut();
      // Run now, though the sound goes on for seconds more; without the second press it would wait for the end,
      // and by then push to talk is over.
      await expect(panel.locator("#log li.user .text").filter({ hasText: /Scroll down a little/ })).toHaveCount(1, { timeout: 3000 });
      await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    });
  });

  test("while Whisper loads or can't download, the panel names Whisper, not Parakeet", async ({ panel, context }) => {
    await context.route("https://huggingface.co/**", (route) => route.abort());
    await panel.evaluate(() => chrome.storage.local.set({ settings: { recognizer: "whisper" } }));
    // Every "Hears:" line shown while it tries.
    await panel.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __labels: string[] }).__labels = seen;
      const label = document.getElementById("engine-label")!;
      new MutationObserver(() => seen.push(label.textContent ?? "")).observe(label, { childList: true, characterData: true, subtree: true });
    });
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#log")).toContainText("Whisper couldn't load", { timeout: 30_000 });
    const labels = await panel.evaluate(() => (window as unknown as { __labels: string[] }).__labels);
    expect(labels.some((l) => /Whisper loading/.test(l))).toBe(true);
    expect(labels.filter((l) => /Parakeet/.test(l))).toEqual([]);
    // Asked, Navi says who's really listening; "use Whisper" tries loading it again now.
    await run(panel, "which recognizer are you using");
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Whisper is chosen, but Chrome's recognizer is hearing you until it's ready.");
    await run(panel, "use whisper");
    await expect(panel.locator("#log li.navi .text").last()).toContainText("Whisper isn't listening yet, so I'm loading it again.");
    await expect(panel.locator("#log li.error").filter({ hasText: "Whisper couldn't load" })).toHaveCount(2, { timeout: 30_000 });
  });

  test("switching recognizers mentions a download only when there is one", async ({ panel, context }) => {
    // The download never finishes here, so the note about it shows.
    await context.route("https://huggingface.co/**", () => undefined);
    await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await run(panel, "use parakeet");
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Switching to Parakeet.");
    await expect(panel.locator("#log li.info").filter({ hasText: /^Downloading Parakeet \(once/ })).toHaveCount(1, { timeout: 10_000 });
    await expect.poll(() => ears(panel, { action: "lastSaid" })).toBe("Downloading Parakeet once. Chrome's recognizer hears you until it's ready.");
  });

  test("a recognizer downloaded before only loads, and says nothing about downloading", async ({ panel, context }) => {
    await context.route("https://huggingface.co/**", () => undefined);
    await panel.evaluate(() => chrome.storage.local.set({ settings: { stayAwake: true } }));
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await (await earsPage(panel)).evaluate(() => localStorage.setItem("parakeetDownloaded:parakeet-tdt-0.6b-v2", "1"));
    await run(panel, "use parakeet");
    await expect(panel.locator("#log li.navi .text").last()).toHaveText("Switching to Parakeet.");
    await expect(panel.locator("#log li.info").filter({ hasText: /^Loading Parakeet \(already downloaded\)/ })).toHaveCount(1, { timeout: 10_000 });
    await expect(panel.locator("#log li.info").filter({ hasText: /^Downloading Parakeet/ })).toHaveCount(0);
    expect(await ears(panel, { action: "lastSaid" })).not.toContain("Downloading Parakeet");
  });

  test("while Parakeet can't download, Chrome's recognizer keeps listening", async ({ panel, context }) => {
    const asked: string[] = [];
    await context.route("https://huggingface.co/**", (route) => {
      asked.push(route.request().url());
      return route.abort();
    });
    await useParakeet(panel);
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await expect(panel.locator("#log")).toContainText("Parakeet couldn't load", { timeout: 30_000 });
    await expect(panel.locator("#log")).toContainText("Chrome's recognizer is listening");
    // Its worker and runtime started, and went for the English model's files.
    expect(asked.some((url) => url.includes("parakeet-tdt-0.6b-v2"))).toBe(true);
    await expect(panel.locator("#engine-label")).toContainText("Hears: Chrome");
    await hear(panel, "scroll down a little", true);
    await expect(panel.locator("#log > li.turn").last().locator("li.user")).toContainText("scroll down a little");
  });
});

test.describe("screenshots", () => {
  test.skip(!process.env.NAVI_SCREENSHOTS, "set NAVI_SCREENSHOTS=1 to refresh docs/screenshots/");
  test.use({ fakeMic: true, fakeSpeech: true, deviceScaleFactor: 2 });

  for (const scheme of ["light", "dark"] as const) {
    test(`side panel, ${scheme}`, async ({ panel, context }) => {
      await mkdir(SCREENSHOTS, { recursive: true });
      await panel.setViewportSize({ width: 360, height: 720 });
      await panel.emulateMedia({ colorScheme: scheme });
      let release = () => {};
      const hold = new Promise<void>((resolve) => (release = resolve));
      await mockClaude(context, { routed: { "smash that sub": "click subscribe" }, reply: "Subscribed to Navi Test Page.", hold });
      await useClaude(panel, "claude-sonnet-5-5");
      // The system voice, so the pictures don't depend on downloading Navi's voice.
      await panel.evaluate(async () => {
        const { settings } = (await chrome.storage.local.get("settings")) as { settings: Record<string, unknown> };
        await chrome.storage.local.set({ settings: { ...settings, speechOutput: "chrome" } });
      });
      await onAsleep(panel);
      await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
      await hear(panel, "hey navi", true);

      await run(panel, "scroll down");
      await run(panel, "yo smash that sub thingy");
      const working = run(panel, "subscribe to this channel for me");
      await expect(panel.locator("#log > li.turn").last().locator(".trace-label")).toHaveText("Step 2…");
      await hear(panel, "and then open the latest vid");
      await panel.waitForTimeout(300);
      await panel.screenshot({ path: path.join(SCREENSHOTS, `panel-working-${scheme}.png`) });

      release();
      await working;
      // Wait for the reply to finish, so the picture shows Navi idle.
      await expect.poll(() => panel.evaluate(() => (window as unknown as Hooks).navi.speaker.busy)).toBe(false);
      await hear(panel, "");
      await panel.locator("#log > li.turn").last().locator(".trace summary").click();
      await panel.mouse.move(0, 0);
      await panel.waitForTimeout(300);
      await panel.screenshot({ path: path.join(SCREENSHOTS, `panel-done-${scheme}.png`) });
    });
  }
});

test.describe("listening log", () => {
  test.use({ fakeMic: true, fakeSpeech: true });
  test("the usage log keeps how each spoken command was heard; “what did you hear?” and “that's not what I said” work by voice; nothing said asleep is kept", async ({ panel, site }) => {
    await onAsleep(panel);
    await hear(panel, "what's for dinner tonight", true);
    // A pause, so the next words are a phrase of their own.
    await panel.waitForTimeout(800);
    await hear(panel, "hey navi", true);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "awake");
    await panel.waitForTimeout(800);
    await site.bringToFront();
    const navi = panel.locator("#log li.navi .text");
    await hear(panel, "scroll dawn", true, ["scroll down", "scroll town"]);
    await expect.poll(() => site.evaluate(() => scrollY)).toBeGreaterThan(0);
    await hear(panel, "what did you hear", true);
    await expect(navi.last()).toHaveText("I heard “scroll dawn”, or maybe “scroll down” or “scroll town”.");
    // Chrome shows the words but never finishes them.
    await hear(panel, "go to the top", false);
    await expect.poll(() => site.evaluate(() => scrollY)).toBe(0);
    await hear(panel, "that's not what I said", true);
    await expect(navi.last()).toHaveText("Sorry. I heard “go to the top”. Back where you were on the page. What would you like?");
    type Row = { command: string; heard?: string; alternatives?: string; ending?: string; speechMs?: number; waitMs?: number; misheard?: boolean };
    const rows = await panel.evaluate(async () => ((await chrome.storage.local.get("metrics")).metrics ?? []) as Row[]);
    expect(rows.some((r) => JSON.stringify(r).includes("dinner"))).toBe(false);
    const dawn = rows.find((r) => r.heard === "scroll dawn")!;
    expect(dawn).toMatchObject({ alternatives: "scroll down | scroll town", ending: "chrome" });
    expect(dawn.misheard).toBeUndefined();
    const top = rows.find((r) => r.heard === "go to the top")!;
    expect(top).toMatchObject({ ending: "held", misheard: true });
    expect(top.waitMs).toBeGreaterThanOrEqual(400);

    // Words said before the name, in the same breath, are never kept.
    await hear(panel, "go to sleep", true);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "sleeping");
    await panel.waitForTimeout(800);
    await hear(panel, "so anyway hey navi scroll down", true, ["so anyway hey navy scroll down", "so anyway he named scroll down"]);
    await expect.poll(async () => (await panel.evaluate(async () => ((await chrome.storage.local.get("metrics")).metrics ?? []) as Row[])).at(-1)?.heard).toBe(
      "hey navi scroll down",
    );
    const last = (await panel.evaluate(async () => ((await chrome.storage.local.get("metrics")).metrics ?? []) as Row[])).at(-1)!;
    expect(last.alternatives).toBe("hey navy scroll down");
    expect(JSON.stringify(last)).not.toContain("anyway");
  });
});

test.describe("how soon Navi acts", () => {
  test.use({ fakeMic: true, fakeSpeech: true });
  test("a whole command runs at once; one Chrome holds unfinished runs in about half a second; an unfinished phrase waits", async ({ panel, site }) => {
    await panel.evaluate(() => (window as unknown as Hooks).navi.startListening());
    await hear(panel, "hey navi", true);
    await expect(panel.locator("#voice")).toHaveAttribute("data-state", "awake");
    await site.bringToFront();
    /** Milliseconds from the words to the page moving. */
    const scrollsAfter = async (say: () => Promise<void>) => {
      await site.evaluate(() => scrollTo(0, 0));
      await panel.waitForTimeout(300);
      const started = Date.now();
      await say();
      await expect.poll(() => site.evaluate(() => scrollY), { intervals: [10], timeout: 5000 }).toBeGreaterThan(0);
      return Date.now() - started;
    };
    expect(await scrollsAfter(() => hear(panel, "scroll down", true))).toBeLessThan(500);
    await panel.waitForTimeout(800);
    // Chrome shows the words but doesn't finish them (it does this often in real use).
    const held = await scrollsAfter(() => hear(panel, "scroll down", false));
    expect(held).toBeGreaterThan(400);
    expect(held).toBeLessThan(900);
    // "Scroll" may be the start of "scroll up": it waits for the rest.
    await panel.waitForTimeout(800);
    await site.evaluate(() => scrollTo(0, 0));
    await hear(panel, "scroll", false);
    await panel.waitForTimeout(700);
    expect(await site.evaluate(() => scrollY)).toBe(0);
    // Nor does a command that ends in the user's own words: "type hello" may go on.
    await panel.waitForTimeout(800);
    const turns = panel.locator("#log > li.turn");
    const before = await turns.count();
    await hear(panel, "type hello", false);
    await panel.waitForTimeout(700);
    expect(await turns.count()).toBe(before);
    await expect(turns.last().locator("li.user")).toHaveText(/type hello/, { timeout: 2000 });
  });
});

test("Navi's voice runs on the processor unless the graphics chip is chosen, and “your voice sounds garbled” moves it back", async ({ panel }) => {
  const chip = () => panel.evaluate(async () => ((await chrome.storage.local.get("settings")).settings as { naviVoiceChip?: string } | undefined)?.naviVoiceChip);
  const reply = panel.locator("#log li.navi .text").last();
  await run(panel, "run your voice on the graphics chip");
  await expect(reply).toHaveText("My voice now runs on the graphics chip. If it sounds garbled, say: run your voice on the processor.");
  await expect.poll(chip).toBe("graphics");
  await run(panel, "your voice sounds garbled");
  await expect(reply).toHaveText("My voice now runs on the processor.");
  await expect.poll(chip).toBe("processor");
  await run(panel, "run your voice on the processor");
  await expect(reply).toHaveText("My voice already runs on the processor.");
});

test.describe("first run", () => {
  test.use({ fakeMic: true, fakeSpeech: true });

  test("setup goes one step at a time, and the practice round ticks off what Navi hears", async ({ panel, context, extensionId }) => {
    const setup = await context.newPage();
    await setup.goto(`chrome-extension://${extensionId}/setup.html`);
    await expect(setup.getByRole("heading", { name: "Use Chrome by talking." })).toBeVisible();
    await expect(setup.locator("#mic")).toBeHidden();
    await setup.getByRole("button", { name: "Get started" }).click();

    // Each step's heading takes focus, so a screen reader announces it.
    const mic = setup.getByRole("heading", { name: "First, let Navi hear you" });
    await expect(mic).toBeFocused();
    await expect(setup.locator("#mic .count")).toHaveText("Step 1 of 6");
    await setup.locator("#grant").click();
    await expect(setup.locator("#mic-result")).toContainText("Microphone allowed");
    await expect(setup.locator("#mic-next")).toHaveText("Next");
    await setup.locator("#mic-next").click();
    await expect(setup.getByRole("heading", { name: "Get Navi's ears and voice" })).toBeVisible();
    await setup.locator("#speech [data-next]").click();

    // Practice: wake, ask, sleep, ticked off from what Navi itself reports.
    await expect(setup.getByRole("heading", { name: "Try it: say these out loud" })).toBeVisible();
    await expect(setup).toHaveURL(/#practice$/);
    await onAsleep(panel);
    await expect(setup.locator('[data-practice="wake"]')).toHaveClass(/next/);
    await hear(panel, "hey navi", true);
    await expect(setup.locator('[data-practice="wake"]')).toHaveClass(/done/);
    await expect(setup.locator('[data-practice="time"]')).toHaveClass(/next/);
    await hear(panel, "what time is it", true);
    await expect(setup.locator('[data-practice="time"]')).toHaveClass(/done/);
    await expect(setup.locator("#heard")).toContainText("Navi: It's");
    await hear(panel, "go to sleep", true);
    await expect(setup.locator('[data-practice="sleep"]')).toHaveClass(/done/);
    await expect(setup.locator("#practice-result")).toContainText("Perfect");
    await expect(setup.locator("#practice-next")).toHaveText("Next");
    await setup.locator("#practice-next").click();

    await expect(setup.getByRole("heading", { name: "Questions and bigger tasks" })).toBeVisible();
    await setup.locator("#ai [data-next]").click();
    await expect(setup.getByRole("heading", { name: "How to talk to Navi" })).toBeVisible();
    await setup.locator("#tips [data-back]").click();
    await expect(setup.getByRole("heading", { name: "Questions and bigger tasks" })).toBeVisible();
    await setup.locator("#ai [data-next]").click();
    await setup.locator("#tips [data-next]").click();
    await expect(setup.getByRole("heading", { name: "You're all set" })).toBeVisible();

    // Setup offers the spoken tour itself, at the end: Navi didn't break into the practice to offer it.
    await expect(panel.locator("#log li.navi").filter({ hasText: "two-minute tour" })).toHaveCount(0);
    // Finishing keeps "Start Navi when Chrome opens" (on unless unticked) and closes the tab.
    await Promise.all([setup.waitForEvent("close"), setup.locator("#finish").click()]);
    expect(await panel.evaluate(async () => ((await chrome.storage.local.get("settings")).settings as { startOnLaunch?: boolean }).startOnLaunch)).toBe(true);
  });
});
