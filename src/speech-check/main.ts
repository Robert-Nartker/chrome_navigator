// The speech check (speech-check.html): like calibrating a game's wheel and pedals. A few questions, then
// the user repeats 12 commands, recorded through the mic and settings Navi listens with; each on-device
// recognizer then transcribes those recordings, cut the way Navi cuts phrases and run the way Navi runs
// it (same worker, device, threads, language and padding); results show which heard the most commands
// and how long each made the user wait, with a suggestion and a button to switch. "Save results" writes a
// file for whoever tunes Navi (bench/asr/ingest.py reads it when it includes the recordings).
//
// Voice first: "check my speech" opens this page and starts it (?start=1), and in spoken-feedback mode
// every prompt and the verdict are said aloud.

import { pauseNavi, recordPrompts, wav } from "../asr-lab/recorder";
import type { AsrReply, AsrRequest } from "../asr-lab/worker";
import { loadSettings, saveSettings, type Settings } from "../lib/settings";
import { hasWebGpu } from "../voice/gpu";
import { type ModelRecognizer, RECOGNIZER_NAMES, cleanTranscript, modelFor, modelInput } from "../voice/parakeet-langs";
import { PhraseDetector, RATE, loudness } from "../voice/phrases";
import { type Vad, loadVad } from "../voice/vad";
import { CHECK_PROMPTS, type ClipResult, type ModelScore, recommend, scoreModel } from "./score";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
/** Seconds recorded per command, and the commands (tests use fewer, shorter). */
const CLIP_S = Number(params.get("clipSeconds")) || 3;
const PROMPTS = CHECK_PROMPTS.slice(0, Number(params.get("count")) || CHECK_PROMPTS.length);
const MODELS: ModelRecognizer[] = ["parakeet", "whisper", "cohere"];
/** Roughly what each downloads the first time: [graphics chip, processor], in GB. */
const DOWNLOAD_GB: Record<ModelRecognizer, [number, number]> = { parakeet: [2.5, 0.7], whisper: [1, 0.3], cohere: [0.5, 0.5] };

/** Tests: stands in for a model (no downloads), told what the user was asked to say. */
type FakeRecognizer = (kind: ModelRecognizer, said: string) => string;
const fake = (globalThis as { __naviFakeRecognizer?: FakeRecognizer }).__naviFakeRecognizer;

let settings: Settings;
let gpu = false;
let micLabel = "";

// ---------- Speaking (in spoken-feedback mode) ----------

function say(text: string): Promise<void> {
  if (settings.feedback !== "spoken" || !chrome.tts) return Promise.resolve();
  return new Promise((resolve) => {
    chrome.tts.speak(text, {
      lang: settings.lang,
      rate: settings.speechRate ?? 1,
      onEvent: (e) => {
        if (e.type === "end" || e.type === "interrupted" || e.type === "cancelled" || e.type === "error") resolve();
      },
    });
    // Never stuck on a voice that doesn't report its end.
    setTimeout(resolve, 8000);
  });
}

// ---------- Step 1: questions ----------

function showStep(id: "ask" | "record" | "test" | "results") {
  for (const s of ["ask", "record", "test", "results"]) $(s).hidden = s !== id;
  for (const li of document.querySelectorAll<HTMLLIElement>(".steps li")) {
    if (li.dataset.step === id) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  }
}

const chosen = (name: string) => document.querySelector<HTMLInputElement>(`input[name=${name}]:checked`)?.value ?? "";
const remembered = (key: string) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};

function modelChoices() {
  const box = $("models");
  for (const kind of MODELS) {
    const model = modelFor(kind, settings.lang);
    const label = document.createElement("label");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = "model";
    input.value = kind;
    input.checked = !!model;
    input.disabled = !model;
    const gb = DOWNLOAD_GB[kind][gpu ? 0 : 1];
    const note = !model
      ? `doesn't recognize ${settings.lang}`
      : remembered(`parakeetDownloaded:${model}`)
        ? "already downloaded"
        : `a ${gb} GB download the first time`;
    label.append(input, ` ${RECOGNIZER_NAMES[kind]} `);
    const span = document.createElement("span");
    span.className = "note";
    span.textContent = `(${note})`;
    label.append(span);
    box.append(label);
  }
}

/** A guess at the mic from its name: Bluetooth headsets name themselves ("AirPods", "Hands-Free"). */
function guessMic(label: string): string {
  if (/airpods|buds|hands-?free|headset|bluetooth|bt\b|wh-|wf-|bose|beats|jabra/i.test(label)) return "bluetooth";
  if (/usb|yeti|blue|rode|shure|wired|external/i.test(label)) return "wired";
  return "builtin";
}

// ---------- Step 2: recording ----------

interface Take {
  said: string;
  /** The whole recording. */
  pcm: Float32Array;
  /** The phrase Navi's speech detector cut from it, or null if it heard none. */
  phrase: Float32Array | null;
}

let vad: Promise<Vad | null> | null = null;

/** Cuts a recording the way Navi would: its speech detector and phrase rules; the longest phrase wins. */
async function cut(pcm: Float32Array): Promise<Float32Array | null> {
  vad ??= loadVad(chrome.runtime.getURL("vendor/")).catch(() => null);
  const silero = await vad;
  silero?.reset();
  // If the speech detector can't load, loudness splits phrases, as in Navi.
  const byLoudness = loudness();
  const found: Float32Array[] = [];
  const detector = new PhraseDetector((frame) => (silero ? silero.run(frame) : byLoudness(frame)), (phrase) => found.push(phrase));
  // A moment of silence after, so a phrase that ran to the end of the recording still ends.
  detector.push(pcm);
  detector.push(new Float32Array(RATE));
  await detector.flush();
  const best = found.sort((a, b) => b.length - a.length)[0];
  return best && best.length >= RATE * 0.3 ? best : null;
}

let stopper: AbortController | null = null;

async function record(): Promise<Take[]> {
  showStep("record");
  stopper = new AbortController();
  const progress = $("record-progress");
  const prompt = $("prompt");
  const resume = await pauseNavi();
  try {
    await say(`Speech check. I'll say ${PROMPTS.length} commands. Repeat each one after me.`);
    const { device, clips } = await recordPrompts(
      settings.micDeviceId ?? "",
      (text, i) => {
        progress.textContent = `${i + 1} of ${PROMPTS.length}`;
        prompt.textContent = `“${text}”`;
      },
      stopper.signal,
      CLIP_S,
      {
        prompts: PROMPTS,
        before: (text) => say(text),
        onLevel: (level) => ($("level").style.width = `${Math.min(100, level * 800)}%`),
      },
    );
    micLabel = device;
    prompt.textContent = "";
    const takes: Take[] = [];
    for (const c of clips) takes.push({ said: c.text, pcm: c.pcm, phrase: await cut(c.pcm) });
    return takes;
  } finally {
    stopper = null;
    resume();
  }
}

// ---------- Step 3: running each recognizer ----------

interface Run {
  kind: ModelRecognizer;
  model: string;
  /** "graphics chip" or "processor", as the worker loaded it; or why it couldn't load. */
  ranOn: string;
  error?: string;
  clips: ClipResult[];
}

/** Loads one model in the worker Navi uses, as Navi loads it, and returns a function that transcribes. */
async function loadModel(
  kind: ModelRecognizer,
  model: string,
  onProgress: (loaded: number, total: number) => void,
): Promise<{ detail: string; run: (pcm: Float32Array, said?: string) => Promise<{ text: string; ms: number }>; close: () => void }> {
  if (fake) {
    return {
      detail: "test model",
      run: async (_pcm, said) => ({ text: said === undefined ? "" : fake(kind, said), ms: kind === "whisper" ? 3050 : 200 }),
      close: () => undefined,
    };
  }
  const worker = new Worker(chrome.runtime.getURL("lab/asr-worker.js"), { type: "module" });
  const waiting = new Map<number, (r: AsrReply) => void>();
  let nextId = 0;
  const detail = await new Promise<string>((resolve, reject) => {
    worker.onmessage = ({ data }: MessageEvent<AsrReply>) => {
      if (data.type === "progress") onProgress(data.loaded, data.total);
      else if (data.type === "ready") resolve(data.detail.split(",")[0]);
      else if (data.type === "error" && data.id === undefined) reject(new Error(data.message));
      else if (data.type === "text" || data.type === "error") {
        waiting.get(data.id!)?.(data);
        waiting.delete(data.id!);
      }
    };
    worker.onerror = (e) => reject(new Error(e.message || "The model's worker stopped (out of memory?)"));
    worker.postMessage({
      type: "load",
      engine: kind,
      model,
      device: gpu ? "webgpu" : "wasm",
      vendor: chrome.runtime.getURL("vendor/"),
      threads: 2,
      lang: settings.lang.toLowerCase().split("-")[0],
    } satisfies AsrRequest);
  }).catch((err) => {
    worker.terminate();
    throw err;
  });
  // Navi remembers what's downloaded, so it doesn't say "downloading" again when it's chosen.
  try {
    localStorage.setItem(`parakeetDownloaded:${model}`, "1");
  } catch {
    /* no storage: it just says so once more */
  }
  const run = (pcm: Float32Array) =>
    new Promise<{ text: string; ms: number }>((resolve, reject) => {
      const id = ++nextId;
      waiting.set(id, (r) => (r.type === "text" ? resolve({ text: r.text, ms: r.ms }) : reject(new Error(r.type === "error" ? r.message : "No transcript."))));
      const input = modelInput(kind, pcm);
      worker.postMessage({ type: "transcribe", id, pcm: input } satisfies AsrRequest, [input.buffer]);
    });
  return { detail, run, close: () => worker.terminate() };
}

async function test(takes: Take[], kinds: ModelRecognizer[]): Promise<Run[]> {
  showStep("test");
  const status = $("test-status");
  const bar = $<HTMLProgressElement>("test-progress");
  const runs: Run[] = [];
  for (const [n, kind] of kinds.entries()) {
    const name = RECOGNIZER_NAMES[kind];
    const model = modelFor(kind, settings.lang)!;
    const step = (text: string, fraction: number) => {
      status.textContent = `${name} (${n + 1} of ${kinds.length}): ${text}`;
      bar.value = (n + fraction) / kinds.length;
    };
    step("loading…", 0);
    void say(`Testing ${name}.`);
    const result: Run = { kind, model, ranOn: "", clips: [] };
    runs.push(result);
    let loaded: Awaited<ReturnType<typeof loadModel>>;
    try {
      loaded = await loadModel(kind, model, (l, t) => step(t ? `downloading, ${Math.round((l / t) * 100)}% of ${Math.round(t / 1e6)} MB` : "downloading…", 0));
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
      result.ranOn = "couldn't load";
      continue;
    }
    result.ranOn = loaded.detail;
    try {
      // Its first phrase is slow (the graphics chip compiles its programs): not counted.
      await loaded.run(new Float32Array(RATE)).catch(() => undefined);
      for (const [i, take] of takes.entries()) {
        step(`listening to your commands, ${i + 1} of ${takes.length}`, (i + 1) / (takes.length + 1));
        if (!take.phrase) {
          result.clips.push({ said: take.said, heard: null, ms: 0 });
          continue;
        }
        const r = await loaded.run(take.phrase.slice(), take.said);
        result.clips.push({ said: take.said, heard: cleanTranscript(r.text), ms: r.ms });
      }
    } catch (err) {
      result.error = err instanceof Error ? err.message : String(err);
    } finally {
      // One model in memory at a time.
      loaded.close();
    }
  }
  bar.value = 1;
  return runs;
}

// ---------- Step 4: results ----------

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function showResults(takes: Take[], runs: Run[]) {
  showStep("results");
  const scores: Record<string, ModelScore> = {};
  for (const r of runs) if (!r.error) scores[r.kind] = scoreModel(r.clips);
  const pick = recommend(scores) as ModelRecognizer | undefined;
  const missed = takes.filter((t) => !t.phrase).length;

  const body = $("scores");
  body.replaceChildren();
  for (const r of runs) {
    const tr = document.createElement("tr");
    if (r.kind === pick) tr.className = "best";
    const s = scores[r.kind];
    const cells = [
      `${RECOGNIZER_NAMES[r.kind]}${r.kind === pick ? " (suggested)" : ""}`,
      s ? `${s.right} of ${s.total}` : "–",
      s ? seconds(s.waitMs) : "–",
      r.error ? `couldn't run: ${r.error}` : r.ranOn,
    ];
    cells.forEach((text, i) => {
      const td = document.createElement(i === 0 ? "th" : "td");
      if (i === 0) td.setAttribute("scope", "row");
      else if (i < 3) td.className = "num";
      td.textContent = text;
      tr.append(td);
    });
    body.append(tr);
  }

  // What each heard, command by command.
  const head = document.createElement("tr");
  for (const h of ["You said", ...runs.map((r) => RECOGNIZER_NAMES[r.kind])]) {
    const th = document.createElement("th");
    th.scope = "col";
    th.textContent = h;
    head.append(th);
  }
  $("heard-head").replaceChildren(head);
  $("heard").replaceChildren(
    ...takes.map((t, i) => {
      const tr = document.createElement("tr");
      const said = document.createElement("th");
      said.scope = "row";
      said.textContent = t.said;
      tr.append(said);
      for (const r of runs) {
        const td = document.createElement("td");
        const c = r.clips[i];
        td.textContent = !c ? "–" : c.heard === null ? "(no speech found)" : `${c.heard || "(nothing)"} · ${seconds(c.ms)}`;
        tr.append(td);
      }
      return tr;
    }),
  );

  // The verdict, also said aloud in spoken-feedback mode.
  const parts: string[] = [];
  if (missed >= takes.length / 2) {
    parts.push(`Navi heard no speech in ${missed} of ${takes.length} recordings. Check that the right mic is chosen in Navi's settings, and that it isn't muted.`);
  }
  const ranked = runs
    .filter((r) => scores[r.kind])
    .map((r) => `${RECOGNIZER_NAMES[r.kind]} understood ${scores[r.kind].right} of ${scores[r.kind].total}, with a wait of ${seconds(scores[r.kind].waitMs)}.`);
  parts.push(...ranked);
  const current = settings.recognizer;
  if (pick) {
    parts.push(
      pick === current
        ? `${RECOGNIZER_NAMES[pick]} suits you best, and it's already the one Navi uses.`
        : `${RECOGNIZER_NAMES[pick]} suits you best. Say “use ${RECOGNIZER_NAMES[pick]}” or choose it below.`,
    );
  } else if (!ranked.length) parts.push("None of the recognizers could run here.");
  else parts.push("None of them understood your commands. Check the mic, then try again.");
  $("verdict").textContent = parts.join(" ");
  void say(parts.join(" "));

  // Buttons to switch.
  const use = $("use");
  use.replaceChildren();
  for (const r of runs) {
    if (!scores[r.kind]) continue;
    const b = document.createElement("button");
    b.textContent = r.kind === current ? `${RECOGNIZER_NAMES[r.kind]} is in use` : `Use ${RECOGNIZER_NAMES[r.kind]}`;
    b.disabled = r.kind === current;
    if (r.kind === pick) b.classList.add("primary");
    b.addEventListener("click", async () => {
      settings = await saveSettings({ recognizer: r.kind });
      $("saved").textContent = `Navi now uses ${RECOGNIZER_NAMES[r.kind]}.`;
      void say(`Navi now uses ${RECOGNIZER_NAMES[r.kind]}.`);
      showResults(takes, runs);
    });
    use.append(b);
  }

  $("save").onclick = () => save(takes, runs, scores, pick);
}

function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The results as a file: what each recognizer heard and how fast, on what computer; the recordings if wanted. */
function save(takes: Take[], runs: Run[], scores: Record<string, ModelScore>, pick: string | undefined) {
  const withAudio = $<HTMLInputElement>("include-audio").checked;
  const file = {
    kind: withAudio ? "navi-mic-recording" : "navi-speech-check",
    check: "speech-check",
    date: new Date().toISOString(),
    lang: settings.lang,
    device: micLabel,
    answers: { mic: chosen("mic"), room: chosen("room") },
    graphicsChip: gpu,
    browser: navigator.userAgent,
    rate: RATE,
    suggested: pick ?? null,
    recognizers: runs.map((r) => ({ kind: r.kind, model: r.model, ranOn: r.ranOn, error: r.error, score: scores[r.kind] ?? null, clips: r.clips })),
    // bench/asr/ingest.py reads these (each recording as a WAV).
    ...(withAudio ? { clips: takes.map((t) => ({ text: t.said, wav: base64(wav(t.pcm)), found: !!t.phrase })) } : {}),
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(file)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `navi-speech-check-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  $("saved").textContent = `Saved to your downloads${withAudio ? ", with your recordings" : ""}. Nothing was uploaded.`;
}

// ---------- Start ----------

async function check() {
  const kinds = [...document.querySelectorAll<HTMLInputElement>("input[name=model]:checked")].map((i) => i.value as ModelRecognizer);
  if (!kinds.length) {
    $("hardware").textContent = "Choose at least one recognizer to test.";
    return;
  }
  try {
    const takes = await record();
    if (!takes.length) return showStep("ask");
    const runs = await test(takes, kinds);
    showResults(takes, runs);
  } catch (err) {
    showStep("ask");
    const blocked = err instanceof DOMException && err.name === "NotAllowedError";
    $("hardware").textContent = blocked
      ? "Navi can't use the microphone. Allow it on Navi's setup page, then try again."
      : `The check stopped: ${err instanceof Error ? err.message : String(err)}`;
    void say($("hardware").textContent!);
  }
}

async function init() {
  settings = await loadSettings();
  gpu = await hasWebGpu();
  $("hardware").textContent = gpu
    ? "The recognizers will run on your graphics chip, as Navi runs them here."
    : "No usable graphics chip here, so the recognizers run on the processor, as Navi runs them here.";
  modelChoices();
  // The mic's name, if the browser will say it (it does once the mic was allowed).
  const mics = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const mic = mics.find((d) => d.kind === "audioinput" && (!settings.micDeviceId || d.deviceId === settings.micDeviceId));
  const guess = guessMic(mic?.label ?? "");
  document.querySelector<HTMLInputElement>(`input[name=mic][value=${guess}]`)!.checked = true;
  if (mic?.label) $("mic-name").textContent = `Navi listens with “${mic.label}”. Change it in Navi's settings.`;
  $("start").addEventListener("click", () => void check());
  $("stop").addEventListener("click", () => stopper?.abort());
  $("again").addEventListener("click", () => showStep("ask"));
  showStep("ask");
  // Opened by voice ("check my speech"): starts right away.
  if (params.get("start") === "1") void check();
}

void init();
