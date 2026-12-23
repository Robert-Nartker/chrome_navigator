// Numbered badges over clickable elements ("click 12"), plus a brief highlight
// flash on whatever Navi is about to act on.

import { ownContainer } from "./own";
import { resolveElement, takeSnapshot } from "./snapshot";
import type { PageSnapshot } from "../lib/protocol";

let host: HTMLElement | null = null;
let layer: HTMLDivElement | null = null;
let visible = false;
let shownGen = 0;
let refreshTimer: number | undefined;

const STYLE = `
  :host { all: initial; }
  .layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
  /* Dark tags with a light rim: readable on light and dark pages alike. */
  .badge {
    position: fixed; transform: translate(-30%, -40%);
    font: 600 11px/1 ui-monospace, "SF Mono", "Cascadia Mono", Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums; letter-spacing: -.01em;
    color: #fafafa; background: rgba(24, 24, 27, .92);
    border-radius: 4px; padding: 3px 4px; min-width: 16px; text-align: center; box-sizing: border-box;
    box-shadow: 0 0 0 1px rgba(255, 255, 255, .75), 0 1px 4px rgba(0, 0, 0, .3);
  }
  .flash {
    position: fixed; border: 2px solid #6b6bf0; border-radius: 6px;
    background: rgba(107, 107, 240, .12); transition: opacity .5s ease; pointer-events: none;
  }
  /* Low vision ("increase contrast"): solid black tags with yellow numbers, larger, and a thick outline. */
  @media (prefers-contrast: more), (forced-colors: active) {
    .badge { font-size: 15px; padding: 4px 6px; color: #ffd60a; background: #000; box-shadow: 0 0 0 2px #fff; }
    .flash { border: 4px solid #ffd60a; background: none; box-shadow: 0 0 0 2px #000; }
  }
`;

function ensureLayer(): HTMLDivElement {
  if (layer && host?.isConnected) return layer;
  const made = ownContainer("overlay");
  host = made.host;
  const root = made.root;
  const style = document.createElement("style");
  style.textContent = STYLE;
  layer = document.createElement("div");
  layer.className = "layer";
  root.append(style, layer);
  document.documentElement.append(host);
  return layer;
}

function render(snapshot: PageSnapshot) {
  const target = ensureLayer();
  target.querySelectorAll(".badge").forEach((b) => b.remove());
  shownGen = snapshot.gen;
  const frag = document.createDocumentFragment();
  for (const info of snapshot.elements) {
    if (!info.inViewport) continue;
    const el = resolveElement(info.id, snapshot.gen);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    const badge = document.createElement("div");
    badge.className = "badge";
    badge.textContent = String(info.id);
    badge.style.left = `${Math.max(rect.left, 2)}px`;
    badge.style.top = `${Math.max(rect.top, 2)}px`;
    frag.append(badge);
  }
  target.append(frag);
}

function scheduleRefresh() {
  if (!visible) return;
  window.clearTimeout(refreshTimer);
  layer?.querySelectorAll<HTMLElement>(".badge").forEach((b) => (b.style.opacity = "0.25"));
  refreshTimer = window.setTimeout(() => {
    if (visible) render(takeSnapshot());
  }, 250);
}

export function showBadges(snapshot?: PageSnapshot): PageSnapshot {
  const snap = snapshot ?? takeSnapshot();
  visible = true;
  render(snap);
  return snap;
}

export function hideBadges() {
  visible = false;
  layer?.querySelectorAll(".badge").forEach((b) => b.remove());
}

export function badgesVisible(): boolean {
  return visible;
}

/** The generation whose numbers are on screen, so "click 12" matches what the user sees. */
export function displayedGeneration(): number | undefined {
  return visible ? shownGen : undefined;
}

/** Re-renders badges after the page changes (called with fresh snapshots). */
export function refreshBadges(snapshot: PageSnapshot) {
  if (visible) render(snapshot);
}

export function flash(el: Element) {
  const rect = el.getBoundingClientRect();
  const box = document.createElement("div");
  box.className = "flash";
  Object.assign(box.style, {
    left: `${rect.left - 3}px`,
    top: `${rect.top - 3}px`,
    width: `${rect.width + 6}px`,
    height: `${rect.height + 6}px`,
  });
  ensureLayer().append(box);
  window.setTimeout(() => (box.style.opacity = "0"), 350);
  window.setTimeout(() => box.remove(), 900);
}

addEventListener("scroll", scheduleRefresh, { passive: true, capture: true });
addEventListener("resize", scheduleRefresh, { passive: true });

/** Removes badges and listeners (when a newer copy of the content script takes over). */
export function destroyOverlay() {
  visible = false;
  window.clearTimeout(refreshTimer);
  removeEventListener("scroll", scheduleRefresh, { capture: true });
  removeEventListener("resize", scheduleRefresh);
  host?.remove();
  host = null;
  layer = null;
}
