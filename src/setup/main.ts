import { checkKey, providerOfKey } from "../lib/keys";
import { NANO_STATUS_TEXT, downloadNano, nanoStatus } from "../lib/nano";
import { PROVIDER_DEFAULTS, type ApiProvider, modelInfo } from "../lib/models";
import { activeSettings, aiModeOf, loadSettings, providersWithKeys, saveSettings } from "../lib/settings";
import { installOnDevice, onDeviceProblem, onDeviceStatus } from "../lib/speech";
import { Speaker } from "../lib/voice-output";
import type { CommandMetric } from "../lib/metrics";
import type { EarsState, LogEntry } from "../lib/messages";

// ---------- Steps ----------
// First run, one thing at a time: welcome, microphone, speech downloads, practice, AI, tips, done. Every
// step can be skipped; "#ai" (the panel's "add a key" link) and other step ids open that step directly.

const steps = [...document.querySelectorAll<HTMLElement>(".step")];
const progress = document.getElementById("progress")!;
for (const _ of steps.slice(1)) progress.append(document.createElement("li"));
let current = -1;

function show(index: number, { speak = true, focus = true } = {}) {
  index = Math.max(0, Math.min(steps.length - 1, index));
  if (index === current) return;
  const leaving = steps[current]?.id;
  current = index;
  steps.forEach((step, i) => step.classList.toggle("shown", i === index));
  [...progress.children].forEach((dot, i) => {
    dot.className = i + 1 < index ? "done" : i + 1 === index ? "current" : "";
  });
  const step = steps[index];
  const count = step.querySelector(".count");
  if (count) count.textContent = `Step ${index} of ${steps.length - 1}`;
  history.replaceState(null, "", index ? `#${step.id}` : location.pathname);
  // A screen reader hears the new step's heading.
  if (focus) step.querySelector<HTMLElement>("h1, h2")?.focus();
  narrator.stop();
  if (leaving === "practice" || step.id === "practice") void onPractice(step.id === "practice");
  if (speak && step.dataset.say) narrate(step.dataset.say);
}

document.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  if (target.closest("[data-next]")) show(current + 1);
  else if (target.closest("[data-back]")) show(current - 1);
});

// ---------- Reading each step aloud ----------
// For people who can't see the screen well. The computer's own voice reads it (Navi's voice may still be
// downloading). No line says Navi's name or a command, so Navi never takes the page's voice for the user.

const readAloud = document.getElementById("read-aloud") as HTMLButtonElement;
const narrator = new Speaker(() => ({ rate: 1, voiceName: "", lang: "en-US", volume: 1 }));
let reading = localStorage.getItem("navi-setup-read-aloud") !== "off";
/** Chrome only lets a page speak after the user has clicked something on it. */
let clicked = false;
/** Whether Navi is awake (from its state broadcasts): if so, it's sent back to sleep before the page talks. */
let naviAwake = false;

function showReading() {
  readAloud.setAttribute("aria-pressed", String(reading));
  readAloud.textContent = `Read aloud: ${reading ? "on" : "off"}`;
}
showReading();
readAloud.addEventListener("click", () => {
  reading = !reading;
  try {
    localStorage.setItem("navi-setup-read-aloud", reading ? "on" : "off");
  } catch {
    // Storage off: the choice lasts until the tab closes.
  }
  showReading();
  if (!reading) narrator.stop();
  else if (steps[current]?.dataset.say) narrate(steps[current].dataset.say!);
});
document.addEventListener("pointerdown", () => (clicked = true), { capture: true });
document.addEventListener("keydown", () => (clicked = true), { capture: true });

function narrate(text: string) {
  if (!reading || !clicked || document.hidden) return;
  if (naviAwake) void chrome.runtime.sendMessage({ type: "navi:listen", on: true, asleep: true }).catch(() => undefined);
  // About how long the line takes (in case the voice never reports that it finished).
  narratingUntil = Date.now() + text.length * 80 + 1500;
  void narrator
    .say(text)
    .catch(() => undefined)
    // Navi may still be writing down the last words for a moment after.
    .finally(() => (narratingUntil = Date.now() + 1500));
}
/** Until when what Navi hears is likely the page's own voice, not the user. */
let narratingUntil = 0;
const narrating = () => Date.now() < narratingUntil;
document.addEventListener("visibilitychange", () => document.hidden && narrator.stop());

// ---------- Practice ----------
// Three things to say, ticked off from what Navi reports: it woke, it answered "what time is it", it fell
// asleep. Whatever the user says first (even all three in a row) counts.

const practiceItems = [...document.querySelectorAll<HTMLElement>("[data-practice]")];
const heard = document.getElementById("heard")!;
const practiceResult = document.getElementById("practice-result")!;
const practiceNext = document.getElementById("practice-next") as HTMLButtonElement;
let practicing = false;

async function onPractice(on: boolean) {
  practicing = on;
  if (!on) return;
  // Navi listens (asleep) from the moment the mic is allowed; this makes sure, e.g. after "Skip for now".
  const mic = await navigator.permissions.query({ name: "microphone" as PermissionName }).catch(() => null);
  if (mic?.state === "granted") void chrome.runtime.sendMessage({ type: "navi:resume" }).catch(() => undefined);
  else heard.textContent = "The microphone isn't allowed yet: go back a step to allow it.";
  markNext();
}

function tick(name: string) {
  const item = practiceItems.find((i) => i.dataset.practice === name);
  if (!item || item.classList.contains("done")) return;
  item.classList.add("done");
  markNext();
  if (practiceItems.every((i) => i.classList.contains("done"))) {
    practiceResult.className = "ok";
    practiceResult.textContent = "Perfect: that's how it works. Wake Navi, ask, and let it sleep when you're done.";
    practiceNext.textContent = "Next";
    practiceNext.classList.add("primary");
  }
}

function markNext() {
  const next = practiceItems.find((i) => !i.classList.contains("done"));
  for (const i of practiceItems) i.classList.toggle("next", i === next);
}

chrome.runtime.onMessage.addListener((msg: { type?: string; state?: EarsState; text?: string; metric?: CommandMetric; entry?: LogEntry }) => {
  if (msg.type === "ears:state" && msg.state) {
    const woke = msg.state.awake && !naviAwake;
    naviAwake = msg.state.awake && !msg.state.once;
    if (woke && practicing) tick("wake");
    if (msg.state.heardAsleep && practicing && !narrating()) heard.textContent = `“${msg.state.heardAsleep}” (asleep: start with “Hey Navi”)`;
    // Why nothing is happening, when Navi can't listen (no speech recognition yet, a blocked mic).
    if (msg.state.micError && practicing) heard.textContent = `Navi can't listen yet: ${msg.state.micError}`;
  } else if (!practicing) {
    return;
  } else if (msg.type === "ears:interim" && msg.text && !narrating()) {
    showHeard(msg.text, "");
  } else if (msg.type === "view:metric" && msg.metric) {
    showHeard(msg.metric.command, lastAnswer);
    if (msg.metric.intent === "time") tick("time");
    if (msg.metric.intent === "sleep") tick("sleep");
    if (msg.metric.intent === "wake") tick("wake");
  } else if (msg.type === "view:log" && msg.entry?.kind === "navi") {
    showHeard(lastHeard, msg.entry.text);
  }
});

let lastHeard = "";
let lastAnswer = "";
/** What Navi heard last, and its answer (the answer comes before the command's report). */
function showHeard(said: string, answer: string) {
  lastHeard = said;
  lastAnswer = answer;
  heard.textContent = answer ? `${said}  →  Navi: ${answer}` : said;
}

// ---------- Microphone ----------
// One-time permission. Extension side panels can't show Chrome's permission prompt, so it's granted here
// in a normal tab.

const grant = document.getElementById("grant") as HTMLButtonElement;
const result = document.getElementById("mic-result") as HTMLElement;
const level = document.getElementById("level") as HTMLElement;

function showLevel(stream: MediaStream) {
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const data = new Uint8Array(analyser.fftSize);
  const started = performance.now();
  const tick = () => {
    analyser.getByteTimeDomainData(data);
    let peak = 0;
    for (const v of data) peak = Math.max(peak, Math.abs(v - 128));
    level.style.width = `${Math.min(100, (peak / 64) * 100)}%`;
    if (performance.now() - started < 8000) requestAnimationFrame(tick);
    else {
      stream.getTracks().forEach((t) => t.stop());
      level.style.width = "0";
      void ctx.close();
    }
  };
  tick();
}

async function requestMic() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    result.className = "ok";
    result.textContent = "Microphone allowed. Say something: the bar moves when Navi hears you.";
    grant.textContent = "Allowed";
    grant.disabled = true;
    showLevel(stream);
    micAllowed();
    // Setup goes on to practice: Navi doesn't offer its spoken tour now (the last step does).
    void chrome.runtime.sendMessage({ type: "navi:mic-granted", quiet: true }).catch(() => undefined);
  } catch (err) {
    result.className = "err";
    const name = err instanceof DOMException ? err.name : "";
    result.textContent =
      name === "NotAllowedError"
        ? "Microphone was blocked. Click the icon at the right of the address bar to allow it, then try again."
        : name === "NotFoundError"
          ? "No microphone found. Plug one in and try again."
          : `Couldn't open the microphone: ${String(err)}`;
  }
}

grant.addEventListener("click", () => void requestMic());

function micAllowed() {
  const next = document.getElementById("mic-next")!;
  next.textContent = "Next";
  next.classList.add("primary");
}

document.getElementById("tutorial")!.addEventListener("click", async () => {
  narrator.stop();
  await saveStartOnLaunch();
  void chrome.runtime.sendMessage({ type: "navi:tutorial", action: "start" }).catch(() => undefined);
});

document.getElementById("finish")!.addEventListener("click", async () => {
  narrator.stop();
  await saveStartOnLaunch();
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id !== undefined) void chrome.tabs.remove(tab.id);
});

/** "Start Navi when Chrome opens", as chosen on the last step (on unless unticked). */
async function saveStartOnLaunch() {
  await saveSettings({ startOnLaunch: (document.getElementById("start-on-launch") as HTMLInputElement).checked });
}

void navigator.permissions
  .query({ name: "microphone" as PermissionName })
  .then((status) => {
    if (status.state === "granted") {
      result.className = "ok";
      result.textContent = "Microphone already allowed.";
      grant.textContent = "Test microphone";
      micAllowed();
    }
  })
  .catch(() => undefined);

const onDeviceButton = document.getElementById("ondevice") as HTMLButtonElement;
const onDeviceResult = document.getElementById("ondevice-result") as HTMLElement;

async function showOnDevice() {
  const { lang } = await loadSettings();
  const status = await onDeviceStatus(lang);
  onDeviceResult.className = status === "available" ? "ok" : "";
  onDeviceButton.disabled = status !== "downloadable";
  onDeviceResult.textContent = {
    available: "On-device speech is ready. Audio stays on this computer.",
    downloadable: "Available for your language: a one-time download.",
    downloading: "Downloading…",
    unavailable: onDeviceProblem(status, lang),
    unsupported: onDeviceProblem(status, lang),
  }[status];
  if (status === "downloading") window.setTimeout(() => void showOnDevice(), 3000);
}

onDeviceButton.addEventListener("click", async () => {
  const { lang } = await loadSettings();
  onDeviceButton.disabled = true;
  onDeviceResult.textContent = "Downloading…";
  try {
    await installOnDevice(lang);
  } catch (err) {
    onDeviceResult.className = "err";
    onDeviceResult.textContent = `Download failed: ${String(err)}`;
    return;
  }
  await showOnDevice();
});

void showOnDevice();

document.getElementById("get-ready")!.addEventListener("click", (e) => {
  (e.currentTarget as HTMLButtonElement).disabled = true;
  // Both start in this click (Chrome's speech download needs one).
  if (!onDeviceButton.disabled) onDeviceButton.click();
  if (!naviVoiceButton.disabled && naviVoiceButton.textContent === "Download") naviVoiceButton.click();
});

// ---------- Navi's voice ----------

const naviVoiceButton = document.getElementById("navi-voice") as HTMLButtonElement;
const naviVoiceResult = document.getElementById("navi-voice-result") as HTMLElement;

naviVoiceButton.addEventListener("click", async () => {
  const s = await loadSettings();
  const speaker = new Speaker(() => ({
    rate: 1,
    voiceName: s.voiceName,
    lang: s.lang,
    volume: s.volume,
    neural: { voice: s.naviVoice, graphics: s.naviVoiceChip === "graphics" },
  }));
  naviVoiceButton.disabled = true;
  naviVoiceResult.className = "";
  naviVoiceResult.textContent = "Downloading… (this can take a minute)";
  try {
    // Stored in the browser, where Navi's background page finds it.
    await speaker.prepareVoice();
  } catch {
    naviVoiceResult.className = "err";
    naviVoiceResult.textContent = "The download didn't finish. Check your connection and try again.";
    naviVoiceButton.disabled = false;
    return;
  }
  naviVoiceResult.className = "ok";
  naviVoiceResult.textContent = "Navi's voice is ready.";
  naviVoiceButton.textContent = "Play it";
  naviVoiceButton.disabled = false;
  await speaker.say("Hi, I'm Navi. This is my voice, running on your computer.");
});

// ---------- Connect an AI ----------

const providerRadios = [...document.querySelectorAll<HTMLInputElement>("input[name=provider]")];
const keyInput = document.getElementById("ai-key") as HTMLInputElement;
const keyLabel = document.getElementById("ai-key-label") as HTMLElement;
const getKey = document.getElementById("ai-get-key") as HTMLAnchorElement;
const connect = document.getElementById("ai-connect") as HTMLButtonElement;
const aiResult = document.getElementById("ai-result") as HTMLElement;
const aiWarning = document.getElementById("ai-warning") as HTMLElement;

const PROVIDER_PAGES: Record<ApiProvider, { placeholder: string; keysUrl: string }> = {
  openai: { placeholder: "sk-…", keysUrl: "https://platform.openai.com/api-keys" },
  anthropic: { placeholder: "sk-ant-…", keysUrl: "https://console.anthropic.com/settings/keys" },
};

const chosenProvider = () => (providerRadios.find((r) => r.checked)?.value ?? "openai") as ApiProvider;

function showProvider(provider: ApiProvider) {
  const page = { ...PROVIDER_PAGES[provider], name: PROVIDER_DEFAULTS[provider].name };
  for (const r of providerRadios) r.checked = r.value === provider;
  keyLabel.textContent = `${page.name} API key`;
  keyInput.placeholder = page.placeholder;
  getKey.href = page.keysUrl;
  getKey.textContent = `Get an ${page.name} key`;
  getKey.nextSibling!.textContent = `. It's stored only in this browser profile and sent only to ${page.name}.`;
}

/** What Navi will run with this provider, in a line. */
function describeSetup(provider: ApiProvider): string {
  const d = PROVIDER_DEFAULTS[provider];
  return `Tasks and chat: ${modelInfo(d.model).label} (low reasoning). Unclear speech: ${modelInfo(d.routerModel).label} (no reasoning).`;
}

function showConnected(provider: ApiProvider, lead: string) {
  aiResult.className = "ok";
  aiResult.replaceChildren(lead, Object.assign(document.createElement("span"), { className: "models", textContent: describeSetup(provider) }));
}

for (const r of providerRadios) r.addEventListener("change", () => showProvider(chosenProvider()));

keyInput.addEventListener("input", () => {
  // A pasted key usually says whose it is.
  const detected = providerOfKey(keyInput.value.trim());
  if (detected && detected !== chosenProvider()) showProvider(detected);
});
keyInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") void connectKey();
});
connect.addEventListener("click", () => void connectKey());

async function connectKey() {
  const provider = chosenProvider();
  const key = keyInput.value.trim();
  aiWarning.hidden = true;
  if (!key) {
    aiResult.className = "err";
    aiResult.textContent = `Paste your ${PROVIDER_DEFAULTS[provider].name} API key first.`;
    keyInput.focus();
    return;
  }
  connect.disabled = true;
  aiResult.className = "";
  aiResult.textContent = "Checking the key…";
  const defaults = PROVIDER_DEFAULTS[provider];
  const check = await checkKey(provider, key, [...new Set([defaults.model, defaults.routerModel])]);
  connect.disabled = false;
  if (!check.ok) {
    aiResult.className = "err";
    aiResult.textContent = check.message;
    return;
  }
  // This provider's recommended models; upgrades and mixing providers are in settings.
  await saveSettings({
    [provider === "openai" ? "openaiKey" : "apiKey"]: key,
    aiMode: "pro",
    model: defaults.model,
    effort: defaults.effort,
    routerModel: defaults.routerModel,
  });
  keyInput.value = "";
  keyInput.placeholder = "Connected. Paste a new key to replace it.";
  showConnected(provider, `Connected to ${PROVIDER_DEFAULTS[provider].name}. Navi Pro is on.`);
  void showFree();
  if (check.missing.length) {
    aiWarning.hidden = false;
    aiWarning.textContent = `Your account doesn't list ${check.missing.join(" or ")} yet. Navi will still try it; if it fails, check model access at ${PROVIDER_DEFAULTS[provider].name}.`;
  }
}

async function showSavedKeys() {
  const s = await loadSettings();
  const have = providersWithKeys(s);
  const running = modelInfo(activeSettings({ ...s, aiMode: "pro" }).model).provider;
  const provider = have.find((p) => p === running) ?? have[0];
  if (!provider) return;
  showProvider(provider);
  keyInput.placeholder = "Connected. Paste a new key to replace it.";
  const others = have.filter((p) => p !== provider).map((p) => PROVIDER_DEFAULTS[p].name);
  showConnected(provider, `Connected to ${PROVIDER_DEFAULTS[provider].name}${others.length ? ` (and ${others.join(", ")})` : ""}.`);
  const used = activeSettings({ ...s, aiMode: "pro" });
  const d = PROVIDER_DEFAULTS[provider];
  if (used.model !== d.model || used.routerModel !== d.routerModel) {
    // Custom models chosen in settings: say what actually runs.
    aiResult.lastElementChild!.textContent = `Tasks and chat: ${modelInfo(used.model).label}. Unclear speech: ${
      used.routerModel === "off" ? "sent straight to the main model" : modelInfo(used.routerModel).label
    }.`;
  }
}

// ---------- Navi Free ----------

const useFree = document.getElementById("use-free") as HTMLButtonElement;
const freeResult = document.getElementById("free-result") as HTMLElement;

/** Whether Free is on, and whether this computer can run its on-device model. */
async function showFree() {
  const s = await loadSettings();
  const status = await nanoStatus();
  const on = aiModeOf(s) === "free";
  const cant = status === "unavailable" || status === "unsupported" || status === "silent";
  freeResult.className = on ? (status === "available" ? "hint ok" : cant ? "hint warn" : "hint") : "hint";
  freeResult.textContent = on
    ? `Navi Free is on. ${
        status === "available"
          ? "The on-device AI is ready."
          : cant
            ? `But Chrome's built-in AI can't run here: ${NANO_STATUS_TEXT[status]} Commands still work; for questions and tasks, use Navi Pro.`
            : `On-device AI: ${NANO_STATUS_TEXT[status]}${status === "downloadable" ? " Click the button to download it." : ""}`
      }`
    : `On-device AI: ${NANO_STATUS_TEXT[status]}`;
  useFree.textContent = on ? (status === "downloadable" ? "Download the on-device AI" : "Using Navi Free") : "Use Navi Free";
  useFree.disabled = on && status !== "downloadable";
}

useFree.addEventListener("click", async () => {
  useFree.disabled = true;
  const status = await nanoStatus();
  if (status === "downloadable" || status === "downloading") {
    freeResult.className = "hint";
    freeResult.textContent = "Downloading the on-device AI (about 4 GB, one time)…";
    try {
      await downloadNano((fraction) => (freeResult.textContent = `Downloading the on-device AI… ${Math.round(fraction * 100)}%`));
    } catch (err) {
      freeResult.textContent = `The download didn't start: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  // Free works without the model too (built-in commands only), so it's always the user's choice.
  await saveSettings({ aiMode: "free" });
  aiResult.textContent = "";
  await showFree();
});

void showFree();
void showSavedKeys();
const start = steps.findIndex((step) => location.hash === `#${step.id}`);
show(Math.max(0, start), { focus: start <= 0 });
window.addEventListener("hashchange", () => {
  const index = steps.findIndex((step) => location.hash === `#${step.id}`);
  if (index >= 0) show(index);
});
if (location.hash === "#ai") {
  keyInput.focus();
  // A tab that opened in the background takes focus when it's brought forward.
  if (!document.hasFocus()) window.addEventListener("focus", () => keyInput.focus(), { once: true });
}
