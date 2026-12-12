// Navi's ears and voice: the microphone, speech recognition (Chrome's on-device recognizer, or Parakeet
// when chosen), the "Hey Navi" session, and spoken replies and sounds. It runs in Navi's background page
// (an offscreen document), so Navi keeps listening with the side panel closed.
// It knows nothing about commands: finished commands go out through `EarsOutput`.

import type { EarsState, LogKind } from "../lib/messages";
import { WakeSession } from "../lib/session";
import { DEFAULT_SETTINGS, type Settings, naviVoiceOf } from "../lib/settings";
import type { Hearing } from "../lib/metrics";
import { PHRASE_END_MS, type PhraseTiming, SPEECH_NOT_DOWNLOADED, STALL_MS, type SpeechCallbacks, type SpeechEngine, WebSpeechEngine, speechSupported } from "../lib/speech";
import { type EarconName, Speaker, earcons, setSoundVolume } from "../lib/voice-output";
import type * as ParakeetModule from "../voice/parakeet";
import { type ModelRecognizer, RECOGNIZER_NAMES, modelFor } from "../voice/parakeet-langs";
import { loadModule } from "../lib/load-module";
import { isCommandStart, isWholeCommand } from "../lib/parser";

export interface EarsOutput {
  /**
   * A command to run (the wake word is already handled), the recognizer's other guesses at it, and how
   * it was heard (for the usage log).
   */
  command(text: string, confidence: number, alternatives: string[], hearing: Hearing): void;
  /** "Stop" heard while Navi was talking. */
  cancel(): void;
  state(state: EarsState): void;
  /** What the recognizer is hearing right now ("" to clear). */
  interim(text: string): void;
  log(kind: Extract<LogKind, "info" | "error">, text: string): void;
  /** Dictation for the chat box: words heard so far, then the finished phrase. */
  dictation(text: string, final: boolean): void;
}

const STOP_WORDS = /\b(stop|cancel|quiet)\b/i;
/** A short "stop" on its own: stops whatever Navi is doing, even asleep and without the name. */
const JUST_STOP = /^(?:(?:hey |ok(?:ay)? )?(?:navi|navy)[,.]? )?(?:stop|stop it|stop that|cancel|never ?mind|quiet|be quiet|shut up)[.!]*$/i;
/** "Stop" as a recognizer sometimes writes it, letters apart ("St O P.", "S top"). */
const SPELLED_STOP = /^(?:hey)?(?:navi|navy)?(?:stop|stopit|stopthat|stopstop)$/;
/**
 * A whole command Chrome shows but doesn't finish (it isn't sure the speaker is done) runs after its words
 * have stood still this long; Chrome itself can take seconds.
 */
const HELD_COMMAND_MS = 500;
/** After the first words of a command that aren't one yet ("close"), Chrome may finish the phrase too soon: wait for the rest. */
const COMMAND_START_MS = 1300;
/** How long what Navi heard while asleep stays on screen. */
const HEARD_MS = 6000;
/** How long a notice stays under the caption. */
const NOTICE_MS = 10_000;

const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);

/** Little words almost every sentence has: they say nothing about whether Navi is hearing itself. */
const SMALL_WORDS = new Set("a an the to of in on at for and or i you it is me my this that your".split(" "));

/**
 * Navi hearing its own voice: most of the words are in what it's saying. Little words don't count, so a
 * command said over Navi ("go to sleep" while it says "…go to the top…") isn't mistaken for an echo.
 */
export function isEcho(heard: string, saying: string): boolean {
  const said = new Set(words(saying));
  const all = words(heard);
  if (!all.length) return true;
  const meaningful = all.filter((w) => !SMALL_WORDS.has(w));
  const h = meaningful.length ? meaningful : all;
  return h.filter((w) => said.has(w)).length / h.length >= 0.6;
}
/** Push to talk pressed again to finish a phrase: how long the recognizer gets to hand over the words. */
const FINISH_NOW_MS = 4000;
/** Push to talk: if nothing is said this long after the key (or since the last words), Navi stops waiting. */
export const TALK_ONCE_MS = 8000;
/** Dictation ends by itself after this long without hearing anything. */
const DICTATION_IDLE_MS = 8000;
/** After Parakeet fails to load, Navi tries again this much later. */
const PARAKEET_RETRY_MS = 10 * 60_000;

export class Ears {
  private settings: Settings = DEFAULT_SETTINGS;
  /** The recognizer while listening: Chrome's, or Parakeet once it's loaded (if chosen). */
  private engine: SpeechEngine | null = null;
  /** Parakeet, loaded and kept between mic sessions while it's the chosen recognizer. */
  private parakeet: ParakeetModule.ParakeetEngine | null = null;
  private parakeetLoading = false;
  private parakeetProgress = "";
  private parakeetRetryAt = 0;
  /** Tests: stands in for Parakeet's model. */
  fakeParakeet: ParakeetModule.FakeModel | undefined;
  /** The mic should be on (even while a recognizer is between starts). */
  private wantListening = false;
  private micError = "";
  private engineLabel = "";
  private lastInfo = "";
  private lastState = "";
  private listenGeneration = 0;
  private wasAwake = false;
  readonly session = new WakeSession({
    stayAwake: DEFAULT_SETTINGS.stayAwake,
    wakeName: DEFAULT_SETTINGS.wakeName,
    timeoutSec: DEFAULT_SETTINGS.sessionTimeoutSec,
  });
  readonly speaker: Speaker;
  private lastVoiceError = "";
  /** Dictating into the chat box: the next phrase is typed there instead of run. */
  private dictating = false;
  /** The mic was off, so it was turned on just to dictate. */
  private dictationOnly = false;
  private dictationTimer: ReturnType<typeof setTimeout> | undefined;
  private heardAsleep = "";
  private heardAt = 0;
  /**
   * Push to talk: the next phrase is a command, whether Navi is awake or asleep, and changes neither.
   * `only`: the mic was off (Navi is off), so it closes again afterwards. `since`: the key, or the last words.
   */
  private once: { only: boolean; since: number; heard?: boolean; finishing?: number } | null = null;
  /** A short note under the caption, and when it was shown. */
  private notice = "";
  private noticeAt = 0;
  /** The headset mic Navi has already warned about. */
  private micWarned = "";

  constructor(private readonly out: EarsOutput) {
    this.speaker = new Speaker(
      () => ({
        rate: this.settings.speechRate,
        voiceName: this.settings.voiceName,
        lang: this.settings.lang,
        volume: this.settings.volume,
        neural: naviVoiceOf(this.settings),
      }),
      (message) => {
        if (message !== this.lastVoiceError) this.out.log("error", `Voice: ${message.replace(/[.!]?$/, ".")} Using Chrome's voice.`);
        this.lastVoiceError = message;
      },
      (note) => this.out.log("info", note),
    );
    setInterval(() => this.tick(), 1000);
  }

  get listening(): boolean {
    return !!this.engine?.running;
  }

  configure(next: Settings) {
    const restart =
      this.listening &&
      (next.lang !== this.settings.lang ||
        next.wakeName !== this.settings.wakeName ||
        next.recognizer !== this.settings.recognizer ||
        next.micDeviceId !== this.settings.micDeviceId);
    if (next.speechOutput !== this.settings.speechOutput || next.naviVoice !== this.settings.naviVoice) this.lastVoiceError = "";
    // The model was turned off or swapped (or hears another language now): free its memory.
    if (this.parakeet && (next.recognizer !== this.parakeet.kind || next.lang !== this.settings.lang)) {
      this.parakeet.dispose();
      this.parakeet = null;
    }
    // A model chosen (again): try loading it right away.
    if (next.recognizer !== "chrome" && next.recognizer !== this.settings.recognizer) this.parakeetRetryAt = 0;
    this.settings = next;
    setSoundVolume(next.volume);
    this.session.configure({ stayAwake: next.stayAwake, wakeName: next.wakeName, timeoutSec: next.sessionTimeoutSec });
    if (restart) void this.start();
    this.emit();
  }

  async listen(on: boolean) {
    if (on) await this.start();
    else this.stop();
  }

  say(text: string) {
    return this.speaker.say(text);
  }

  stopSpeaking() {
    this.speaker.stop();
  }

  sound(name: EarconName) {
    earcons[name]();
  }

  /** Dictates one phrase into the chat box (turning the mic on for it if it's off), or stops. */
  async dictate(on: boolean) {
    clearTimeout(this.dictationTimer);
    if (on) {
      this.speaker.stop();
      if (!this.dictating) {
        this.dictating = true;
        this.dictationOnly = !this.listening;
        if (this.dictationOnly) await this.start();
      }
      this.dictationTimer = setTimeout(() => void this.dictate(false), DICTATION_IDLE_MS);
    } else if (this.dictating) {
      this.dictating = false;
      if (this.dictationOnly) this.stop();
      else if (this.parakeet && this.engine !== this.parakeet && this.wantsParakeet()) void this.start();
      this.dictationOnly = false;
    }
    this.emit();
  }

  /** Awake: everything said is a command (until a quiet spell, or "go to sleep"). */
  async wake() {
    this.once = null;
    if (this.session.current === "awake") return this.touch();
    this.session.wake();
    this.wasAwake = true;
    earcons.wake();
    this.warmVoice();
    this.emit();
  }

  /** "Go to sleep": back to waiting for "wake up" (or the name). */
  sleep() {
    this.session.sleep();
    this.wasAwake = false;
    earcons.sleep();
    if (this.once) this.endOnce();
    this.emit();
  }

  /**
   * Push to talk: hears one command now, without waking Navi or keeping it awake. If Navi is off, the mic
   * opens just for it. Pressed again while waiting, it stops waiting.
   */
  async talkOnce() {
    if (this.once) {
      // Pressed again after talking (as with a walkie-talkie): the command is done, so it runs now instead
      // of waiting for a pause. Pressed again before saying anything: never mind.
      if (!this.once.finishing && (this.once.heard || this.engine?.hasWords?.()) && this.engine?.finishNow) {
        const once = this.once;
        once.finishing = window.setTimeout(() => {
          // The recognizer had nothing to give after all: stop waiting.
          if (this.once === once) {
            earcons.sleep();
            this.endOnce();
          }
        }, FINISH_NOW_MS);
        this.engine.finishNow();
        return;
      }
      earcons.sleep();
      return this.endOnce();
    }
    const only = !this.listening;
    this.once = { only, since: Date.now() };
    if (only) await this.start();
    if (!this.once) return;
    if (!this.listening) {
      this.once = null;
      return this.emit();
    }
    this.speaker.stop();
    earcons.wake();
    this.warmVoice();
    this.emit();
  }

  /** Push to talk is over: a mic opened just for it closes. */
  private endOnce() {
    const once = this.once;
    window.clearTimeout(once?.finishing);
    this.once = null;
    if (once?.only && this.listening && !this.dictating) this.stop();
    this.emit();
  }

  /** Keeps the session awake while a command runs. */
  touch() {
    this.session.touch();
  }

  /** A finished phrase from the recognizer (also used by tests). */
  final(transcript: string, confidence = 0, alternatives: string[] = [], timing?: PhraseTiming) {
    this.out.interim("");
    if (this.dictating) {
      this.out.dictation(transcript, true);
      void this.dictate(false);
      return;
    }
    if (this.speaker.busy) {
      // Navi's own voice coming back through the mic: not a command.
      if (isEcho(transcript, this.speaker.lastSaid)) return;
      if (STOP_WORDS.test(transcript)) return this.out.cancel();
      // Talking over Navi: it stops and listens.
      this.speaker.stop();
    }
    if (JUST_STOP.test(transcript.trim()) || SPELLED_STOP.test(transcript.toLowerCase().replace(/[^a-z]/g, ""))) {
      // "Stop" works any time, with or without the name: it halts speech and any running task.
      if (this.once) this.endOnce();
      this.out.cancel();
      return;
    }
    if (this.once) {
      // Push to talk: this phrase is the command, awake or not ("wake up" and "go to sleep" still work as
      // commands). Just the name means: wake up.
      this.endOnce();
      const command = this.session.withoutName(transcript);
      if (!command) void this.wake();
      else this.sendCommand(command, transcript, confidence, alternatives, timing);
      this.heardAsleep = "";
      this.emit();
      return;
    }
    const decision = this.session.handle(transcript);
    if (decision.woke) {
      earcons.wake();
      this.wasAwake = true;
      this.warmVoice();
    } else if (decision.named && !decision.command) {
      // "Hey Navi" while already awake (or with Stay awake): a sound says it heard.
      earcons.wake();
    }
    if (decision.command) this.sendCommand(decision.command, transcript, confidence, alternatives, timing);
    // Asleep and not for Navi: show what was heard for a moment, so a missed "wake up" is visible. Not a
    // faint phrase: that's most likely noise ("Okay." for a clatter).
    this.heardAsleep = this.asleep && !decision.woke && !timing?.faint ? transcript : "";
    this.heardAt = Date.now();
    this.emit();
  }

  /** A command to run, with the recognizer's other guesses at it and how it was heard (for the usage log). */
  private sendCommand(command: string, transcript: string, confidence: number, alternatives: string[], timing?: PhraseTiming) {
    const others = alternatives.map((a) => this.session.withoutName(a)).filter((a) => a && a !== command);
    // For the usage log: never words said before the name.
    const heard = this.session.fromName(transcript);
    const strays = heard !== transcript.trim();
    this.out.command(command, confidence, others, {
      heard,
      recognizer: this.engine && this.engine === this.parakeet ? this.parakeet.kind : "chrome",
      // Other guesses too; where words before the name were dropped, only guesses that have the name.
      alternatives: alternatives.map((a) => this.session.fromName(a)).filter((a, i) => !strays || a !== alternatives[i].trim()),
      confidence,
      ...timing,
    });
  }

  /** Woken: Navi's voice (unloaded when idle) starts loading, so the reply is in it. */
  private warmVoice() {
    if (naviVoiceOf(this.settings)) void this.speaker.prepareVoice().catch(() => undefined);
  }

  /** Waiting for "wake up" (or the name), and not hearing a push-to-talk command. */
  private get asleep(): boolean {
    return this.session.current === "sleeping" && !this.once;
  }

  get state(): EarsState {
    return {
      listening: this.listening,
      awake: this.listening && (this.session.current === "awake" || !!this.once),
      once: this.listening && !!this.once,
      micError: this.micError,
      engineLabel: this.listening ? this.engineLabel + (this.parakeetProgress ? ` · ${this.loadingName()} ${this.parakeetProgress}` : "") : "",
      voiceLabel: this.speaker.lastVoice,
      remainingMs: this.listening && !this.once ? this.session.remainingMs : 0,
      speaking: this.speaker.busy,
      dictating: this.dictating,
      heardAsleep: this.heardAsleep || undefined,
      notice: this.notice || undefined,
    };
  }

  private emit() {
    const state = this.state;
    // remainingMs changes every tick; send it at most once a second (from tick) unless something else changed.
    const key = JSON.stringify({ ...state, remainingMs: 0 });
    if (key !== this.lastState) {
      this.lastState = key;
      this.out.state(state);
    }
  }

  private tick() {
    if (this.heardAsleep && Date.now() - this.heardAt > HEARD_MS) this.heardAsleep = "";
    if (this.notice && Date.now() - this.noticeAt > NOTICE_MS) this.notice = "";
    // Push to talk with nothing said: stop waiting.
    if (this.once && Date.now() - this.once.since > TALK_ONCE_MS) {
      earcons.sleep();
      this.endOnce();
    }
    // Detect the session timing out on its own.
    const awake = this.session.current === "awake";
    if (this.wasAwake && !awake && this.listening) earcons.sleep();
    this.wasAwake = awake;
    // Counting down to sleep: the panel's bar moves every second.
    if (this.listening && this.state.remainingMs > 0) this.out.state(this.state);
    else this.emit();
  }

  private interim(text: string) {
    if (this.dictating) {
      this.out.dictation(text, false);
      // Still talking: keep dictating.
      clearTimeout(this.dictationTimer);
      this.dictationTimer = setTimeout(() => void this.dictate(false), DICTATION_IDLE_MS);
      return;
    }
    // Push to talk: still talking, so keep waiting for the end of the phrase.
    if (this.once && text.trim()) {
      this.once.since = Date.now();
      this.once.heard = true;
    }
    if (this.speaker.busy) {
      // Someone talking over Navi (not its own voice): stop speaking right away and show what's heard.
      if (words(text).length < 2 || isEcho(text, this.speaker.lastSaid)) return;
      this.speaker.stop();
    }
    // While asleep, nothing is shown or acted on until the name is heard. Hearing it wakes Navi right
    // away, without waiting for the recognizer to finish the phrase.
    if (this.asleep && this.session.hearsWakePhrase(text) && this.session.wakeMidPhrase()) {
      earcons.wake();
      this.wasAwake = true;
      this.warmVoice();
      this.heardAsleep = "";
      this.emit();
    }
    // The caption shows the command, not the name in front of it.
    this.out.interim(this.asleep ? "" : this.session.withoutName(text) || text);
  }

  /** What either recognizer reports to. */
  private readonly callbacks: SpeechCallbacks = {
    onInterim: (text) => this.interim(text),
    onFinal: (text, confidence, alternatives, timing) => this.final(text, confidence, alternatives, timing),
    // Taking commands and someone spoke, but no words came out: the short "didn't catch that" sound, so
    // a command that didn't register isn't met with silence. Asleep, nothing.
    onUnclear: () => {
      if (this.listening && !this.asleep && !this.dictating && !this.speaker.busy) earcons.unknown();
    },
    onRunningChange: () => this.emit(),
    onError: (message, fatal) => void this.onEngineError(message, fatal),
    onInfo: (message) => {
      if (message.startsWith("Speech: ")) {
        this.engineLabel = message.slice("Speech: ".length).replace(/^Chrome speech/, "Chrome");
        this.emit();
        return;
      }
      // Restarts (e.g. after a settings change) repeat the same notes; show each once.
      if (message !== this.lastInfo) this.out.log("info", message);
      this.lastInfo = message;
    },
  };

  /** Asked to by voice ("use Whisper" while it isn't listening yet): load the chosen model now. */
  retryModel() {
    this.parakeetRetryAt = 0;
    if (this.wantListening && this.wantsParakeet() && !this.parakeet) void this.loadParakeet();
  }

  /** The model recognizer being downloaded or loaded ("Whisper", "Parakeet"). */
  private loadingName(): string {
    const kind = this.settings.recognizer;
    return kind === "chrome" ? "Model" : RECOGNIZER_NAMES[kind];
  }

  /** A model recognizer (Parakeet, Whisper or Cohere) is chosen, and it speaks the language. */
  private wantsParakeet(): boolean {
    const kind = this.settings.recognizer;
    return kind !== "chrome" && !!modelFor(kind, this.settings.lang);
  }

  /**
   * Loads Parakeet (downloading it the first time) while Chrome's recognizer listens, then swaps it in.
   * Its libraries are a separate module, loaded only here.
   */
  private async loadParakeet() {
    if (this.parakeet || this.parakeetLoading || Date.now() < this.parakeetRetryAt) return;
    const lang = this.settings.lang;
    const kind = this.settings.recognizer as ModelRecognizer;
    const name = RECOGNIZER_NAMES[kind];
    this.parakeetLoading = true;
    this.parakeetProgress = "loading";
    this.emit();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const mod = await loadModule<typeof ParakeetModule>("voice/parakeet.js");
      const engine = await mod.createParakeetEngine(lang, this.callbacks, {
        kind,
        // Asleep, Navi only needs finished phrases (to catch its name): no live captions to compute.
        live: () => this.dictating || this.session.current === "awake",
        deviceId: () => this.settings.micDeviceId,
        fake: this.fakeParakeet,
      });
      // Downloaded once; after that it only loads (a few seconds onto the graphics chip).
      const doneKey = `parakeetDownloaded:${modelFor(kind, lang)}`;
      // (This page has no chrome.storage: its own localStorage, which lasts as long as the extension.)
      const downloaded = remembered(doneKey);
      let noted = false;
      timer = setTimeout(() => {
        noted = true;
        this.out.log(
          "info",
          downloaded
            ? `Loading ${name} (already downloaded). Chrome's recognizer listens until it's ready.`
            : `Downloading ${name} (once, about ${engine.downloadGb} GB). Chrome's recognizer listens until it's ready.`,
        );
        // Only a real download is worth saying aloud: it takes a while.
        if (!downloaded) void this.speaker.say(`Downloading ${name} once. Chrome's recognizer hears you until it's ready.`).catch(() => undefined);
      }, 1500);
      let shown = -1;
      await engine.load((loaded, total) => {
        const pct = total ? Math.floor((loaded / total) * 100) : 0;
        if (pct === shown) return;
        shown = pct;
        this.parakeetProgress = `${pct}%`;
        this.emit();
      });
      remember(doneKey);
      if (!this.wantsParakeet() || this.settings.recognizer !== kind || this.settings.lang !== lang) return engine.dispose();
      this.parakeet = engine;
      if (noted) {
        this.out.log("info", `${name} is ready, and listening from now on.`);
        // Said too: someone who switched by voice may not be looking.
        void this.speaker.say(`${name} is ready.`).catch(() => undefined);
      }
      // Swap it in for Chrome's recognizer (after any dictation in progress).
      if (this.wantListening && !this.dictating) void this.start();
    } catch (err) {
      this.parakeetRetryAt = Date.now() + PARAKEET_RETRY_MS;
      const why = err instanceof Error ? err.message : String(err);
      this.out.log("error", `${name} couldn't load (${why}), so Chrome's recognizer is listening. Navi tries again later.`);
    } finally {
      clearTimeout(timer);
      this.parakeetLoading = false;
      this.parakeetProgress = "";
      this.emit();
    }
  }

  private chromeEngine(): SpeechEngine {
    // No word boosting: it made Chrome "hear" boosted words in background noise.
    return new WebSpeechEngine(
      { lang: this.settings.lang, deviceId: this.settings.micDeviceId, endOfPhraseMs: (text, finished) => this.phraseEndMs(text, finished) },
      this.callbacks,
    );
  }

  /**
   * How long to wait for more words after Chrome finishes a piece of a phrase: a moment if it's already
   * a whole command ("close tab"), longer if not ("search for", "8"), longest while dictating a message.
   * Words Chrome holds without finishing wait longer, but a whole command still runs after half a second.
   */
  private phraseEndMs(text: string, finished: boolean): number {
    if (this.dictating) return finished ? 900 : STALL_MS;
    const command = this.session.withoutName(text);
    const whole = !!command && isWholeCommand(command);
    if (finished) return whole ? 200 : command && isCommandStart(command) ? COMMAND_START_MS : PHRASE_END_MS;
    return whole ? HELD_COMMAND_MS : STALL_MS;
  }

  private async onEngineError(message: string, fatal: boolean) {
    if (!fatal) {
      this.out.log("error", message);
      this.emit();
      return;
    }
    // Parakeet stopped working (not a blocked mic, which Chrome's recognizer can't fix): Chrome's takes over.
    if (this.parakeet && this.engine === this.parakeet && !/microphone access is blocked/i.test(message)) {
      // Too slow won't get better by itself: not again until the setting is chosen again.
      const tooSlow = /too slow/i.test(message);
      const name = this.parakeet.name;
      this.out.log(
        "error",
        `${message}. Chrome's recognizer is listening instead; ${tooSlow ? `say “use ${name}” to try it again` : `Navi tries ${name} again later`}.`,
      );
      this.parakeet.dispose();
      this.parakeet = null;
      this.parakeetRetryAt = tooSlow ? Infinity : Date.now() + PARAKEET_RETRY_MS;
      void this.start();
      return;
    }
    this.engine = null;
    // The mic works but Chrome won't recognize speech in a background page (Chrome before ~150).
    this.micError =
      /microphone access is blocked/i.test(message) && (await micGranted())
        ? "This version of Chrome can't listen in the background. Update Chrome."
        : message;
    // A setup step, not an error: the panel and setup page show it with a download button.
    if (this.micError !== SPEECH_NOT_DOWNLOADED) this.out.log("error", this.micError);
    this.emit();
  }

  private async start() {
    this.micError = "";
    this.wantListening = true;
    const generation = ++this.listenGeneration;
    this.engine?.stop();
    this.engine = null;
    const parakeet = this.wantsParakeet() ? this.parakeet : null;
    const chosen = this.settings.recognizer;
    if (chosen !== "chrome" && !modelFor(chosen, this.settings.lang)) {
      this.callbacks.onInfo?.(`${RECOGNIZER_NAMES[chosen]} doesn't recognize ${this.settings.lang}, so Chrome's recognizer is listening.`);
    }
    // Chosen but not loaded yet: load it while Chrome's recognizer listens.
    if (this.wantsParakeet() && !parakeet) void this.loadParakeet();
    if (!parakeet && !speechSupported()) {
      this.micError = "Speech recognition isn't available in this browser.";
      this.out.log("error", this.micError);
      this.emit();
      return;
    }
    const next = parakeet ?? this.chromeEngine();
    this.engine = next;
    await next.start();
    // A newer start or a stop happened meanwhile: never leave two recognizers running.
    if (generation !== this.listenGeneration) {
      next.stop();
      return;
    }
    void this.checkMic();
    // Load Navi's voice now, so the first reply isn't in the fallback voice while it loads.
    if (naviVoiceOf(this.settings)) void this.speaker.prepareVoice().catch(() => undefined);
    this.emit();
  }

  /**
   * A Bluetooth headset's mic (AirPods and the like) records at phone-call quality, and both recognizers
   * mishear it badly: say so once per mic, with the fix.
   */
  private async checkMic() {
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
    const inputs = devices.filter((d) => d.kind === "audioinput");
    const mic = inputs.find((d) => d.deviceId === (this.settings.micDeviceId || "default")) ?? inputs[0];
    const label = mic?.label ?? "";
    if (!label || label === this.micWarned || !isHeadsetMic(label)) return;
    this.micWarned = label;
    const other = inputs.find((d) => d.deviceId !== "default" && d.deviceId !== "communications" && !isHeadsetMic(d.label));
    // Short and passing: a note under the caption for a few seconds, and one spoken line.
    this.notice = `Headset mics like AirPods can make Navi mishear you. ${other ? `“${other.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, "")}”` : "A built-in or USB mic"} works better (Settings → Listening).`;
    this.noticeAt = Date.now();
    this.emit();
    void this.speaker.say("Heads up: headset mics like AirPods can make me mishear you.").catch(() => undefined);
  }

  private stop() {
    this.once = null;
    this.wantListening = false;
    this.listenGeneration++;
    this.engine?.stop();
    this.engine = null;
    this.out.interim("");
    this.emit();
  }
}

async function micGranted(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state === "granted";
  } catch {
    return false;
  }
}

/** A note kept between runs (in this page's localStorage), e.g. that a model has been downloaded. */
export function remembered(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

export function remember(key: string) {
  try {
    localStorage.setItem(key, "1");
  } catch {
    // Not kept: the next load just says "Downloading" again.
  }
}

/** A Bluetooth headset's mic, by the name the system gives it ("Headset (AirPods Pro Hands-Free AG Audio)"). */
export function isHeadsetMic(label: string): boolean {
  return /hands-?free|airpods|bluetooth|\bbt\b|galaxy buds|pixel buds|\bbuds\b|beats|jabra|bose|wh-1000|wf-1000|headset/i.test(label) && !/\busb\b/i.test(label);
}
