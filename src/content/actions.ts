// Performs actions on page elements the way a user's mouse and keyboard would.

import { spaced, withoutLastWords } from "../lib/typing";
import type { EditAction, Key, MediaAction, ScrollAmount, ScrollDirection } from "../lib/protocol";
import { deepActiveElement } from "./snapshot";
import { flash } from "./overlay";

/**
 * Moves the "mouse" onto an element, for menus that open on hover. Pages hear the same events a mouse
 * makes; it's also focused, since many menus open on focus too. (Menus that only use CSS :hover need a
 * real mouse; the mouse grid's click works there.)
 */
export function hover(el: Element) {
  ensureInView(el);
  flash(el);
  const init = { bubbles: true, cancelable: true, composed: true, view: window, ...center(el) };
  for (const type of ["pointerover", "pointerenter", "pointermove"]) {
    el.dispatchEvent(new PointerEvent(type, { ...init, bubbles: type !== "pointerenter", pointerType: "mouse" }));
  }
  for (const type of ["mouseover", "mouseenter", "mousemove"]) el.dispatchEvent(new MouseEvent(type, { ...init, bubbles: type !== "mouseenter" }));
  (el as HTMLElement).focus?.({ preventScroll: true });
}

function center(el: Element) {
  const r = el.getBoundingClientRect();
  return { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
}

function ensureInView(el: Element) {
  cancelAnimationFrame(pendingJump);
  const r = el.getBoundingClientRect();
  if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth) {
    el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  }
}

export function click(el: Element): string {
  ensureInView(el);
  flash(el);
  const point = center(el);
  const base = { bubbles: true, cancelable: true, composed: true, view: window, ...point };
  el.dispatchEvent(new PointerEvent("pointerover", base));
  el.dispatchEvent(new MouseEvent("mouseover", base));
  el.dispatchEvent(new PointerEvent("pointerdown", { ...base, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mousedown", { ...base, button: 0, buttons: 1 }));
  if (el instanceof HTMLElement) el.focus({ preventScroll: true });
  el.dispatchEvent(new PointerEvent("pointerup", { ...base, pointerType: "mouse", isPrimary: true }));
  el.dispatchEvent(new MouseEvent("mouseup", { ...base, button: 0 }));
  if (el instanceof HTMLElement) {
    el.click();
  } else {
    el.dispatchEvent(new MouseEvent("click", { ...base, button: 0 }));
  }
  return "clicked";
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  // Frameworks like React track the value setter, so call the prototype's setter directly.
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

function isTextField(el: Element | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  return (
    el instanceof HTMLInputElement &&
    !["checkbox", "radio", "button", "submit", "reset", "file", "image", "range", "color"].includes(el.type)
  );
}

function findEditableWithin(el: Element): Element | null {
  if (isTextField(el) || (el as HTMLElement).isContentEditable) return el;
  return el.querySelector("input:not([type=hidden]), textarea, [contenteditable=''], [contenteditable='true']");
}

/** What Navi typed last, and where: "delete that" takes it back out. */
let lastTyped: { el: Element; text: string } | null = null;


function textBeforeCaret(el: Element): string {
  const sel = window.getSelection();
  if (!sel?.rangeCount || !el.contains(sel.anchorNode)) return el.textContent ?? "";
  const range = document.createRange();
  range.selectNodeContents(el);
  range.setEnd(sel.anchorNode!, sel.anchorOffset);
  return range.toString();
}

export function typeText(target: Element | null, text: string, submit: boolean, clear: boolean): string {
  // No box named and none focused: type on the page itself (pages that listen to the keyboard).
  const focused = deepActiveElement();
  if (!target && !(focused && (isTextField(focused) || (focused as HTMLElement).isContentEditable))) return typeKeys(text, submit);
  let el = target ? findEditableWithin(target) : focused;
  if (!el) {
    if (target) {
      // Some search boxes only appear after clicking a button.
      click(target);
      el = deepActiveElement();
    }
    if (!el) throw new Error("There's no text field selected. Say which box to type in.");
  }
  ensureInView(el);
  flash(el);
  (el as HTMLElement).focus();

  if (isTextField(el)) {
    const added = clear ? text : spaced(el.value, text);
    const next = clear ? text : el.value + added;
    setNativeValue(el, next);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: added }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    lastTyped = { el, text: added };
  } else if ((el as HTMLElement).isContentEditable) {
    if (clear) document.execCommand("selectAll", false);
    const added = clear ? text : spaced(textBeforeCaret(el), text);
    const inserted = document.execCommand("insertText", false, added);
    if (!inserted) (el as HTMLElement).textContent = clear ? text : (el.textContent ?? "") + added;
    lastTyped = { el, text: added };
  } else {
    throw new Error("That element isn't a text field.");
  }

  if (submit) pressEnter(el);
  return submit ? "typed and submitted" : "typed";
}

function keyEventInit(key: Key) {
  const map: Record<Key, { key: string; code: string; keyCode: number }> = {
    Enter: { key: "Enter", code: "Enter", keyCode: 13 },
    Escape: { key: "Escape", code: "Escape", keyCode: 27 },
    Tab: { key: "Tab", code: "Tab", keyCode: 9 },
    Space: { key: " ", code: "Space", keyCode: 32 },
    Backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
    ArrowUp: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
    ArrowDown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
    ArrowLeft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
    ArrowRight: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
    PageUp: { key: "PageUp", code: "PageUp", keyCode: 33 },
    PageDown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  };
  const k = map[key];
  return { ...k, which: k.keyCode, bubbles: true, cancelable: true, composed: true };
}

function dispatchKey(el: Element, key: Key): boolean {
  const init = keyEventInit(key);
  const notCancelled = el.dispatchEvent(new KeyboardEvent("keydown", init));
  if (key === "Enter") el.dispatchEvent(new KeyboardEvent("keypress", init));
  el.dispatchEvent(new KeyboardEvent("keyup", init));
  return notCancelled;
}

/** Key event fields for one typed character. */
function charEventInit(ch: string) {
  const upper = ch.toUpperCase();
  const letter = /^[a-z]$/i.test(ch);
  const digit = /^\d$/.test(ch);
  const code = letter ? `Key${upper}` : digit ? `Digit${ch}` : ch === " " ? "Space" : "";
  const keyCode = letter || digit ? upper.charCodeAt(0) : ch.charCodeAt(0);
  return { key: ch, code, keyCode, which: keyCode, charCode: ch.charCodeAt(0), bubbles: true, cancelable: true, composed: true };
}

/**
 * Types on the page as key presses, for pages that react to the keyboard rather than a text field.
 * Into a focused text field, it types normally.
 */
export function typeKeys(text: string, submit: boolean): string {
  const focused = deepActiveElement();
  if (focused && (isTextField(focused) || (focused as HTMLElement).isContentEditable)) return typeText(focused, text, submit, false);
  // A focused button (like an on-screen key just clicked) would take Enter as another click.
  if (focused && focused !== document.body) (focused as HTMLElement).blur?.();
  const target = document.activeElement ?? document.body;
  for (const ch of text) {
    const init = charEventInit(ch);
    target.dispatchEvent(new KeyboardEvent("keydown", init));
    target.dispatchEvent(new KeyboardEvent("keypress", init));
    target.dispatchEvent(new KeyboardEvent("keyup", init));
  }
  if (submit) dispatchKey(target, "Enter");
  return submit ? `typed "${text}" and pressed Enter` : `typed "${text}"`;
}

function pressEnter(el: Element) {
  const notCancelled = dispatchKey(el, "Enter");
  const form = (el as HTMLInputElement).form;
  if (notCancelled && form) {
    if (typeof form.requestSubmit === "function") form.requestSubmit();
    else form.submit();
  }
}

const FOCUSABLE =
  "a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1']), [contenteditable='true']";

export function pressKey(key: Key): string {
  const el = deepActiveElement() ?? document.body;
  if (key === "Enter") {
    if (el instanceof HTMLAnchorElement || el instanceof HTMLButtonElement) click(el);
    else pressEnter(el);
    return "pressed Enter";
  }
  if (key === "Tab") {
    // Synthetic Tab events don't move focus, so move it ourselves.
    const all = Array.from(document.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (e) => e.offsetParent !== null,
    );
    const next = all[(all.indexOf(el as HTMLElement) + 1) % Math.max(all.length, 1)];
    next?.focus();
    if (next) flash(next);
    return "moved focus";
  }
  if (key === "PageDown" || key === "PageUp") {
    scroll(key === "PageDown" ? "down" : "up", "page");
    return "scrolled";
  }
  dispatchKey(el, key);
  if (key === "Escape") dispatchKey(document.body, key);
  return `pressed ${key}`;
}

function isScrollable(el: Element): boolean {
  const style = getComputedStyle(el);
  return /(auto|scroll|overlay)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 20;
}

/** Scrolls whatever the user is looking at: the page, or an inner panel (Gmail, Slack). */
function scrollTarget(): Element {
  const doc = document.scrollingElement ?? document.documentElement;
  const docScrollable = doc.scrollHeight > innerHeight + 20 && getComputedStyle(document.body).overflowY !== "hidden";
  let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  while (el && el !== document.body && el !== document.documentElement) {
    if (isScrollable(el)) return el;
    el = el.parentElement;
  }
  if (docScrollable) return doc;
  // Fall back to the largest scrollable element on the page.
  let best: Element = doc;
  let bestArea = 0;
  document.querySelectorAll("div, main, section, ul").forEach((candidate) => {
    if (!isScrollable(candidate)) return;
    const r = candidate.getBoundingClientRect();
    const area = r.width * r.height;
    if (area > bestArea) {
      best = candidate;
      bestArea = area;
    }
  });
  return best;
}

/** How far down the page (or its main panel) is; `to` goes back there. */
export function place(to?: number): number {
  const target = scrollTarget();
  if (to !== undefined) {
    cancelAnimationFrame(pendingJump);
    jumpTo(target === document.scrollingElement || target === document.documentElement ? window : target, to);
    return to;
  }
  return Math.round(target.scrollTop);
}

/** Smooth scrolling for the visible tab; instant in background tabs, where animations are throttled. */
function scrollBehavior(): ScrollBehavior {
  if (document.visibilityState !== "visible") return "instant";
  smoothUntil = performance.now() + 1500;
  return "smooth";
}

/** When the last smooth scroll we started may still be animating. */
let smoothUntil = 0;
let pendingJump = 0;

/**
 * Jumps straight to a position. Chrome keeps playing a smooth scroll that's still running
 * (e.g. "scroll down" said just before) after an instant jump, landing short of the target.
 * Retargeting that animation first, then jumping on the next frame, lands exactly.
 */
function jumpTo(scroller: Element | Window, top: number) {
  if (performance.now() > smoothUntil) return scroller.scrollTo({ top, behavior: "instant" });
  scroller.scrollTo({ top, behavior: "smooth" });
  pendingJump = requestAnimationFrame(() => scroller.scrollTo({ top, behavior: "instant" }));
}

/** The scrollable panel or list an element is in (a sidebar of filters, a dropdown's list), if any. */
function scrollerAround(el: Element, sideways: boolean): Element | null {
  for (let node: Element | null = el; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
    if (sideways ? isScrollableSideways(node) : isScrollable(node)) return node;
  }
  return null;
}

function isScrollableSideways(el: Element): boolean {
  return /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 20;
}

/** `within`: scroll the panel or list this element is in, instead of what's in the middle of the screen. */
export function scroll(direction: ScrollDirection, amount: ScrollAmount, within?: Element): string {
  cancelAnimationFrame(pendingJump);
  const sideways = direction === "left" || direction === "right";
  const panel = within ? scrollerAround(within, sideways) : null;
  const target = panel ?? scrollTarget();
  const isDoc = target === document.scrollingElement || target === document.documentElement;
  const viewport = isDoc ? innerHeight : target.clientHeight;
  const factor = amount === "small" ? 0.4 : amount === "large" ? 2 : 0.85;
  const delta = Math.round(viewport * factor);
  const scroller: Element | Window = isDoc ? window : target;
  switch (direction) {
    // Long jumps are instant (like Home/End); page-by-page scrolling stays smooth so you can follow along.
    case "top":
      jumpTo(scroller, 0);
      break;
    case "bottom":
      jumpTo(scroller, target.scrollHeight);
      break;
    case "up":
      scroller.scrollBy({ top: -delta, behavior: scrollBehavior() });
      break;
    case "down":
      scroller.scrollBy({ top: delta, behavior: scrollBehavior() });
      break;
    case "left":
      scroller.scrollBy({ left: -Math.round((isDoc ? innerWidth : target.clientWidth) * factor), behavior: scrollBehavior() });
      break;
    case "right":
      scroller.scrollBy({ left: Math.round((isDoc ? innerWidth : target.clientWidth) * factor), behavior: scrollBehavior() });
      break;
  }
  if (within && !panel) return `scrolled the page ${direction} (that element isn't in a panel of its own)`;
  return panel ? `scrolled ${direction} in the panel around it` : `scrolled ${direction}`;
}

export function selectOption(el: Element, option: string): string {
  if (!(el instanceof HTMLSelectElement)) {
    click(el);
    return "opened the menu";
  }
  const wanted = option.trim().toLowerCase();
  const match =
    Array.from(el.options).find((o) => o.text.trim().toLowerCase() === wanted) ??
    Array.from(el.options).find((o) => o.text.toLowerCase().includes(wanted));
  if (!match) throw new Error(`No option called "${option}".`);
  el.value = match.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  flash(el);
  return `selected ${match.text.trim()}`;
}

/**
 * The part of the page worth reading: the story when there is one (an article, with any comments inside
 * it), otherwise the main content or the whole page. Feeds and shops mark every post or product as an
 * article; picking the first of those read the AI one product of a grid.
 */
function mainContent(): HTMLElement {
  const articles = Array.from(document.querySelectorAll<HTMLElement>("article")).filter((a) => !a.parentElement?.closest("article"));
  const length = (el: HTMLElement) => (el.innerText ?? "").length;
  const main = document.querySelector<HTMLElement>("main, [role=main]") ?? document.body;
  if (articles.length === 1) return articles[0];
  if (articles.length > 1) {
    // A story with small related-story cards beside it: the story, when it's most of the articles' text
    // and a good part of the page's (a story kept outside any article leaves only the small cards).
    const total = articles.reduce((sum, a) => sum + length(a), 0);
    const longest = articles.reduce((a, b) => (length(b) > length(a) ? b : a));
    if (length(longest) > 0.7 * total && length(longest) > 0.4 * length(main)) return longest;
  }
  return main;
}

/** Navigation, menus, toolbars, tab lists and search boxes: around the content, not part of it. */
const NOT_CONTENT = "nav, [role=navigation], [role=menu], [role=menubar], [role=toolbar], [role=tablist], [role=search]";

/**
 * The text of `root` without the menus around its content. On Wikipedia "read this page" began with
 * "110 languages, Article, Talk, Read, View source, View history, Save, Tools, Appearance, Text, Small,
 * Standard, Large…" before the article.
 */
function readableText(root: HTMLElement): string {
  let text = root.innerText ?? "";
  const skip: string[] = [];
  const shown = (el: Element) => typeof el.checkVisibility !== "function" || el.checkVisibility({ checkVisibilityCSS: true });
  for (const el of root.querySelectorAll<HTMLElement>(NOT_CONTENT)) {
    // Inside another one: that one's text goes as a whole.
    const outer = el.parentElement?.closest(NOT_CONTENT);
    if ((outer && root.contains(outer)) || !shown(el)) continue;
    const t = (el.innerText ?? "").trim();
    // Long enough to be the menu itself, not a word that also appears in the content.
    if (t.length >= 12) skip.push(t);
  }
  // A menu's toggle, a checkbox styled as a button: Wikipedia's "110 languages" and "Tools".
  for (const toggle of root.querySelectorAll<HTMLInputElement>("input[type=checkbox][role=button], input[type=checkbox][aria-haspopup]")) {
    for (const label of toggle.labels ?? []) {
      if (!shown(label)) continue;
      const t = label.innerText.trim();
      if (t.length >= 3) skip.push(t);
    }
  }
  // Only as whole lines (menus are blocks of their own), and the first time: the menus come before the
  // content they surround. "Menu" inside "The Menu at this restaurant" stays.
  const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  for (const t of skip) text = text.replace(new RegExp(`(^|\\n)[ \\t]*${escape(t)}[ \\t]*(?=\\n|$)`), "$1");
  return text;
}

export function readPage(maxChars: number): string {
  const selection = window.getSelection()?.toString().trim();
  if (selection) return selection.slice(0, maxChars);
  const text = readableText(mainContent()).replace(/[ \t]*\n[ \t]*(?:\n[ \t]*)+/g, "\n\n").trim();
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[truncated]` : text;
}

/**
 * The video the user means: one that's playing or has been started (YouTube's mini player, not the silent
 * previews under the mouse), the biggest on screen first.
 */
function mainVideo(): HTMLVideoElement | null {
  const videos = Array.from(document.querySelectorAll("video"));
  const area = (v: HTMLVideoElement) => {
    const r = v.getBoundingClientRect();
    return r.width * r.height;
  };
  const started = (v: HTMLVideoElement) => !v.paused || v.currentTime > 1;
  const ranked = videos
    .filter((v) => area(v) > 0 || started(v))
    .sort((a, b) => Number(started(b)) - Number(started(a)) || area(b) - area(a));
  return ranked[0] ?? null;
}

/** Starts the video, but doesn't wait forever: a video still loading (or held by the site) can take its time. */
/** Set when Chrome only let the video start without sound (it does before the page has been used). */
let startedMuted = false;

async function play(video: HTMLVideoElement): Promise<void> {
  startedMuted = false;
  const started = video.play().catch(async (err: unknown) => {
    const name = err instanceof DOMException ? err.name : "";
    if (name === "NotAllowedError" && !video.muted) {
      // Chrome lets a page start a video with sound only after it has been clicked or typed in, and Navi's
      // clicks don't count. Without sound it always may: better than not playing, and said so.
      video.muted = true;
      await video.play();
      startedMuted = true;
      return;
    }
    if (name === "NotSupportedError") throw new Error("This video can't play: its file didn't load, or Chrome can't play it.");
    throw err;
  });
  await Promise.race([started, new Promise((resolve) => setTimeout(resolve, 3000))]);
}

export async function media(action: MediaAction, seconds = 10, volume = 50, ifPlaying = false): Promise<string> {
  const video = mainVideo();
  if (ifPlaying && (!video || (video.paused && video.playbackRate === 1))) return "";
  if (!video) throw new Error("There's no video on this page.");
  switch (action) {
    case "play":
      await play(video);
      if (startedMuted) return "playing without sound: Chrome only allows sound once the page has been clicked or typed in";
      return video.paused ? "asked the video to play (it's still loading)" : "playing";
    case "pause":
      video.pause();
      return "paused";
    case "toggle":
      if (video.paused) await play(video);
      else video.pause();
      return video.paused ? "paused" : "playing";
    case "mute":
      video.muted = true;
      return "muted";
    case "unmute":
      video.muted = false;
      return "unmuted";
    case "forward":
      video.currentTime = Math.min(video.duration || Infinity, video.currentTime + seconds);
      return `skipped ahead ${seconds} seconds`;
    case "rewind":
      video.currentTime = Math.max(0, video.currentTime - seconds);
      return `went back ${seconds} seconds`;
    case "fullscreen":
      await video.requestFullscreen();
      return "full screen";
    case "exitFullscreen":
      if (document.fullscreenElement) await document.exitFullscreen();
      return "exited full screen";
    case "faster":
      video.playbackRate = Math.min(4, Math.round((video.playbackRate + 0.25) * 100) / 100);
      return `speed ${video.playbackRate}x`;
    case "slower":
      video.playbackRate = Math.max(0.25, Math.round((video.playbackRate - 0.25) * 100) / 100);
      return `speed ${video.playbackRate}x`;
    case "normalSpeed":
      video.playbackRate = 1;
      return "normal speed";
    case "volumeUp":
      video.muted = false;
      video.volume = Math.min(1, video.volume + 0.15);
      return `volume ${Math.round(video.volume * 100)}%`;
    case "volumeDown":
      video.volume = Math.max(0, video.volume - 0.15);
      return `volume ${Math.round(video.volume * 100)}%`;
    case "volume":
      video.muted = volume === 0;
      video.volume = Math.min(1, Math.max(0, volume / 100));
      return `volume ${Math.round(video.volume * 100)}%`;
    case "restart":
      video.currentTime = 0;
      await video.play().catch(() => undefined);
      return "restarted";
  }
}

// ---- Auto-scroll: reads like a teleprompter until "stop" ----
let autoTimer: number | undefined;
let autoSpeed = 2; // pixels per frame at ~60 fps

export function autoScroll(action: "start" | "stop" | "faster" | "slower"): { detail: string; active: boolean } {
  if (action === "stop") {
    window.clearInterval(autoTimer);
    autoTimer = undefined;
    return { detail: "stopped scrolling", active: false };
  }
  if (action === "faster") autoSpeed = Math.min(12, autoSpeed * 1.5);
  if (action === "slower") autoSpeed = Math.max(0.5, autoSpeed / 1.5);
  if (autoTimer === undefined) {
    const target = scrollTarget();
    const isDoc = target === document.scrollingElement || target === document.documentElement;
    autoTimer = window.setInterval(() => {
      const before = isDoc ? scrollY : target.scrollTop;
      if (isDoc) window.scrollBy(0, autoSpeed);
      else target.scrollTop += autoSpeed;
      const after = isDoc ? scrollY : target.scrollTop;
      if (after === before) autoScroll("stop"); // reached the end
    }, 16);
  }
  return { detail: action === "start" ? "scrolling" : action === "faster" ? "scrolling faster" : "scrolling slower", active: true };
}

// ---- Find on page ----
let lastFind = "";

export function findOnPage(text?: string): string {
  const query = (text ?? lastFind).trim();
  if (!query) throw new Error("Say what to find.");
  lastFind = query;
  // window.find is non-standard but supported by Chrome: it selects and scrolls to the next match.
  const find = (window as unknown as { find?: (s: string, cs: boolean, back: boolean, wrap: boolean) => boolean }).find;
  const found = find?.call(window, query, false, false, true) ?? false;
  if (!found) throw new Error(`“${query}” isn't on this page.`);
  const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
  const el = range?.startContainer.parentElement;
  if (el) {
    cancelAnimationFrame(pendingJump);
    el.scrollIntoView({ block: "center", behavior: "instant" });
    flash(el);
  }
  return `found ${query}`;
}

// ---- Editing the focused field ----
export function edit(action: EditAction, count = 1): string {
  const el = deepActiveElement();
  switch (action) {
    case "deleteLast": {
      const last = lastTyped;
      if (!last?.el.isConnected) throw new Error("I haven't typed anything here to delete.");
      if (isTextField(last.el)) {
        if (!last.el.value.endsWith(last.text)) throw new Error("What I typed has changed since, so I left it alone.");
        setNativeValue(last.el, last.el.value.slice(0, -last.text.length));
        last.el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
      } else {
        (last.el as HTMLElement).focus();
        if (!textBeforeCaret(last.el).endsWith(last.text)) throw new Error("What I typed has changed since, so I left it alone.");
        // Each delete removes one character as people see it (an emoji is one), not one code unit.
        const characters = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(last.text)].length;
        for (let i = 0; i < characters; i++) document.execCommand("delete");
      }
      lastTyped = null;
      return `deleted “${last.text.trim()}”`;
    }
    case "deleteWords": {
      if (isTextField(el)) {
        setNativeValue(el, withoutLastWords(el.value, count));
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteWordBackward" }));
      } else if ((el as HTMLElement | null)?.isContentEditable) {
        const sel = window.getSelection();
        for (let i = 0; i < count; i++) sel?.modify("extend", "backward", "word");
        document.execCommand("delete");
      } else throw new Error("There's no text field selected.");
      lastTyped = null;
      return count === 1 ? "deleted the last word" : `deleted the last ${count} words`;
    }
    case "selectAll":
      if (isTextField(el)) el.select();
      else document.execCommand("selectAll");
      return "selected all";
    case "undo":
      document.execCommand("undo");
      return "undone";
    case "clear":
      if (isTextField(el)) {
        setNativeValue(el, "");
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "deleteContentBackward" }));
        return "cleared";
      }
      if ((el as HTMLElement | null)?.isContentEditable) {
        document.execCommand("selectAll");
        document.execCommand("delete");
        return "cleared";
      }
      throw new Error("There's no text field selected.");
    case "newline":
      if (el instanceof HTMLTextAreaElement) {
        setNativeValue(el, `${el.value}\n`);
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertLineBreak" }));
      } else document.execCommand("insertParagraph");
      return "new line";
  }
}
