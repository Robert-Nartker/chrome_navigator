// Helpers: background agents that Navi's main AI starts for side tasks, like subagents in Claude Code.
// Each runs on the helper model (Settings; GPT-6.2 Sol at low reasoning by default) in a browser window
// of its own, opened without taking focus, or without a window for tasks that are only thinking and
// writing. The main AI checks on them and stops them when it wants; when one ends, its report goes back
// to the main AI, which decides what to tell the user.
//
// The supervisor stays light: one time limit (Settings, 15 minutes by default), a cap on how many run
// at once, and a nudge when a helper repeats the same action with nothing changing (stopped only if it
// keeps at it). The user can stop one or all of them any time, by voice or from the panel. Helpers never
// do anything irreversible (their instructions say so, and they have no tools to close tabs, talk, or
// change Navi); they prepare things and report back.

import { NaviAgent } from "./agent";
import { closedNavis } from "./browser";
import type { Settings } from "./settings";

export const HELPER_RULES = {
  /** Helpers running at once (each has its own window). */
  running: 5,
  /** The same actions on an unchanged page this many times in a row: the helper is told it's going in circles. */
  nudgeAfter: 3,
  /** …and this many: it's stopped as stuck. */
  stopAfter: 8,
};

export type HelperStatus = "running" | "done" | "stopped" | "failed";

export interface HelperInfo {
  id: number;
  task: string;
  /** The thread it was started in; its report goes back there. */
  thread: string;
  window?: number;
  keepOpen: boolean;
  model: string;
  status: HelperStatus;
  step: number;
  costUsd: number;
  started: number;
  ended?: number;
  /** What it's doing now. */
  activity: string;
  /** The last thing it did on a page (not thinking). */
  lastAction?: string;
  result?: string;
  /** Why it stopped or failed. */
  why?: string;
  /** The main AI has seen how it ended. */
  collected: boolean;
  /** Messages from the main AI it hasn't read yet (it reads them at its next step). */
  inbox: string[];
  /** A question it's waiting on the user to answer (its time limit pauses meanwhile). */
  question?: HelperQuestion;
}

/** A helper's question: a few options to pick from; the user can also answer in their own words or cancel. */
export interface HelperQuestion {
  text: string;
  options: string[];
  asked: number;
}

/** A question nobody answers is dropped after this long, and the helper decides for itself or stops. */
export const QUESTION_WAIT_MS = 10 * 60_000;

/** What views show for a running helper. */
export type HelperSummary = Pick<HelperInfo, "id" | "task" | "step" | "costUsd" | "started" | "activity" | "question">;

/** Notices when the same actions keep leaving the page unchanged. */
export class StuckCheck {
  private last = "";
  private count = 0;

  /** How many times in a row these actions have left this same page. */
  note(actions: { name: string; input: Record<string, unknown> }[], page: string): number {
    const key = `${JSON.stringify(actions.map((a) => [a.name, a.input]))}@${page}`;
    this.count = key === this.last ? this.count + 1 : 1;
    this.last = key;
    return this.count;
  }
}

/** The settings a helper runs with: the helper model and reasoning, Navi's asking rules, no step limit. */
export function helperSettings(s: Settings): Settings {
  return {
    ...s,
    model: s.subagentModel,
    effort: s.subagentEffort,
    autonomy: "default",
    // The time limit is the limit.
    maxAgentSteps: Number.POSITIVE_INFINITY,
    fastMode: false,
    memory: false,
  };
}

/** "45 seconds", "3 minutes": reads well aloud. */
export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.floor(s / 60);
  return `${m} minute${m === 1 ? "" : "s"}`;
}

/** One line about how a helper is doing or how it ended, for the main AI, the user and the log. */
export function describeHelper(h: HelperInfo, now = Date.now()): string {
  const name = `Helper ${h.id} (“${h.task.length > 80 ? `${h.task.slice(0, 80)}…` : h.task}”)`;
  switch (h.status) {
    case "running":
      return `${name}: working for ${formatDuration(now - h.started)}${h.step ? `, step ${h.step}` : ""}, now: ${h.activity}`;
    case "done":
      return `${name} finished: ${h.result}${h.inbox.length ? " (It finished before reading your last message.)" : ""}`;
    case "stopped":
      return `${name} was stopped: ${h.why}.${h.lastAction ? ` Its last action: ${h.lastAction}.` : ""}`;
    case "failed":
      return `${name} failed: ${h.why}.`;
  }
}

export interface HelperDeps {
  /** Navi's settings as it runs with them (activeSettings). */
  getSettings(): Settings;
  /** The running helpers changed. */
  onChange(running: HelperSummary[]): void;
  /** A helper ended (its report goes to the main AI, see report()). */
  onEnd(helper: HelperInfo): void;
  /** A helper asked the user something (see Helpers.answer). */
  onQuestion(helper: HelperInfo): void;
}

export class Helpers {
  private all: HelperInfo[] = [];
  private seq = 0;
  private readonly stoppers = new Map<number, (why: string) => void>();
  /** Answers to the questions helpers are waiting on (null: cancelled or not answered). */
  private readonly answers = new Map<number, (answer: string | null) => void>();

  constructor(private readonly deps: HelperDeps) {}

  running(): HelperInfo[] {
    return this.all.filter((h) => h.status === "running");
  }

  get(id: number): HelperInfo | undefined {
    return this.all.find((h) => h.id === id);
  }

  /** Starts a helper on `task` (in a new window at `url`, or without one if `url` is ""). */
  async start(req: { task: string; url: string; keepOpen: boolean }, thread: string): Promise<HelperInfo> {
    const task = req.task.trim();
    if (!task) throw new Error("A helper needs a task.");
    if (this.running().length >= HELPER_RULES.running) {
      throw new Error(`${HELPER_RULES.running} helpers are already running. Start this one after one of them reports back.`);
    }
    const settings = helperSettings(this.deps.getSettings());
    const helper: HelperInfo = {
      id: ++this.seq,
      task,
      thread,
      keepOpen: req.keepOpen,
      model: settings.model,
      status: "running",
      step: 0,
      costUsd: 0,
      started: Date.now(),
      activity: "Starting…",
      collected: false,
      inbox: [],
    };
    if (req.url) {
      if (!/^https?:\/\//i.test(req.url)) throw new Error("A helper can only start on a website.");
      // Its own window, opened behind the user's: it never takes focus.
      const win = await chrome.windows.create({ url: req.url, focused: false });
      helper.window = win?.id;
      const tab = win?.tabs?.[0];
      // Muted: a video it opens mustn't play over the user's.
      if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { muted: true }).catch(() => undefined);
      if (tab?.id !== undefined) await waitForComplete(tab.id);
    }
    this.all = [...this.all, helper].slice(-30);
    this.changed();
    void this.run(helper);
    return helper;
  }

  private async run(helper: HelperInfo) {
    const control = new AbortController();
    const stop = (why: string) => {
      if (control.signal.aborted) return;
      helper.why = why;
      control.abort();
    };
    this.stoppers.set(helper.id, stop);
    const minutes = this.deps.getSettings().helperMinutes;
    // The time limit, paused while the helper waits on the user's answer.
    let left = minutes * 60_000;
    let since = Date.now();
    let timer = setTimeout(() => stop(`it reached its time limit (${minutes} minutes)`), left);
    const pause = () => {
      clearTimeout(timer);
      left -= Date.now() - since;
    };
    const resume = () => {
      since = Date.now();
      timer = setTimeout(() => stop(`it reached its time limit (${minutes} minutes)`), Math.max(0, left));
    };
    const stuck = new StuckCheck();
    const agent = new NaviAgent(() => helperSettings(this.deps.getSettings()), { role: "helper", window: helper.window });
    try {
      const result = await agent.run(helper.task, {
        signal: control.signal,
        onStep: (text) => {
          helper.activity = text;
          if (!/^(?:Thinking…|Step \d+…)$/.test(text)) helper.lastAction = text;
          this.changed();
        },
        onTurn: (costUsd, step) => {
          helper.costUsd = costUsd;
          helper.step = step;
          this.changed();
        },
        onActions: (actions, page) => {
          const repeats = stuck.note(actions, page);
          const what = [...new Set(actions.map((a) => a.name))].join(", ");
          const notes = helper.inbox.splice(0).map((m) => `Message from Navi about your task: ${m}`);
          if (repeats >= HELPER_RULES.stopAfter) stop(`it was stuck doing the same thing (${what}) with nothing changing`);
          else if (repeats >= HELPER_RULES.nudgeAfter) {
            notes.push(`Note from Navi: you've done this ${repeats} times in a row and the page hasn't changed. Try a different way, or stop and report what's in the way.`);
          }
          return notes.length ? notes.join("\n\n") : undefined;
        },
      }, {
        timeLimitMinutes: minutes,
        ask: async (text, options) => {
          pause();
          try {
            return await this.ask(helper, text, options, control.signal);
          } finally {
            resume();
          }
        },
      });
      helper.costUsd = result.costUsd;
      helper.result = result.reply;
      helper.status = "done";
    } catch (err) {
      if (control.signal.aborted) {
        helper.status = "stopped";
      } else {
        helper.status = "failed";
        helper.why = err instanceof Error ? err.message : String(err);
      }
    } finally {
      clearTimeout(timer);
      this.stoppers.delete(helper.id);
      this.answers.get(helper.id)?.(null);
      helper.ended = Date.now();
      if (helper.window !== undefined && !(helper.status === "done" && helper.keepOpen)) {
        // "Reopen tab" is for the user's own closed tabs, not a helper's window.
        for (const t of await chrome.tabs.query({ windowId: helper.window }).catch(() => [])) closedNavis(t.url);
        await chrome.windows.remove(helper.window).catch(() => undefined);
      }
      this.deps.onEnd(helper);
      this.changed();
    }
  }

  /** Sends a running helper a message about its task (more to do, a change of plan); it reads it at its next step. */
  message(id: number, text: string): string {
    const helper = this.get(id);
    const message = text.trim();
    if (!message) return "The message is empty.";
    if (!helper || helper.status !== "running") return `Helper ${id} isn't running.`;
    // Waiting on a question: the message is the answer.
    if (helper.question) {
      this.answer(id, message);
      return `Helper ${id} was waiting on its question; that's its answer now.`;
    }
    helper.inbox.push(message);
    return `Sent to helper ${id}; it reads it at its next step.`;
  }

  /** The helpers waiting on an answer, oldest question first. */
  asking(): HelperInfo[] {
    return this.running()
      .filter((h) => h.question)
      .sort((a, b) => a.question!.asked - b.question!.asked);
  }

  /** Answers a helper's question (null cancels it). Returns whether it was waiting on one. */
  answer(id: number, answer: string | null): boolean {
    const resolve = this.answers.get(id);
    resolve?.(answer?.trim() || null);
    return !!resolve;
  }

  /** Waits for the user's answer to a helper's question, up to QUESTION_WAIT_MS. */
  private ask(helper: HelperInfo, text: string, options: string[], signal: AbortSignal): Promise<string | null> {
    const question = text.trim();
    if (!question) return Promise.resolve(null);
    helper.question = { text: question, options: options.map((o) => o.trim()).filter(Boolean).slice(0, 4), asked: Date.now() };
    helper.activity = `Waiting for your answer: ${question}`;
    this.changed();
    this.deps.onQuestion(helper);
    return new Promise<string | null>((resolve) => {
      const done = (answer: string | null) => {
        clearTimeout(expiry);
        signal.removeEventListener("abort", cancel);
        this.answers.delete(helper.id);
        helper.question = undefined;
        helper.activity = answer ? `Got your answer: ${answer}` : "No answer; going on without one";
        this.changed();
        resolve(answer);
      };
      const cancel = () => done(null);
      const expiry = setTimeout(cancel, QUESTION_WAIT_MS);
      signal.addEventListener("abort", cancel, { once: true });
      this.answers.set(helper.id, done);
    });
  }

  /** Stops one helper. */
  stop(id: number, why = "you stopped it"): boolean {
    const stop = this.stoppers.get(id);
    stop?.(why);
    return !!stop;
  }

  /** Stops every running helper; returns how many. */
  stopAll(why = "you stopped it"): number {
    const running = [...this.stoppers.values()];
    for (const stop of running) stop(why);
    return running.length;
  }

  /**
   * For the main AI's check_helpers: every running helper, and how the ones started in `thread` ended
   * if it hasn't heard yet.
   */
  check(thread: string): string {
    const ended = this.takeEnded(thread);
    const running = this.running();
    if (!ended.length && !running.length) return "No helpers are running.";
    return [...ended, ...running].map((h) => describeHelper(h)).join("\n");
  }

  /**
   * The report for the main AI when helpers started in `thread` have ended: how each one went (once),
   * and which are still running. "" if the main AI already knows.
   */
  report(thread: string): string {
    const ended = this.takeEnded(thread);
    if (!ended.length) return "";
    const lines = ended.map((h) => describeHelper(h));
    const others = this.running().filter((h) => h.thread === thread);
    if (others.length) lines.push(`Still running: ${others.map((h) => `Helper ${h.id}`).join(", ")}.`);
    return lines.join("\n");
  }

  private takeEnded(thread: string): HelperInfo[] {
    const ended = this.all.filter((h) => h.thread === thread && h.status !== "running" && !h.collected);
    for (const h of ended) h.collected = true;
    return ended;
  }

  summaries(): HelperSummary[] {
    return this.running().map(({ id, task, step, costUsd, started, activity, question }) => ({ id, task, step, costUsd, started, activity, question }));
  }

  /** Which helpers were last saved as running (saved again only when that changes, not every step). */
  private saved = "";

  private changed() {
    this.deps.onChange(this.summaries());
    const running = this.running();
    const ids = running.map((h) => `${h.id}:${h.window ?? ""}`).join(",");
    if (ids !== this.saved) {
      this.saved = ids;
      void saveRunning(running).catch(() => undefined);
    }
  }
}

/** Running helpers, kept for this Chrome session in case Chrome restarts Navi's background worker. */
const RUNNING_KEY = "helpersRunning";
export type LeftHelper = Pick<HelperInfo, "id" | "task" | "thread" | "window" | "keepOpen">;

export async function saveRunning(running: HelperInfo[]) {
  const left: LeftHelper[] = running.map(({ id, task, thread, window, keepOpen }) => ({ id, task, thread, window, keepOpen }));
  await chrome.storage.session.set({ [RUNNING_KEY]: left });
}

/**
 * Helpers that were running when Chrome restarted Navi's background worker (an update, a reload) ended
 * with it: their windows are closed, so none is left open with nothing driving it. Returns them, to say so.
 */
export async function cleanUpLeftHelpers(): Promise<LeftHelper[]> {
  const left = ((await chrome.storage.session.get(RUNNING_KEY))[RUNNING_KEY] as LeftHelper[] | undefined) ?? [];
  if (!left.length) return [];
  await chrome.storage.session.remove(RUNNING_KEY);
  for (const h of left) if (h.window !== undefined) await chrome.windows.remove(h.window).catch(() => undefined);
  return left;
}

/** Waits for a new window's first page to load (up to 15 s). */
async function waitForComplete(tabId: number) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    if (!tab || tab.status === "complete") return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
}
