// Fast path: turns common spoken commands into actions with no AI call, so they
// feel instant. Anything this doesn't recognize goes to the AI agent.

import { keyDistance, soundKey, soundsClose, soundsLike } from "./sounds-like";
import type { EditAction, Key, MediaAction, ScrollAmount, ScrollDirection, StructureAction, StructureKind } from "./protocol";
import { NUMBER_PATTERN, parseNumber } from "./numbers";
import { SEARCH_ENGINES, resolveSite, searchUrl } from "./sites";

export type Intent =
  | { type: "stop" }
  | { type: "sleep" }
  /** Completely off: no mic until turned on again (the mic button or the shortcut). */
  | { type: "turnOff" }
  | { type: "help" }
  | { type: "scroll"; direction: ScrollDirection; amount: ScrollAmount }
  | { type: "back" }
  | { type: "forward" }
  | { type: "reload" }
  | { type: "newTab" }
  /** `index`: the third tab, not the one in front. */
  | { type: "closeTab"; index?: number }
  | { type: "closeNamedTab"; query: string; saidTab: boolean }
  | { type: "nextTab" }
  | { type: "prevTab" }
  | { type: "reopenTab" }
  | { type: "switchTab"; index?: number; query?: string }
  | { type: "listTabs" }
  | { type: "open"; url: string; newTab: boolean; label: string; newWindow?: boolean }
  /** Moves the current tab into a new window, or into the user's other window. */
  | { type: "moveTab"; to: "new" | "other" }
  | { type: "search"; url: string; query: string; engine: string; newTab: boolean; onSite?: boolean }
  | { type: "siteSearch"; query: string }
  | { type: "clickNumber"; n: number }
  | { type: "clickText"; text: string }
  | { type: "showNumbers" }
  | { type: "hideNumbers" }
  | { type: "type"; text: string; target?: number; submit: boolean }
  | { type: "pressKey"; key: Key }
  | { type: "media"; action: MediaAction; seconds?: number; volume?: number }
  | { type: "zoom"; direction: "in" | "out" | "reset" }
  | { type: "muteTab"; muted: boolean }
  | { type: "readPage" }
  | { type: "whereAmI" }
  /** What's on the screen, described for someone who can't see it. */
  | { type: "describeScreen" }
  | { type: "openSettings" }
  /** Opens the speech check, which finds the recognizer that hears the user best. */
  | { type: "speechCheck" }
  /** The spoken tour of Navi. */
  | { type: "tutorial" }
  /** Never fall asleep on its own (or do again). */
  | { type: "stayAwake"; on: boolean }
  /** When Chrome opens: start asleep, listening for "wake up" (or start off). */
  | { type: "startOnLaunch"; on: boolean }
  /** Turn Navi on (said through push to talk, or typed, while it's off). */
  | { type: "turnOn" }
  /** Wake up (said through push to talk, or typed; spoken while on, waking is handled before commands). */
  | { type: "wake" }
  /** Chrome's keyboard shortcut settings (to change push to talk's key). */
  | { type: "shortcuts" }
  /** Navi's side panel. */
  | { type: "panel"; open: boolean }
  | { type: "showGrid" }
  | { type: "hideGrid" }
  | { type: "repeat" }
  /** "That's not what I said": the last spoken command is marked misheard in the usage log. */
  | { type: "misheard" }
  /** "Undo that", "put it back": whatever Navi's last command changed. ("Undo" alone may be about typing.) */
  | { type: "undoLast" }
  /** "What did you hear?": exactly what the recognizer wrote down last time. */
  | { type: "whatHeard" }
  /** Moving through the page's structure, as screen reader users do: "next heading", "list links", "go to the email field". */
  | { type: "structure"; what: StructureKind; action: StructureAction; name?: string }
  /** A helper's question: read it out, answer it (an option by number, or in the user's words), or cancel it. */
  | { type: "helperQuestion"; action: "read" | "answer" | "cancel"; helper?: number; option?: number; text?: string }
  /** Which recognizer hears: switch ("use Parakeet"), or say which one is on. */
  | { type: "recognizer"; to?: "chrome" | "parakeet" | "whisper" | "cohere" }
  /** Where Navi's own voice runs: the processor (always right) or the graphics chip (garbled on some). */
  | { type: "voiceChip"; to: "processor" | "graphics" }
  /** Navi Free or Pro; no `to`: which one is on. */
  | { type: "aiMode"; to?: "free" | "pro" }
  /** Moving the mouse onto something (menus that open on hover): by flag number or by name. */
  | { type: "hover"; n?: number; text?: string }
  | { type: "ack"; reply?: string }
  /** `orVideo`: "slow down", which means the video when one is playing (or sped up), else Navi's voice. */
  | { type: "voice"; change: "louder" | "quieter" | "faster" | "slower"; orVideo?: boolean }
  | { type: "autoScroll"; action: "start" | "stop" | "faster" | "slower" }
  | { type: "fasterSlower"; direction: "faster" | "slower" }
  | { type: "siteHome" }
  | { type: "backN"; times: number }
  | { type: "nextPage" }
  | { type: "newWindow" }
  | { type: "closeOtherTabs" }
  | { type: "duplicateTab" }
  | { type: "pinTab"; pinned: boolean }
  | { type: "switchBack" }
  | { type: "find"; text?: string }
  | { type: "edit"; action: EditAction; count?: number }
  | { type: "print" }
  | { type: "time" }
  | { type: "date" }
  /** Threads: separate conversations, each with its own feed and AI context. */
  | { type: "newThread"; title?: string }
  | { type: "switchThread"; name: string }
  | { type: "listThreads" }
  | { type: "renameThread"; title: string }
  /** Navi works only in this window (on), or in whichever window the user is using (off). */
  | { type: "pinWindow"; on: boolean }
  /** Helpers: background agents the AI started. "Stop everything" stops them and the command running now. */
  /** Stop helpers: one (`id`), all of them, or everything (the command running now too). */
  | { type: "stopHelpers"; everything: boolean; id?: number }
  | { type: "listHelpers" };

/**
 * Commands understood while the mouse grid is showing. Cells are keypad numbers 1-9,
 * one per level: zoom [5, 3] goes into block 5, then block 3 inside it.
 */
export type GridCommand =
  | { type: "zoom"; cells: number[] }
  /** Clicks the center of the current block, or of the block the cells lead to. */
  | { type: "click" | "doubleClick" | "rightClick"; cells?: number[] }
  | { type: "back" }
  | { type: "hide" }
  | { type: "show" };

const LEADING_FILLER =
  /^(?:(?:ok(?:ay)?|hey|so|um+|uh+|please|now|and|then|alright|all right|can you|could you|would you|will you|i want to|i'd like to|i would like to|let's|lets|go ahead and|just)\s+)+(?!(?:go home|live here|work here|stay here)$)/;
const TRAILING_FILLER = /\s+(?:please|for me|now|thanks|thank you)$/;

export function normalize(text: string): string {
  let t = text
    .toLowerCase()
    .replace(/[“”"]/g, "")
    // Curly apostrophes (Whisper writes "what’s"), and a dash a recognizer leaves at either end ("- stop").
    .replace(/[‘’ʼ]/g, "'")
    .replace(/^[\s\-–—]+|[\s\-–—]+$/g, "")
    .replace(/[.!?,;]+$/g, "")
    .replace(/,/g, "")
    .replace(/\s+/g, " ")
    .trim();
  let prev = "";
  while (prev !== t) {
    prev = t;
    t = t.replace(LEADING_FILLER, "").replace(TRAILING_FILLER, "").trim();
  }
  return t;
}

export interface WakeWords {
  /** The name itself: "Navi, scroll down" works without "hey". */
  exact: string[];
  /** Likely mishearings ("navy"): only count after "hey"/"ok", since they're real words. */
  misheard: string[];
}

/**
 * Finds the wake name at the start of an utterance and strips it ("hey navi, scroll down").
 * `lenient` (used while asleep) also accepts up to three stray words before it, which speech
 * engines often add ("uh tiktok Navi open…").
 */
export function stripWakePhrase(text: string, words: WakeWords, lenient = false): { woke: boolean; rest: string } {
  const lower = text.toLowerCase().trim();
  // Recognizers that punctuate write "Hey, Navi. Open YouTube."
  const lead = lenient ? "^(?:[\\w']+[\\s,.!?]+){0,3}?" : "^";
  const patterns = [
    ...words.exact.map((w) => `${lead}(?:(?:hey|hi|ok(?:ay)?|yo)[\\s,.!]+)?${escapeRegExp(w)}\\b`),
    ...words.misheard.map((w) => `${lead}(?:hey|hi|ok(?:ay)?|yo)[\\s,.!]+${escapeRegExp(w)}\\b`),
  ];
  for (const pattern of patterns) {
    const m = lower.match(new RegExp(`${pattern}[\\s,.!?]*`, "i"));
    if (m) return { woke: true, rest: text.trim().slice(m[0].length).trim() };
  }
  return fuzzyWake(text, words.exact[0] ?? "", lenient ? 3 : 0);
}

const GREETINGS = new Set(["hey", "hi", "ok", "okay", "yo", "hay", "a"]);

/**
 * "Hey" followed by a word that sounds close to the name ("hey navvy", "hey novy", "hey nabi"),
 * or the two run together ("heynavi"). Requiring the greeting keeps ordinary words from waking Navi.
 */
function fuzzyWake(text: string, name: string, maxLead: number): { woke: boolean; rest: string } {
  const words = text.trim().split(/\s+/);
  const bare = (w: string) => w.toLowerCase().replace(/[^a-z']/g, "");
  for (let i = 0; i <= maxLead && i < words.length; i++) {
    const word = bare(words[i]);
    const merged = /^(?:hey|hay|hi|a)(.+)$/.exec(word);
    if (merged && similarity(merged[1], name) >= 0.75) return { woke: true, rest: words.slice(i + 1).join(" ") };
    const next = i + 1 < words.length ? words[i + 1] : "";
    // Matching by sound only after a real greeting: after "a", everyday words sound alike too ("a knife", "a nap").
    if (GREETINGS.has(word) && next && (similarity(bare(next), name) >= 0.6 || (word !== "a" && soundsLikeName(next, name)))) {
      return { woke: true, rest: words.slice(i + 2).join(" ").replace(/^[,.!?\s]+/, "") };
    }
  }
  return { woke: false, rest: text.trim() };
}

/**
 * A word that sounds like the name, the way recognizers mishear it: the same first and last sounds, at most
 * one sound off, with b and v alike ("nabby", "nervy" for "Navi"; not "Nate" or "Nancy").
 */
function soundsLikeName(word: string, name: string): boolean {
  const key = (w: string) => soundKey(w).replace(/P/g, "F");
  const a = key(word);
  const b = key(name);
  if (a.length < 2 || a[0] !== b[0] || a.at(-1) !== b.at(-1)) return false;
  return keyDistance(a, b) <= 1;
}

/** Spellings speech engines produce for a wake name ("Navi" -> "navy", "navie"...). */
export function wakeAliases(name: string): WakeWords {
  const n = name.trim().toLowerCase();
  const misheard =
    n === "navi"
      ? ["navy", "navie", "navvy", "nabi", "nav e", "nave", "novi", "nobby", "knavey", "havi", "havey", "nevi", "nah v", "navigate", "navigation", "navigators"]
      : [];
  // "Navigator", Navi's full name, is a dictionary word, so recognizers write it down reliably.
  const exact = n === "navi" ? [n, "navigator"] : [n];
  return { exact, misheard: misheard.sort((a, b) => b.length - a.length) };
}

/** "trip planning" -> "Trip planning". */
function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Verbs that open a site in a new tab (the others, like "go to", navigate the current one). */
const OPENS_NEW_TAB = /^(?:open|launch|pull up|bring up)$/;
const N = NUMBER_PATTERN;
const ENGINE_NAMES = Object.keys(SEARCH_ENGINES)
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join("|");

/** What follows "search" in talk, not a thing to look up ("search it", "google him"). */
const NOT_A_QUERY = /^(?:it|that|this|him|her|them|there|again|something|something else|(?:it|him|her) up|(?:the )?(?:web|internet)|bar|box|button|results|search)$| (?:i mean|no wait|no sorry|sorry i meant) /;
/** "…in the bird guide", "…in my notes": a place to look that isn't the web, so the AI finds it. */
const IN_ITS_PLACE = / (?:in|on|from) (?:the|this|my|their|our) (?:\w+ ){0,2}(?:guide|app|menu|list|catalog(?:ue)?|library|dictionary|directory|database|section|archive|book|inbox|e-?mails?|notes|calendar|contacts|documents?|files?|sheet|table|index|glossary)$/;
type Rule = [RegExp, (m: RegExpMatchArray) => Intent | null];

/** How people name the parts of a page they move through. */
const STRUCTURE_WORDS =
  "headings?|sections? headings?|links?|form fields?|fields?|text (?:boxes|box|fields?)|boxes|box|inputs?|buttons?|landmarks?|regions?";
function structureKind(word: string): StructureKind {
  if (/heading|section/.test(word)) return "heading";
  if (/link/.test(word)) return "link";
  if (/button/.test(word)) return "button";
  if (/landmark|region/.test(word)) return "landmark";
  return "field";
}

const RULES: Rule[] = [
  [/^(?:stop|cancel|never ?mind|shut up|be quiet|quiet|stop talking|stop reading|hush|silence|wait|hold on|hang on|one sec(?:ond)?|shh+|enough|forget it|scratch that|stop it|stop that)$/, () => ({ type: "stop" })],
  [/^(?:stop|pause|quit) (?:the )?(?:auto ?)?scroll(?:ing)?$/, () => ({ type: "autoScroll", action: "stop" })],

  // Moving through the page's structure (for people who can't see it): headings, links, fields, buttons, regions
  // ("Next, the heading": Whisper hears a pause after "next" as a comma.)
  [new RegExp(`^(?:go to |jump to |move to |skip to )?(?:the )?(next|previous|prev|last|first) (?:the )?(${STRUCTURE_WORDS})$`), (m) => ({
    type: "structure",
    what: structureKind(m[2]),
    action: m[1] === "prev" ? "previous" : (m[1] as StructureAction),
  })],
  [/^(?:go|skip|jump|move) to (?:the )?main(?: content| part)?$|^skip to (?:the )?content$/, () => ({ type: "structure", what: "landmark", action: "jump", name: "main" })],
  [new RegExp(`^(?:list|read(?: out)?|read me|show me|tell me|what are|which are)(?: all)? (?:the |all the )?(${STRUCTURE_WORDS})(?: on (?:the |this )?page)?$|^what (${STRUCTURE_WORDS}) are (?:there|on (?:the |this )?page)$|^show (?:me )?(?:the |all the )?(headings)$`), (m) => ({
    type: "structure",
    what: structureKind(m[1] ?? m[2] ?? m[3]),
    action: "list",
  })],
  [/^read (?:this|the|that) (?:section|part)$|^read from here$/, () => ({ type: "structure", what: "heading", action: "readSection" })],
  [/^(?:go|jump|skip|move) to (?:the )?(.+?) (heading|section|link|field|box|button|region)$/, (m) =>
    /^(?:next|previous|first|last|main)$/.test(m[1]) ? null : { type: "structure", what: structureKind(m[2]), action: "jump", name: m[1] }],

  // Answering a helper's question
  [/^what (?:does|do) (?:the )?helpers? (?:want|need|ask)$|^what(?:'s| is) (?:the )?(?:helper'?s? )?question$|^(?:read|repeat) (?:the )?(?:helper'?s? )?question$|^what is (?:the )?helper asking$/, () => ({
    type: "helperQuestion",
    action: "read",
  })],
  [new RegExp(`^(?:helper ${N},? )?(?:pick |choose |go with |answer )?(?:option|choice) ${N}$`), (m) => {
    const option = parseNumber(m[2]);
    return option === null ? null : { type: "helperQuestion", action: "answer", option, helper: m[1] ? (parseNumber(m[1]) ?? undefined) : undefined };
  }],
  [/^(?:the )?(first|second|third|fourth) (?:one|option)$/, (m) => ({
    type: "helperQuestion",
    action: "answer",
    option: ["first", "second", "third", "fourth"].indexOf(m[1]) + 1,
  })],
  [new RegExp(`^(?:tell (?:the )?helper(?: ${N})?(?: that)?|the answer is|other(?! (?:tabs?|windows?|threads?|pages?|side|than|people|stuff)\\b))[,:]? (.+)$`), (m) => ({
    type: "helperQuestion",
    action: "answer",
    text: m[2],
    helper: m[1] ? (parseNumber(m[1]) ?? undefined) : undefined,
  })],
  [/^(?:cancel|skip|ignore|dismiss|never ?mind)(?: the)? (?:helper'?s? )?question$/, () => ({ type: "helperQuestion", action: "cancel" })],

  // Which recognizer hears
  [/^(?:use|switch to|try|turn on)(?: the)? (?:parakeet|para keet|parakeets?)(?: recogni[sz]er| speech recognition)?$/, () => ({ type: "recognizer", to: "parakeet" })],
  [/^(?:use|switch to|try|turn on)(?: the)? (?:whisper|whisperer|whispers)(?: recogni[sz]er| speech recognition)?$/, () => ({ type: "recognizer", to: "whisper" })],
  // "Cohere" (co-HEER) comes back as "co here", "cohear", "coherent"…
  [/^(?:use|switch to|try|turn on)(?: the)? (?:cohere|co-? ?here|co-? ?hear|cohear|coheer|coherent|cohere transcribe)(?: recogni[sz]er| speech recognition)?$/, () => ({ type: "recognizer", to: "cohere" })],
  [/^(?:use|switch to|switch back to|go back to(?= .*(?:recogni|speech))|try)(?: the)? chrome(?:'s|s)?(?: own)?(?: recogni[sz]er| speech recognition| speech)?$/, () => ({ type: "recognizer", to: "chrome" })],
  // Navi's voice garbled (a graphics-chip bug): back to the processor, where it always sounds right.
  [/^(?:your |the |navi'?s )?voice (?:sounds |is )(?:garbled|broken|distorted|weird|wrong|messed up|scrambled|robotic)$|^(?:run|put|move|switch) (?:your|the|navi'?s) voice (?:on|to) the (?:processor|cpu)$|^use the (?:processor|cpu) for (?:your|the|navi'?s) voice$/, () => ({ type: "voiceChip", to: "processor" })],
  [/^(?:switch|change|go|move|upgrade)(?: navi)? (?:to|over to) (?:navi )?pro(?: mode)?$|^(?:use|turn on|start|enable) (?:navi )?pro(?: mode)?$|^(?:switch|change|go)(?: navi)? to (?:the )?paid (?:mode|version|one)$/, () => ({ type: "aiMode", to: "pro" })],
  [/^(?:switch|change|go|move)(?: navi)? (?:back )?(?:to|over to) (?:navi )?free(?: mode)?$|^(?:use|turn on|start|enable) (?:navi )?free(?: mode)?$|^(?:turn off|stop using|disable) (?:navi )?pro(?: mode)?$/, () => ({ type: "aiMode", to: "free" })],
  [/^(?:am i|are you|is navi|are we)(?: (?:on|in|using))? (?:navi )?(?:free|pro)(?: mode)? or (?:navi )?(?:free|pro)(?: mode)?$|^(?:which|what) (?:ai )?(?:mode|plan|version) (?:am i|are you|is navi|are we)(?: (?:on|in|using))?$|^(?:am i|are you|is navi)(?: (?:on|in|using))? (?:navi )?(?:free|pro)(?: mode)?$/, () => ({ type: "aiMode" })],
  [/^(?:run|put|move|switch) (?:your|the|navi'?s) voice (?:on|to) the (?:graphics chip|graphics card|gpu)$|^use the (?:graphics chip|graphics card|gpu) for (?:your|the|navi'?s) voice$/, () => ({ type: "voiceChip", to: "graphics" })],
  [/^(?:which|what) (?:recogni[sz]er|speech recognition)(?: are you using| is (?:on|listening)| do you use)?$/, () => ({ type: "recognizer" })],

  // Talking with Navi
  [/^(?:no )?(?:that'?s|that is|that was) not what i said$|^(?:no )?you (?:misheard(?: me| that)?|heard (?:me|that) wrong)$|^(?:you )?misheard(?: me)?$|^wrong command$/, () => ({ type: "misheard" })],
  [/^what did you (?:just )?hear(?: me say)?$|^what did you think i said$/, () => ({ type: "whatHeard" })],
  [/^(?:what did you (?:just )?say|say (?:that|it) again|repeat (?:that|it|yourself|what you said)?|come again|pardon(?: me)?|sorry what|what was that|huh|i didn'?t (?:catch|hear) (?:that|you))$/, () => ({ type: "repeat" })],
  [/^(?:thanks?|thank you|thanks navi|got it|ok(?:ay)? thanks|perfect|cool|nice|great|awesome|good job|sounds good)$/, () => ({ type: "ack" })],
  [/^(?:are you (?:there|awake|listening|on)|you there|hello|hi|hey|can you hear me)$/, () => ({ type: "ack", reply: "I'm here." })],

  // Navi itself: staying awake, starting with Chrome, shortcuts, its panel (before "switch to …" means a tab)
  [/^(?:please )?(?:stay|keep) (?:awake|on|listening)(?: (?:all the time|until i say so|from now on))?$|^(?:don'?t|do not|never) (?:go to sleep|fall asleep|sleep)(?: on (?:me|your own))?$|^(?:turn on |use |switch to |go to )?(?:open (?:mic|mike|microphone)|stay awake|caffeine)(?: mode)?(?: on)?$|^(?:turn|switch) (?:on )?stay awake(?: on)?$|^no sleeping$/, () => ({ type: "stayAwake", on: true })],
  [/^(?:you can |go ahead and )?(?:fall asleep|sleep|go to sleep) (?:again )?(?:when i'?m (?:quiet|idle|not talking|done)|on your own|by yourself|after a while)$|^(?:stop|quit) (?:staying awake|being awake|keeping awake)$|^(?:turn |switch )?(?:off )?(?:stay awake|open (?:mic|mike|microphone)|caffeine)(?: mode)? off$|^(?:turn|switch) off (?:stay awake|open (?:mic|mike|microphone)|caffeine)(?: mode)?$|^(?:don'?t|do not) stay awake$/, () => ({ type: "stayAwake", on: false })],
  [/^(?:always )?(?:start|turn on|listen|be on|wake up|start listening|listen for wake up|start asleep)(?: (?:automatically|by itself|on your own))? (?:when|whenever|as soon as) (?:i open |i start )?chrome (?:opens|starts|launches|is opened|starts up)?$|^(?:start|turn on|launch) (?:navi )?(?:with chrome|at startup|on startup|when chrome opens)$|^start asleep(?: when chrome opens)?$/, () => ({ type: "startOnLaunch", on: true })],
  [/^(?:start|stay|be) off (?:when|whenever) (?:i open |i start )?chrome (?:opens|starts|launches|is opened|starts up)?$|^(?:don'?t|do not|never) (?:start|turn on|listen|launch|start listening)(?: (?:automatically|by itself|on your own))? (?:when|whenever) (?:i open |i start )?chrome (?:opens|starts|launches|is opened|starts up)?$|^(?:don'?t|do not|never) (?:start|launch) (?:navi )?(?:with chrome|at startup|on startup)$|^start off$/, () => ({ type: "startOnLaunch", on: false })],
  [/^(?:turn (?:yourself |navi |the mic |the microphone )?on|turn on (?:navi|the mic|the microphone|listening)|(?:navi|mic|microphone) on|start listening)$/, () => ({ type: "turnOn" })],
  [/^(?:(?:hey|hi|ok(?:ay)?|yo)[\s,]+)?(?:wakey wakey|wake ?ups?|wake)(?:[\s,]+(?:navi|navy|navigator))?$/, () => ({ type: "wake" })],
  [/^(?:change|set|edit|open|show)(?: the| my| your)? (?:keyboard |push to talk |talk )?(?:shortcuts?|hotkeys?|key ?binds?|keys?)$|^keyboard shortcuts$/, () => ({ type: "shortcuts" })],
  [/^(?:open|show|bring up|pull up|display)(?: me)?(?: the| your| navi'?s)? (?:side ?panel|sidebar|side bar|panel)$|^(?:open|show) (?:navi'?s|the navi) (?:panel|sidebar)$/, () => ({ type: "panel", open: true })],
  [/^(?:close|hide|dismiss|put away)(?: the| your| navi'?s)? (?:side ?panel|sidebar|side bar|panel)$/, () => ({ type: "panel", open: false })],
  [/^(?:(?:talk|speak) (?:louder|up)|louder|speak up)$/, () => ({ type: "voice", change: "louder" })],
  [/^(?:(?:talk|speak) (?:quieter|softer|more quietly)|quieter|softer|not so loud|too loud)$/, () => ({ type: "voice", change: "quieter" })],
  [/^(?:talk|speak) (?:faster|quicker)$/, () => ({ type: "voice", change: "faster" })],
  [/^(?:talk|speak) (?:slower|more slowly)$|^slow down talking$/, () => ({ type: "voice", change: "slower" })],
  [/^slow down$/, () => ({ type: "voice", change: "slower", orVideo: true })],
  [/^what(?:'s| is) the time$|^what time is it$/, () => ({ type: "time" })],
  [/^what(?:'s| is) (?:the date|today'?s date)$|^what day is (?:it|today)$/, () => ({ type: "date" })],
  // Off, not asleep: the mic goes off until turned on again.
  [/^(?:turn (?:yourself |navi |the mic |the microphone )?off|turn off (?:navi|the mic|the microphone|listening)|(?:navi|mic|microphone) off|shut (?:yourself )?down)$/, () => ({ type: "turnOff" })],

  // Threads ("new thread about trip planning", "go back to the shopping thread", "previous thread")
  [/^(?:start |open |make |create |begin )?(?:a )?(?:new|fresh|separate) (?:thread|conversation|conversaton|converstion|convo|chat)(?: (?:about|for|on|called|named) (.+))?$/, (m) => ({
    type: "newThread",
    title: m[1] ? titleCase(m[1]) : undefined,
  })],
  [/^(?:clear|reset) (?:the |this |my )?(?:chat|conversation)$/, () => ({ type: "newThread" })],
  [/^(?:(?:go |switch |jump |move )?back to|switch to|go to|change to|return to|jump to|open|resume) (?:the |my )?(.+?) (?:thread|conversation|chat)$/, (m) => /^(?:open|go to|jump to) .* chat$/.test(m[0]) || m[1] === "the" ? null : ({ type: "switchThread", name: m[1] })],
  [/^(?:(?:go )?back to|switch to|go to|open|resume) (?:thread|conversation|chat) (?!with |g ?p ?t\b)(?:number )?(.+)$/, (m) => ({ type: "switchThread", name: m[1] })],
  [/^(?:the )?(previous|last|other) (?:thread|conversation|chat)$/, (m) => ({ type: "switchThread", name: m[1] })],
  [/^(?:list|show)(?: me)? (?:my |the |all )?(?:my )?(?:threads|conversations|chats)$|^what (?:threads|conversations|chats) (?:do i have|are there)$|^which (?:threads|conversations) do i have$/, () => ({ type: "listThreads" })],
  [/^(?:rename|call|name) (?:this|the) (?:thread|conversation|chat)(?: to)? (.+)$/, (m) => ({ type: "renameThread", title: titleCase(m[1]) })],

  // Helpers (background agents the AI starts)
  [/^(?:stop|cancel|end|kill) (?:all (?:of )?)?(?:the |my )?(?:helpers?|helper agents?|background (?:tasks?|agents?))$/, () => ({ type: "stopHelpers", everything: false })],
  [/^(?:stop|cancel) (?:everything|it all|all of it)$/, () => ({ type: "stopHelpers", everything: true })],
  [new RegExp(`^(?:stop|cancel|end|kill) (?:the )?helper (?:number )?(${NUMBER_PATTERN})$`), (m) => {
    const id = parseNumber(m[1]);
    return id === null ? null : { type: "stopHelpers", everything: false, id };
  }],
  [/^(?:how are|what are) (?:the |my )?helpers? doing$|^(?:helper|helpers) status$|^check on (?:the |my )?helpers$|^(?:are )?(?:the |my )?helpers? (?:done|finished)$/, () => ({ type: "listHelpers" })],

  // Navi's window ("pin navi to this window": Navi keeps working there while you use another one)
  // Recognizers often hear "pin" as "pen", "been", "ping"...; plain phrasings ("stay in this window") avoid the word.
  [/^(?:pin|pen|pinned|ping|penn|bin|been|pim|keep|lock|stick|stay|attach) (?:navi |navy |yourself |you )?(?:to |in |on |with |at )?(?:this|the current|my current|the) window$|^(?:pin|pen|pinned|ping|been|bin) (?:navi|navy|yourself|you|it) (?:here|to this(?: one)?)$|^(?:make|set) this (?:window )?(?:the |my )?navi(?:'s)? window$|^(?:(?:navi|navy|you) )?(?:work|stay|live) (?:in |on )?this window(?: only)?$|^(?:navi|navy) (?:work|stay|live) here(?: only)?$|^(?:work|stay) here only$|^use this window(?: for navi)?$|^this window only$|^window (?:pin|lock) on$/, () => ({ type: "pinWindow", on: true })],
  [/^(?:unpin|un pin|on pin|and pin|unpinned|unpen|un pen|unlock|release) (?:navi|navy|yourself|you|(?:this|the|navi'?s) window)$|^(?:navi |navy )?follow me(?: around)?$|^follow (?:my|the) (?:focus|window)$|^(?:stop staying|don't stay|stop working only) in (?:this|that|one) window$|^(?:work|go) (?:in )?(?:any|every|whichever) window$|^any window$|^window (?:pin|lock) off$/, () => ({ type: "pinWindow", on: false })],
  [
    /^(?:go to sleep|go back to sleep|back to sleep|sleep|stop listening|you can stop listening(?: now)?|that's all|that is all|goodbye|good bye|bye|(?:thanks|thank you) that's all|dismiss|pause listening)$/,
    () => ({ type: "sleep" }),
  ],
  [/^(?:help|help me|help please|what can (?:i|you) (?:say|do)|what are the commands|commands)$/, () => ({ type: "help" })],

  // Scrolling
  [/^(?:scroll |go )?(?:to )?(?:the )?(top|bottom)(?: of (?:the )?page)?$/, (m) => ({ type: "scroll", direction: m[1] as ScrollDirection, amount: "page" })],
  [/^scroll (?:all the way )?(?:up|down) to (?:the )?(top|bottom)$/, (m) => ({ type: "scroll", direction: m[1] as ScrollDirection, amount: "page" })],
  [/^page (up|down)$/, (m) => ({ type: "scroll", direction: m[1] as ScrollDirection, amount: "page" })],
  [
    /^(?:scroll|move|go)(?: (up|down|left|right))?(?: (a little|a little bit|a bit|slightly|a lot|way|more|a page|one page|down))?$/,
    (m) => {
      if (m[0].startsWith("go") && !m[1]) return null;
      const size = m[2] ?? "";
      const amount: ScrollAmount = /little|bit|slightly/.test(size) ? "small" : /lot|way/.test(size) ? "large" : "page";
      return { type: "scroll", direction: (m[1] ?? "down") as ScrollDirection, amount };
    },
  ],
  [/^(?:keep scrolling|scroll more|more|keep going|down|lower|go lower|further|further down|continue|next section)$/, () => ({ type: "scroll", direction: "down", amount: "page" })],
  [/^(?:a (?:bit|little) (?:more|further|lower)|little more|bit more)$/, () => ({ type: "scroll", direction: "down", amount: "small" })],
  [/^(?:up|back up|scroll back up|higher|go higher|up top)$/, () => ({ type: "scroll", direction: "up", amount: "page" })],
  [/^(?:up a (?:bit|little)|a (?:bit|little) (?:higher|up))$/, () => ({ type: "scroll", direction: "up", amount: "small" })],
  [/^(?:go (?:back )?to )?(?:the )?(?:beginning|(?<=\b(?:to|the) )start|start(?= of))(?: of (?:the )?page)?$|^(?:go )?back to (?:the )?top(?: of (?:the )?page)?$/, () => ({ type: "scroll", direction: "top", amount: "page" })],
  [/^(?:go to )?(?:the )?end(?: of (?:the )?page)?$/, () => ({ type: "scroll", direction: "bottom", amount: "page" })],
  [/^(?:start|begin|auto) ?scroll(?:ing)?(?: (?:slowly|for me))?$|^scroll (?:slowly|automatically)$|^read mode$/, () => ({ type: "autoScroll", action: "start" })],
  [/^scroll (faster|slower)$/, (m) => ({ type: "autoScroll", action: m[1] as "faster" | "slower" })],
  [/^(faster|slower)$/, (m) => ({ type: "fasterSlower", direction: m[1] as "faster" | "slower" })],

  // Media (before "go back" so "go back 10 seconds" matches here)
  [new RegExp(`^(?:skip|fast forward|jump|go)(?: ahead| forward)?(?: by)? ${N} seconds?$`), (m) => ({ type: "media", action: "forward", seconds: parseNumber(m[1]) ?? 10 })],
  [new RegExp(`^(?:rewind|go back|jump back|back)(?: by)? ${N} seconds?$`), (m) => ({ type: "media", action: "rewind", seconds: parseNumber(m[1]) ?? 10 })],
  // Heard in the speech benchmark through a noisy headset: "give ahead 30 seconds", "kip ahead 30 seconds".
  [new RegExp(`^(?:give|keep|kip|dip)(?: a)? ?(?:ahead|head) ${N} seconds?$`), (m) => ({ type: "media", action: "forward", seconds: parseNumber(m[1]) ?? 10 })],
  [/^(?:skip ahead|fast forward)$/, () => ({ type: "media", action: "forward", seconds: 10 })],
  [/^rewind$/, () => ({ type: "media", action: "rewind", seconds: 10 })],
  [/^(?:play|resume|unpause|keep playing)(?: (?:the )?(?:video|it|this|music))?$/, () => ({ type: "media", action: "play" })],
  [/^(?:pause|stop)(?: (?:the )?(?:video|it|this|music))?$/, () => ({ type: "media", action: "pause" })],
  // How Chrome hears "pause the video" (from real use), and other near sounds ("pulls the video" sounded
  // most like "play the video" by its consonants, the opposite).
  [/^(?:paws|pauses|paused|pause|how'?s|house|pos|pods|pulls|pulse|polls|pours|pas|boss|balls) (?:the |this |that |a )?video$/, () => ({ type: "media", action: "pause" })],
  [/^(?:make it |go )?full ?screen$/, () => ({ type: "media", action: "fullscreen" })],
  [/^(?:exit|leave|close|get out of) (?:the )?full ?screen$/, () => ({ type: "media", action: "exitFullscreen" })],
  [/^(?:speed (?:it |the video )?up|play (?:it )?faster|faster video)$/, () => ({ type: "media", action: "faster" })],
  [/^(?:slow (?:it |the video )?down|play (?:it )?slower|slower video)$/, () => ({ type: "media", action: "slower" })],
  [/^(?:normal|regular) speed$/, () => ({ type: "media", action: "normalSpeed" })],
  // Only phrases that name the volume: "turn it up" or "turn it to 30" depend on what was just said, so
  // the router and AI, which know that, handle them.
  [/^(?:turn (?:the volume|the video) up|volume up|volume app|turn up the (?:volume|video)|(?:raise|increase) the volume|louder video)(?: (?:some )?more| a (?:bit|little)(?: more)?)?$/, () => ({ type: "media", action: "volumeUp" })],
  [/^(?:turn (?:the volume|the video) down|volume down|turn down the (?:volume|video)|(?:lower|decrease|reduce) the volume|quieter video)(?: (?:some )?more| a (?:bit|little)(?: more)?)?$/, () => ({ type: "media", action: "volumeDown" })],
  // "volume 45", "set the volume to 45 percent"
  [new RegExp(`^(?:(?:set|turn|put|change|bring)(?: the)?(?: video)? volume (?:to |at )?|(?:the )?volume (?:to |at )?)${N}(?: ?%| percent)?$`), (m) => {
    // "to"/"for" sound like numbers, but "volume to" alone isn't "volume 2".
    if (/^(?:to|too|for|fore|won|ate)$/.test(m[1])) return null;
    const level = parseNumber(m[1]);
    return level === null || level > 100 ? null : { type: "media", action: "volume", volume: level };
  }],
  [/^(?:restart|replay)(?: (?:the |this )?video)?$|^(?:start (?:it )?over|play (?:it )?from the (?:beginning|start))$/, () => ({ type: "media", action: "restart" })],
  [/^(mute|unmute)(?: it| (?:the |this )?(?:tab|sound|audio|page))?$/, (m) => ({ type: "muteTab", muted: m[1] === "mute" })],
  [/^(mute|unmute) (?:the )?video$/, (m) => ({ type: "media", action: m[1] as MediaAction })],

  // History
  [/^(?:go )?back(?: a page)?$|^(?:(?:go |take me )?(?:back )?to )?(?:the )?(?:previous|last) page$|^(?:go |take me )?back (?:one|a) page$/, () => ({ type: "back" })],
  [new RegExp(`^(?:go )?back ${N} (?:pages|times)$`), (m) => {
    const times = parseNumber(m[1]);
    return times && times > 1 && times < 20 ? { type: "backN", times } : null;
  }],
  [/^(?:go )?(?:to )?(?:the )?home ?page$|^go home$|^home$/, () => ({ type: "siteHome" })],
  [/^(?:go to )?(?:the )?next page(?: of results)?$|^more results$/, () => ({ type: "nextPage" })],
  [/^(?:go )?forward(?: a page)?$/, () => ({ type: "forward" })],
  [/^(?:reload|refresh)(?: (?:the |this )?page)?$/, () => ({ type: "reload" })],

  // Tabs
  [/^(?:open )?(?:a )?new tab$/, () => ({ type: "newTab" })],
  [/^(?:open )?(?:a )?new window$/, () => ({ type: "newWindow" })],
  [/^(?:move|put|send|pop|take|drag|open) (?:this |the |that )?(?:tab|page|site)?(?: out)? (?:in|into|to|in ?to) (?:a |its own )?(?:new|separate|own) window$|^pop (?:this |the )?(?:tab |page )?out$|^(?:open|put) (?:this|it) in (?:a )?new window$/, () => ({ type: "moveTab", to: "new" })],
  [/^(?:move|put|send|take|drag) (?:this |the |that )?(?:tab|page|site)? ?(?:in|into|to|over to|in ?to) (?:the |my )?(?:other|second|first|main|previous|last) window$/, () => ({ type: "moveTab", to: "other" })],
  [/^close (?:all )?(?:the |of the )?other tabs$|^close everything else$|^close (?:all|every|all the|all of the|everything|every tab)(?: tabs?)? (?:except|but|other than) (?:this|the current|the one i'?m on|mine)(?: one| tab| page)?$/, () => ({ type: "closeOtherTabs" })],
  [/^duplicate (?:this |the )?tab$/, () => ({ type: "duplicateTab" })],
  [/^(pin|unpin) (?:this |the )?tab$/, (m) => ({ type: "pinTab", pinned: m[1] === "pin" })],
  [/^(?:go to |switch to )?(?:the )?first tab$/, () => ({ type: "switchTab", index: 1 })],
  [/^(?:go to |switch to )?(?:the )?last tab$/, () => ({ type: "switchTab", index: -1 })],
  [/^switch back$|^(?:the )?other tab$|^(?:go |switch )?back to (?:the )?(?:other|previous|last) tab$/, () => ({ type: "switchBack" })],
  [/^how many tabs(?: do i have)?(?: open)?$/, () => ({ type: "listTabs" })],
  // A word the recognizer tacks on after it ("close this tab and", "close tab but"; bench/asr) isn't a tab's name.
  [/^close (?:this |the |current )?tab(?: (?:and|but|is|it|so|then|now|please|uh|um|okay))?$|^close (?:this|the) page(?: please)?$/, () => ({ type: "closeTab" })],
  [/^(?:go to |switch to )?(?:the )?(?:next|right) tab$/, () => ({ type: "nextTab" })],
  [/^(?:go to |switch to )?(?:the )?(?:previous|left) tab$/, () => ({ type: "prevTab" })],
  [/^(?:reopen|restore|undo close|bring back)(?: (?:the )?(?:last |closed |last closed )?tab)?$/, () => ({ type: "reopenTab" })],
  [new RegExp(`^(?:go to |switch to )?tab (?:number )?${N}$`), (m) => {
    const index = parseNumber(m[1]);
    return index === null ? null : { type: "switchTab", index };
  }],
  // "tab" as recognizers hear it after "switch to" ("switch to top 3", "switch to taba 3"; bench/asr).
  [new RegExp(`^switch to (?:tap|top|taba|tub|tad|tabs) (?:number |of )?${N}$`), (m) => {
    const index = parseNumber(m[1]);
    return index === null ? null : { type: "switchTab", index };
  }],
  [/^(?:switch|go back|jump) to (?:the )?(.+?)(?: tab)?$/, (m) => /^(?:a new|another|other|second|third|fourth|it|that|that page|where .*|what .*|(?:beginning|start) of .*)$/.test(m[1]) ? null : ({ type: "switchTab", query: m[1] })],
  [/^(?:what|which) tabs (?:are|do i have)(?: open)?$|^list (?:my |the )?tabs$|^read (?:me )?(?:my |the )?tabs$|^(?:show|tell) me (?:my |the |all my |what )?tabs(?: i have)?(?: open)?$/, () => ({ type: "listTabs" })],

  // Mouse grid
  [/^(?:show |open |display |turn on )?(?:the )?(?:mouse )?grid(?: on)?$/, () => ({ type: "showGrid" })],
  [/^(?:hide|close|remove|clear|turn off) (?:the )?(?:mouse )?grid$|^(?:the )?(?:mouse )?grid off$/, () => ({ type: "hideGrid" })],

  // Flags: numbered tags on everything clickable ("flags", then "click 12" or just "12")
  [/^(?:(?:show|display|turn on|put up|put on|pop up|bring up|show me) (?:the )?)?(?:flags|numbers|labels|badges)(?: on| please)?$|^(?:show|display) (?:the )?(?:links|hints|buttons)$|^turn (?:the )?flags on$/, () => ({ type: "showNumbers" })],
  [/^(?:hide|remove|clear|turn off|close|no|no more|get rid of|take off|take away) (?:the )?(?:flags|numbers|labels|links|hints|badges)$|^(?:flags|numbers) (?:off|away)$|^turn (?:the )?flags off$/, () => ({ type: "hideNumbers" })],

  // Clicking by number: "click 12", "number 12", "flag 12", "press twelve"
  // ("Click a 12": recognizers hear a short pause before the number as "a".)
  // ("Click 12s": a plural "s" stuck to the number.)
  [/^click (?:on )?(\d+)s$/, (m) => ({ type: "clickNumber", n: Number(m[1]) })],
  [new RegExp(`^(?:click|press|tap|select|choose|hit|open)(?: on| a)?(?:(?: the)? (?:number|flag))? ${N}$|^flag ${N}$`), (m) => {
    const n = parseNumber(m[1] ?? m[2]);
    return n === null ? null : { type: "clickNumber", n };
  }],
  [new RegExp(`^number ${N}$`), (m) => {
    const n = parseNumber(m[1]);
    return n === null ? null : { type: "clickNumber", n };
  }],

  // Keys
  [/^(?:press|hit) (?:the )?(?:arrow )?(enter|return|escape|esc|tab|space|space ?bar|backspace|up|down|left|right|page up|page down)(?: arrow)?(?: key)?$/, (m) => {
    const keys: Record<string, Key> = {
      enter: "Enter", return: "Enter", escape: "Escape", tab: "Tab", space: "Space", backspace: "Backspace",
      up: "ArrowUp", down: "ArrowDown", left: "ArrowLeft", right: "ArrowRight", "page up": "PageUp", "page down": "PageDown",
    };
    return { type: "pressKey", key: keys[m[1].replace(/ ?bar$/, "").replace(/^esc$/, "escape")] };
  }],
  [/^(?:submit|enter)$/, () => ({ type: "pressKey", key: "Enter" })],
  [/^(?:escape|close (?:the |this )?(?:popup|pop up|dialog|menu|modal))$/, () => ({ type: "pressKey", key: "Escape" })],

  // Zoom
  [/^zoom (in|out)$/, (m) => ({ type: "zoom", direction: m[1] as "in" | "out" })],
  [/^(?:reset (?:the )?zoom|zoom reset|normal size|actual size)$/, () => ({ type: "zoom", direction: "reset" })],

  // Find text on the page, editing, printing
  // Before "find <words>", which would look for the word "next".
  [/^(?:find (?:the )?next(?: one)?|next match|next result)$/, () => ({ type: "find" })],
  [/^(?:find|look for|search (?:the |this )?page for|where does it say)(?: where it says)? (.+?)(?: on (?:the |this )?page)?$/, (m) =>
    // "Find me a recipe…", "look for a cheap flight", "find out when it opens": a task for the AI, not words on this page.
    // "Find the word otter": the word itself.
    /^(?:me|us|a|an|some|any|my|your|out)\b/.test(m[1]) ? null : { type: "find", text: m[1].replace(/^the (?:words?|phrase) (?=\S)/, "") }],
  [/^select (?:all|everything)$/, () => ({ type: "edit", action: "selectAll" })],
  [/^undo(?: (?:that|it|this))?$/, () => ({ type: "edit", action: "undo" })],
  [/^undo (?:the |your |my )?last (?:thing|one|command|action|step)$|^put (?:it|that|them) back(?: (?:how|the way) (?:it|they) (?:was|were))?$|^(?:no )?take (?:it|that) back$|^(?:no |oops |sorry )?i didn'?t (?:mean|want|ask for|say) (?:to do )?that$|^(?:no )?(?:that'?s|that is|that was) not what i (?:meant|wanted|asked for)$|^change it back$/, () => ({ type: "undoLast" })],
  // Correcting dictation: what Navi just typed, or the last few words.
  [/^(?:delete|remove|erase) (?:that|what (?:you|i) (?:just )?typed|the last thing (?:you|i) typed)$/, () => ({ type: "edit", action: "deleteLast" })],
  [new RegExp(`^(?:delete|remove|erase) (?:the )?(?:last|previous) (?:${N} )?words?$|^(?:delete|remove|erase) ${N} words?$`), (m) => {
    const said = m[1] ?? m[2];
    const count = said ? parseNumber(said) : 1;
    return count && count > 0 && count <= 50 ? { type: "edit", action: "deleteWords", count } : null;
  }],
  [/^(?:clear|erase|empty) (?:the |this )?(?:box|field|text|input|search|it)$|^clear it$/, () => ({ type: "edit", action: "clear" })],
  [/^(?:new (?:line|paragraph)|next line)$/, () => ({ type: "edit", action: "newline" })],
  [/^print(?: (?:this|the) page)?$/, () => ({ type: "print" })],
  [/^(?:make (?:it|the text|everything) )?(?:bigger|larger)$/, () => ({ type: "zoom", direction: "in" })],
  [/^(?:make (?:it|the text|everything) )?smaller$/, () => ({ type: "zoom", direction: "out" })],

  // Reading and orientation (no AI needed)
  [/^(?:read|read (?:this |the |it )?(?:page|article|out loud|aloud)|read (?:this|the|it)|read it to me|read (?:the )?selection|read this to me)$/, () => ({ type: "readPage" })],
  [/^(?:where am i|where are we|what page (?:is this|am i on)|what(?:'s| is) this page)$/, () => ({ type: "whereAmI" })],
  [/^(?:describe|explain) (?:the |this |my )?(?:screen|page|window)(?: (?:to|for) me)?$|^(?:tell me )?what(?:'s| is) on (?:the |my |this )?screen(?: right now)?$|^what (?:do|can) you see(?: on (?:the |my )?screen)?$|^what am i looking at$/, () => ({ type: "describeScreen" })],
  [/^(?:open|show|go to)(?: me)? (?:navi(?:'s)? |the |your )?(?:settings|options|preferences)$|^navi settings$/, () => ({ type: "openSettings" })],
  [/^(?:(?:start|run|do|open|take)(?: the| a)? )?(?:speech|mic|microphone|voice) (?:check|test|calibration)$|^(?:check|test|calibrate) (?:my |the )?(?:speech|mic|microphone|voice|hearing)$|^(?:test|compare) (?:the )?(?:speech )?recogni[sz]ers$|^which (?:speech )?recogni[sz]er (?:is best|should i use|hears me best)$|^find the best (?:speech )?recogni[sz]er$/, () => ({ type: "speechCheck" })],
  [/^(?:(?:start|begin|run|play|take|do|give me|show me|open)(?: me)? )?(?:the |a )?(?:navi )?(?:tutorial|tour|walkthrough|walk through)(?: again)?$|^teach me(?: how to use (?:you|navi|this))?$|^how do i use (?:you|navi|this)$/, () => ({ type: "tutorial" })],

  // Everyday phrasings (from 3,621 written-out requests tried on the parser, December 23)
  [/^(?:my )?open tabs$/, () => ({ type: "listTabs" })],
  [new RegExp(`^close (?:the )?tab (?:number )?${N}$`), (m) => {
    const index = parseNumber(m[1]);
    return index === null ? null : { type: "closeTab", index };
  }],
  [/^zoom (?:back )?(in|out)(?: (?:a (?:little|bit|little bit)|more|some more|a bit more|a little more|again))?$/, (m) => ({ type: "zoom", direction: m[1] as "in" | "out" })],
  [/^make (?:it|this|that|(?:the |this )?(?:text|font|page|letters|words|writing|print|screen)|everything)(?: a (?:little|bit|little bit))? (bigger|larger|smaller)$/, (m) => ({ type: "zoom", direction: m[1] === "smaller" ? "out" : "in" })],
  [/^read (?:(?:this|the) (?:page|article) (?:to me|out loud|aloud)|me (?:this|the) (?:page|article)|this out(?: loud)?)$/, () => ({ type: "readPage" })],
  [/^open (?:(?:a|another) )?tab$/, () => ({ type: "newTab" })],
  [/^(?:go to |switch to )?(?:the )?(second|third|fourth|fifth) tab$/, (m) => ({ type: "switchTab", index: ["first", "second", "third", "fourth", "fifth"].indexOf(m[1]) + 1 })],
  [/^(?:go|move|switch) to (?:the )?(next|previous|other) tab$/, (m) => ({ type: m[1] === "next" ? "nextTab" : m[1] === "other" ? "switchBack" : "prevTab" })],
  [/^take me back$|^(?:no|oops|sorry|actually) go back$/, () => ({ type: "back" })],
  [/^(?:(?:scroll|take me|go all the way) (?:back )?to |go to the very )(?:the )?(?:very )?(top|bottom|end|beginning|start)(?: of (?:the |this )?page)?$/, (m) => ({ type: "scroll", direction: /top|beginning|start/.test(m[1]) ? "top" : "bottom", amount: "page" })],
  [/^go all the way (up|down)$/, (m) => ({ type: "scroll", direction: m[1] === "up" ? "top" : "bottom", amount: "page" })],
  [/^down a (?:bit|little)(?: more)?$|^(?:just )?a (?:little|tiny) bit (?:more|down|further|lower)$/, () => ({ type: "scroll", direction: "down", amount: "small" })],
  [new RegExp(`^(?:skip|forward|fast forward|jump)(?: ahead| forward)?(?: by)? (?:${N}|a) minutes?$`), (m) => ({ type: "media", action: "forward", seconds: 60 * (m[1] ? (parseNumber(m[1]) ?? 1) : 1) })],
  [new RegExp(`^(skip back|forward)(?: by)? ${N} seconds?$`), (m) => ({ type: "media", action: m[1] === "forward" ? "forward" : "rewind", seconds: parseNumber(m[2]) ?? 10 })],
  [/^turn (?:the )?sound (up|down)$|^turn (up|down) the sound$/, (m) => ({ type: "media", action: (m[1] ?? m[2]) === "up" ? "volumeUp" : "volumeDown" })],
  [/^turn (?:the )?sound (?:off|on)$|^turn (?:off|on) the sound$/, (m) => ({ type: "muteTab", muted: /off/.test(m[0]) })],
  [/^(?:reload|refresh) (?:it|this|(?:the |this )?(?:tab|site|website))$/, () => ({ type: "reload" })],
  [/^speed up the video$/, () => ({ type: "media", action: "faster" })],
  [/^slow down the video$/, () => ({ type: "media", action: "slower" })],
  [/^make the video full ?screen$|^go to full ?screen$/, () => ({ type: "media", action: "fullscreen" })],
  [/^(?:no|yes) stop$|^stop (?:right there|it right now)$/, () => ({ type: "stop" })],
  // ("My mic" may be the one in a video call.)
  [/^turn off your (?:mic|microphone)$|^turn your (?:mic|microphone) off$/, () => ({ type: "turnOff" })],
  [/^print (?:this|it)$/, () => ({ type: "print" })],
  [/^what(?:'s| is) the (?:date|day) today$|^what day is it today$|^tell me the date$/, () => ({ type: "date" })],
  [/^tell me the time$|^do you know what time it is$/, () => ({ type: "time" })],
  [/^(?:reopen that tab|(?:re)?open the last closed tab|open that tab again|bring back (?:my|that) tab)$/, () => ({ type: "reopenTab" })],
  [/^(?:thank you|thanks) (?:very much|so much|a lot)$/, () => ({ type: "ack" })],

  // Search
  [/^search (?:this|the) (?:site|page|website|store|shop) for (.+)$|^search for (.+?) on (?:this|the) (?:site|page|website|store|shop)$/, (m) => ({
    type: "siteSearch",
    query: (m[1] ?? m[2]).trim(),
  })],
  [new RegExp(`^search (${ENGINE_NAMES}) for (.+)$`), (m) => search(m[2], m[1])],
  [new RegExp(`^(?:search up|search|look up|google)(?: for)? (.+?) (?:on|in(?= (?:youtube|google)$)) (${ENGINE_NAMES})$`), (m) => search(m[1], m[2])],
  [/^google (?:maps|docs|drive|calendar)$/, (m) => ({ type: "open", url: resolveSite(m[0])!, newTab: true, label: m[0] })],
  [/^google search(?: for)? (.+)$|^(?:search|look) (?:(?:on|in) )?(?:the )?(?:web|internet|google|online)(?: for)? (.+)$/, (m) => search(m[1] ?? m[2], "google")],
  [new RegExp(`^search (?:on|in) (${ENGINE_NAMES}) for (.+)$`), (m) => search(m[2], m[1])],
  [/^google(?: for)? (.+)$/, (m) => (NOT_A_QUERY.test(m[1]) ? null : search(m[1], "google"))],
  // No site named: on a site Navi can search (YouTube, Amazon...), that site; otherwise Google.
  // "Search me" is "I don't know", not a search.
  [/^(?:search|look up)(?: for| up)? (.+)$/, (m) => (m[1] === "me" || /^and /.test(m[1]) || NOT_A_QUERY.test(m[1]) || /^(?:my (?:\w+ )?\w+|gmail|bing|duckduckgo|netflix|etsy|walmart|target|tiktok|instagram|facebook(?: marketplace)?|linkedin|pinterest) for /.test(m[1]) || /^search (?:on|in|within|here) /.test(m[0]) || IN_ITS_PLACE.test(m[1]) ? null : { ...search(m[1], "google"), onSite: true })],

  // Typing into the focused field or a numbered one
  [new RegExp(`^type (.+?) (?:into|(?:in|on)(?= (?:number|box|field) )) (?:number |box |field )?${N}(?: and (?:press enter|submit|search|send))?$`), (m) => {
    const target = parseNumber(m[2]);
    return target === null ? null : { type: "type", text: m[1], target, submit: / and (?:press enter|submit|search|send)$/.test(m[0]) };
  }],
  [/^(?:type|dictate)(?: in)? (.+?)(?: (?:and|then|and then) (press enter|hit enter|press return|hit return|press the enter key|submit|search|send))?$/, (m) => {
    if (/^type (?:in|into) (?:the |this |my )?(?:\w+ ){0,2}(?:box|field|bar|input)\b/.test(m[0])) return null;
    // "type hello in the search box" names a target by description: let the AI find it.
    if (/ (?:in|into) (?:the |this )?\w+(?: \w+)? (?:box|field|bar|input)$/.test(m[1])) return null;
    return { type: "type", text: m[1], submit: !!m[2] };
  }],

  // Opening sites: only when we can resolve the destination, otherwise the AI decides
  // The verb decides the tab: "open" (and "launch", "pull up") opens a new tab; "go to" (and "visit",
  // "take me to") stays in this one. "In a new tab" or "here" overrides either.
  [/^(open|launch|pull up|bring up|go to|navigate to|take me to|visit|load)(?: up)? (.+?)( in (?:a )?new (?:tab|tap|top|topic|tag|tub)| in (?:a )?(?:new|separate|different) window| (?:in )?(?:this|the same) tab| here)?$/, (m) => {
    const url = resolveSite(m[2]);
    if (!url) return null;
    if (m[3] && /window/.test(m[3])) return { type: "open", url, newTab: true, label: m[2], newWindow: true };
    const newTab = m[3] ? / new /.test(m[3]) : OPENS_NEW_TAB.test(m[1]);
    return { type: "open", url, newTab, label: m[2] };
  }],
  [/^new tab (?:with |for |to )?(.+)$/, (m) => {
    const url = resolveSite(m[1]);
    return url ? { type: "open", url, newTab: true, label: m[1] } : null;
  }],

  // "close the reddit tab", "close youtube": only a tab matching the name is closed, never the current one
  // instead. Last among the "close …" phrases, so "close grid" or "close the flags" mean what they say.
  [/^close (?:the |my |that |this )?(.+?)( tabs?)?$/, (m) =>
    // "Close your eyes", "close your laptop": talk, not a tab (but "close your youtube tab" is one).
    (!m[2] && /^your\b/.test(m[1])) ||
    /^(?:it|this|that|them|everything|all|other tabs?|the other tabs?|window|this window|the window|popup|the popup|dialog|menu|ad|grid|the grid|flags|the flags)$/.test(m[1]) ||
    // "close tap" and "close top" are mishearings of "close tab", not tabs named "tap" or "top".
    (!m[2] && (similarity(m[1], "tab") >= 0.6 || soundKey(m[1]) === soundKey("tab")))
      ? null
      : { type: "closeNamedTab", query: m[1], saidTab: !!m[2] }],

  // Hovering, for menus that open under the mouse: "hover over account", "hover 5".
  [new RegExp(`^(?:hover|mouse) (?:over |on )?(?:number |flag )?${N}$`), (m) => {
    const n = parseNumber(m[1]);
    return n === null ? null : { type: "hover", n };
  }],
  [/^(?:hover|mouse) (?!click|double|right)(?:over |on )?(?:the )?(.+?)(?: button| link| menu| tab| icon)?$|^(?:move|put) the mouse (?:over|on|to) (?:the )?(.+?)(?: button| link| menu| tab| icon)?$/, (m) => ({ type: "hover", text: m[1] ?? m[2] })],

  // Clicking by label: "click sign in". Resolved against the page before falling back to AI.
  [/^(?:click|press|tap|hit|select|choose)(?: on)?(?: the)? (.+?)(?: button| link| tab| icon)?$/, (m) =>
    // "press inter" is "press enter" misheard, not a button called "inter".
    /^(?:press|hit) (?:shift|control|ctrl|alt|command|option|insert|function|f ?\d+|(?:the )?(?:delete|home|end|insert) key)\b/.test(m[0]) || /^(?:first|second|third|fourth|fifth|last|top|bottom)$/.test(m[1]) ? null :
    /^(?:press|hit) /.test(m[0]) && soundsClose(m[1], "enter") ? matchRules("press enter") : { type: "clickText", text: m[1] }],
];

function search(query: string, engine: string): Intent {
  const q = query.trim();
  return { type: "search", query: q, engine, url: searchUrl(q, engine), newTab: false };
}

// Mouse grid: one keypad number (1-9) per level. Said on their own, the numbers
// include the words speech engines hear instead ("to" for two, "for" for four).
const CELL_WORDS = new Map(
  Object.entries({ one: 1, won: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, fore: 4, five: 5, six: 6, seven: 7, eight: 8, ate: 8, nine: 9 }),
);
/** Four levels deep, plus one more number to click inside the last one. */
const MAX_GRID_CELLS = 4;

/** "5", "five three", "5 and 3", "53" -> the cells; null unless every word is a cell. */
function parseCells(text: string): number[] | null {
  const cells: number[] = [];
  for (const word of text.split(/[\s.-]+/)) {
    if (word === "and" || word === "then") continue;
    // Speech engines often merge digits said in a row: "five three" arrives as "53".
    if (/^[1-9]+$/.test(word)) cells.push(...Array.from(word, Number));
    else if (CELL_WORDS.has(word)) cells.push(CELL_WORDS.get(word)!);
    else return null;
  }
  return cells.length > 0 && cells.length <= MAX_GRID_CELLS ? cells : null;
}

const GRID_CLICK = "(?:(double|right|left)[ -]?)?(?:click|tap|press|select|choose)";
const clickType = (kind?: string) => (kind === "double" ? "doubleClick" : kind === "right" ? "rightClick" : "click");

const GRID_RULES: [RegExp, (m: RegExpMatchArray) => GridCommand | null][] = [
  // "5", "5 3", "five three seven", "53", "zoom into 3", "go to 5"
  [/^(?:zoom(?: in)?(?: (?:into|to|on))? |go (?:to )?|number |cell |block |square |box |tile )?(.+)$/, (m) => {
    const cells = parseCells(m[1]);
    return cells && { type: "zoom", cells };
  }],
  // "click", "click here", "double click", "right click"
  [new RegExp(`^${GRID_CLICK}(?: (?:on )?(?:it|here|there|that|(?:the )?(?:center|centre|middle)))?$`), (m) => ({ type: clickType(m[1]) })],
  // "click 7", "click 5 3", "double click 4". Anything else ("click sign in") isn't for the grid.
  [new RegExp(`^${GRID_CLICK}(?: on)?(?: (?:number|cell|block|square|tile|box))? (.+)$`), (m) => {
    const cells = parseCells(m[2]);
    return cells && { type: clickType(m[1]), cells };
  }],
  [/^(?:back|go back|back up|zoom out|zoom back out|out|up|go up|undo)$/, () => ({ type: "back" })],
  [
    /^(?:hide|close|cancel|exit|stop|never ?mind|done|quit|dismiss)(?: (?:the )?(?:mouse )?grid)?$|^(?:hide|close) it$|^(?:remove|clear|turn off) (?:the )?(?:mouse )?grid$|^(?:the )?(?:mouse )?grid off$/,
    () => ({ type: "hide" }),
  ],
  [/^(?:show |reset |restart |open |turn on )?(?:the )?(?:mouse )?grid(?: on)?$|^start over$/, () => ({ type: "show" })],
];

/** "12", "twelve", "number 12" -> 12 (used while number tags are showing). */
export function parseBareNumber(text: string): number | null {
  const m = normalize(text).match(new RegExp(`^(?:number |click )?${N}$`));
  return m ? parseNumber(m[1]) : null;
}

/** While the grid is showing, numbers mean grid blocks and "back" means zoom out. */
export function parseGridCommand(text: string): GridCommand | null {
  const t = normalize(text);
  for (const [re, build] of GRID_RULES) {
    const m = t.match(re);
    const command = m && build(m);
    if (command) return command;
  }
  return null;
}

function matchRules(t: string): Intent | null {
  for (const [re, build] of RULES) {
    const m = t.match(re);
    if (!m) continue;
    const intent = build(m);
    if (intent) return intent;
  }
  return null;
}

/** Words speech engines hear instead of the wake name, which people also tack onto commands ("Navi, sleep"). */
const NAME_LIKE = /^(?:navi|navy|navie|navvy|havi|havey|nabi|novi|nobby|navi's|nav)$/;

/** Handles looser phrasings of common commands ("scroll down further", "sleep navi"). */
function looseIntent(t: string): Intent | null {
  const words = t.split(" ");
  if (/^(?:(?:you can |time to |now )?(?:go (?:back )?(?:to )?)?sleep(?: now| mode| well| tight| then)?|good ?night(?: (?:navi|everyone))?|(?:take|time for) a nap)$/.test(t)) {
    return { type: "sleep" };
  }
  // "Don't scroll past this video" is someone talking, not "scroll down".
  if (/\bscroll|^(?:go|move|page|keep going|roll) (?:up|down)\b|^keep (?:scrolling|going)/.test(t) && words.length <= 8 && !/\b(?:don'?t|do not|never|not|didn'?t)\b/.test(t)) {
    if (/\b(?:stop|quit) (?:\w+ )?scroll/.test(t)) return { type: "autoScroll", action: "stop" };
    if (/^(?:how|what|what's|who|why|when|where|did|does|do you|is|are|you scrolled|that|slow|undo|the elder)\b|\b(?:and|then)\b/.test(t)) return null;
    if (/\bup\b/.test(t) && /\bdown\b/.test(t)) return null;
    if (!/\bscroll/.test(t) && words.some((w) => !MOVE_WORDS.has(w) && !SCROLL_WORDS.has(w))) return null;
    const direction: ScrollDirection = /\btop\b(?! (?:bar|right|left|ten|\d+|stories|menu|section|half))/.test(t)
      ? "top"
      : /\bbottom\b(?! (?:bar|right|left|menu|section|half))/.test(t)
        ? "bottom"
        : /\bup(?:wards?)?\b/.test(t) || (/\b(?:back(?:wards?)?|higher)\b/.test(t) && !/\bdown/.test(t))
          ? "up"
          : /\bdown/.test(t) ? "down"
          : /\bleft\b/.test(t)
            ? "left"
            : /\bright\b/.test(t)
              ? "right"
              : "down";
    // No direction said: down, unless a word may be a misheard direction ("scroll op", "scroll a", "scroll to
    // the tap"): a short unexplained one, or one that sounds like "up" or "top".
    // ("scroll ohio" was "scroll up": a word one sound from "up" is as unclear as one that sounds just like it.)
    const unclear = (w: string) => !SCROLL_WORDS.has(w) && (w.length <= 2 || soundsClose(w, "up", 1) || soundsClose(w, "top"));
    if (direction === "down" && !/\bdown\b/.test(t) && (words.some(unclear) || words.at(-1) === "a")) return null;
    const amount: ScrollAmount = /\b(?:little|bit|slightly|tad|touch|smidge)\b/.test(t)
      ? "small"
      : /\b(?:lot|way|much|far|bunch|fast)\b/.test(t)
        ? "large"
        : "page";
    return { type: "scroll", direction, amount };
  }
  return null;
}

/** Words "go down" and "page up" can come with and still be about the page ("go down to the beach" isn't). */
const MOVE_WORDS = new Set("up down left right to top bottom of roll one again very end pages".split(" "));
/** Words "scroll" can come with that don't hint at a direction. */
const SCROLL_WORDS = new Set(
  "scroll scrolling keep going go move page a little bit slightly tad touch smidge lot way much far bunch fast more further some please the just again then now it this me for".split(" "),
);

/** Canonical phrasings used to catch near-misses from speech recognition ("scrawl down"). */
const CANONICAL = [
  "scroll down", "scroll up", "scroll to the top", "scroll to the bottom", "page down", "page up",
  "go back", "go forward", "refresh", "new tab", "close tab", "next tab", "previous tab", "reopen closed tab",
  "show flags", "hide flags", "show numbers", "hide numbers", "show grid", "hide grid", "go to sleep", "help", "where am i",
  "read this page", "zoom in", "zoom out", "reset zoom", "pause", "play", "mute", "unmute",
  "what tabs are open", "press enter", "escape", "describe the screen", "open settings", "start the tutorial", "check my speech",
];

/** Phrases matched by how they sound when nothing matched by spelling ("clothes tab", "go bag", "paws"). */
const SOUND_PHRASES = [
  ...CANONICAL, "stop", "flags", "show the flags", "close the tab", "go back a page",
  // Heard wrong in the speech benchmark (bench/asr): "delete the lost word", "lauder", "raid this section", "go to maine content".
  "delete the last word", "delete that", "louder", "quieter", "read this section", "go to main content", "full screen",
  "list the headings", "next heading", "pause the video", "play the video", "close this tab", "stay awake", "wake up",
];
/**
 * A word recognizers put in front of a short command ("a play", "the mute", "it's louder", "oh stop"):
 * dropped only when what's left is a command in so many words with nothing of the user's own in it.
 */
const STRAY_FIRST = /^(?:a|an|the|oh|ah|it'?s|he'?s|she'?s|that'?s)\s+/;
/** Words Chrome sometimes runs together at the start of a command ("scrollup", "newtab"); never inside the user's own words. */
const GLUED = /^(scroll|zoom|go|close|new|next|page)(up|down|in|out|back|forward|tab)\b/;
/** Agreement noises, not "huh?" (which asks Navi to repeat). */
const AGREEING = /^(?:uh|um|mm|mhm|m)[ -]?(?:huh|hmm|hm|mm)$/;

/**
 * Everyday words that sound like a command and aren't one: "pizza" is no "pause", "later" no "louder", and
 * "next video" isn't "next heading". (Not here: words recognizers do write for the command, like "boys".)
 */
const REAL_WORDS = new RegExp(
  "^(?:later|letter|ladder|leader|lighter|lottery|bill|billy|paul|ball|bull|bell|belly|blue|blow|below|blah|pool|bowl|pull|poll|pillow|peel|pale|pile|pal|pizza|pass|bus|bossy?|base|bass|piece|peace|busy|bees|buzz|matt|mad|made|maid|met|mate|meat|meet|mud|might|mode|mood|media|motto|step|steep|setup|cause" +
    "|(?:next|previous) (?:video|photo|bit|step|stop|app|day|door|two)|(?:show|hide) (?:files|members|folks|flights|blocks|clocks|cart|card|credit|court|guard)" +
    "|read this (?:book|paper|bit|back|passage)|(?:reset|write) (?:the|this) page|exit tab|close (?:the |my )?tabs|zoom (?:it|at)|go (?:big|book|pick|black|bake|bike)|delete the last part|pause the ad|post the video|no t[ai][bp])$",
);
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  if (!m || !n) return 0;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return 1 - prev[n] / Math.max(m, n);
}

/** The closest phrase from a list, if it's a near-certain match. */
function closestPhrase(t: string, phrases: string[], threshold = 0.8): string | null {
  let best: string | null = null;
  let bestScore = threshold;
  const said = t.split(" ");
  for (const phrase of phrases) {
    if (Math.abs(phrase.length - t.length) > Math.max(3, phrase.length * 0.3)) continue;
    // Close in spelling but not in sound is another command: "shine grid" is spelled like "hide grid" but
    // sounds like "show grid". Word for word, each word that differs must sound near the command's.
    const words = phrase.split(" ");
    if (/\d/.test(t)) continue;
    if (words.length === said.length && words.some((w, i) => w !== said[i] && !soundsClose(w, said[i], 1))) continue;
    const score = similarity(t, phrase);
    if (score >= bestScore) {
      best = phrase;
      bestScore = score;
    }
  }
  return best;
}

const IN_NEW_TAB = / (?:in|on) (?:a )?new tab$/;

/** The phrase with fillers dropped and run-together words split, and the same without a name-like word at either end. */
function prepare(text: string): { t: string; target: string } | null {
  if (AGREEING.test(text.toLowerCase().replace(/[.!?,]/g, "").trim())) return null;
  // "click3": a number typed without its space.
  const t = normalize(text).replace(GLUED, "$1 $2").replace(/^click(\d+)\b/, "click $1");
  if (!t) return null;
  // "Navi, sleep" / "scroll down navi": drop a name-like word at either end.
  const words = t.split(" ");
  const trimmed = words
    .slice(NAME_LIKE.test(words[0]) ? 1 : 0, NAME_LIKE.test(words[words.length - 1]) && words.length > 1 ? -1 : undefined)
    .join(" ");
  return { t, target: trimmed || t };
}

/** A command said in so many words (no guessing at near-misses). */
export function parseExact(text: string): Intent | null {
  const p = prepare(text);
  if (!p) return null;
  const { t, target } = p;
  // "search youtube for lofi in a new tab" (opening sites handles this in its own rule).
  const newTab = IN_NEW_TAB.exec(t);
  if (newTab) {
    const base = matchRules(t.slice(0, newTab.index));
    if (base?.type === "search") return { ...base, newTab: true };
  }
  const intent = matchRules(t) ?? (target !== t ? matchRules(target) : null);
  return intent?.type === "type" ? { ...intent, text: dictated(text, intent) } : intent;
}

/** The field named at the end of "type … into 5" (or "into twenty one"). */
const TYPE_TARGET = new RegExp(`\\s+(?:in|into|on)\\s+(?:number\\s+|box\\s+|field\\s+)?${N}[.!]?$`, "i");
const SAID_TYPE = /^[\s,]*(?:(?:ok(?:ay)?|hey|so|um+|uh+|please|now|and|then|alright|all right|can you|could you|would you|will you|just)[\s,]+)*(?:type|dictate)(?:\s+in)?[\s,:]+([\s\S]+?)\s*$/i;

/**
 * What to type, as it was said: capitals, commas and every word kept ("Dear Sarah, thanks!"), only the
 * command around it taken off. Chrome ends phrases with a period by itself, so a single one is dropped.
 */
function dictated(said: string, intent: Extract<Intent, { type: "type" }>): string {
  const m = SAID_TYPE.exec(said);
  if (!m) return intent.text;
  let text = m[1];
  if (intent.submit) text = text.replace(/[\s,]+(?:and\s+then|and|then)\s+(?:press enter|hit enter|press return|hit return|press the enter key|submit|search|send)[.!]?$/i, "");
  if (intent.target !== undefined) text = text.replace(TYPE_TARGET, "");
  text = text.replace(/(?<!\.)\.$/, "").trim();
  return text || intent.text;
}

/** Parts of a command that are the user's own words: more may be coming ("type hello…", "search for…"). */
const FREE_TEXT = ["text", "query", "url", "label", "title", "name"];

/**
 * Whether `text` is a whole command, not the start of a longer one: "scroll down" is; "scroll" isn't (it
 * may be "scroll up"), and nor is one ending in the user's own words ("type hello" may go on). Decides how
 * soon Navi runs what it hears.
 */
export function isWholeCommand(text: string): boolean {
  const t = prepare(text)?.target;
  if (!t || CANONICAL.some((phrase) => phrase.startsWith(`${t} `))) return false;
  const intent = parseCommand(text);
  return !!intent && !FREE_TEXT.some((key) => key in intent);
}

/**
 * The first words of a command that aren't one by themselves ("close", "scroll to the"): the rest is
 * probably coming, after a pause Chrome took for the end of the phrase.
 */
export function isCommandStart(text: string): boolean {
  const t = prepare(text)?.target;
  return !!t && !parseCommand(text) && CANONICAL.some((phrase) => phrase.startsWith(`${t} `));
}

/**
 * What a recognizer commonly adds to a command, taken off when the rest is a command in so many words (and
 * one with nothing of the user's own in it, so nothing is guessed): a stray first word ("a play", "it's
 * louder"), or a plural at the end ("new tabs", "go to main contents", "click fives").
 */
function salvage(target: string): Intent | null {
  const plain = (t: string) => {
    const intent = parseExact(t);
    return intent && !FREE_TEXT.some((key) => key in intent) ? intent : null;
  };
  // Recognizers write "a mute" for "mute" and for "unmute" (bench/asr): a guess either way could be the
  // opposite, so it's the AI's to ask about.
  if (/^an? mute$/.test(target)) return null;
  const stray = STRAY_FIRST.exec(target);
  if (stray && target.length > stray[0].length) {
    const rest = plain(target.slice(stray[0].length));
    // "It's louder" is a mishearing; "it's up", "he's back" are people talking.
    // and "oh back", "the help" are too, said in passing: those leave the page or talk at length.
    const pronoun = !/^(?:a|an|the|oh|ah)\s/.test(stray[0]);
    const safe = ["media", "voice", "stop"].includes(rest?.type ?? "") || (!pronoun && !["back", "forward", "help", "reload"].includes(rest?.type ?? ""));
    if (rest && safe) return rest;
  }
  // Only after a few words ("new tabs"): "ups", "helps" alone are just words.
  const plural = /^(.+\S)s$/.exec(target);
  if (plural && !/ss$/.test(target) && target.includes(" ") && !target.startsWith("close")) return plain(plural[1]);
  return null;
}

/**
 * "Stop. Stop.", "up up", "close tab, close tab": a command said again because it didn't seem to take;
 * once is what's meant. Only a command with nothing of the user's own in it, and not a lone "back back"
 * or "help help", which people say to each other.
 */
function saidAgain(text: string): Intent | null {
  const target = prepare(text)?.target;
  const again = target && /^(.+?)(?:[.,!?]?\s+\1)+[.,!?]?$/.exec(target);
  if (!again) return null;
  const once = parseExact(again[1]);
  if (!once || FREE_TEXT.some((key) => key in once)) return null;
  return again[1].includes(" ") || !["back", "forward", "help", "reload"].includes(once.type) ? once : null;
}

/**
 * A request that goes on after a command with another instruction: "look up giant pandas and tell me
 * what they eat", "scroll down and click the first link", "search youtube for lofi then play the first
 * one". The command alone would do part of it (or search for the whole sentence), so the request goes to
 * the AI whole. Only after a word or two of command, so "and" inside a search ("rock and roll") stays.
 */
const MORE_TO_DO = new RegExp(
  "^\\S+ \\S+.*? (?:and|then) (?:then )?(?:also )?(?:" +
    // "… and tell me", "… then read me the summary"
    "(?:tell|show|give|read|let|send|email) (?:me|us|him|her|them|it)\\b" +
    // "… and what does it cost"
    "|(?:what|what's|how|which|who|when|where|why)\\b" +
    // An instruction with its object: "… and click the first link", "… and play it". A verb at the very
    // end is part of a name: "click save and close", "search for law and order", "show and tell".
    "|(?:open|click|tap|press|play|watch|summari[sz]e|add|buy|order|compare|pick|choose|select|reply|subscribe|download|save|bookmark|share|copy|close|delete|remove|scroll|search|go|zoom|translate|explain|describe|write|fill|type|check|sign|book|find|get|put|take|like|make|start|stop|pause|mute|skip|turn|set|change|sort|filter|switch|list|look)" +
    " (?:the|a|an|it|this|that|them|those|these|my|your|to|on|in|into|for|back|up|down|through|me|out|all|every|first|second|third|last|next|top|its|their)\\b" +
    ")",
);

/** A command, said in so many words or nearly: looser phrasings, near-misses in spelling, then in sound. */
export function parseCommand(text: string): Intent | null {
  const intent = parseCommandAlone(text);
  // Typing keeps the user's own words as they are ("type I'll call and tell her").
  if (!intent || intent.type === "type") return intent;
  const target = prepare(text)?.target ?? "";
  return MORE_TO_DO.test(target) ? null : intent;
}

function parseCommandAlone(text: string): Intent | null {
  const once = saidAgain(text);
  if (once) return once;
  const exact = parseExact(text);
  if (exact) return exact;
  // Whisper joins some commands with a hyphen ("Wake-up.", "Zoom-in."). Only when nothing matched as
  // written, so a site's name ("open my-site.com") keeps its hyphen.
  if (/\p{L}-\p{L}/u.test(text)) {
    const unhyphenated = parseExact(text.replace(/(?<=\p{L})-(?=\p{L})/gu, " "));
    if (unhyphenated) return unhyphenated;
  }
  const target = prepare(text)?.target;
  if (!target) return null;
  // "Scroll to", "scroll to the": the start of "scroll to the top" or "the bottom", cut off. The rest is
  // probably coming; guessed by sound, "to" is as close to "down" as to "top".
  if (/^scroll (?:to|too|two)(?: the)?$/.test(target)) return null;
  const loose = looseIntent(target);
  if (loose) return loose;
  const salvaged = salvage(target);
  if (salvaged) return salvaged;
  // "Click top" names something on the page: not a near-miss of "close tab".
  if (REAL_WORDS.test(target) || /^(?:click|press|tap|hit|select|choose) (?:on )?(?:the )?(?:first|second|third|fourth|fifth|last|top|bottom)\b/.test(target)) return null;
  const near = closestPhrase(target, CANONICAL);
  if (near) return matchRules(near);
  // "clique 5", "quick 5": a word that sounds like "click", then a number (which makes "click" likely).
  const [first, ...rest] = target.split(" ");
  const number = rest.length ? parseBareNumber(rest.join(" ")) : null;
  if (number !== null && soundsClose(first, "click", 1)) return matchRules(`click ${number}`);
  const same = (a: string, b: string) => JSON.stringify(matchRules(a)) === JSON.stringify(matchRules(b));
  // Closing a tab or going quiet can't be undone by voice as easily as a wrong scroll: their last word must
  // sound just right ("clothes tab" is "close tab"; "called down", one sound from it, isn't).
  const sounds = soundsLike(target, SOUND_PHRASES, same, (phrase) => /^(?:close|turn off|go to sleep)\b/.test(phrase));
  return sounds ? matchRules(sounds) : null;
}
