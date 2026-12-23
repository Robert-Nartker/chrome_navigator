// Runs a command in Navi's background worker: personal and built-in commands first (instant, no AI), then
// the router, then the AI (GPT or Claude with a key; Gemini Nano on Navi Free).

import { RECOGNIZER_NAMES, modelFor } from "../voice/parakeet-langs";
import { type AgentResult, NaviAgent, asksForCommand, oneLine } from "../lib/agent";
import {
  activateTab,
  cycleTab,
  findTab,
  focusedWindowId,
  setWorkWindow,
  matchingTabs,
  hostOf,
  isWebUrl,
  listTabs,
  goBack,
  videoState,
  mediaInFrames,
  moveTab,
  naviWindowId,
  pickSearchBox,
  tabsWithUnsavedTyping,
  navigate,
  pageRequest,
  sleep,
  snapshot,
  targetTab,
  waitForLoad,
  wasNavis,
  zoom,
} from "../lib/browser";
import {
  type CommandMatch,
  type CustomCommand,
  MAX_DEPTH,
  deleteCommand,
  describeCommand,
  fillStep,
  heardPhrase,
  isListCommandsRequest,
  loadCommands,
  matchCommand,
  onCommandsChanged,
  saveCommand,
} from "../lib/custom-commands";
import { freeChat } from "../lib/free-chat";
import { NANO_STATUS_TEXT, nanoStatusRemote } from "../lib/nano";
import { bestMatch } from "../lib/match";
import { loadMemory, memoryBlock } from "../lib/memory";
import { type CommandMetric, type Hearing, hearingColumns, markLastMisheard, recordMetric } from "../lib/metrics";
import { outOfCreditMessage } from "../lib/ai-errors";
import { NO_USAGE, formatCost } from "../lib/models";
import { type Change, moment, onlyTells, wayBack } from "../lib/undo";
import type { MediaAction } from "../lib/protocol";
import { cellCommand, googleFile, inOrdinaryField, pageText, runCellCommand, typeInDocument, writeCells } from "../lib/google-files";
import { type GridCommand, type Intent, parseBareNumber, parseCommand, parseExact, parseGridCommand } from "../lib/parser";
import { type RecentCommand, routeUtterance } from "../lib/router";
import { untilAborted } from "../lib/abortable";
import { FREE_MODEL, type Settings, aiModeOf, isBlocked, keyFor, providersWithKeys, saveSettings } from "../lib/settings";
import { searchUrl, siteEngine } from "../lib/sites";
import { type ThreadBook, findThread, threadTitle, threadTranscript } from "../lib/threads";
import type { WindowPin } from "../lib/window-pin";
import { type HelperInfo, type Helpers, describeHelper } from "../lib/helpers";
import type { HelperApi } from "../lib/agent";
import { Tutorial, type TutorialControl, type TutorialEvent, type TutorialView, parseTutorialControl } from "../lib/tutorial";
import type { Voice } from "../lib/voice-output";

import type { LogKind } from "../lib/messages";

/** Where a log entry goes: by default the thread of the command running now (else the current one). */
export interface LogPlace {
  thread?: string;
  /** A note of its own, not part of the command running now. */
  solo?: boolean;
}

export interface ControllerUi {
  log(kind: LogKind, text: string, meta?: string, place?: LogPlace): void;
  setWorking(working: boolean, detail?: string): void;
  numbersShown(shown: boolean): void;
  gridShown?(shown: boolean): void;
  /** The tutorial's current step (undefined: not running). */
  tutorial?(view: TutorialView | undefined): void;
}

export const HELP_TEXT =
  "Try: scroll down, go back, open YouTube, search for pizza near me, new tab, close tab, flags, click 5, click sign in, type hello, read this page, describe the screen, or ask anything like: open my latest email. For anything hard to name, say show grid, then numbers to zoom in, then click. To move through a page without seeing it, say next heading, next link, next field, or list the headings. Make your own shortcuts by saying: add a command open wordle. Start a separate conversation with new thread, and come back with previous thread. Say go to sleep when you're done and wake up to wake me, or turn off to stop listening completely. For a spoken tour, say start the tutorial.";

/** A helper's report waits until the user has given no command for this long. */
const REPORT_QUIET_MS = 4000;
/** How long Navi waits before saying again that the AI account is out of credit. */
const CREDIT_REPEAT_MS = 10 * 60_000;

/** A helper's question, as said and shown: the question, its options by number, and the other ways to answer. */
export function questionText(helper: Pick<HelperInfo, "id" | "question">): string {
  const q = helper.question;
  if (!q) return "";
  const options = q.options.map((o, i) => `Option ${i + 1}: ${o}.`).join(" ");
  return `Helper ${helper.id} asks: ${q.text}${options ? ` ${options}` : ""} Or answer in your own words, or say “cancel the question”.`;
}

/** What the AI is asked for "describe the screen". */
const DESCRIBE_SCREEN =
  "Describe what's on my screen for someone who can't see it. Look at the screen first. Say what page this is, what its main content is, and the main things I can do here, in under 80 words. Don't click or change anything.";

/** The fast path couldn't do it; the AI gets a try. `message` is used if there's no AI. */
class Unhandled extends Error {}

/** A site's front door, or an address the user said themselves: not one with something packed into it. */
function plainSite(address: string, said: string): boolean {
  const url = new URL(address);
  return (url.pathname === "/" && !url.search && !url.hash) || said.toLowerCase().includes(url.hostname.replace(/^www\./, ""));
}

/** How long after the AI asks something the next words are taken as the answer. */
const ANSWER_MS = 3 * 60_000;
/** Speech that starts like a request to a browser assistant ("play wordle", "can you open my email"). */
const REQUEST_START =
  /^(?:(?:hey |ok |okay )?navi,? |please |can you |could you |would you |will you |i want to |i'd like to |i wanna |let's )*(?:play|open|go to|take me|search|look up|find|show me|read|watch|put on|pull up|launch|start|close|click|scroll|type|write|reply|send|summari[sz]e|explain|check|tell me|bring up|navigate)\b\s*\S/i;
/** What takes back a video command. */
const OPPOSITE: Partial<Record<MediaAction, MediaAction>> = {
  play: "pause", pause: "play", mute: "unmute", unmute: "mute", volumeUp: "volumeDown", volumeDown: "volumeUp", forward: "rewind", rewind: "forward",
  fullscreen: "exitFullscreen", faster: "slower", slower: "faster",
};
/** Takes back the last edit in a Google file, as Ctrl+Z does. */
async function undoInFile(tab: chrome.tabs.Tab): Promise<string> {
  await pageRequest(tab, { kind: "edit", action: "undo" });
  return "Took it back";
}
/** How long "undo that" still means the last thing Navi did. */
const UNDO_MS = 5 * 60_000;
/** How long "again" still means the last built-in command. */
const AGAIN_MS = 2 * 60_000;

/** Commands that close or clear something "reopen tab" or "undo" can't fully bring back. */
function isDestructive(intent: Intent): boolean {
  return intent.type === "closeOtherTabs" || (intent.type === "edit" && intent.action === "clear");
}

/** Words that mean the user is asking about what's visible, so Navi Free looks at a screenshot. */
const SCREEN_WORDS = /\b(screen|see|look|looks|picture|image|photo|describe|showing|shown|visible)\b/i;

export interface RunOptions {
  /** Spoken, typed in the chat box, a step of a personal command, or helpers reporting back to the AI. */
  source: "voice" | "typed" | "step" | "helper";
  /** Skip the router (already interpreted, or a step of a personal command). */
  routed?: boolean;
  /** Only run built-in or personal commands; never fall through to the AI. */
  fastOnly?: boolean;
  /** The thread it was said in (default: the current one). */
  thread?: string;
  /** The window it acts in: Navi's pinned window, else the one it was given in. */
  window?: number;
  /** The recognizer's other guesses at what was said, best first. */
  alternatives?: string[];
  /** Spoken: how the recognizer heard it (kept in the usage log, on this computer). */
  hearing?: Hearing;
  /** It answers the question the AI just asked: straight to the AI. */
  answer?: boolean;
}

/** Commands about threads and Navi's window: they run right away, even while another command runs. */
type InstantIntent = Extract<
  Intent,
  { type: "newThread" | "switchThread" | "listThreads" | "renameThread" | "pinWindow" | "stopHelpers" | "listHelpers" }
>;

const INSTANT = new Set(["newThread", "switchThread", "listThreads", "renameThread", "pinWindow", "stopHelpers", "listHelpers"]);
const isInstant = (intent: Intent | null): intent is InstantIntent => !!intent && INSTANT.has(intent.type);

interface Outcome {
  intent?: string;
  routerMs?: number;
  routerCostUsd?: number;
  /** Set when the AI handled (part of) the command. */
  agent?: AgentResult;
}

export class Controller {
  private readonly agent: NaviAgent;
  private current: AbortController | null = null;
  /** Helper reports that came while Navi was busy (commands from the user don't wait: they interrupt). */
  private queue: { text: string; options: RunOptions }[] = [];
  /** What the running AI task has done so far, so a command that interrupts it can carry on from there. */
  private turnSteps: string[] = [];
  /** Settles when the running command has wound down. */
  private runDone: Promise<void> = Promise.resolve();
  /** Commands waiting for the one they interrupted to wind down (they go before queued helper reports). */
  private takingOver = 0;
  /** A close waiting for the user's yes, because it would lose typing that isn't sent or saved. */
  private pendingClose: { intent: Intent; until: number } | null = null;
  private busy = false;
  private numbers = false;
  private commands: CustomCommand[] = [];
  private gridOn = false;
  private autoScrolling = false;
  /** Last thing Navi said or showed, for "what did you say?". */
  private lastMessage = "";
  /** Helper reports waiting for a quiet moment, by thread. */
  private readonly reportsWaiting = new Map<string, string>();
  private reportTimer: ReturnType<typeof setTimeout> | undefined;
  /** When the user last gave a command (spoken or typed). */
  private lastUserCommand = 0;
  /** How the last spoken command was heard (for "what did you hear?"). */
  private lastHearing: Hearing | undefined;
  /** What Navi showed for the command running now. */
  private turnMessage = "";
  /**
   * When the AI last ended its turn with a question ("Send it?", "Which one?"). The next thing said is the
   * answer, however short ("yes", "the second one"): it goes straight to the AI, never past the router,
   * which could take a lone "yes" for filler.
   */
  private readonly questions = new Map<string, number>();
  /** The built-in or personal command this run ran, for `lastFast`. */
  private ranFast: { command: string; type: Intent["type"] | "custom" } | null = null;
  /** When Navi last said that Free's on-device AI isn't ready (once a while, not after every phrase). */
  private freeSaidAt = 0;
  /** The last built-in command that ran, for "again" and "a little more". */
  /** This run's way to take back something on the page itself (typing, a paused video). */
  private pageUndo: (() => Promise<string>) | null = null;
  /** The built-in command this run is carrying out (still known if it fails or is cut off). */
  private ranIntent: string | null = null;
  /** Counts the user's commands, so "that's not what I said" takes back that one or nothing. */
  private runs = 0;
  /** What the last commands changed, newest last, for "undo that" (said again, the one before). */
  private changes: Change[] = [];
  /** The AI did the last thing, so "undo that" is for it. */
  private aiWasLast = false;
  private lastFast: { command: string; type: Intent["type"] | "custom"; at: number } | null = null;
  /** Each thread's last few commands and what came of them, so the AI can answer "why did that fail?". */
  private recentByThread = new Map<string, string[]>();
  /** The same, in brief, for the router ("again", "a bit more" and other follow-ups). */
  private recentForRouter: RecentCommand[] = [];
  /** Speech in order: an early answer finishes before the final reply starts. */
  private speech: Promise<void> = Promise.resolve();
  /** Bumped by "stop", so queued speech is dropped. */
  private speechGen = 0;
  /** When the command running now first showed an answer (for its time in the usage log). */
  private firstReplyAt: number | null = null;
  private readonly tutorial = new Tutorial();

  constructor(
    private readonly getSettings: () => Settings,
    private readonly ui: ControllerUi,
    readonly speaker: Voice,
    private readonly hooks: {
      onSleep(): void;
      onTurnOff(): void;
      onActivity(): void;
      onMetric?(metric: CommandMetric): void;
      /** What's listening right now ("Whisper (on-device, graphics chip)", "Chrome (on-device) · Whisper loading"). */
      hearing?(): string;
      /** Try loading the chosen model recognizer again now, not after its wait. */
      retryRecognizer?(): void;
      /** Whether Navi's panel is open in Navi's window (nothing else shows a confirmation when it isn't). */
      panelShown?(): Promise<boolean>;
      /** Something said to the AI and its reply (for memory). */
      onExchange?(said: string, reply: string): void;
      /** Wake Navi (turning it on if it's off), so the next thing said is a command. */
      onWake?(): void;
      /** The tutorial ended (`finished`: the user got to the end). */
      onTutorialEnd?(finished: boolean): void;
      /** Opens or closes Navi's side panel in a window; returns what to say. */
      onPanel?(open: boolean, windowId: number | undefined): Promise<string>;
    },
    private readonly threads: ThreadBook,
    private readonly pin: WindowPin,
    private readonly helpers: Helpers,
  ) {
    this.agent = new NaviAgent(getSettings);
    const refresh = () =>
      void loadCommands()
        .then((commands) => (this.commands = commands))
        .catch(() => undefined);
    refresh();
    onCommandsChanged(refresh);
  }

  /** When Navi last said the AI account is out of credit. */
  private creditSaidAt = 0;

  get isBusy() {
    return this.busy;
  }

  /** Forgets the AI conversation (e.g. between benchmark tasks). */
  resetConversation() {
    this.agent.reset();
  }

  /**
   * A helper ended: a ding now, and its report goes to the AI in the thread it was started from at a quiet
   * moment (nothing running, nothing said for a few seconds), so it never talks over a conversation.
   * Several that end close together are reported in one go.
   */
  helperEnded(helper: HelperInfo) {
    this.speaker.sound("notify");
    this.reportsWaiting.set(helper.thread, `Helper ${helper.id} ${helper.status === "done" ? "finished" : helper.status}`);
    this.reportWhenQuiet();
  }

  private reportWhenQuiet() {
    clearTimeout(this.reportTimer);
    const quietFor = Date.now() - this.lastUserCommand;
    if (this.busy || this.queue.length || quietFor < REPORT_QUIET_MS) {
      this.reportTimer = setTimeout(() => this.reportWhenQuiet(), Math.max(300, REPORT_QUIET_MS - quietFor));
      return;
    }
    for (const [thread, text] of this.reportsWaiting) void this.run(text, { source: "helper", thread });
    this.reportsWaiting.clear();
  }

  /**
   * A helper asked the user something: a ding, the card in the panel, and a note in its thread. It's said
   * out loud only if the user is in that helper's window; otherwise a helper never talks over Navi's window.
   */
  async helperAsked(helper: HelperInfo) {
    if (!helper.question) return;
    this.speaker.sound("notify");
    const text = questionText(helper);
    this.ui.log("info", text, "Helper question", { thread: helper.thread, solo: true });
    const focused = await chrome.windows.getLastFocused().catch(() => undefined);
    if (helper.window !== undefined && focused?.id === helper.window) await this.say(text);
  }

  /** Stops whatever Navi is doing or saying. Settles once a page that was auto-scrolling has stopped. */
  cancel(): Promise<void> {
    this.queue = [];
    // "Cancel" to "Send it?" is a no: a "yeah" said to someone else a minute later mustn't send it.
    this.questions.clear();
    // Stop means stop: helpers too (one still reading a video's transcript kept going after "stop").
    this.helpers.stopAll();
    const scrolling = this.autoScrolling ? this.autoScroll("stop").then(() => undefined, () => undefined) : Promise.resolve();
    this.current?.abort();
    this.speechGen++;
    this.speaker.stop();
    if (this.gridOn) void this.grid({ type: "hide" }).catch(() => undefined);
    return scrolling;
  }

  get gridShown() {
    return this.gridOn;
  }

  /** Mouse grid: show, zoom into blocks, zoom out, click, or hide. */
  async grid(command: GridCommand): Promise<string> {
    const tab = await targetTab();
    let image: string | undefined;
    if (command.type === "show") {
      // Number tags and the grid both answer to numbers, so only one shows at a time.
      if (this.numbers) {
        await this.setNumbers(false);
        await sleep(60); // let the page repaint before the picture
      }
      if (!this.gridOn) image = await this.gridPicture(tab);
    }
    let shown = false;
    try {
      const cells = "cells" in command ? command.cells : undefined;
      const res = await pageRequest(tab, { kind: "grid", action: command.type, cells, image });
      shown = !!res.gridActive;
      return res.detail ?? "";
    } finally {
      // On failure (the page reloaded, or can't show a grid) numbers stop going to the grid.
      this.gridOn = shown;
      this.ui.gridShown?.(shown);
    }
  }

  /** A picture of the visible tab for the grid's magnifier. It only goes to that tab, never to an AI. */
  private async gridPicture(tab: chrome.tabs.Tab): Promise<string | undefined> {
    if (!tab.active) return undefined; // Chrome can only picture the tab on screen
    return chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }).catch(() => undefined);
  }

  async run(text: string, options: RunOptions = { source: "typed" }): Promise<void> {
    const heard = text.trim();
    const command = this.bestGuess(heard, options.alternatives);
    if (!command) return;
    const fromHelper = options.source === "helper";
    if (options.source === "voice" || options.source === "typed") this.lastUserCommand = Date.now();
    let intent = fromHelper ? null : parseCommand(command);
    // An answer to Navi's question is one, even when the words are a command elsewhere ("perfect", "more").
    const answer = (options.source === "voice" || options.source === "typed") && this.isAnswer(command, intent);
    if (answer) {
      intent = null;
      options = { ...options, answer };
    }
    if (options.hearing && intent?.type !== "whatHeard" && intent?.type !== "misheard") this.lastHearing = options.hearing;
    if (intent?.type === "stop") {
      this.ui.log("user", command);
      const helpers = this.helpers.running().length;
      // Waits for an auto-scrolling page to stop, but not on a page that doesn't answer.
      await Promise.race([this.cancel(), sleep(1000)]);
      if (helpers) this.ui.log("info", helpers === 1 ? "Stopped the helper too." : `Stopped ${helpers} helpers too.`);
      this.tutorialSaw({ command, intent: "stop" });
      return;
    }
    // The tutorial's own words: "next", "repeat", "end tutorial", and yes or no to its question.
    const control =
      this.tutorial.active && (options.source === "voice" || options.source === "typed")
        ? parseTutorialControl(command, !this.tutorial.step?.done)
        : null;
    if (control) {
      this.ui.log("user", command);
      await this.tutorialAction(control);
      return;
    }
    // A faint phrase (little clear voice: a short word through a headset, or room noise) counts only as a
    // command Navi knows or an answer to its question. Anything else ("Okay." for a clatter) is likely noise:
    // left alone, without a sound or an interruption, and kept only in the usage log.
    if (options.hearing?.faint && !this.mightAct(command, intent)) {
      void recordMetric({ t: new Date().toISOString(), command, path: "ignored", intent: "faint", ms: 0, ...hearingColumns(options.hearing) }).catch(() => undefined);
      return;
    }
    // The user has moved on: what Navi was still saying (an instant command's reply isn't waited for) is
    // dropped, so this command's answer comes at once instead of after it. Only for a command: speech the
    // router may still find was someone else talking, or an "okay", leaves Navi talking.
    if (options.source === "typed" || (options.source === "voice" && intent && intent.type !== "ack")) {
      this.speechGen++;
      this.speaker.stop();
    }
    await Promise.all([this.threads.ready, this.pin.ready]);
    // Threads and pinning don't wait: a command already running finishes in its own thread and window.
    if (isInstant(intent) && options.source !== "step") {
      await this.instantCommandNow(intent, command, options);
      return;
    }
    // The window the command acts in, decided now: the user may move to another window meanwhile.
    const windowId = options.window ?? this.pin.window ?? (await focusedWindowId());
    // Something new from the user takes over at once: what's running stops, and the AI hears what it had
    // done, so "no, the other one" carries on from there while something unrelated just replaces it.
    if (this.busy && !fromHelper) {
      this.takingOver++;
      while (this.busy) {
        this.current?.abort("interrupt");
        this.speechGen++;
        this.speaker.stop();
        await this.runDone;
      }
      this.takingOver--;
    }
    if (this.busy) {
      // A helper's report waits its turn, in its own thread and window.
      this.queue.push({ text: command, options: { ...options, thread: options.thread ?? this.threads.current, window: windowId } });
      return;
    }
    const thread = this.threads.get(options.thread) ? options.thread! : this.threads.current;
    this.threads.running = thread;
    if (!fromHelper) this.threads.noteTurn(thread, command);
    this.agent.useThread(thread);
    setWorkWindow(windowId);
    if (!fromHelper) this.ui.log("user", command);
    if (command !== heard) this.ui.log("step", `Heard “${heard}”, which sounds like “${command}”`);
    this.busy = true;
    this.turnMessage = "";
    this.turnSteps = [];
    this.ranFast = null;
    this.ranIntent = null;
    this.pageUndo = null;
    if (!fromHelper) this.runs++;
    const repeating = !answer && this.againCommand(command) !== null;
    let finished = () => {};
    this.runDone = new Promise((resolve) => (finished = resolve));
    this.ui.setWorking(true);
    const controller = new AbortController();
    this.current = controller;
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    // A built-in command's time is until its answer shows, not until Navi has finished saying it.
    this.firstReplyAt = null;
    let metric: Omit<CommandMetric, "t" | "command"> | null = null;
    let reply: string | null = null;
    let readPages = false;
    let confirmation = false;
    // How things are now, so "undo that" can put them back.
    const before = fromHelper ? null : moment(targetTab()).catch(() => null);
    try {
      // "Stop" ends the wait at once, even if a step never finishes (a page that doesn't answer).
      const outcome = await untilAborted(
        fromHelper ? this.helperReport(thread, controller.signal) : this.dispatch(command, controller.signal, 0, options),
        controller.signal,
      );
      const routerCost = outcome.routerCostUsd ?? 0;
      if (outcome.agent) {
        const { agent } = outcome;
        metric = {
          path: "ai", intent: outcome.intent, ms: elapsed(), modelMs: agent.modelMs, steps: agent.steps,
          model: agent.model, routerMs: outcome.routerMs, costUsd: agent.costUsd + routerCost,
          tokensIn: agent.usage.input + agent.usage.cachedInput + agent.usage.cacheWrite, tokensOut: agent.usage.output,
        };
        reply = agent.reply;
        readPages = !!agent.readPages;
        confirmation = !!agent.confirmation;
      } else if (outcome.intent === "ignored" || outcome.intent === "unknown") {
        metric = { path: "ignored", intent: outcome.intent, ms: elapsed(), routerMs: outcome.routerMs, costUsd: routerCost };
      } else {
        const answered = this.firstReplyAt === null ? elapsed() : Math.round(this.firstReplyAt - started);
        metric = { path: "fast", intent: outcome.intent, ms: answered, routerMs: outcome.routerMs, costUsd: routerCost };
        this.ui.log("step", `${outcome.routerMs ? "Routed" : "Fast path"} · ${metric.ms} ms`);
      }
    } catch (err) {
      if (controller.signal.aborted || (err instanceof Error && err.name === "AbortError")) {
        metric = { path: "cancelled", ms: elapsed() };
        if (controller.signal.reason === "interrupt") {
          this.ui.log("info", "Stopped for what you said next.");
          const done = this.turnSteps.slice(-5).join("; ");
          this.turnMessage = `interrupted by the next command${done ? `, after: ${done}` : " before doing anything"}`;
        } else this.ui.log("info", "Cancelled.");
      } else {
        const raw = err instanceof Error ? err.message : String(err);
        const message = outOfCreditMessage(raw) ?? raw;
        metric = { path: "error", ms: elapsed(), error: message };
        this.ui.log("error", message);
        // Errors are a sound by default; the full message is in the log (and spoken in spoken mode).
        this.speaker.sound("error");
        // Out of credit is said once, not after every phrase that needed the AI (people talking nearby).
        const noCredit = message.includes("account is out of credit");
        const saidLately = noCredit && Date.now() - this.creditSaidAt < CREDIT_REPEAT_MS;
        if (!saidLately && (await this.speakFeedback())) {
          reply = message;
          if (noCredit) this.creditSaidAt = Date.now();
        }
      }
    } finally {
      if (metric) {
        if (options.source === "voice" || options.source === "typed") this.tutorialSaw({ command, intent: metric.intent, path: metric.path });
        // An AI turn that ends with a question waits for an answer; any other AI turn ends that wait.
        if (metric.path === "ai") {
          if (reply && /\?["”’)]*\s*$/.test(reply)) this.questions.set(thread, Date.now());
          else this.questions.delete(thread);
        } else if (metric.path === "fast") this.questions.delete(thread);
        // "Again" is the last thing the user asked for, and only if a built-in command did it: after an AI
        // task, "do that again" is for the AI (it used to repeat the command before: close one more tab).
        if (!fromHelper && metric.path !== "ignored" && !(metric.path === "fast" && repeating)) {
          const ran = this.ranFast as typeof this.lastFast | null;
          this.lastFast = metric.path === "fast" && ran ? { command: ran.command, type: ran.type, at: Date.now() } : null;
        }
        if (!fromHelper && metric.path !== "ignored") {
          // (A command cut off or failed may have done its thing already.)
          const ai = metric.path === "ai" || (metric.path !== "fast" && !this.ranIntent);
          const did = metric.intent ?? this.ranIntent ?? "";
          if (ai) this.changes = [];
          else if (did && !onlyTells(did)) {
            // (A personal command does several things: one step's way back isn't the whole command's.)
            const back = (did === "custom" ? null : this.pageUndo) ?? (await before?.then((b) => b && wayBack(b, did)).catch(() => null)) ?? null;
            this.changes = [...this.changes, { run: this.runs, at: Date.now(), did, undo: back }].slice(-5);
          }
          if (ai || (did && !onlyTells(did))) this.aiWasLast = ai;
        }
        // The AI answered: if credit runs out again (another provider, say), that's news worth saying.
        if (metric.path === "ai") this.creditSaidAt = 0;
        const row: CommandMetric = { t: new Date().toISOString(), command, ...metric, ...hearingColumns(options.hearing) };
        this.hooks.onMetric?.(row);
        void recordMetric(row).catch(() => undefined);
        this.remember(command, options, metric);
        if (metric.path === "ai" && reply) {
          // Helper reports are web content, so they never go into Navi's memory of the user.
          // Nor does a reply that may repeat a page's words ("you always send invoices to…"): only what the user said.
          if (!fromHelper) this.hooks.onExchange?.(command, readPages ? "" : reply);
          this.threads.noteExchange(thread, fromHelper ? `(helpers reported) ${command}` : command, reply);
        }
      }
      // Speak after timing, so latency numbers measure the action, not the voice. A typed chat reply
      // is read on screen, so it's only spoken in spoken-feedback mode; so is a spoken command's reply
      // that only confirms what worked (a chime says it's done). Answers, questions and problems are read.
      const spokenMode = await this.speakFeedback();
      if (reply && (options.source !== "typed" || spokenMode)) {
        // Not awaited: the next command doesn't wait for Navi to finish talking.
        if (confirmation && !spokenMode) this.speaker.sound("done");
        else void this.say(reply).catch(() => undefined);
      }
      this.busy = false;
      this.current = null;
      this.threads.running = undefined;
      setWorkWindow(undefined);
      this.ui.setWorking(false);
      this.hooks.onActivity();
      finished();
      const next = this.takingOver ? undefined : this.queue.shift();
      if (next) void this.run(next.text, next.options);
    }
  }

  /** Whether Navi does something with this without asking the AI: a command, or an answer to its question. */
  private mightAct(command: string, intent: Intent | null): boolean {
    return (
      !!intent ||
      !!matchCommand(command, this.commands) ||
      isListCommandsRequest(command) ||
      (this.gridOn && !!parseGridCommand(command)) ||
      (!!this.pendingClose && Date.now() < this.pendingClose.until) ||
      // Only words nobody mistakes: a clatter often comes back as "Okay.", and that mustn't send an email.
      (/^(?:yes|yes please|yes send it|send it|do it|go ahead|no|nope|no don'?t)[.!]?$/i.test(command) && this.isAnswer(command, intent))
    );
  }

  /**
   * Whether this answers the question the AI just asked in this thread. Anything that isn't a command
   * does, if it's as short as answers are (a long sentence may be someone else talking: the router decides).
   * Some words are commands only when nothing was asked: "great", "keep going", "number two".
   */
  private isAnswer(command: string, intent: Intent | null): boolean {
    const asked = this.questions.get(this.threads.current) ?? 0;
    if (Date.now() - asked > ANSWER_MS) return false;
    const said = command.toLowerCase().replace(/[^a-z0-9' ]/g, "").trim();
    if (!intent) return said.split(/\s+/).length <= 10 || /^(?:yes|yeah|yep|yup|no|nope|nah|sure|okay|ok)\b/.test(said);
    if (intent.type === "ack") return true;
    if (intent.type === "scroll") return /^(?:(?:yes|yeah|please) )?(?:keep going|continue|go on|carry on|more)(?: please)?$/.test(said);
    if (intent.type === "clickNumber") return !this.numbers && /^(?:the )?(?:number|option) /.test(said);
    // "The second one": a helper's question comes first, if one is waiting.
    if (intent.type === "helperQuestion") return !this.helpers.asking().length;
    return false;
  }

  /**
   * What was said: the recognizer's best guess, unless that isn't a command and one of its other guesses
   * is ("scroll dune" / "scroll down"). A command said in so many words wins over a near-miss, so
   * "scroll op" with "scroll up" among the guesses scrolls up. Never a guess that closes or clears something.
   */
  private bestGuess(heard: string, alternatives: string[] = []): string {
    if (!alternatives.length || parseExact(heard) || matchCommand(heard, this.commands)) return heard;
    const safe = (intent: Intent | null) => !!intent && !isDestructive(intent) && !/^close/.test(intent.type);
    const exact = alternatives.find((a) => safe(parseExact(a)) || matchCommand(a, this.commands));
    if (exact) return exact;
    if (parseCommand(heard)) return heard;
    return alternatives.find((a) => safe(parseCommand(a))) ?? heard;
  }

  /** The last few commands in the thread of the command running now. */
  private get recent(): string[] {
    return this.recentByThread.get(this.threads.running ?? this.threads.current) ?? [];
  }

  private remember(command: string, options: RunOptions, metric: Omit<CommandMetric, "t" | "command">) {
    const how = options.source === "typed" ? "typed" : options.source === "helper" ? "helpers reported" : "said";
    const result =
      metric.path === "error"
        ? `failed: ${metric.error}`
        : metric.path === "cancelled"
          ? this.turnMessage || "cancelled"
          : metric.path === "ignored"
            ? "ignored (not understood)"
            : this.turnMessage || "done";
    const thread = this.threads.running ?? this.threads.current;
    // What the recognizer wrote down, when Navi ran something else (a near-miss it matched by sound).
    const heard = options.hearing?.heard;
    const misheard = heard && heard.toLowerCase().replace(/[.!?]$/, "") !== command.toLowerCase() ? ` (the recognizer heard "${heard}")` : "";
    const kind = metric.path === "fast" ? `built-in command${metric.intent ? ` ${metric.intent}` : ""}: ` : metric.path === "ai" ? "AI: " : "";
    const time = new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    this.recentByThread.set(thread, [...this.recent, `${time} ${how} "${command}"${misheard} → ${kind}${oneLine(result, 160)}`].slice(-10));
    const outcome = { fast: "ran", ai: "AI task", ignored: "ignored", error: "failed", cancelled: "cancelled", background: "background" }[metric.path];
    if (options.source !== "helper") {
      this.recentForRouter = [...this.recentForRouter, { said: command, outcome, reply: this.turnMessage || undefined }].slice(-5);
    }
  }

  /** Takes back what the last command did (once); null when there's no way back, or nothing to. */
  private async undoLast(run?: number): Promise<string | null> {
    const change = this.changes.at(-1);
    if (!change || Date.now() - change.at > UNDO_MS || (run !== undefined && change.run !== run)) return null;
    // No way back: it stays, so saying "undo" again doesn't take back an older command instead.
    if (!change.undo) return null;
    this.changes.pop();
    const text = await change.undo();
    // It wasn't as Navi left it any more, so neither is what came before.
    if (text === null) this.changes = [];
    return text;
  }

  /** The command "again" (or "a little more") repeats, if there's one from the last couple of minutes. */
  private againCommand(said: string): string | null {
    const last = this.lastFast;
    if (!last || Date.now() - last.at > AGAIN_MS) return null;
    const t = said.toLowerCase().replace(/[.,!?]/g, "").trim();
    if (/^(?:(?:do (?:that|it|this) |and )?again|one more time|once more|(?:do )?(?:that|it) again|same again)(?: please)?$/.test(t)) return last.command;
    const graded = ["scroll", "zoom", "media", "fasterSlower"].includes(last.type);
    if (graded && /^(?:(?:just )?(?:a )?(?:little|tiny|tad|touch|smidge|lot|bit)? ?(?:bit )?more|even more|keep going|further)(?: please)?$/.test(t)) return last.command;
    return null;
  }

  /** Personal commands first, then built-in commands, then the AI. */
  private async dispatch(command: string, signal: AbortSignal, depth: number, options: RunOptions): Promise<Outcome> {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");

    // The answer to "… has typing that isn't sent or saved. Close anyway?"; anything else moves on.
    const pending = this.pendingClose;
    this.pendingClose = null;
    if (pending && Date.now() < pending.until) {
      const answer = command.toLowerCase().replace(/[^a-z' ]/g, "").trim();
      if (/^(?:yes|yeah|yep|yup|sure|ok|okay|do it|go ahead|close (?:it|them))\b/.test(answer)) {
        await this.execute(pending.intent, true);
        return { intent: pending.intent.type };
      }
      if (/^(?:no|nope|don't|dont|cancel|never ?mind|leave it|keep it)\b/.test(answer)) {
        await this.confirm("Left it open");
        return { intent: "confirm" };
      }
    }

    if (this.gridOn) {
      const gridCommand = parseGridCommand(command);
      if (gridCommand) {
        const detail = await this.grid(gridCommand);
        // Zooming just updates the log; clicking or closing the grid is confirmed like any action.
        if (this.gridOn) this.navi(detail);
        else await this.confirm(detail);
        return { intent: `grid:${gridCommand.type}` };
      }
    }

    // While number tags are showing, a bare number means "click that number".
    const bare = this.numbers ? parseBareNumber(command) : null;
    if (bare !== null) {
      await this.execute({ type: "clickNumber", n: bare });
      return { intent: "clickNumber" };
    }

    const custom = matchCommand(command, this.commands);
    if (custom) {
      this.ranIntent = "custom";
      const outcome = await this.runCustom(custom, signal, depth);
      if (depth === 0) this.ranFast = { command, type: "custom" };
      return outcome;
    }

    if (isListCommandsRequest(command)) {
      const text = this.commands.length
        ? `You have ${this.commands.length} command${this.commands.length === 1 ? "" : "s"}: ${this.commands
            .map((c) => c.phrases[0])
            .join(", ")}.`
        : "You don't have any commands yet. Try saying: add a command open wordle.";
      this.navi(text);
      await this.say(text);
      return { intent: "listCommands" };
    }

    // "Again", "one more time", and "a little more" after a scroll, zoom or volume change: the last
    // built-in command once more, without asking the router (which took a lone "again" for filler).
    const again = options.answer ? null : this.againCommand(command);
    if (again) {
      this.ui.log("step", `Again: “${again}”`);
      return this.dispatch(again, signal, depth + 1, { ...options, routed: true });
    }
    // In a Google Sheet, "put 1200 in B2", "what's in B5" and "next cell" are about its cells (free, no AI).
    // (Not the answer to a question, nor the router's guess at unclear speech, which could replace a cell.)
    const cells = options.answer || (options.fastOnly && options.source === "voice") ? null : cellCommand(command);
    if (cells) {
      const tab = await targetTab().catch(() => undefined);
      const file = googleFile(tab?.url);
      if (tab && file?.kind === "spreadsheets") {
        this.ranIntent = `cell:${cells.do}`;
        const { text, speak, wrote } = await runCellCommand(tab, file, cells);
        if (wrote) this.pageUndo = () => undoInFile(tab);
        if (speak) {
          this.navi(text);
          await this.say(text);
        } else await this.confirm(text);
        return { intent: `cell:${cells.do}` };
      }
    }
    const intent = options.answer ? null : parseCommand(command);
    // A command the router reconstructed from loose (possibly misheard) speech never closes other tabs or
    // clears a field on its own: the user confirms by saying it plainly. (One closed tab is one "reopen
    // tab" away, so that just happens.)
    if (intent && options.fastOnly && isDestructive(intent) && this.getSettings().autonomy !== "yolo") {
      const text = `I heard “${command}” but didn't do it, to be safe. Say “${command}” if that's right.`;
      this.navi(text);
      await this.say(text);
      return { intent: "confirm" };
    }
    let pageOwn = true;
    if (intent?.type === "undoLast" || (intent?.type === "edit" && intent.action === "undo")) {
      const last = this.changes.at(-1);
      const undone = await this.undoLast();
      if (undone) {
        await this.confirm(undone);
        return { intent: "undo" };
      }
      // The AI did the last thing (or there's nothing Navi knows how to take back): it finds the way.
      // Only "undo" after typing, or after nothing Navi did, is the page's own undo.
      if (this.aiWasLast || intent.type === "undoLast" || (last && !["type", "edit", "pressKey"].includes(last.did))) {
        pageOwn = false;
        const settings = this.getSettings();
        if (options.fastOnly || settings.model === FREE_MODEL || !keyFor(settings, settings.model)) {
          const text = last ? "I can't undo that one." : "There's nothing I can undo.";
          this.navi(text);
          await this.say(text);
          return { intent: "undo" };
        }
        options = { ...options, routed: true };
      }
    }
    if (intent?.type === "describeScreen") return this.describeScreen(signal, options);
    if (intent && pageOwn) {
      try {
        this.ranIntent = intent.type;
        await this.execute(intent);
        this.ranFast = isDestructive(intent) ? null : { command, type: intent.type };
        return { intent: intent.type };
      } catch (err) {
        if (!(err instanceof Unhandled)) throw err;
        const settings = this.getSettings();
        if (!keyFor(settings, settings.model) && err.message) throw new Error(err.message);
      }
    }

    if (options.fastOnly) throw new Unhandled();
    const settings = this.getSettings();
    const voice = options.source === "voice";
    if (!keyFor(settings, settings.model)) {
      this.ui.log(
        "step",
        options.source === "typed"
          ? `That isn't a built-in command. Type “what can I say” for examples, or add an OpenAI or Claude key in settings to chat.`
          : `Didn't catch that. Say “what can I say” for examples, or add an AI API key in settings.`,
      );
      this.speaker.sound("unknown");
      return { intent: "unknown" };
    }
    // Navi Free: the on-device model has to be there (a one-time download, and enough memory).
    if (settings.model === FREE_MODEL) {
      const status = await nanoStatusRemote();
      if (status !== "available") {
        // Said, not just a sound: otherwise a request just seems to do nothing.
        const text =
          status === "downloadable" || status === "downloading"
            ? `I can't do that yet: Navi Free's on-device AI ${status === "downloading" ? "is still downloading" : "needs a one-time download, on Navi's setup page"}. Built-in commands like “open youtube” work now.`
            : `I can't do that: Navi Free's on-device AI isn't working here. ${NANO_STATUS_TEXT[status]} Built-in commands like “open youtube” still work.`;
        // Said once a while; meanwhile (people talking nearby) a quiet note and the short sound.
        if (Date.now() - this.freeSaidAt > CREDIT_REPEAT_MS) {
          this.freeSaidAt = Date.now();
          this.navi(text);
          await this.say(text);
        } else {
          this.ui.log("step", `Not a built-in command, and Navi Free's on-device AI isn't ready: ${NANO_STATUS_TEXT[status]}`);
          this.speaker.sound("unknown");
        }
        return { intent: "unknown" };
      }
    }

    // Never send anything to an AI model from a site the user has blocked.
    const tab = await targetTab().catch(() => undefined);
    if (isBlocked(tab?.url, settings)) throw new Error("You've turned off Navi's AI on this site.");

    // Unrecognized speech: a fast small model decides if it's a command in other words, a real task, or
    // noise. Typed messages go straight to the main model: typing is for questions, chat and tasks.
    let routerMs: number | undefined;
    let routerCostUsd: number | undefined;
    const answering = !!options.answer;
    if (answering) {
      // One answer per question: noise later on goes past the router as usual.
      this.questions.delete(this.threads.running ?? this.threads.current);
      this.ui.log("step", "An answer to Navi's question");
    }
    // Words that matched a command but led nowhere ("close enough", "hit the road": no such tab or button)
    // are often someone talking, so the router looks at them too. Not "click …" or "… button": that's for Navi.
    const unsure = !intent || !/^(?:please )?(?:click|tap|type|open|go to)\b|\b(?:button|link|icon|thing|box|menu|tab)\b/i.test(command);
    if (voice && !answering && settings.routerModel !== "off" && keyFor(settings, settings.routerModel) && !options.routed && unsure) {
      const t0 = performance.now();
      this.ui.setWorking(true, "Understanding…");
      const routed = await routeUtterance(
        command,
        { title: tab?.title, video: await videoState(tab), personalPhrases: this.commands.flatMap((c) => c.phrases), recent: this.recentForRouter },
        settings,
        signal,
      ).catch((err: unknown) => {
        if (signal.aborted) throw err;
        return null;
      });
      const decision = routed?.decision ?? { route: "agent" as const };
      routerCostUsd = routed?.costUsd;
      routerMs = Math.round(performance.now() - t0);
      // A personal command only when its own words were heard: guessed from unclear speech, it was the
      // usual way gibberish ran one ("open muted", "we're in a new tab" opening the user's "open news").
      const personal = decision.route === "command" ? matchCommand(decision.command, this.commands) : null;
      if (personal && !personal.command.phrases.some((phrase) => heardPhrase(command, phrase))) {
        this.ui.log("step", `Ignored “${command}”: it doesn't sound enough like your “${personal.command.phrases[0]}” · ${routerMs} ms`);
        this.speaker.sound("unknown");
        return { intent: "ignored", routerMs, routerCostUsd };
      }
      if (decision.route === "command") {
        this.ui.log("step", `Understood as “${decision.command}” · ${routerMs} ms`);
        // (What it already tried and couldn't do isn't tried again.)
        const same = !!intent && decision.command.toLowerCase().trim() === command.toLowerCase().replace(/[.!?]+$/, "").trim();
        const fastPath = same ? null : await this.dispatch(decision.command, signal, depth + 1, {
          ...options,
          routed: true,
          fastOnly: true,
        }).catch((err: unknown) => {
          if (err instanceof Unhandled) return null;
          throw err;
        });
        if (fastPath) return { ...fastPath, routerMs, routerCostUsd };
      } else if (decision.route === "ignore" && settings.routerModel === FREE_MODEL && REQUEST_START.test(command)) {
        // The on-device router is small and drops plain requests ("play wordle"): one that starts like a
        // request goes to the AI, which answers either way.
        this.ui.log("step", `Not ignored: “${command}” sounds like a request · ${routerMs} ms`);
      } else if (decision.route === "ignore") {
        // Not understood (or not meant for Navi): the short "didn't work" sound, so the user knows it
        // failed, and when. Asleep, chatter never gets this far.
        this.ui.log("step", `Ignored “${command}” · ${routerMs} ms`);
        this.speaker.sound("unknown");
        return { intent: "ignored", routerMs, routerCostUsd };
      }
    }
    this.speaker.sound("thinking");
    const typed = options.source === "typed";
    const agent = settings.model === FREE_MODEL ? await this.runFree(command, signal, typed) : await this.runAgent(command, signal, typed);
    return { intent: typed ? "chat" : "ai", agent, routerMs, routerCostUsd };
  }

  private async runCustom(match: CommandMatch, signal: AbortSignal, depth: number): Promise<Outcome> {
    const { command, params } = match;
    if (depth >= MAX_DEPTH) throw new Error(`“${command.phrases[0]}” runs other commands too many levels deep.`);
    this.ui.log("step", `Your command: ${command.phrases[0]}`);
    let agent: AgentResult | undefined;
    let lastTab: chrome.tabs.Tab | undefined;
    for (const step of command.steps.map((s) => fillStep(s, params))) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (step.type === "open") {
        lastTab = await navigate(step.url, step.newTab);
      } else {
        const outcome = await this.dispatch(step.command, signal, depth + 1, { source: "step", routed: true });
        agent = outcome.agent ?? agent;
        lastTab = undefined;
      }
    }
    if (depth === 0 && !agent) {
      if (lastTab) await this.announcePage(lastTab, "Opened");
      else await this.confirm(`Done: ${command.phrases[0]}`);
    }
    return { intent: "custom", agent };
  }

  private async runAgent(command: string, signal: AbortSignal, typed = false, helperReport = false): Promise<AgentResult> {
    const result = await this.agent.run(
      command,
      {
        signal,
        onStep: (step) => {
          this.ui.setWorking(true, step);
          this.ui.log("step", step);
          if (!/^(?:Thinking…|Step \d+…)$/.test(step)) this.turnSteps.push(step);
          this.hooks.onActivity();
        },
        // Part of the answer, told right away while the model keeps working.
        onSay: (text) => {
          this.navi(text);
          if (!typed) void this.say(text);
          else
            void this.speakFeedback().then((spoken) => {
              if (spoken) void this.say(text);
            });
        },
      },
      { typed, helperReport, recent: this.recent, earlier: this.earlier(), helpers: this.helperApi(this.threads.running ?? this.threads.current) },
    );
    const seconds = (result.totalMs / 1000).toFixed(1);
    const meta = `AI · ${result.steps} step${result.steps === 1 ? "" : "s"} · ${seconds}s · ${formatCost(result.costUsd)}`;
    // Nothing to tell the user yet (the AI waits for the rest of its helpers).
    if (!result.reply) this.ui.log("step", `Noted the helpers' report · ${meta}`);
    else this.navi(result.reply, meta);
    return result;
  }

  /**
   * Navi Free: the on-device model answers, runs built-in commands in a row, and saves or deletes
   * voice commands. No browser use (clicking and typing on pages is Navi Pro).
   */
  private async runFree(command: string, signal: AbortSignal, typed: boolean): Promise<AgentResult> {
    const started = performance.now();
    const settings = this.getSettings();
    this.ui.setWorking(true, "Thinking on this computer…");
    this.ui.log("step", "Thinking on this computer…");
    const tab = await targetTab();
    const web = isWebUrl(tab.url);
    const text =
      web && settings.allowPageText
        ? await pageText(tab, 3000).catch(() => undefined)
        : undefined;
    // Questions about what's on screen get a picture of it (the model can see images).
    const screenshot =
      web && settings.allowScreenshots && tab.active && SCREEN_WORDS.test(command)
        ? await chrome.tabs.captureVisibleTab(tab.windowId, { format: "jpeg", quality: 70 }).catch(() => undefined)
        : undefined;
    const t0 = performance.now();
    const answer = await freeChat({
      message: command,
      typed,
      page: { title: tab.title ?? "", url: tab.url ?? "" },
      pageText: text,
      screenshot,
      commands: this.commands.map(describeCommand),
      recent: this.recent,
      memory: settings.memory ? memoryBlock(await loadMemory()) : undefined,
      earlier: this.earlier(3),
    });
    const modelMs = performance.now() - t0;
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    let steps = 1;
    if (answer.delete) {
      steps++;
      const removed = await deleteCommand(answer.delete);
      this.ui.log("step", removed ? `Deleted command “${removed.phrases[0]}”` : `No voice command matches “${answer.delete}”`);
    }
    // (Only when the user talked about a command: the page's text can't have one saved.)
    if (answer.save.phrases.length && answer.save.steps.length && asksForCommand(command)) {
      steps++;
      const { command: saved, replaced } = await saveCommand({
        phrases: answer.save.phrases,
        steps: answer.save.steps.map((s) =>
          s.type === "open" ? { type: "open" as const, url: s.value, newTab: s.new_tab } : { type: "run" as const, command: s.value },
        ),
        description: answer.save.description,
      });
      this.ui.log("step", `${replaced ? "Updated" : "Saved"} command ${describeCommand(saved)}`);
    }
    for (const step of answer.run) {
      // Free doesn't click or type (it says so), and opens only sites, not addresses a page made up: a small
      // model reading a page is easy to talk into things.
      const wants = parseCommand(step);
      if (matchCommand(step, this.commands) ? false : !wants || ["type", "clickText", "clickNumber", "pressKey", "edit"].includes(wants.type) || (wants.type === "open" && !plainSite(wants.url, command))) {
        this.ui.log("step", `Didn't run “${step}”: Navi Free doesn't do that`);
        continue;
      }
      steps++;
      this.ui.setWorking(true, `Running “${step}”`);
      await this.dispatch(step, signal, 1, { source: "step", routed: true, fastOnly: true }).catch((err: unknown) => {
        if (!(err instanceof Unhandled)) throw err;
        this.ui.log("step", `“${step}” isn't a built-in command`);
      });
    }
    const reply = answer.reply || "Done.";
    const totalMs = performance.now() - started;
    this.navi(reply, `Free · on-device · ${(totalMs / 1000).toFixed(1)}s`);
    return { reply, steps, modelMs: Math.round(modelMs), totalMs: Math.round(totalMs), model: FREE_MODEL, usage: NO_USAGE, costUsd: 0, readPages: !!(text || screenshot) };
  }

  /** Always spoken: answers and errors. Queued behind anything Navi is still saying for this command. */
  private say(text: string): Promise<void> {
    const gen = this.speechGen;
    this.speech = this.speech.catch(() => undefined).then(() => (gen === this.speechGen ? this.speaker.say(text) : undefined));
    return this.speech;
  }

  /** Helpers the AI starts from a thread report back to it. */
  private helperApi(thread: string): HelperApi {
    return {
      start: async (req) => {
        const helper = await this.helpers.start(req, thread);
        const where = helper.window !== undefined ? "in its own window" : "without a browser";
        return `Helper ${helper.id} started ${where}. Its report comes to you when it's done.`;
      },
      check: () => this.helpers.check(thread),
      message: (id, text) => this.helpers.message(id, text),
      stop: (id) => (this.helpers.stop(id, "Navi stopped it") ? `Stopped helper ${id}.` : `Helper ${id} isn't running.`),
    };
  }

  /**
   * Helpers started in `thread` ended: the AI gets their report and decides what to tell the user. If it
   * already heard (it checked on them), there's nothing to do. Without the AI, Navi reads the report.
   */
  private async helperReport(thread: string, signal: AbortSignal): Promise<Outcome> {
    const report = this.helpers.report(thread);
    if (!report) return { intent: "helperReport" };
    const settings = this.getSettings();
    const tab = await targetTab().catch(() => undefined);
    if (settings.model === FREE_MODEL || !keyFor(settings, settings.model) || isBlocked(tab?.url, settings)) {
      this.navi(report);
      await this.say(report);
      return { intent: "helperReport" };
    }
    return { intent: "helperReport", agent: await this.runAgent(report, signal, false, true) };
  }

  /** Shows and says something at the next quiet moment, after anything Navi is already saying. */
  announce(text: string) {
    this.ui.log("navi", text);
    void this.say(text).catch(() => undefined);
  }

  // ---------- Tutorial ----------

  /** Starts the spoken tour, or acts on the panel's buttons and the tutorial's spoken words. */
  async tutorialAction(action: TutorialControl | "start") {
    if (action === "start") {
      await this.startTutorial();
      return;
    }
    if (!this.tutorial.active) return;
    // The user has moved on: the rest of what Navi was saying is dropped.
    this.speechGen++;
    this.speaker.stop();
    switch (action) {
      case "end":
        this.tutorialEnded("Okay, the tutorial is over. Say “start the tutorial” any time to take it again.", false);
        return;
      case "repeat":
        this.tutorialSay();
        return;
      case "next":
        this.tutorialNext("");
        return;
      case "yes":
      case "no": {
        if (this.tutorial.step?.done) return;
        const screenFree = action === "yes";
        await saveSettings({ feedback: screenFree ? "spoken" : "minimal" });
        this.tutorial.answer(screenFree);
        this.tutorialNext(
          screenFree
            ? "Okay, I'll say out loud what I do."
            : "Okay. I'll play a short sound when something works, and talk when there's something to tell you.",
        );
      }
    }
  }

  private async startTutorial() {
    const settings = this.getSettings();
    const ai =
      settings.model === FREE_MODEL
        ? (await nanoStatusRemote().catch(() => "unavailable")) === "available"
        : !!keyFor(settings, settings.model);
    this.tutorial.start({ name: settings.wakeName || "Navi", stayAwake: settings.stayAwake, ai, screenFree: settings.feedback === "spoken" });
    // The answer to its first question shouldn't need the wake name.
    this.hooks.onWake?.();
    this.tutorialSay();
  }

  /** A command ran: if it's what the current step asked for, on to the next one. */
  private tutorialSaw(event: TutorialEvent) {
    const step = this.tutorial.step;
    if (step?.done?.(event)) this.tutorialNext(step.praise ?? "");
  }

  private tutorialNext(prefix: string) {
    if (this.tutorial.advance()) this.tutorialSay(prefix);
    else this.tutorialEnded(prefix || "That's the tour.", true);
  }

  /** Says the current step (after `prefix`, e.g. praise for the last one) and shows it in the panel. */
  private tutorialSay(prefix = "") {
    const step = this.tutorial.step;
    const view = this.tutorial.view();
    if (!step || !view) return;
    this.ui.tutorial?.(view);
    const text = [prefix, step.say].filter(Boolean).join(" ");
    this.navi(text, `Tutorial · ${view.step} of ${view.total}`);
    const spoken = this.say(text).catch(() => undefined);
    // To practice waking Navi, it falls asleep once it has said how.
    if (step.sleepAfter) void spoken.then(() => this.tutorial.step === step && this.hooks.onSleep());
  }

  private tutorialEnded(text: string, finished: boolean) {
    this.tutorial.end();
    this.ui.tutorial?.(undefined);
    this.navi(text);
    void this.say(text).catch(() => undefined);
    this.hooks.onTutorialEnd?.(finished);
  }

  // ---------- Describe the screen ----------

  /**
   * What's on the screen, for someone who can't see it: the AI looks at it (Pro, or Free's on-device
   * model) and describes it. Without an AI, Navi says what it can tell from the page itself.
   */
  private async describeScreen(signal: AbortSignal, options: RunOptions): Promise<Outcome> {
    const settings = this.getSettings();
    const tab = await targetTab();
    let ai = !!keyFor(settings, settings.model) && isWebUrl(tab.url) && !isBlocked(tab.url, settings);
    if (ai && settings.model === FREE_MODEL) ai = (await nanoStatusRemote().catch(() => "unavailable")) === "available";
    let why = "";
    if (ai) {
      this.speaker.sound("thinking");
      const typed = options.source === "typed";
      try {
        const agent =
          settings.model === FREE_MODEL ? await this.runFree(DESCRIBE_SCREEN, signal, typed) : await this.runAgent(DESCRIBE_SCREEN, signal, typed);
        return { intent: "describeScreen", agent };
      } catch (err) {
        // Out of credit, offline: what Navi can tell on its own beats an error for someone who can't see the
        // screen. Stopped on purpose ("stop"): nothing more.
        if (signal.aborted) throw err;
        const raw = err instanceof Error ? err.message : String(err);
        this.ui.log("step", `The AI couldn't answer: ${raw}`);
        const credit = outOfCreditMessage(raw) ?? (raw.includes("account is out of credit") ? raw : null);
        // Out of credit is said once in a while (see `creditSaidAt`); anything else, in plain words.
        const sayCredit = !!credit && Date.now() - this.creditSaidAt >= CREDIT_REPEAT_MS;
        if (sayCredit) this.creditSaidAt = Date.now();
        why = credit ? (sayCredit ? ` ${credit}` : "") : " The AI couldn't answer, so this is what Navi can tell on its own.";
      }
    }
    const text = `${await this.pageSummary(tab)}${why}`;
    this.navi(text);
    await this.say(text);
    return { intent: "describeScreen" };
  }

  /** What Navi can tell about a page without an AI: its name and what can be used on screen. */
  private async pageSummary(tab: chrome.tabs.Tab): Promise<string> {
    const where = `You're on ${tab.title || "a page"}${isWebUrl(tab.url) ? `, at ${hostOf(tab.url)}` : ""}.`;
    const snap = isWebUrl(tab.url) ? await snapshot(tab).catch(() => null) : null;
    if (!snap) return `${where} I can't read this page.`;
    const visible = snap.elements.filter((e) => e.inViewport);
    const count = (roles: string[], one: string, many: string) => {
      const n = visible.filter((e) => roles.includes(e.role)).length;
      return n ? `${n} ${n === 1 ? one : many}` : "";
    };
    const parts = [
      count(["link"], "link", "links"),
      count(["button", "clickable"], "button", "buttons"),
      count(["textbox", "searchbox", "combobox"], "text field", "text fields"),
    ].filter(Boolean);
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "nothing to click");
    const shape = await pageRequest(tab, { kind: "structure", what: "heading", action: "outline" })
      .then((res) => res.detail ?? "")
      .catch(() => "");
    return `${where}${shape ? ` ${shape}` : ""} On screen there ${parts.length && !/^1 /.test(parts[0]) ? "are" : "is"} ${list}. Say “read this page” to hear its text${shape ? ", or “next heading” to move through it" : ""}. With an AI set up in settings, I can describe it fully.`;
  }

  /** What was said earlier in the thread of the command running now. */
  private earlier(max?: number): string {
    const thread = this.threads.get(this.threads.running ?? this.threads.current);
    return thread ? threadTranscript(thread, max) : "";
  }

  /**
   * A thread or window command said or typed directly: it runs right away, even while another command
   * runs. A new or switched-to thread shows its own feed, so nothing is logged for those; anything else
   * is a note in the current thread.
   */
  private async instantCommandNow(intent: InstantIntent, command: string, options: RunOptions) {
    const started = performance.now();
    const { text, speak, ok } = await this.instantCommand(intent);
    if ((intent.type !== "newThread" && intent.type !== "switchThread") || !ok) {
      this.lastMessage = text;
      this.ui.log("navi", text, undefined, { thread: this.threads.current, solo: true });
    }
    const row: CommandMetric = {
      t: new Date().toISOString(),
      command,
      path: "fast",
      intent: intent.type,
      ms: Math.round(performance.now() - started),
      ...hearingColumns(options.hearing),
    };
    this.hooks.onMetric?.(row);
    void recordMetric(row).catch(() => undefined);
    const spoken = await this.speakFeedback();
    if (options.source === "typed" && !spoken) return;
    if (speak || spoken) void this.say(text).catch(() => undefined);
    else this.speaker.sound("done");
  }

  /** Starts, switches, lists or renames threads, or pins Navi's window. `speak`: worth saying aloud (not just a chime). */
  private async instantCommand(intent: InstantIntent): Promise<{ text: string; speak: boolean; ok: boolean }> {
    const threads = this.threads;
    switch (intent.type) {
      case "stopHelpers": {
        if (intent.id !== undefined) {
          const stopped = this.helpers.stop(intent.id);
          return { text: stopped ? `Stopped helper ${intent.id}.` : `Helper ${intent.id} isn't running.`, speak: true, ok: stopped };
        }
        const stopped = this.helpers.stopAll();
        if (intent.everything) void this.cancel();
        const what = stopped ? `Stopped ${stopped === 1 ? "the helper" : `${stopped} helpers`}` : "No helpers were running";
        return { text: intent.everything ? `${what}, and everything else.` : `${what}.`, speak: true, ok: true };
      }
      case "listHelpers": {
        const running = this.helpers.running();
        if (!running.length) return { text: "No helpers are running.", speak: true, ok: true };
        return { text: running.map((h) => describeHelper(h)).join(" "), speak: true, ok: true };
      }
      case "pinWindow": {
        if (!intent.on) {
          await this.pin.set(undefined);
          return { text: "Navi works in whichever window you're using again.", speak: true, ok: true };
        }
        await this.pin.set(await focusedWindowId());
        return { text: "Navi will work in this window, even while you use another one. Say “unpin Navi” to undo.", speak: true, ok: true };
      }
      case "newThread": {
        const thread = threads.create(intent.title);
        return { text: intent.title ? `New thread: ${threadTitle(thread)}.` : "New thread.", speak: false, ok: true };
      }
      case "switchThread": {
        const all = threads.list();
        const found = findThread(intent.name, all, threads.current);
        if (!found) {
          const names = all.map((t) => threadTitle(t)).join(", ");
          return { text: `I couldn't tell which thread you meant by “${intent.name}”. Your threads: ${names}.`, speak: true, ok: false };
        }
        if (found.id === threads.current) return { text: `You're already in “${threadTitle(found)}”.`, speak: true, ok: true };
        threads.switchTo(found.id);
        return { text: `Switched to “${threadTitle(found)}”.`, speak: true, ok: true };
      }
      case "listThreads": {
        const all = threads.list();
        const names = all.map((t) => `${threadTitle(t)}${t.id === threads.current ? " (this one)" : ""}`);
        return { text: `You have ${all.length} thread${all.length === 1 ? "" : "s"}: ${names.join(", ")}.`, speak: true, ok: true };
      }
      case "renameThread":
        threads.rename(threads.current, intent.title);
        return { text: `Renamed this thread to “${intent.title}”.`, speak: false, ok: true };
    }
  }

  /** The panel's pin button: Navi works only in this window, or (null) in whichever window the user is using. */
  async pinWindow(window: number | null) {
    await this.pin.ready;
    await this.pin.set(window ?? undefined);
  }

  /** The panel's thread menu. */
  threadAction(action: "new" | "switch" | "rename" | "delete", id?: string, title?: string) {
    if (action === "new") this.threads.create(title);
    else if (action === "switch" && id) this.threads.switchTo(id);
    else if (action === "rename" && id && title) this.threads.rename(id, title);
    else if (action === "delete" && id && this.threads.remove(id)) {
      this.agent.forgetThread(id);
      this.recentByThread.delete(id);
    }
  }

  /** Shows Navi's reply in the log and keeps it for "what did you say". */
  private navi(text: string, meta?: string) {
    this.firstReplyAt ??= performance.now();
    this.lastMessage = text;
    this.turnMessage = text;
    this.ui.log("navi", text, meta);
  }

  private async autoScroll(action: "start" | "stop" | "faster" | "slower") {
    const res = await pageRequest(await targetTab(), { kind: "autoScroll", action });
    this.autoScrolling = !!res.active;
    return res.detail ?? "";
  }

  private async adjustVoice(change: "louder" | "quieter" | "faster" | "slower") {
    const s = this.getSettings();
    const round = (n: number) => Math.round(n * 100) / 100;
    const patch =
      change === "louder"
        ? { volume: round(Math.min(1, s.volume + 0.15)) }
        : change === "quieter"
          ? { volume: round(Math.max(0.1, s.volume - 0.15)) }
          : change === "faster"
            ? { speechRate: round(Math.min(2, s.speechRate + 0.15)) }
            : { speechRate: round(Math.max(0.6, s.speechRate - 0.15)) };
    await saveSettings(patch);
    return change;
  }

  /** Confirmation of an action: shown always, spoken only in spoken-feedback mode. */
  /** Searches with the page's own search box, if it has one. */
  private async searchOnPage(tab: chrome.tabs.Tab, query: string): Promise<boolean> {
    if (!isWebUrl(tab.url)) return false;
    const snap = await snapshot(tab).catch(() => null);
    const box = snap && pickSearchBox(snap.elements, tab.url);
    if (!snap || !box) return false;
    await pageRequest(tab, { kind: "type", id: box.id, gen: snap.gen, text: query, submit: true, clear: true });
    await waitForLoad(tab.id!, 5000);
    // "Search Marketplace" names where it searches; "Search the site" doesn't.
    const place = box.name.replace(/^search\s+(?:in\s+)?/i, "");
    await this.confirm(`Searching ${/^[A-Z]/.test(place) && !/^(?:The|This|Our|All)\b/.test(place) && place !== box.name ? place : "this site"} for ${query}`);
    return true;
  }

  private async confirm(text: string) {
    this.navi(text);
    // In the speech queue, so it never talks over what Navi is saying (e.g. the tutorial).
    if (await this.speakFeedback()) void this.say(text).catch(() => undefined);
    else this.speaker.sound("done");
  }

  /**
   * Whether to say what happened, not just chime: chosen in Settings (spoken feedback), or when Navi's panel
   * isn't open, so nothing on screen shows it (using Navi with the panel closed).
   */
  private async speakFeedback(): Promise<boolean> {
    if (this.getSettings().feedback === "spoken") return true;
    return !((await this.hooks.panelShown?.().catch(() => true)) ?? true);
  }

  private async announcePage(tab: chrome.tabs.Tab, verb: string) {
    const title = tab.title || hostOf(tab.url);
    await this.confirm(`${verb} ${title}`.trim());
  }

  async setNumbers(show: boolean) {
    if (show && this.gridOn) await this.grid({ type: "hide" });
    const tab = await targetTab();
    await pageRequest(tab, { kind: show ? "showBadges" : "hideBadges" });
    this.numbers = show;
    this.ui.numbersShown(show);
  }

  get numbersShown() {
    return this.numbers;
  }

  /**
   * Default mode, before closing tabs: if any has typing that isn't sent or saved, asks instead (the next
   * "yes" closes them). True if it asked.
   */
  private async askBeforeLosingTyping(tabs: chrome.tabs.Tab[], intent: Intent, confirmed: boolean): Promise<boolean> {
    if (confirmed || this.getSettings().autonomy === "yolo") return false;
    const unsaved = await tabsWithUnsavedTyping(tabs);
    if (!unsaved.length) return false;
    const names = unsaved.map((t) => `“${t.title || hostOf(t.url)}”`).join(", ");
    const text = `${names} ${unsaved.length === 1 ? "has" : "have"} typing that isn't sent or saved. Close anyway?`;
    this.pendingClose = { intent, until: Date.now() + 60_000 };
    this.navi(text);
    await this.say(text);
    return true;
  }

  /** `confirmed`: the user already said yes to closing tabs with unsaved typing. */
  private async execute(intent: Intent, confirmed = false): Promise<void> {
    // Understood by the router ("let's start fresh on something else"): part of this command's card.
    if (isInstant(intent)) {
      const { text, speak } = await this.instantCommand(intent);
      if (speak) {
        this.navi(text);
        await this.say(text);
      } else await this.confirm(text);
      return;
    }
    const tab = await targetTab();
    switch (intent.type) {
      case "sleep":
        this.navi("Going to sleep.");
        this.hooks.onSleep();
        return;
      case "turnOff": {
        // Said before the mic goes off, so someone who can't see the screen knows how to turn it back on.
        const key = (await chrome.commands.getAll().catch(() => [])).find((c) => c.name === "wake-navi")?.shortcut;
        const text = `Navi is off and isn't listening. To turn it back on, click the power button in Navi's panel, or ${key ? `press ${key}` : "press the push-to-talk shortcut"} and say “turn on”.`;
        this.navi(text);
        await this.say(text);
        this.hooks.onTurnOff();
        return;
      }
      case "help":
        this.navi(HELP_TEXT);
        await this.say(HELP_TEXT);
        return;
      case "tutorial":
        await this.startTutorial();
        return;
      case "openSettings":
        await chrome.runtime.openOptionsPage();
        await this.confirm("Opened Navi's settings");
        return;
      case "speechCheck": {
        // Said first: the page starts at once, pausing Navi while the user repeats its commands.
        const text = "Opening the speech check. Repeat each command after me, then I'll show which recognizer understood you best.";
        this.navi(text);
        await this.say(text);
        await chrome.tabs.create({ url: chrome.runtime.getURL("speech-check.html?start=1"), active: true, windowId: await naviWindowId() });
        return;
      }
      case "stayAwake": {
        await saveSettings({ stayAwake: intent.on });
        const minutes = Math.max(1, Math.round(this.getSettings().sessionTimeoutSec / 60));
        const text = intent.on
          ? "Staying awake: I'll keep listening until you say “go to sleep” or turn me off."
          : `OK, I'll fall asleep when you've been quiet for ${minutes === 1 ? "a minute" : `${minutes} minutes`}. Say “wake up” to wake me.`;
        this.navi(text);
        await this.say(text);
        return;
      }
      case "startOnLaunch": {
        await saveSettings({ startOnLaunch: intent.on });
        const text = intent.on
          ? "When Chrome opens, I'll start asleep, listening for “wake up”."
          : "When Chrome opens, I'll start off, with the mic closed. Turn me on with the power button in my panel.";
        this.navi(text);
        await this.say(text);
        return;
      }
      case "turnOn":
      case "wake":
        this.hooks.onWake?.();
        return;
      case "shortcuts":
        await chrome.tabs.create({ url: "chrome://extensions/shortcuts", windowId: await naviWindowId() });
        await this.confirm("Opened Chrome's shortcut settings: Navi's are at the top");
        return;
      case "panel": {
        const text = (await this.hooks.onPanel?.(intent.open, await naviWindowId())) ?? "";
        if (text) await this.confirm(text);
        return;
      }
      case "describeScreen":
        // Handled in dispatch (it may use the AI).
        return;
      case "scroll":
        await pageRequest(tab, { kind: "scroll", direction: intent.direction, amount: intent.amount });
        await this.confirm(
          intent.direction === "top" || intent.direction === "bottom"
            ? `Scrolled to the ${intent.direction}`
            : `Scrolling ${intent.direction}`,
        );
        return;
      case "back":
        await this.announcePage(await goBack(tab), "Back to");
        return;
      case "forward":
        await chrome.tabs.goForward(tab.id!).catch(() => {
          throw new Error("There's no next page.");
        });
        await this.announcePage(await waitForLoad(tab.id!), "Forward to");
        return;
      case "reload":
        await chrome.tabs.reload(tab.id!);
        await this.confirm("Reloading");
        return;
      case "newTab":
        // In Navi's window, not whichever window Chrome last focused.
        await chrome.tabs.create({ active: true, windowId: await naviWindowId() });
        await this.confirm("New tab");
        return;
      case "closeTab": {
        const closing = intent.index === undefined ? tab : (await listTabs())[intent.index - 1];
        if (!closing) throw new Error(`There's no tab ${intent.index}.`);
        if (await this.askBeforeLosingTyping([closing], intent, confirmed)) return;
        await chrome.tabs.remove(closing.id!);
        await this.confirm(intent.index === undefined ? "Closed the tab" : `Closed ${closing.title || `tab ${intent.index}`}`);
        return;
      }
      case "closeNamedTab": {
        // Close only a tab that clearly matches the name; never fall back to the current tab.
        const matches = await matchingTabs(intent.query);
        if (matches.length === 1 && matches[0].id !== undefined) {
          if (await this.askBeforeLosingTyping(matches, intent, confirmed)) return;
          await chrome.tabs.remove(matches[0].id);
          await this.confirm(`Closed ${matches[0].title || intent.query}`);
          return;
        }
        // "close the popup" and the like may be about the page, not a tab: let the AI look.
        if (!matches.length && !intent.saidTab) throw new Unhandled();
        const text = matches.length
          ? `Which one? ${matches.length} tabs match “${intent.query}”: ${matches
              .slice(0, 4)
              .map((t) => t.title || hostOf(t.url))
              .join("; ")}.`
          : `I couldn't find a tab called “${intent.query}”, so I didn't close anything.`;
        this.navi(text);
        await this.say(text);
        return;
      }
      case "nextTab":
      case "prevTab": {
        const next = await cycleTab(intent.type === "nextTab" ? 1 : -1);
        if (next) await this.announcePage(next, "");
        return;
      }
      case "reopenTab": {
        // The last one the user closed: not a tab Navi used for a search, or a helper's window.
        const closed = await chrome.sessions.getRecentlyClosed().catch(() => []);
        const theirs = closed.find((s) => !(s.tab ? [s.tab] : (s.window?.tabs ?? [])).some((t) => wasNavis(t.url)));
        if (closed.length && !theirs) throw new Error("There's no closed tab to reopen.");
        const restored = await chrome.sessions.restore(theirs?.tab?.sessionId ?? theirs?.window?.sessionId);
        // Chrome restores into the window it last focused; the tab belongs in Navi's window.
        const win = await naviWindowId();
        const reopened = restored?.tab ?? restored?.window?.tabs?.[0];
        if (restored?.tab?.id !== undefined && win !== undefined && reopened?.windowId !== win) {
          await chrome.tabs.move(restored.tab.id, { windowId: win, index: -1 });
          await chrome.tabs.update(restored.tab.id, { active: true });
        }
        await this.confirm("Reopened the last closed tab");
        return;
      }
      case "moveTab": {
        await moveTab(tab, intent.to);
        await this.confirm(intent.to === "new" ? "Moved the tab to a new window" : "Moved the tab to your other window");
        return;
      }
      case "switchTab": {
        const tabs = await listTabs();
        const found =
          intent.index === -1
            ? tabs[tabs.length - 1]
            : intent.index !== undefined
              ? tabs[intent.index - 1]
              : intent.query
                ? await findTab(intent.query)
                : undefined;
        if (!found) {
          if (intent.index !== undefined) throw new Error(`There's no tab ${intent.index}.`);
          throw new Unhandled(`No open tab matches ${intent.query}.`);
        }
        await activateTab(found);
        await this.announcePage(found, "");
        return;
      }
      case "listTabs": {
        const tabs = await listTabs();
        const text = `You have ${tabs.length} tab${tabs.length === 1 ? "" : "s"}. ${tabs
          .map((t, i) => `${i + 1}: ${t.title || hostOf(t.url)}.`)
          .join(" ")}`;
        this.navi(text);
        await this.say(text);
        return;
      }
      case "open": {
        if (intent.newWindow) {
          const win = await chrome.windows.create({ url: intent.url, focused: true });
          const opened = win?.tabs?.[0]?.id !== undefined ? await waitForLoad(win.tabs[0].id) : undefined;
          await this.announcePage(opened ?? { title: intent.label } as chrome.tabs.Tab, "Opened in a new window:");
          return;
        }
        const opened = await navigate(intent.url, intent.newTab);
        await this.announcePage(opened, "Opened");
        return;
      }
      case "search": {
        // "Search for …" searches the site you're on: with its known search (YouTube, Amazon…), else its
        // own search box (Facebook Marketplace…). Only a page without one sends it to Google.
        const known = intent.onSite && siteEngine(tab.url);
        if (intent.onSite && !known && (await this.searchOnPage(tab, intent.query))) return;
        const engine = known || intent.engine;
        await navigate(engine === intent.engine ? intent.url : searchUrl(intent.query, engine), intent.newTab);
        await this.confirm(`Searching ${engine === "google" ? "" : `${engine} `}for ${intent.query}`);
        return;
      }
      case "siteSearch":
        if (!(await this.searchOnPage(tab, intent.query))) throw new Unhandled("I couldn't find a search box on this page.");
        return;
      case "clickNumber": {
        const res = await pageRequest(tab, { kind: "click", id: intent.n });
        await this.confirm(res.detail ?? `Clicked ${intent.n}`);
        return;
      }
      case "hover": {
        let id = intent.n;
        let gen: number | undefined;
        if (id === undefined) {
          const snap = await snapshot(tab);
          const match = bestMatch(intent.text ?? "", snap.elements);
          if (!match) throw new Unhandled(`I couldn't find ${intent.text}. Say flags, then “hover” and a flag's number.`);
          id = match.element.id;
          gen = snap.gen;
        }
        const res = await pageRequest(tab, { kind: "hover", id, gen });
        await this.confirm(res.detail ?? "Hovering");
        return;
      }
      case "clickText": {
        const snap = await snapshot(tab);
        const match = bestMatch(intent.text, snap.elements);
        if (!match) throw new Unhandled(`I couldn't find ${intent.text}. Say flags, then a flag's number.`);
        const res = await pageRequest(tab, { kind: "click", id: match.element.id, gen: snap.gen });
        await this.confirm(res.detail ?? `Clicked ${match.element.name}`);
        return;
      }
      case "showGrid":
      case "hideGrid": {
        await this.confirm(await this.grid({ type: intent.type === "showGrid" ? "show" : "hide" }));
        return;
      }
      case "showNumbers":
      case "hideNumbers": {
        const show = intent.type === "showNumbers";
        await this.setNumbers(show);
        await this.confirm(show ? "Showing flags. Say a flag's number to click it." : "Flags hidden");
        return;
      }
      case "type": {
        const file = intent.target === undefined ? googleFile(tab.url) : null;
        if (file && !(await inOrdinaryField(tab))) {
          if (file.kind === "spreadsheets") {
            // Into the selected cell, like typing on the keyboard would.
            const cell = (await pageRequest(tab, { kind: "google", op: { do: "where" } })).cell;
            if (!cell) throw new Error("No cell is selected. Say, for example, go to cell B2.");
            await writeCells(tab, file, cell, [[intent.text]], true);
          } else {
            const result = await typeInDocument(tab, file, intent.text, "cursor", this.current?.signal);
            // Not seen to arrive, or maybe twice: said, instead of "Typed".
            if (!/^typed(?:$|, and checked)/.test(result)) {
              const text = result.charAt(0).toUpperCase() + result.slice(1);
              this.navi(text);
              await this.say(text);
              return;
            }
          }
          if (intent.submit) await pageRequest(tab, { kind: "pressKey", key: file.kind === "spreadsheets" ? "ArrowDown" : "Enter" });
          if (!intent.submit) this.pageUndo = () => undoInFile(tab);
          await this.confirm(`Typed ${intent.text}`);
          return;
        }
        try {
          const res = await pageRequest(tab, {
            kind: "type",
            id: intent.target,
            text: intent.text,
            submit: intent.submit,
            clear: false,
          });
          if (!intent.submit) this.pageUndo = async () => (await pageRequest(tab, { kind: "edit", action: "deleteLast" })).detail ?? "Took it out";
          await this.confirm(res.detail === "typed" ? `Typed ${intent.text}` : `Typed ${intent.text} and submitted`);
        } catch (err) {
          // No field focused: let the AI find the right box.
          if (intent.target === undefined) throw new Unhandled(err instanceof Error ? err.message : String(err));
          throw err;
        }
        return;
      }
      case "pressKey": {
        const res = await pageRequest(tab, { kind: "pressKey", key: intent.key });
        await this.confirm(res.detail ?? `Pressed ${intent.key}`);
        return;
      }
      case "media": {
        // No <video> on the page itself: one embedded in a frame (a YouTube player in an article), else the
        // AI finds the page's own controls (a game's own volume, Spotify's player).
        const res = await pageRequest(tab, { kind: "media", action: intent.action, seconds: intent.seconds, volume: intent.volume }).catch(
          async (err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            if (!/no video/i.test(message)) throw err;
            const inFrame = await mediaInFrames(tab, intent.action, intent.seconds, intent.volume);
            if (inFrame === null) throw new Unhandled(message);
            return { ok: true as const, detail: inFrame };
          },
        );
        // The page says "paused", "skipped ahead 30 seconds": shown and said as a sentence.
        const opposite = OPPOSITE[intent.action];
        if (opposite) {
          this.pageUndo = async () => {
            await pageRequest(tab, { kind: "media", action: opposite, seconds: intent.seconds });
            return "Took it back";
          };
        }
        const detail = res.detail ?? intent.action;
        await this.confirm(detail.charAt(0).toUpperCase() + detail.slice(1));
        return;
      }
      case "zoom":
        await zoom(intent.direction);
        await this.confirm(intent.direction === "reset" ? "Zoom reset" : `Zoomed ${intent.direction}`);
        return;
      case "muteTab":
        await chrome.tabs.update(tab.id!, { muted: intent.muted });
        this.pageUndo = async () => {
          await chrome.tabs.update(tab.id!, { muted: !intent.muted });
          return intent.muted ? "Tab unmuted" : "Tab muted";
        };
        await this.confirm(intent.muted ? "Tab muted" : "Tab unmuted");
        return;
      case "readPage": {
        // Read aloud locally; page text never leaves the browser for this.
        // (A Google Doc or Sheet is read from Google's own copy of it: its page has no text to read.)
        const text = (await pageText(tab, 6000, true)).trim() || "There's no text to read on this page.";
        this.navi(text.length > 280 ? `${text.slice(0, 280)}…` : text, "Reading aloud · say stop to interrupt");
        await this.say(text);
        return;
      }
      case "structure": {
        let res: Awaited<ReturnType<typeof pageRequest>>;
        try {
          res = await pageRequest(tab, { kind: "structure", what: intent.what, action: intent.action, name: intent.name });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          // Not by that name: Navi Pro's AI may still find what they meant ("the part about prices").
          const settings = this.getSettings();
          if (intent.action === "jump" && settings.model !== FREE_MODEL && keyFor(settings, settings.model)) throw new Unhandled(message);
          this.navi(message);
          await this.say(message);
          return;
        }
        if (intent.action === "readSection") {
          const text = res.text?.trim() || "This section has no text.";
          this.navi(text.length > 280 ? `${text.slice(0, 280)}…` : text, "Reading aloud · say stop to interrupt");
          await this.say(text);
          return;
        }
        // Said every time: for someone who can't see the page, this is the point.
        const text = res.detail ?? "Done.";
        this.navi(text);
        await this.say(text);
        return;
      }
      case "whereAmI": {
        const snap = await snapshot(tab).catch(() => null);
        const count = snap ? snap.elements.filter((e) => e.inViewport).length : 0;
        const onScreen =
          count === 0
            ? " Nothing to click on screen right now; “list the links” finds the rest of the page's."
            : ` There ${count === 1 ? "is 1 thing" : `are ${count} things`} you can click on screen.`;
        const text = `You're on ${tab.title || "a page"}, at ${hostOf(tab.url) || "a browser page"}.${snap ? onScreen : ""}`;
        this.navi(text);
        await this.say(text);
        return;
      }
      case "stop":
        return;
      case "helperQuestion": {
        const asking = this.helpers.asking();
        const helper = intent.helper !== undefined ? asking.find((h) => h.id === intent.helper) : asking[0];
        if (!helper?.question) {
          // "Tell the helper to also check Best Buy", "the first one": not an answer, so the AI takes it.
          if (intent.action === "answer") throw new Unhandled("No helper is asking anything right now.");
          const none = "No helper is asking anything right now.";
          this.navi(none);
          await this.say(none);
          return;
        }
        if (intent.action === "read") {
          const more = asking.length - 1;
          const text = `${questionText(helper)}${more ? ` ${more} more ${more === 1 ? "question is" : "questions are"} waiting.` : ""}`;
          this.navi(text);
          await this.say(text);
          return;
        }
        let answer: string | null = null;
        if (intent.action === "answer") {
          const { options } = helper.question;
          if (intent.option !== undefined) {
            answer = options[intent.option - 1] ?? null;
            if (!answer) {
              const text = `Helper ${helper.id}'s question has ${options.length} options.`;
              this.navi(text);
              await this.say(text);
              return;
            }
          } else answer = intent.text?.trim() || null;
        }
        this.helpers.answer(helper.id, answer);
        await this.confirm(answer ? `Told helper ${helper.id}: ${answer}` : `Cancelled helper ${helper.id}'s question`);
        return;
      }
      case "aiMode": {
        const s = this.getSettings();
        const now = aiModeOf(s);
        const hasKey = providersWithKeys(s).length > 0;
        let text: string;
        if (!intent.to) {
          text =
            now === "pro"
              ? "You're on Navi Pro: I can click, type and do tasks for you, billed to your API key. Say “switch to Free” for no cost."
              : `You're on Navi Free: commands and questions, at no cost, but I can't click or type on pages.${hasKey ? " Your key is saved: say “switch to Pro” to use it." : " Pro needs an API key, on the setup page."}`;
        } else if (intent.to === now) {
          text = `You're already on Navi ${now === "pro" ? "Pro" : "Free"}.`;
        } else if (intent.to === "pro" && !hasKey) {
          text = "Navi Pro needs an API key from OpenAI. I've opened the setup page where you paste it.";
          await chrome.tabs.create({ url: chrome.runtime.getURL("setup.html#ai"), active: true, windowId: await naviWindowId() });
        } else {
          await saveSettings({ aiMode: intent.to });
          text =
            intent.to === "pro"
              ? "Navi Pro is on: I can click, type and do tasks for you, billed to your API key."
              : "Navi Free is on: no cost. I can't click or type on pages until you switch back to Pro.";
        }
        this.navi(text);
        await this.say(text);
        return;
      }
      case "voiceChip": {
        const s = this.getSettings();
        if (s.naviVoiceChip !== intent.to) await saveSettings({ naviVoiceChip: intent.to });
        const where = intent.to === "graphics" ? "the graphics chip" : "the processor";
        this.navi(
          s.speechOutput === "chrome"
            ? `Done: Navi's own voice will run on ${where}. Right now your computer's voice is speaking; Navi's own voice can be chosen in Settings, under Voice.`
            : s.naviVoiceChip === intent.to
              ? `My voice already runs on ${where}.`
              : `My voice now runs on ${where}.${intent.to === "graphics" ? " If it sounds garbled, say: run your voice on the processor." : ""}`,
        );
        return;
      }
      case "recognizer": {
        const now = this.getSettings().recognizer;
        const name = (r: typeof now) => (r === "chrome" ? "Chrome's recognizer" : RECOGNIZER_NAMES[r]);
        let text: string;
        // A chosen model may not be listening yet (downloading, loading, or waiting to try again): Chrome's
        // recognizer stands in, and saying so is the truth.
        const label = this.hooks.hearing?.() ?? "";
        const standingIn = now !== "chrome" && !!label && !label.startsWith(name(now));
        // Chosen, but it doesn't speak this language: it never will be ready, so no promise that it will.
        const lang = this.getSettings().lang;
        if (now !== "chrome" && (intent.to === undefined || intent.to === now) && !modelFor(now, lang)) {
          text = `${name(now)} doesn't recognize ${lang}, so Chrome's recognizer is hearing you.`;
        } else if (!intent.to) {
          text = standingIn ? `${name(now)} is chosen, but Chrome's recognizer is hearing you until it's ready.` : `${name(now)} is hearing you.`;
        } else if (intent.to === now && standingIn) {
          this.hooks.retryRecognizer?.();
          text = `${name(now)} isn't listening yet, so I'm loading it again. Chrome's recognizer hears you until it's ready.`;
        } else if (intent.to === now) text = `${name(now)} is already hearing you.`;
        else {
          await saveSettings({ recognizer: intent.to });
          text =
            intent.to === "chrome"
              ? "Switching to Chrome's recognizer."
              : `Switching to ${name(intent.to)}.`;
        }
        this.navi(text);
        await this.say(text);
        return;
      }
      case "misheard": {
        const row = await markLastMisheard();
        // The wrong command is also taken back.
        const undone = row?.heard ? await this.undoLast(this.runs - 1).catch(() => null) : null;
        const text = row?.heard ? `Sorry. I heard “${row.heard}”. ${undone ? `${undone}. What would you like?` : "I've noted it, so it can be fixed."}` : "I haven't heard a spoken command yet.";
        this.navi(text);
        await this.say(text);
        return;
      }
      case "whatHeard": {
        const h = this.lastHearing;
        const others = h?.alternatives?.slice(0, 2).map((a) => `“${a}”`) ?? [];
        const text = h ? `I heard “${h.heard}”${others.length ? `, or maybe ${others.join(" or ")}` : ""}.` : "I haven't heard a spoken command yet.";
        this.navi(text);
        await this.say(text);
        return;
      }
      case "repeat": {
        const text = this.lastMessage || "I haven't said anything yet.";
        this.firstReplyAt ??= performance.now();
        this.ui.log("navi", text, "Repeated");
        await this.say(text);
        return;
      }
      case "ack":
        this.speaker.stop();
        if (intent.reply) {
          this.navi(intent.reply);
          await this.say(intent.reply);
        } else this.speaker.sound("done");
        return;
      case "voice": {
        // "Slow down" while a video plays (or after "speed up") means the video. A page that doesn't answer
        // quickly (loading, frozen) has no video playing worth waiting for.
        if (intent.orVideo) {
          const res = await Promise.race([
            pageRequest(tab, { kind: "media", action: "slower", ifPlaying: true }).catch(() => null),
            sleep(1500).then(() => null),
          ]);
          if (res?.detail) {
            await this.confirm(res.detail.charAt(0).toUpperCase() + res.detail.slice(1));
            return;
          }
        }
        const change = await this.adjustVoice(intent.change);
        // Let the next reply use the new settings, then demonstrate them.
        await sleep(50);
        const text = { louder: "Is this better?", quieter: "Is this better?", faster: "Okay, a bit faster.", slower: "Okay, a bit slower." }[change];
        this.navi(text);
        await this.say(text);
        return;
      }
      case "autoScroll":
        await this.confirm(await this.autoScroll(intent.action));
        return;
      case "fasterSlower":
        // "faster" means auto-scroll speed while scrolling, otherwise Navi's speaking speed.
        if (this.autoScrolling) await this.confirm(await this.autoScroll(intent.direction));
        else {
          await this.adjustVoice(intent.direction);
          const text = intent.direction === "faster" ? "Okay, a bit faster." : "Okay, a bit slower.";
          this.navi(text);
          await this.say(text);
        }
        return;
      case "siteHome": {
        const origin = new URL(tab.url ?? "").origin;
        if (!origin || origin === "null") throw new Error("This page has no home page.");
        await this.announcePage(await navigate(`${origin}/`, false), "Opened");
        return;
      }
      case "backN":
        await this.announcePage(await goBack(tab, intent.times), "Back to");
        return;
      case "nextPage": {
        // Pagination link on search results and lists: "Next", "Next page", "›", "More results".
        const snap = await snapshot(tab);
        const next =
          bestMatch("next", snap.elements) ??
          bestMatch("next page", snap.elements) ??
          bestMatch("more results", snap.elements);
        if (!next) throw new Unhandled("I couldn't find a next page button here.");
        const res = await pageRequest(tab, { kind: "click", id: next.element.id, gen: snap.gen });
        await this.confirm(res.detail ?? "Next page");
        return;
      }
      case "newWindow":
        await chrome.windows.create({ focused: true });
        await this.confirm("New window");
        return;
      case "closeOtherTabs": {
        const otherTabs = (await listTabs()).filter((t) => t.id !== tab.id && !t.pinned);
        if (await this.askBeforeLosingTyping(otherTabs, intent, confirmed)) return;
        const others = otherTabs.map((t) => t.id!);
        if (others.length) await chrome.tabs.remove(others);
        await this.confirm(`Closed ${others.length} other tab${others.length === 1 ? "" : "s"}`);
        return;
      }
      case "duplicateTab":
        await chrome.tabs.duplicate(tab.id!);
        await this.confirm("Duplicated the tab");
        return;
      case "pinTab":
        await chrome.tabs.update(tab.id!, { pinned: intent.pinned });
        await this.confirm(intent.pinned ? "Pinned the tab" : "Unpinned the tab");
        return;
      case "switchBack": {
        const previous = (await listTabs())
          .filter((t) => t.id !== tab.id)
          .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
        if (!previous) throw new Error("There's no other tab.");
        await activateTab(previous);
        await this.announcePage(previous, "");
        return;
      }
      case "find": {
        try {
          const res = await pageRequest(tab, { kind: "find", text: intent.text });
          await this.confirm(res.detail ?? "Found it");
        } catch (err) {
          // Not literally on the page: maybe the AI can find what they meant.
          throw new Unhandled(err instanceof Error ? err.message : String(err));
        }
        return;
      }
      case "edit": {
        const res = await pageRequest(tab, { kind: "edit", action: intent.action, count: intent.count });
        await this.confirm(res.detail ?? "Done");
        return;
      }
      case "print":
        await pageRequest(tab, { kind: "print" });
        await this.confirm("Opening the print dialog");
        return;
      case "time":
      case "date": {
        const now = new Date();
        const text =
          intent.type === "time"
            ? `It's ${now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.`
            : `It's ${now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })}.`;
        this.navi(text);
        await this.say(text);
        return;
      }
    }
  }
}
