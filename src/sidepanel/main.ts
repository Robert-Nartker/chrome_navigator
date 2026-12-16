// Side panel: a view of Navi, which runs in the background (worker + offscreen ears) whether or not
// this panel is open. It shows the live caption, status and activity feed, and passes on the mic
// button, typed commands and toolbar buttons.

import { startDevReload } from "../lib/dev-reload";
import {
  EARS_OFF,
  type EarsEvent,
  type EarsRequest,
  type EarsState,
  type LogEntry,
  type ViewEvent,
  type WorkerHello,
  type WorkerRequest,
  type WorkerState,
} from "../lib/messages";
import { type CommandMetric, loadMetrics } from "../lib/metrics";
import { MODEL_CATALOG, formatCost, modelInfo } from "../lib/models";
import { parseCommand } from "../lib/parser";
import {
  DEFAULT_SETTINGS,
  type Settings,
  activeSettings,
  aiModeOf,
  loadSettings,
  onSettingsChanged,
  providersWithKeys,
  saveSettings,
} from "../lib/settings";
import { SPEECH_NOT_DOWNLOADED, installOnDevice, onDeviceStatus } from "../lib/speech";
import type { HelperQuestion } from "../lib/helpers";
import type { ThreadsState } from "../lib/threads";
import { Feed } from "./feed";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const ui = {
  status: $("status"),
  statusText: $("status-text"),
  mic: $<HTMLButtonElement>("mic"),
  interim: $("interim"),
  log: $<HTMLOListElement>("log"),
  form: $<HTMLFormElement>("command-form"),
  input: $<HTMLInputElement>("command-input"),
  micBanner: $("mic-banner"),
  speechBanner: $("speech-banner"),
  speechBannerText: $("speech-banner-text"),
  downloadSpeech: $<HTMLButtonElement>("download-speech"),
  keyBanner: $("key-banner"),
  sessionBar: $("session-bar"),
  numbersButton: $<HTMLButtonElement>("toggle-numbers"),
  gridButton: $<HTMLButtonElement>("toggle-grid"),
  engine: $("engine"),
  dictate: $<HTMLButtonElement>("dictate"),
  engineLabel: $("engine-label"),
};

let settings: Settings = DEFAULT_SETTINGS;
let ears: EarsState = EARS_OFF;
let worker: WorkerState = { working: false, numbers: false, grid: false, listening: false };
/** Mirror of the worker's metrics (for tests and the benchmark). */
const metrics: CommandMetric[] = [];
const feed = new Feed(ui.log, $("announcer"));
/** Every thread's entries; the feed shows the current thread's. */
let entries: LogEntry[] = [];
let threads: ThreadsState = { current: "", threads: [] };

const toWorker = <T = unknown>(request: WorkerRequest) => chrome.runtime.sendMessage(request) as Promise<T>;
/** Live news that arrived while the worker's opening snapshot (navi:hello) was on its way. */
let updatedSinceHello = { worker: false, ears: false };

function renderStatus() {
  let state = "off";
  let text = "Off";
  // Turned off, Navi is just off: a problem from when it last listened doesn't matter now.
  const problem = worker.listening && (ears.micError || worker.problem);
  if (problem) {
    state = "error";
    text = problem === SPEECH_NOT_DOWNLOADED ? "Download needed" : "Mic unavailable";
  } else if (ears.dictating) {
    state = "awake";
    text = "Dictating into the chat box…";
  } else if (worker.working) {
    state = "working";
    text = worker.detail ?? "Working…";
  } else if (ears.listening && ears.once) {
    // Push to talk: one command, then back to how it was.
    state = "awake";
    text = "Listening for one command…";
  } else if (ears.listening && ears.awake) {
    state = "awake";
    text = settings.stayAwake ? "Listening: just say a command. Staying awake." : "Listening: just say a command";
  } else if (ears.listening && worker.listening) {
    state = "sleeping";
    text = "Asleep: say “wake up”";
  } else if (worker.listening) {
    // Asked to listen; the mic is still opening.
    state = "starting";
    text = "Starting the mic…";
  }
  showStatus(state, text, worker.detail);
  const on = worker.listening;
  ui.dictate.setAttribute("aria-pressed", String(ears.dictating));
  ui.dictate.setAttribute("aria-label", ears.dictating ? "Stop dictating" : "Dictate a message");
  ui.mic.setAttribute("aria-checked", String(on));
  ui.mic.title = on ? "Navi is on. Click to turn it off: the mic closes and nothing stays loaded." : "Navi is off. Click to turn it on.";
  renderSend();
  const stay = $("stay-awake");
  stay.setAttribute("aria-pressed", String(settings.stayAwake));
  stay.title = settings.stayAwake
    ? "Stay awake is on: Navi never falls asleep on its own. Click to let it sleep after a quiet spell."
    : "Stay awake: Navi never falls asleep on its own (say “go to sleep” to make it sleep).";
  setText($("ptt-hint"), talkShortcut ? `${talkShortcut}: one command` : "");
  // What's hearing and speaking right now, so it's always clear what runs locally and what's paid.
  const engines = [ears.engineLabel && `Hears: ${ears.engineLabel}`, ears.voiceLabel && `Speaks: ${ears.voiceLabel}`];
  const engineText = engines.filter(Boolean).join(" · ");
  ui.engine.hidden = !ears.engineLabel;
  setText(ui.engineLabel, engineText);
  ui.engine.title = engineText;
  renderSessionBar();
  setToggle(ui.numbersButton, worker.numbers, worker.numbers ? "Hide flags" : "Flags");
  setToggle(ui.gridButton, worker.grid, worker.grid ? "Hide grid" : "Grid");
}

/** The push-to-talk shortcut as Chrome shows it ("Ctrl+Space", "⌃Space"), or "" if none is set. */
let talkShortcut = "";
async function loadShortcut() {
  const commands = await chrome.commands.getAll().catch(() => []);
  talkShortcut = commands.find((c) => c.name === "wake-navi")?.shortcut ?? "";
  renderStatus();
}
void loadShortcut();
// Changed in Chrome's shortcut settings meanwhile: picked up when the panel is shown again.
document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && void loadShortcut());

const STATUS_LABELS: Record<string, string> = {
  off: "Off",
  error: "Mic unavailable",
  working: "Working",
  awake: "Listening",
  sleeping: "Asleep",
  starting: "Starting",
};
const voiceCard = $("voice");
const captionHint = $("caption-hint");

/** Header pill (short, announced), the voice card's look, and the hint shown while nothing is being heard. */
function showStatus(state: string, text: string, detail?: string) {
  feed.setWorking(worker.working, detail, worker.turn);
  ui.status.dataset.state = state;
  voiceCard.dataset.state = state;
  setText(ui.statusText, state === "error" ? text : (STATUS_LABELS[state] ?? text));
  const hint =
    state === "off"
      ? `Navi is off: the mic is closed and nothing is loaded. Turn it on with the power button${talkShortcut ? `, or press ${talkShortcut} for one command` : ""}.`
      : state === "error"
        ? ears.micError || worker.problem || text
        : state === "working"
          ? feed.activity || text
          : ears.notice
            ? ears.notice
            : state === "sleeping" && ears.heardAsleep
              ? `Heard “${ears.heardAsleep}”. Say “wake up” first.`
              : text;
  setText(captionHint, hint);
}

/** Only touches the DOM on a change, so live regions don't repeat themselves. */
function setText(el: HTMLElement, text: string) {
  if (el.textContent !== text) el.textContent = text;
}

function setToggle(button: HTMLButtonElement, on: boolean, label: string) {
  button.dataset.on = String(on);
  setText(button.querySelector<HTMLElement>(".label") ?? button, label);
}

function renderSessionBar() {
  const show = ears.listening && ears.remainingMs > 0;
  ui.sessionBar.hidden = !show;
  if (show) {
    const pct = (ears.remainingMs / (settings.sessionTimeoutSec * 1000)) * 100;
    (ui.sessionBar.firstElementChild as HTMLElement).style.width = `${pct}%`;
  }
}

function showInterim(text: string) {
  // Keep a runaway transcript (e.g. noise heard as words) to a few readable lines, newest words in view.
  ui.interim.textContent = text.length > 120 ? `…${text.slice(-120)}` : text;
  ui.interim.scrollTop = ui.interim.scrollHeight;
}

function addMetric(metric: CommandMetric) {
  const last = metrics[metrics.length - 1];
  if (last && last.t === metric.t && last.command === metric.command) return;
  metrics.push(metric);
  if (metric.costUsd) spentToday += metric.costUsd;
  renderPlan();
}

/** AI cost since midnight (from the usage log, which outlives the worker). */
let spentToday = 0;
async function loadSpentToday() {
  const today = new Date().toDateString();
  spentToday = (await loadMetrics().catch(() => []))
    .filter((m) => new Date(m.t).toDateString() === today)
    .reduce((sum, m) => sum + (Number.isFinite(m.costUsd) ? (m.costUsd ?? 0) : 0), 0);
  renderPlan();
}

/** The Free / Pro chip: what's running, and whether it costs anything. */
function renderPlan() {
  const button = $<HTMLButtonElement>("plan");
  const mode = aiModeOf(settings);
  const active = activeSettings(settings);
  button.dataset.plan = mode;
  // Free with a key saved: Pro is one click (or "switch to Pro") away, so the chip says so.
  const proReady = mode === "free" && providersWithKeys(settings).length > 0;
  setText($("plan-label"), mode === "free" ? (proReady ? "Free · Pro ready" : "Free") : `Pro · ${formatCost(spentToday)} today`);
  const router = active.routerModel === "off" ? "none" : modelInfo(active.routerModel).label;
  button.title =
    mode === "free"
      ? "Navi Free: built-in commands, plus chat and voice commands on this computer (Gemini Nano). No cost. It can't click or type on pages. Click for Pro."
      : `Navi Pro, billed to your API key: ${modelInfo(active.model).label} for tasks and chat, ${router} for quick checks. Click for Free (no cost).`;
  button.setAttribute("aria-label", `${mode === "free" ? "Navi Free, no cost" : `Navi Pro, ${formatCost(spentToday)} spent today`}. Switch to ${mode === "free" ? "Pro" : "Free"}.`);
}

document.querySelectorAll<HTMLInputElement>("input[name=effort]").forEach((r) =>
  r.addEventListener("change", () => {
    // Saves the model that's actually running too: with no key for the saved model, Navi would
    // otherwise keep using its provider's default level.
    if (r.checked) void saveSettings({ effort: r.value as Settings["effort"], model: activeSettings(settings).model });
  }),
);

// YOLO: acts without asking (except payments and passwords), with no step limit.
$("yolo").addEventListener("click", () => {
  void saveSettings({ autonomy: settings.autonomy === "yolo" ? "default" : "yolo" });
});

/** Opens Navi's setup page, e.g. at "#ai" (connecting a key). */
function openSetup(section = "") {
  void chrome.tabs.create({ url: chrome.runtime.getURL(`setup.html${section}`) });
}

$("plan").addEventListener("click", () => {
  if (aiModeOf(settings) === "pro") void saveSettings({ aiMode: "free" });
  // Pro needs a key: without one, go and connect it.
  else if (providersWithKeys(settings).length) void saveSettings({ aiMode: "pro" });
  else openSetup("#ai");
});

async function checkMicPermission(): Promise<boolean> {
  try {
    const status = await navigator.permissions.query({ name: "microphone" as PermissionName });
    ui.micBanner.hidden = status.state === "granted";
    status.onchange = () => {
      ui.micBanner.hidden = status.state === "granted";
      renderStatus();
    };
    return status.state === "granted";
  } catch {
    return true;
  }
}

function applySettings(next: Settings) {
  settings = next;
  // Until the user picks Free or connects a key, say which one is running.
  ui.keyBanner.hidden = providersWithKeys(next).length > 0 || next.aiMode === "free";
  // How much the AI thinks: Pro only. A level set in Settings that isn't here leaves none selected.
  $("thinking").hidden = aiModeOf(next) !== "pro";
  const yolo = $("yolo");
  yolo.hidden = aiModeOf(next) !== "pro";
  yolo.setAttribute("aria-pressed", String(next.autonomy === "yolo"));
  yolo.title =
    next.autonomy === "yolo"
      ? "YOLO is on: Navi does everything without asking (except payments and passwords), with no step limit. Click to turn it off."
      : "YOLO: do everything without asking (except payments and passwords), with no step limit.";
  const effort = activeSettings(next).effort;
  document.querySelectorAll<HTMLInputElement>("input[name=effort]").forEach((r) => (r.checked = r.value === effort));
  renderPlan();
  renderStatus();
}

function openSettings(e?: Event) {
  e?.preventDefault();
  void chrome.runtime.openOptionsPage();
}

ui.mic.addEventListener("click", () => {
  void toWorker({ type: "navi:listen", on: !worker.listening });
});

$("stay-awake").addEventListener("click", () => void saveSettings({ stayAwake: !settings.stayAwake }));
/** While Navi works and nothing is typed, the send button is a Stop button (like Claude's). */
function renderSend() {
  const send = $("send");
  const stop = worker.working && !ui.input.value.trim();
  send.dataset.mode = stop ? "stop" : "go";
  send.setAttribute("aria-label", stop ? "Stop" : worker.working ? "Stop and send" : "Go");
}
ui.input.addEventListener("input", renderSend);

/** What was in the chat box when dictation started; dictated words go after it. */
let dictationBase: string | null = null;

function showDictation(text: string, final: boolean) {
  dictationBase ??= ui.input.value;
  const base = dictationBase.trimEnd();
  ui.input.value = base && text ? `${base} ${text}` : base || text;
  if (final) {
    dictationBase = null;
    ui.input.focus();
    ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length);
  }
}

ui.dictate.addEventListener("click", () => {
  const on = !ears.dictating;
  dictationBase = on ? ui.input.value : null;
  void toWorker({ type: "navi:dictate", on });
});

ui.form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (ears.dictating) void toWorker({ type: "navi:dictate", on: false });
  dictationBase = null;
  // Nothing typed while Navi works: stop it. Something typed: it stops what's running and goes now.
  const text = ui.input.value.trim() || (worker.working ? "stop" : "");
  ui.input.value = "";
  renderSend();
  // Typed commands skip the wake word.
  void navi.run(text);
});

$("open-setup").addEventListener("click", () => openSetup());

/** Chrome's on-device recognizer (the default, and Parakeet's stand-in while it loads) needs a one-time download; offer it here (it needs a click). */
async function checkOnDeviceSpeech() {
  const status = await onDeviceStatus(settings.lang);
  ui.speechBanner.hidden = status !== "downloadable" && status !== "downloading";
  ui.downloadSpeech.disabled = status === "downloading";
  if (status === "downloading") window.setTimeout(() => void checkOnDeviceSpeech(), 3000);
  return status;
}

ui.downloadSpeech.addEventListener("click", async () => {
  ui.downloadSpeech.disabled = true;
  ui.speechBannerText.textContent = "Downloading on-device speech…";
  try {
    await installOnDevice(settings.lang);
  } catch (err) {
    ui.speechBannerText.textContent = `Download failed: ${String(err)}`;
    ui.downloadSpeech.disabled = false;
    return;
  }
  if ((await checkOnDeviceSpeech()) !== "available") return;
  // Listening stopped because the recognizer was missing: start again now that it's here.
  if (worker.listening) {
    await toWorker({ type: "navi:listen", on: false });
    void toWorker({ type: "navi:listen", on: true });
  } else void toWorker({ type: "navi:resume" });
});
$("open-settings").addEventListener("click", openSettings);
$("open-settings-inline").addEventListener("click", (e) => {
  e.preventDefault();
  openSetup("#ai");
});
$("help").addEventListener("click", () => void toWorker({ type: "navi:help" }));
ui.gridButton.addEventListener("click", () => void toWorker({ type: "navi:toggle", what: "grid" }));
ui.numbersButton.addEventListener("click", () => void toWorker({ type: "navi:toggle", what: "numbers" }));

// Live updates from the worker and the ears.
chrome.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as
    | ViewEvent
    | Extract<EarsEvent, { type: "ears:state" | "ears:interim" | "ears:dictation" }>
    | { type: "navi:mic-granted" };
  switch (msg.type) {
    case "view:log":
      entries = [...entries, msg.entry].slice(-500);
      if (inThread(msg.entry)) feed.push(msg.entry);
      renderThreads();
      break;
    case "view:threads":
      showThreads(msg.state);
      break;
    case "view:worker":
      worker = msg.state;
      updatedSinceHello.worker = true;
      renderStatus();
      renderPin();
      renderHelpers();
      renderTutorial();
      break;
    case "view:metric":
      addMetric(msg.metric);
      break;
    case "ears:state":
      ears = msg.state;
      updatedSinceHello.ears = true;
      renderStatus();
      break;
    case "ears:interim":
      showInterim(msg.text);
      break;
    case "ears:dictation":
      showDictation(msg.text, msg.final);
      break;
    case "navi:mic-granted":
      ui.micBanner.hidden = true;
      renderStatus();
      break;
  }
  // Never answers: requests are for the worker and the ears.
  return false;
});

const earsTest = <T = unknown>(ears: Extract<EarsRequest, { type: "ears:test" }>) =>
  toWorker<T>({ type: "navi:test", action: "ears", ears });

// Exposed for automated tests, the benchmark, and debugging from DevTools.
const navi = {
  /** Runs a typed message, or with source "voice" a command as if spoken (tests, benchmark). */
  async run(text: string, source: "typed" | "voice" = "typed") {
    const result = await toWorker<{ metrics: CommandMetric[]; worker?: WorkerState } | undefined>({ type: "navi:run", text, source });
    if (result?.metrics) metrics.splice(0, metrics.length, ...result.metrics);
  },
  handleFinal: (text: string, confidence = 0) => earsTest({ type: "ears:test", action: "final", text, confidence }),
  // For the router benchmark: one routing call with the current settings, timed.
  route: (text: string, recent?: { said: string; outcome: string }[]) => toWorker({ type: "navi:test", action: "route", text, recent }),
  parse: (text: string) => parseCommand(text),
  models: MODEL_CATALOG,
  startListening: () => toWorker({ type: "navi:listen", on: true }),
  stopListening: () => toWorker({ type: "navi:listen", on: false }),
  get lastSaid() {
    return earsTest<string>({ type: "ears:test", action: "lastSaid" });
  },
  session: {
    get current() {
      return earsTest<string>({ type: "ears:test", action: "session" });
    },
  },
  metrics,
  speaker: {
    set muted(muted: boolean) {
      void earsTest({ type: "ears:test", action: "mute", muted });
    },
    get busy() {
      return earsTest<boolean>({ type: "ears:test", action: "speakerBusy" });
    },
  },
  resetConversation: () => toWorker({ type: "navi:test", action: "reset" }),
  lastReply: () => feed.lastReply(),
  get busy() {
    return worker.working;
  },
};
(window as unknown as { navi: typeof navi }).navi = navi;

// ---------- Threads ----------

const threadUi = {
  current: $<HTMLButtonElement>("thread-current"),
  title: $("thread-title"),
  running: $<HTMLButtonElement>("thread-running"),
  menu: $("thread-menu"),
  list: $<HTMLUListElement>("thread-list"),
  empty: $("feed-empty"),
};

const inThread = (entry: LogEntry) => (entry.thread ?? threads.current) === threads.current;
const titleOf = (id: string | undefined) => threads.threads.find((t) => t.id === id)?.title ?? "";

/** A new state from the worker: the feed changes if the current thread did. */
function showThreads(state: ThreadsState, force = false) {
  const switched = state.current !== threads.current;
  threads = state;
  if (switched || force) feed.restore(entries.filter(inThread));
  renderThreads();
}

/** "now", "5 min", "3 h", "2 d". */
function ago(t: number): string {
  const min = Math.round((Date.now() - t) / 60_000);
  if (min < 1) return "now";
  if (min < 60) return `${min} min`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h`;
  return `${Math.round(min / 1440)} d`;
}

function renderThreads() {
  setText(threadUi.title, titleOf(threads.current) || "New thread");
  threadUi.current.setAttribute("aria-label", `Thread: ${titleOf(threads.current) || "New thread"}. Show all threads.`);
  const elsewhere = threads.running && threads.running !== threads.current ? threads.running : undefined;
  threadUi.running.hidden = !elsewhere;
  if (elsewhere) setText(threadUi.running, `Working in “${titleOf(elsewhere)}”`);
  threadUi.empty.hidden = entries.some(inThread);
  if (!threadUi.menu.hidden) renderThreadMenu();
}

function renderThreadMenu() {
  threadUi.list.replaceChildren(
    ...threads.threads.map((t) => {
      const li = document.createElement("li");
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "thread-pick";
      pick.setAttribute("aria-current", String(t.id === threads.current));
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = t.title;
      const when = document.createElement("span");
      when.className = "when";
      when.textContent = t.id === threads.running ? "working" : ago(t.updated);
      pick.append(name, when);
      pick.addEventListener("click", () => {
        closeThreadMenu();
        void toWorker({ type: "navi:thread", action: "switch", id: t.id });
      });
      const del = document.createElement("button");
      del.type = "button";
      del.className = "icon-button";
      del.setAttribute("aria-label", `Delete thread ${t.title}`);
      del.title = "Delete thread";
      del.disabled = t.id === threads.running;
      del.innerHTML =
        '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M4.5 4.5l7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';
      del.addEventListener("click", () => void toWorker({ type: "navi:thread", action: "delete", id: t.id }));
      li.append(pick, del);
      return li;
    }),
  );
}

function closeThreadMenu() {
  threadUi.menu.hidden = true;
  threadUi.current.setAttribute("aria-expanded", "false");
}

threadUi.current.addEventListener("click", () => {
  const open = threadUi.menu.hidden;
  threadUi.menu.hidden = !open;
  threadUi.current.setAttribute("aria-expanded", String(open));
  if (open) {
    renderThreadMenu();
    threadUi.list.querySelector<HTMLButtonElement>("[aria-current=true]")?.focus();
  }
});
threadUi.menu.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  closeThreadMenu();
  threadUi.current.focus();
});
document.addEventListener("click", (e) => {
  if (!threadUi.menu.hidden && !$("threads").contains(e.target as Node)) closeThreadMenu();
});
$("thread-new").addEventListener("click", () => {
  closeThreadMenu();
  void toWorker({ type: "navi:thread", action: "new" });
  ui.input.focus();
});
threadUi.running.addEventListener("click", () => {
  if (threads.running) void toWorker({ type: "navi:thread", action: "switch", id: threads.running });
});

// ---------- Tutorial ----------

const tutorialUi = {
  section: $("tutorial"),
  progress: $("tutorial-progress"),
  title: $("tutorial-title"),
  text: $("tutorial-text"),
  yes: $<HTMLButtonElement>("tutorial-yes"),
  no: $<HTMLButtonElement>("tutorial-no"),
};

function renderTutorial() {
  const t = worker.tutorial;
  tutorialUi.section.hidden = !t;
  if (!t) return;
  tutorialUi.progress.textContent = `Tutorial ${t.step} of ${t.total} ·`;
  tutorialUi.title.textContent = t.title;
  tutorialUi.text.textContent = t.text;
  tutorialUi.yes.hidden = tutorialUi.no.hidden = !t.question;
}

for (const action of ["yes", "no", "repeat", "next", "end"] as const) {
  $<HTMLButtonElement>(`tutorial-${action}`).addEventListener("click", () => void toWorker({ type: "navi:tutorial", action }));
}

// ---------- Helpers ----------

const helperUi = { section: $("helpers"), list: $<HTMLUListElement>("helper-list"), stopAll: $<HTMLButtonElement>("helpers-stop-all") };

function renderHelpers() {
  const running = worker.helpers ?? [];
  helperUi.section.hidden = !running.length;
  helperUi.stopAll.hidden = running.length < 2;
  helperUi.list.replaceChildren(
    ...running.map((h) => {
      const li = document.createElement("li");
      const task = document.createElement("span");
      task.className = "helper-task";
      task.textContent = h.task;
      task.title = `${h.task}\n${h.activity}`;
      const meta = document.createElement("span");
      meta.className = "helper-meta";
      meta.textContent = `${Math.floor((Date.now() - h.started) / 60_000)} min · ${formatCost(h.costUsd)}`;
      const stop = document.createElement("button");
      stop.type = "button";
      stop.className = "icon-button";
      stop.setAttribute("aria-label", `Stop helper: ${h.task}`);
      stop.title = "Stop this helper";
      stop.innerHTML =
        '<svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor"/></svg>';
      stop.addEventListener("click", () => void toWorker({ type: "navi:helper", action: "stop", id: h.id }));
      li.append(task, meta, stop);
      if (h.question) li.append(questionCard(h.id, h.question));
      return li;
    }),
  );
}

helperUi.stopAll.addEventListener("click", () => void toWorker({ type: "navi:helper", action: "stop" }));

/** A helper's question: its options as buttons, "Other…" to answer in your own words, and "Cancel". */
function questionCard(id: number, question: HelperQuestion): HTMLElement {
  const card = document.createElement("div");
  card.className = "question";
  card.setAttribute("role", "group");
  const label = document.createElement("p");
  label.className = "question-text";
  label.id = `question-${id}`;
  label.textContent = question.text;
  card.setAttribute("aria-labelledby", label.id);
  const answer = (value: string | null) => void toWorker({ type: "navi:helper", action: "answer", id, answer: value });
  const button = (text: string, onClick: () => void, cls = "") => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = `question-option ${cls}`.trim();
    b.textContent = text;
    b.addEventListener("click", onClick);
    return b;
  };
  const options = document.createElement("div");
  options.className = "question-options";
  question.options.forEach((o, i) => {
    const b = button(o, () => answer(o));
    b.setAttribute("aria-label", `Option ${i + 1}: ${o}`);
    options.append(b);
  });
  const other = document.createElement("form");
  other.className = "question-other";
  other.hidden = true;
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Your answer";
  input.setAttribute("aria-label", "Your own answer");
  other.append(input, button("Send", () => other.requestSubmit()));
  other.addEventListener("submit", (e) => {
    e.preventDefault();
    if (input.value.trim()) answer(input.value.trim());
  });
  options.append(
    button("Other…", () => {
      other.hidden = false;
      input.focus();
    }, "secondary"),
    button("Cancel", () => answer(null), "secondary"),
  );
  card.append(label, options, other);
  return card;
}

// ---------- Navi's window ----------

/** The window this panel is in. */
let myWindow: number | undefined;
const pinButton = $<HTMLButtonElement>("pin-window");
const pinElsewhere = $<HTMLButtonElement>("pin-elsewhere");

function renderPin() {
  const pinned = worker.pinnedWindow;
  const here = pinned !== undefined && pinned === myWindow;
  pinButton.setAttribute("aria-pressed", String(here));
  pinButton.dataset.on = String(here);
  pinButton.title = here
    ? "Navi stays in this window, even while you use another. Click (or say “follow me”) to let it follow you."
    : "Keep Navi in this window, even while you use another (“stay in this window”).";
  pinElsewhere.hidden = pinned === undefined || here;
}

pinButton.addEventListener("click", () => {
  const here = worker.pinnedWindow !== undefined && worker.pinnedWindow === myWindow;
  void toWorker({ type: "navi:pin", window: here ? null : (myWindow ?? null) });
});
pinElsewhere.addEventListener("click", () => {
  if (worker.pinnedWindow !== undefined) void chrome.windows.update(worker.pinnedWindow, { focused: true });
});

/** Tells the background worker this panel is open, so the shortcut can close it. */
async function registerPanel() {
  // Opened by voice as a window of its own, the panel belongs to the window it was opened for.
  const forWindow = Number(new URLSearchParams(location.search).get("window")) || undefined;
  const id = forWindow ?? (await chrome.windows.getCurrent()).id;
  myWindow = id;
  renderPin();
  const port = chrome.runtime.connect({ name: `navi-panel:${id}` });
  port.onMessage.addListener((msg: { type?: string }) => {
    if (msg.type === "navi:close-panel") window.close();
  });
  // The worker restarts after being idle; reconnect so the shortcut keeps working.
  port.onDisconnect.addListener(() => window.setTimeout(() => void registerPanel(), 1000));
}

async function init() {
  void registerPanel().catch(() => undefined);
  if (__DEV__) {
    const devStatus = $("dev-status");
    devStatus.hidden = false;
    void startDevReload((text) => (devStatus.textContent = text));
  }
  applySettings(await loadSettings());
  onSettingsChanged(applySettings);
  updatedSinceHello = { worker: false, ears: false };
  const hello = await toWorker<WorkerHello>({ type: "navi:hello" }).catch(() => undefined);
  if (hello) {
    // The reply is a snapshot from when it was asked for: news that came in meanwhile is newer, so it stays.
    if (!updatedSinceHello.worker) worker = hello.worker;
    renderPin();
    renderHelpers();
    renderTutorial();
    if (!updatedSinceHello.ears) ears = hello.ears;
    const seen = new Set(metrics.map((m) => `${m.t}:${m.command}`));
    for (const m of hello.metrics) if (!seen.has(`${m.t}:${m.command}`)) addMetric(m);
    const known = new Set(hello.log.map((e) => `${e.t}:${e.text}`));
    entries = [...hello.log, ...entries.filter((e) => !known.has(`${e.t}:${e.text}`))].slice(-500);
    showThreads(hello.threads, true);
    // Opening Navi after a break starts a fresh thread (earlier ones are in the thread menu). Not when the
    // conversation is still going (opened mid-task, or by voice, or reopened right after closing), nor on a
    // reload of the same panel; a thread with nothing in it yet is reused.
    const current = hello.threads.threads.find((t) => t.id === hello.threads.current);
    const idle = !current || Date.now() - current.updated >= FRESH_THREAD_AFTER_MS;
    if (openedJustNow() && idle && !hello.worker.working) {
      const fresh = await toWorker<ThreadsState>({ type: "navi:thread", action: "new" }).catch(() => undefined);
      if (fresh) showThreads(fresh, true);
    }
  }
  void loadSpentToday();
  const granted = await checkMicPermission();
  void checkOnDeviceSpeech();
  // Navi listens for its name whenever it's on (only turning it off stops that).
  if (granted) void toWorker({ type: "navi:resume" });
  renderStatus();
}

/** A conversation untouched this long is over: opening Navi starts a new one. (Tests can set it in the URL.) */
const FRESH_THREAD_AFTER_MS = Number(new URLSearchParams(location.search).get("freshAfterMs") ?? 60_000);

/** True the first time this panel loads (not on a reload of it). */
function openedJustNow(): boolean {
  try {
    if (sessionStorage.getItem("naviOpened")) return false;
    sessionStorage.setItem("naviOpened", "1");
  } catch {
    // No storage: treat every load as an opening.
  }
  return true;
}

void init();
