// Speech-to-text behind one interface, so providers can be swapped and compared.
// Chrome's built-in Web Speech API, used in on-device mode only.

export interface SpeechCallbacks {
  onInterim(text: string): void;
  /**
   * confidence is 0-1, or 0 when the engine doesn't report one. `alternatives`: the recognizer's other
   * guesses at the same words, best first (not every engine gives them). `timing`: how the phrase came in.
   */
  onFinal(text: string, confidence: number, alternatives?: string[], timing?: PhraseTiming): void;
  onRunningChange(running: boolean): void;
  onError(message: string, fatal: boolean): void;
  onInfo?(message: string): void;
  /** Someone spoke (the speech detector heard a phrase) but no words came out of it: worth a "say again". */
  onUnclear?(): void;
}

/** How a phrase came in: who ended it, how long it was spoken, and how long Navi waited after the last word. */
export interface PhraseTiming {
  /** Chrome: it finished the phrase, Navi ran words it held, or its session ended. Parakeet: a pause ended it. */
  ending: "chrome" | "held" | "ended" | "pause";
  speechMs: number;
  waitMs: number;
  /** An on-device model: the phrase had little clear voice (a short word through a headset, or room noise). */
  faint?: boolean;
}

export interface SpeechEngine {
  readonly label: string;
  start(): Promise<void>;
  stop(): void;
  readonly running: boolean;
  /** Whether a phrase is being heard right now (words, or speech the model hasn't written down yet). */
  hasWords?(): boolean;
  /** Ends the phrase being heard now and runs it, without waiting for a pause (push to talk pressed again). */
  finishNow?(): void;
}

// Minimal typings: these APIs are prefixed and newer than TypeScript's DOM lib.
interface RecognitionAlternative {
  transcript: string;
  confidence: number;
}
interface RecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: RecognitionAlternative;
}
interface RecognitionEvent extends Event {
  resultIndex: number;
  results: { length: number; [index: number]: RecognitionResult };
}
interface RecognitionErrorEvent extends Event {
  error: string;
  message: string;
}
interface Recognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  processLocally?: boolean;
  start(track?: MediaStreamTrack): void;
  stop(): void;
  abort(): void;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: RecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
  onaudiostart?: (() => void) | null;
}
interface RecognitionCtor {
  new (): Recognition;
  available?(options: { langs: string[]; processLocally: boolean }): Promise<string>;
  install?(options: { langs: string[]; processLocally: boolean }): Promise<boolean>;
}

function recognitionCtor(): RecognitionCtor | undefined {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export type OnDeviceStatus = "available" | "downloadable" | "downloading" | "unavailable" | "unsupported";

/** Whether Chrome can recognize speech on this computer (Chrome 139+). */
export async function onDeviceStatus(lang: string): Promise<OnDeviceStatus> {
  const Ctor = recognitionCtor();
  if (!Ctor || typeof Ctor.available !== "function") return "unsupported";
  try {
    return (await Ctor.available({ langs: [lang], processLocally: true })) as OnDeviceStatus;
  } catch {
    return "unsupported";
  }
}

/** Downloads the on-device model. Must be called from a click. */
export async function installOnDevice(lang: string): Promise<boolean> {
  const Ctor = recognitionCtor();
  if (!Ctor || typeof Ctor.install !== "function") return false;
  return Ctor.install({ langs: [lang], processLocally: true });
}

/**
 * Opens the chosen microphone (`deviceId`, or the default one for ""). If the chosen one is gone
 * (unplugged), the default one is used and `fellBack` is told.
 */
export async function openMicrophone(audio: MediaTrackConstraints, deviceId: string, fellBack?: () => void): Promise<MediaStream> {
  if (deviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } });
    } catch (err) {
      const name = (err as { name?: string }).name ?? "";
      if (!["OverconstrainedError", "NotFoundError", "NotReadableError"].includes(name)) throw err;
      fellBack?.();
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio });
}

/** Opens the mic with noise suppression and echo cancellation. */
function openCleanMic(deviceId: string, fellBack: () => void): Promise<MediaStream> {
  return openMicrophone({ noiseSuppression: true, autoGainControl: true, channelCount: 1, echoCancellation: true }, deviceId, fellBack);
}

export function speechSupported(): boolean {
  return !!recognitionCtor();
}

/**
 * A piece's words without the ones Navi already ran from it. Chrome may tidy those words up meanwhile
 * ("close tap" becomes "close tab"), so it's enough that most of them match; if they don't, it's new speech.
 */
export function withoutRunWords(words: string[], run: string[]): string {
  if (!run.length) return words.join(" ");
  const bare = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, "");
  const same = run.filter((w, i) => words[i] !== undefined && bare(words[i]) === bare(w)).length;
  return same >= Math.ceil(run.length / 2) ? words.slice(run.length).join(" ") : words.join(" ");
}

export interface WebSpeechOptions {
  lang: string;
  /** The microphone to listen with ("" for the default). */
  deviceId?: string;
  /**
   * How long to wait for more words after `text` (shorter for a whole command): after Chrome finished a
   * piece of it (`finished`), or after it stopped changing while Chrome still holds it.
   */
  endOfPhraseMs?: (text: string, finished: boolean) => number;
}

/** The one-time setup step left: the views show it with a download button, so it isn't logged as an error. */
export const SPEECH_NOT_DOWNLOADED = "On-device speech isn't downloaded yet. Download it once and Navi can hear you.";

/** Why Chrome's on-device recognizer can't run, for the user. */
export function onDeviceProblem(status: OnDeviceStatus, lang: string): string {
  switch (status) {
    case "downloadable":
    case "downloading":
      return SPEECH_NOT_DOWNLOADED;
    case "unavailable":
      return `Chrome can't recognize ${lang} on this computer yet.`;
    default:
      return "This version of Chrome can't recognize speech on-device. Update Chrome (139 or newer).";
  }
}

/**
 * How long a partial transcript may sit unchanged before Navi treats it as finished itself. Chrome can
 * hold a phrase for seconds (or drop it) when it isn't sure the speaker is done.
 */
export const STALL_MS = 1100;
/**
 * After Chrome finishes a piece of a phrase, how long Navi waits for more before running it. Chrome splits
 * phrases at short pauses ("8" … "thousand", "close" … "tab"); the pieces belong together. A piece that's
 * already a whole command waits less (see WebSpeechOptions.endOfPhraseMs).
 */
export const PHRASE_END_MS = 600;
/** Pause between Chrome's listening sessions (it ends them every so often; nothing is heard in between). */
const RESTART_MS = 60;
/** Longest wait between restarts after real errors (a broken mic isn't reopened several times a second). */
const MAX_RESTART_MS = 8000;
/** A session that ends sooner than this with nothing heard counts as a failed start. */
const QUICK_FAIL_MS = 1000;
/** With no sign of life from Chrome's recognizer for this long, it's restarted (it can hang without ending). */
const SILENT_RESTART_MS = 45_000;
/** Someone has been talking for a while and Chrome hasn't reacted for this long: it's hung, so restart it. */
const DEAF_MS = 2500;

/**
 * Chrome's recognizer, on-device only: audio never goes to Google's servers. (Chrome's cloud mode is free
 * but has no retention promise, so Navi doesn't use it.)
 */
export class WebSpeechEngine implements SpeechEngine {
  private recognition: Recognition | null = null;
  private wanted = false;
  private active = false;
  private restartDelay = 250;
  private lastError = "";
  /** Noise-suppressed mic track handed to the recognizer (Chrome 135+), when supported. */
  private stream: MediaStream | null = null;
  private trackSupported = true;
  private restartTimer: number | undefined;
  /** Last start, audio, or result event from the recognizer. */
  private lastSign = 0;
  /** Last result (partial or final) from the recognizer. */
  private lastResult = 0;
  private watchdog: number | undefined;
  private hearing = false;
  /** When the current session started, and whether it heard anything. */
  private launchedAt = 0;
  private heardSinceLaunch = false;
  /** Sessions in a row that ended at once with nothing heard (Chrome failing to start): those back off. */
  private quickFails = 0;
  /** A real error (mic gone, service down) asks for a longer wait before the next start, longer each time. */
  private errorBackoff = 0;
  private sessionError = false;
  /**
   * Chrome's results this session up to `consumed` have been run, and the first `consumedWords` words of
   * the one at `consumed` (a phrase Navi finished itself while Chrome was still holding it).
   */
  private consumed = 0;
  private consumedWords: string[] = [];
  /** The phrase being heard: pieces Chrome has finished, then words it's still working on. */
  private phrase = { done: "", live: "", confidence: 0, alternatives: [] as string[], results: 0, lastWords: [] as string[], lastFinal: true };
  /** Runs the phrase once it's over (a pause after a finished piece, or words that stop changing). */
  private phraseTimer: number | undefined;
  /** When the phrase's first words came, and when its words last changed. */
  private phraseStartedAt = 0;
  private wordsChangedAt = 0;
  private lastWords = "";
  /** Mic loudness, to notice Chrome going deaf while someone talks. */
  private level: { ctx: AudioContext; analyser: AnalyserNode; buffer: Float32Array<ArrayBuffer>; floor: number; loudMs: number } | null = null;
  private lastDeafRestart = 0;

  constructor(
    private readonly options: WebSpeechOptions,
    private readonly callbacks: SpeechCallbacks,
  ) {}

  get label(): string {
    return "Chrome speech (on-device)";
  }

  get running(): boolean {
    return this.wanted;
  }

  async start() {
    const Ctor = recognitionCtor();
    if (!Ctor) {
      this.callbacks.onError("This browser doesn't support speech recognition.", true);
      return;
    }
    this.wanted = true;
    const status = await onDeviceStatus(this.options.lang);
    if (status !== "available") {
      this.wanted = false;
      this.callbacks.onError(onDeviceProblem(status, this.options.lang), true);
      return;
    }
    this.callbacks.onInfo?.(`Speech: ${this.label}`);
    await this.openMic();
    if (!this.wanted) return this.closeMic();
    this.launch(Ctor);
    // Chrome's recognizer can go quiet without ending (no results, no error, no end). If it has shown no
    // sign of life for a while and isn't mid-phrase, restart it: a restart costs a fraction of a second.
    window.clearInterval(this.watchdog);
    this.lastSign = Date.now();
    this.watchdog = window.setInterval(() => this.checkAlive(), 250);
  }

  /**
   * Restarts Chrome's recognizer when it has hung: no sign of life for a long while, or (sooner) the mic
   * has been hearing someone talk for a second or more and Chrome hasn't produced a single word.
   */
  private checkAlive() {
    if (!this.wanted) return;
    const now = Date.now();
    if (!this.hearing && now - this.lastSign > SILENT_RESTART_MS) {
      this.lastSign = now;
      this.recognition?.abort();
      return;
    }
    const loudMs = this.measureLoudness(250);
    const quietSince = Math.max(this.lastResult, this.launchedAt);
    if (loudMs >= 1000 && now - quietSince > DEAF_MS && now - this.lastDeafRestart > 5000) {
      this.lastDeafRestart = now;
      if (this.level) this.level.loudMs = 0;
      this.callbacks.onInfo?.("Chrome's recognizer stopped hearing; restarted it.");
      this.recognition?.abort();
    }
  }

  /** How long the mic has been louder than the room's usual noise, adding `stepMs` if it is now. */
  private measureLoudness(stepMs: number): number {
    const track = this.stream?.getAudioTracks()[0];
    if (!track || track.readyState !== "live") return 0;
    if (!this.level) {
      try {
        const ctx = new AudioContext();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        ctx.createMediaStreamSource(this.stream!).connect(analyser);
        this.level = { ctx, analyser, buffer: new Float32Array(analyser.fftSize), floor: 0.01, loudMs: 0 };
      } catch {
        return 0;
      }
    }
    const level = this.level;
    level.analyser.getFloatTimeDomainData(level.buffer);
    let sum = 0;
    for (const v of level.buffer) sum += v * v;
    const rms = Math.sqrt(sum / level.buffer.length);
    // The noise floor follows quiet moments quickly and loud ones slowly, so steady noise isn't "talking".
    level.floor = rms < level.floor ? level.floor * 0.7 + rms * 0.3 : level.floor * 0.995 + rms * 0.005;
    level.loudMs = rms > Math.max(0.015, level.floor * 3) ? level.loudMs + stepMs : 0;
    return level.loudMs;
  }

  /** Opens the mic with noise suppression so keyboard clicks and fans are less likely to become "words". */
  private async openMic() {
    if (!this.trackSupported || this.stream?.getAudioTracks()[0]?.readyState === "live") return;
    try {
      this.stream = await openCleanMic(this.options.deviceId ?? "", () =>
        this.callbacks.onInfo?.("The microphone chosen in settings isn't connected, so Navi is using the default one."),
      );
    } catch {
      this.stream = null;
    }
  }

  private closeMic() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    void this.level?.ctx.close().catch(() => undefined);
    this.level = null;
  }

  stop() {
    this.wanted = false;
    const rec = this.recognition;
    // Its last events (an end, a late result) are ignored from here on.
    this.recognition = null;
    window.clearInterval(this.watchdog);
    window.clearTimeout(this.restartTimer);
    window.clearTimeout(this.phraseTimer);
    rec?.abort();
    this.closeMic();
    if (this.active) {
      this.active = false;
      this.callbacks.onRunningChange(false);
    }
  }

  hasWords(): boolean {
    return !!(this.phrase.done || this.phrase.live);
  }

  finishNow() {
    this.finishPhrase("chrome");
  }

  /**
   * Runs the phrase being heard (whatever Chrome has of it), and marks those words as used so Chrome's
   * later copy of them isn't run again. The session goes on: the next phrase is heard without a gap.
   */
  private finishPhrase(ending: PhraseTiming["ending"]) {
    window.clearTimeout(this.phraseTimer);
    const p = this.phrase;
    const text = [p.done, p.live].filter(Boolean).join(" ").trim();
    if (!text) return;
    const now = Date.now();
    const timing: PhraseTiming = {
      ending: ending === "ended" ? "ended" : p.live ? "held" : "chrome",
      speechMs: this.wordsChangedAt - this.phraseStartedAt,
      waitMs: now - this.wordsChangedAt,
    };
    this.phraseStartedAt = 0;
    this.lastWords = "";
    if (p.lastFinal) {
      this.consumed = p.results;
      this.consumedWords = [];
    } else {
      this.consumed = p.results - 1;
      this.consumedWords = p.lastWords;
    }
    this.phrase = { done: "", live: "", confidence: 0, alternatives: [], results: p.results, lastWords: [], lastFinal: true };
    this.hearing = false;
    this.heardSinceLaunch = true;
    this.callbacks.onInterim("");
    this.callbacks.onFinal(text, p.confidence, p.alternatives, timing);
  }

  private launch(Ctor: RecognitionCtor) {
    if (!this.wanted) return;
    const rec = new Ctor();
    rec.lang = this.options.lang;
    rec.continuous = true;
    rec.interimResults = true;
    // Its runner-up guesses: when the best one isn't a command but another is, that's what was meant.
    rec.maxAlternatives = 4;
    rec.processLocally = true;

    rec.onstart = () => {
      this.lastSign = Date.now();
      if (!this.active) {
        this.active = true;
        this.callbacks.onRunningChange(true);
      }
    };
    rec.onaudiostart = () => {
      this.lastSign = Date.now();
    };
    rec.onresult = (event) => {
      if (rec !== this.recognition) return;
      this.lastSign = this.lastResult = Date.now();
      // Everything Chrome has heard this session that hasn't been run yet, piece by piece.
      const done: string[] = [];
      let live = "";
      let lastWords: string[] = [];
      let lastFinal = true;
      let single: RecognitionResult | null = null;
      for (let i = this.consumed; i < event.results.length; i++) {
        const result = event.results[i];
        const all = (result[0]?.transcript ?? "").trim();
        lastWords = all ? all.split(/\s+/) : [];
        lastFinal = result.isFinal;
        // Words Navi already ran (it finished the phrase while Chrome was still holding it) come off.
        const text = i === this.consumed ? withoutRunWords(lastWords, this.consumedWords) : all;
        if (result.isFinal) {
          if (text) done.push(text);
          single = done.length === 1 ? result : null;
          this.lastError = "";
        } else live = [live, text].filter(Boolean).join(" ");
      }
      const phrase = {
        done: done.join(" "),
        live,
        confidence: single?.[0]?.confidence ?? 0,
        // Chrome's other guesses, when the phrase is one piece.
        alternatives: single && !live ? Array.from({ length: single.length ?? 1 }, (_, k) => single![k]?.transcript?.trim() ?? "").slice(1).filter(Boolean) : [],
        results: event.results.length,
        lastWords,
        lastFinal,
      };
      this.phrase = phrase;
      const words = [phrase.done, phrase.live].filter(Boolean).join(" ");
      const now = Date.now();
      if (words && !this.phraseStartedAt) this.phraseStartedAt = now;
      // Chrome took its words back: the next words start a new phrase.
      if (!words) this.phraseStartedAt = 0;
      if (words !== this.lastWords) {
        this.wordsChangedAt = now;
        this.lastWords = words;
      }
      this.hearing = !!words;
      if (words) this.heardSinceLaunch = true;
      this.callbacks.onInterim(words);
      window.clearTimeout(this.phraseTimer);
      if (!words) return;
      // Still talking: wait for Chrome. If the words stop changing, Chrome is holding a phrase that's over
      // (unsure the speaker is done, or hearing noise), so Navi runs it. Otherwise Chrome has finished the
      // pieces so far: run them after a short pause, unless more words follow.
      const wait = this.options.endOfPhraseMs?.(words, !live) ?? (live ? STALL_MS : PHRASE_END_MS);
      this.phraseTimer = window.setTimeout(() => rec === this.recognition && this.finishPhrase("chrome"), wait);
    };
    rec.onerror = (event) => {
      // Back off on every real error so a broken mic isn't reopened several times a second.
      if (!["no-speech", "aborted"].includes(event.error)) {
        this.sessionError = true;
        this.errorBackoff = Math.min(Math.max(this.errorBackoff * 2, 500), MAX_RESTART_MS);
      }
      const report = (message: string) => {
        if (message !== this.lastError) this.callbacks.onError(message, false);
        this.lastError = message;
      };
      switch (event.error) {
        case "no-speech":
        case "aborted":
          return;
        case "not-allowed":
        case "service-not-allowed":
          this.wanted = false;
          this.callbacks.onError("Microphone access is blocked. Open Navi setup to allow it.", true);
          return;
        case "language-not-supported":
          this.wanted = false;
          this.callbacks.onError(onDeviceProblem("unavailable", this.options.lang), true);
          return;
        case "network":
          report("Speech service unreachable. Retrying…");
          return;
        case "audio-capture":
          // The mic disappeared (unplugged, in use, or the audio system hiccuped): reopen it later.
          this.closeMic();
          report("Can't hear the microphone. Check it's connected; retrying…");
          return;
        default:
          report(`Speech error: ${event.error}`);
      }
    };
    rec.onend = () => {
      if (rec !== this.recognition) return;
      // A phrase still being heard when Chrome ends the session is run, not thrown away.
      this.finishPhrase("ended");
      this.hearing = false;
      // Chrome ends sessions every so often, and after silence: restart at once, so nothing said is missed.
      // Only a session that failed straight away (nothing heard, under a second) or a real error waits,
      // longer each time, so a broken recognizer isn't restarted in a tight loop.
      const quickFail = !this.heardSinceLaunch && Date.now() - this.launchedAt < QUICK_FAIL_MS;
      this.quickFails = quickFail ? this.quickFails + 1 : 0;
      this.restartDelay = Math.max(
        RESTART_MS,
        this.sessionError ? this.errorBackoff : 0,
        this.quickFails ? Math.min(250 * 2 ** this.quickFails, MAX_RESTART_MS) : 0,
      );
      // A session without errors: the next error starts the wait over.
      if (!this.sessionError) this.errorBackoff = 0;
      this.sessionError = false;
      this.callbacks.onInterim("");
      // Chrome ends continuous recognition periodically; restart while we still want it.
      if (this.wanted) {
        this.restartTimer = window.setTimeout(async () => {
          await this.openMic();
          this.launch(Ctor);
        }, this.restartDelay);
      } else if (this.active) {
        this.active = false;
        this.callbacks.onRunningChange(false);
      }
    };

    this.recognition = rec;
    this.launchedAt = Date.now();
    this.heardSinceLaunch = false;
    this.consumed = 0;
    this.consumedWords = [];
    this.phrase = { done: "", live: "", confidence: 0, alternatives: [], results: 0, lastWords: [], lastFinal: true };
    this.phraseStartedAt = 0;
    this.lastWords = "";
    const track = this.stream?.getAudioTracks()[0];
    try {
      if (track?.readyState === "live") rec.start(track);
      else rec.start();
    } catch (err) {
      if (track) {
        // Older Chrome: no start(track). Use Chrome's own mic capture instead.
        this.trackSupported = false;
        this.closeMic();
        try {
          rec.start();
          return;
        } catch (inner) {
          err = inner;
        }
      }
      this.callbacks.onError(`Couldn't start speech recognition: ${String(err)}`, false);
      // No end event follows a failed start, so try again (backing off) rather than go deaf.
      this.restartDelay = Math.min(this.restartDelay * 2, MAX_RESTART_MS);
      window.clearTimeout(this.restartTimer);
      this.restartTimer = window.setTimeout(async () => {
        await this.openMic();
        this.launch(Ctor);
      }, this.restartDelay);
    }
  }
}
