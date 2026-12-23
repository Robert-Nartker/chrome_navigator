// The floating pill: a small caption at the bottom of the page showing what Navi hears, what it's doing,
// and its latest reply, so Navi can be used with the side panel closed. It never takes clicks, and hides
// while Navi is asleep or off (the toolbar badge shows that).

import { ownContainer } from "./own";
import type { PillUpdate } from "../lib/messages";

let host: HTMLElement | null = null;
let pill: HTMLDivElement | null = null;
let icon: HTMLSpanElement | null = null;
let text: HTMLSpanElement | null = null;
let last: PillUpdate | null = null;

const STYLE = `
  :host { all: initial; }
  .pill {
    position: fixed; left: 50%; bottom: 20px; transform: translate(-50%, 8px);
    z-index: 2147483647; pointer-events: none;
    display: flex; align-items: center; gap: 10px;
    max-width: min(560px, calc(100vw - 32px)); box-sizing: border-box;
    padding: 8px 16px 8px 12px; border-radius: 20px;
    font: 500 14px/1.4 "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    letter-spacing: -.005em; color: #f4f4f5; background: rgba(24, 24, 27, .74);
    text-shadow: 0 1px 2px rgba(0, 0, 0, .35);
    /* No backdrop blur: it re-renders the page under the pill every frame, which slows slower computers to a crawl. */
    box-shadow: 0 6px 20px rgba(0, 0, 0, .25), 0 0 0 1px rgba(255, 255, 255, .08) inset;
    opacity: 0; transition: opacity .18s ease, transform .18s ease;
  }
  .pill[data-shown="true"] { opacity: 1; transform: translate(-50%, 0); }
  /* Moved up while the field the user is typing in sits where the pill would cover it. */
  .pill[data-place="top"] { bottom: auto; top: 20px; transform: translate(-50%, -8px); }
  .pill[data-place="top"][data-shown="true"] { transform: translate(-50%, 0); }
  /* Just the listening bars: see-through, so it never hides what's under it. */
  .pill[data-compact="true"] { padding: 9px 12px; background: rgba(24, 24, 27, .5); }
  .text {
    overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    overflow-wrap: anywhere;
  }
  .text:empty { display: none; }
  /* Replies and errors get room to be read (what Navi hears or is doing stays to two lines). */
  .pill:is([data-kind="reply"], [data-kind="error"]) { border-radius: 16px; }
  .pill:is([data-kind="reply"], [data-kind="error"]) .text { -webkit-line-clamp: 6; }
  .pill[data-kind="hint"] .text { color: #a1a1aa; }
  .pill[data-kind="error"] .text { color: #fca5a5; }
  .icon { flex: none; display: flex; align-items: center; justify-content: center; width: 18px; height: 18px; }
  .bars { display: flex; align-items: center; gap: 3px; height: 16px; }
  /* Still while just listening; they move only while words are coming in (transform only, so it's cheap). */
  .bars i { width: 3px; height: 15px; border-radius: 2px; background: #8b8bff; transform: scaleY(.4); }
  .bars i:nth-child(2) { transform: scaleY(.7); }
  .pill[data-kind="hear"] .bars i { animation: bar 1s ease-in-out infinite; }
  .pill[data-kind="hear"] .bars i:nth-child(2) { animation-delay: .15s; }
  .pill[data-kind="hear"] .bars i:nth-child(3) { animation-delay: .3s; }
  @keyframes bar { 0%, 100% { transform: scaleY(.33); } 50% { transform: scaleY(1); } }
  .spin {
    width: 14px; height: 14px; border-radius: 50%;
    border: 1.5px solid rgba(139, 139, 255, .3); border-top-color: #8b8bff; animation: spin .8s linear infinite;
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: #8b8bff; }
  .pill[data-kind="error"] .dot { background: #f87171; }
  @media (prefers-reduced-motion: reduce) {
    .pill { transition: opacity .18s ease; transform: translate(-50%, 0); }
    .pill[data-kind="hear"] .bars i, .spin { animation: none; }
  }
  @media print { .pill { display: none; } }
  /* Low vision ("increase contrast" on the computer): solid black, white text, a bright rim, bigger text. */
  @media (prefers-contrast: more), (forced-colors: active) {
    .pill, .pill[data-compact="true"] {
      background: #000; color: #fff; text-shadow: none; font-size: 17px;
      box-shadow: 0 0 0 2px #fff, 0 0 0 4px #000;
    }
    .pill[data-kind="hint"] .text { color: #fff; }
    .pill[data-kind="error"] .text { color: #ffb4b4; }
    .bars i, .dot { background: #ffd60a; }
  }
`;

type Look = { kind: "hear" | "work" | "reply" | "error" | "hint"; icon: "bars" | "spin" | "dot"; text: string };

/** What the pill should show, or null to hide it. */
export function pillLook(u: PillUpdate): Look | null {
  if (u.interim && u.ears.listening) return { kind: "hear", icon: "bars", text: u.interim };
  if (u.worker.working) return { kind: "work", icon: "spin", text: u.worker.detail ?? "Working…" };
  // The grid shows its own instructions at the top; don't repeat them at the bottom.
  if (u.reply && !(u.worker.grid && u.reply.kind === "navi")) {
    return { kind: u.reply.kind === "error" ? "error" : "reply", icon: "dot", text: u.reply.text };
  }
  if (u.ears.micError && u.worker.listening) return { kind: "error", icon: "dot", text: u.ears.micError };
  // A helper out of sight has a question: shown, never said (it may be mid-conversation here).
  const asking = u.worker.helpers?.find((h) => h.question);
  if (asking) return { kind: "hint", icon: "dot", text: `Helper ${asking.id} has a question. Say “what does the helper want?”` };
  // Awake: show that it's listening (with Stay awake, a small listening mark only). Push to talk says so.
  if (u.ears.awake) return { kind: "hint", icon: "bars", text: u.ears.once ? "Listening for one command…" : u.stayAwake ? "" : "Listening…" };
  return null;
}

function ensurePill(): HTMLDivElement {
  if (pill && host?.isConnected) return pill;
  placeDirty = true;
  const made = ownContainer("pill");
  host = made.host;
  const root = made.root;
  const style = document.createElement("style");
  style.textContent = STYLE;
  pill = document.createElement("div");
  pill.className = "pill";
  // Navi speaks its replies aloud, so the pill isn't a live region (screen readers would say them twice).
  pill.setAttribute("aria-label", "Navi");
  icon = document.createElement("span");
  icon.className = "icon";
  icon.setAttribute("aria-hidden", "true");
  text = document.createElement("span");
  text.className = "text";
  pill.append(icon, text);
  root.append(style, pill);
  document.documentElement.append(host);
  return pill;
}

/** Whether the pill's place needs working out again, and the kind of caption it was worked out for. */
let placeDirty = true;
let placedKind = "";

/** The pending fade-in, cancelled if the pill is hidden first (or it would show again after hiding). */
let showFrame = 0;

function render() {
  const look = last && !last.away && document.visibilityState === "visible" ? pillLook(last) : null;
  if (!look) {
    cancelAnimationFrame(showFrame);
    if (pill) pill.dataset.shown = "false";
    return;
  }
  const el = ensurePill();
  el.dataset.kind = look.kind;
  el.dataset.compact = String(!look.text);
  if (icon!.dataset.icon !== look.icon) {
    icon!.dataset.icon = look.icon;
    icon!.innerHTML = look.icon === "bars" ? '<span class="bars"><i></i><i></i><i></i></span>' : `<span class="${look.icon}"></span>`;
  }
  // Measuring forces a layout, so only when focus moved or the caption changed kind (not on every word).
  if (placeDirty || el.dataset.kind !== placedKind) {
    el.dataset.place = coversFocus(el) ? "top" : "bottom";
    placeDirty = false;
    placedKind = look.kind;
  }
  // A long caption keeps its newest words in view.
  const shown = look.kind === "hear" && look.text.length > 140 ? `…${look.text.slice(-140)}` : look.text;
  if (text!.textContent !== shown) text!.textContent = shown;
  // Next frame, so a newly added pill fades in.
  cancelAnimationFrame(showFrame);
  showFrame = requestAnimationFrame(() => (el.dataset.shown = "true"));
}

/** The element with focus, inside shadow roots and same-page frames too. */
function focusedElement(): Element | null {
  let el: Element | null = document.activeElement;
  while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
  return el && el !== document.body && el !== document.documentElement ? el : null;
}

/** Whether the pill, at the bottom, would sit over the field the user is typing in. */
function coversFocus(el: HTMLDivElement): boolean {
  const focused = focusedElement();
  if (!focused || !focused.matches("input, textarea, select, [contenteditable], [contenteditable] *, [role=textbox], [role=combobox], [role=searchbox]")) return false;
  const rect = focused.getBoundingClientRect();
  const pillTop = innerHeight - 20 - Math.max(el.offsetHeight, 48) - 16;
  return rect.bottom > pillTop && rect.top < innerHeight;
}

export function updatePill(update: PillUpdate) {
  last = update;
  render();
}

const onVisibility = () => render();
/** Focus moved: the pill may need to move out of the way (or back). */
const onFocus = () => {
  placeDirty = true;
  if (pill?.dataset.shown === "true") render();
};

/** Shows the pill in this page (top frame only) and asks for Navi's current state. */
export function startPill() {
  if (window !== window.top) return;
  document.addEventListener("visibilitychange", onVisibility);
  document.addEventListener("focusin", onFocus);
  document.addEventListener("focusout", onFocus);
  if (document.visibilityState === "visible") {
    void chrome.runtime
      .sendMessage({ type: "pill:hello" })
      .then((update: PillUpdate | undefined) => update && updatePill(update))
      .catch(() => undefined);
  }
}

export function destroyPill() {
  document.removeEventListener("visibilitychange", onVisibility);
  document.removeEventListener("focusin", onFocus);
  document.removeEventListener("focusout", onFocus);
  host?.remove();
  host = pill = icon = text = null;
  last = null;
}
