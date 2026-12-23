// Content script entry: answers Navi's requests (from its background worker), and shows the floating pill.

import type { PillUpdate } from "../lib/messages";
import type { ContentRequest, ContentResponse } from "../lib/protocol";
import { autoScroll, click, edit, hover, findOnPage, media, place, pressKey, readPage, scroll, selectOption, typeKeys, typeText } from "./actions";
import { hasUnsavedTyping } from "./unsaved";
import { clickAtPoint, gridActive, hideGrid, runGrid } from "./grid";
import { google, googleEdit, googleKey, inOrdinaryField, onGoogleFile } from "./google";
import { badgesVisible, destroyOverlay, displayedGeneration, hideBadges, refreshBadges, showBadges } from "./overlay";
import { destroyPill, startPill, updatePill } from "./pill";
import { guardClick, guardSubmit } from "./guard";
import { accessibleName, deepActiveElement, resolveElement, takeSnapshot } from "./snapshot";
import { resetStructure, structure } from "./structure";

function element(id: number, gen?: number): Element {
  // Numbers the user reads off the screen refer to the badges currently shown.
  const el = resolveElement(id, gen ?? displayedGeneration());
  if (!el) throw new Error(`I can't find number ${id} anymore. The page may have changed.`);
  return el;
}

async function handle(req: ContentRequest): Promise<ContentResponse> {
  switch (req.kind) {
    case "ping":
      return { ok: true };
    case "snapshot": {
      const snapshot = takeSnapshot();
      refreshBadges(snapshot);
      return { ok: true, snapshot };
    }
    case "showBadges": {
      const was = badgesVisible();
      return { ok: true, snapshot: showBadges(), detail: was ? "visible" : "hidden" };
    }
    case "hideBadges":
      hideBadges();
      return { ok: true };
    case "click": {
      const el = element(req.id, req.gen);
      const name = accessibleName(el);
      if (req.guard) guardClick(el);
      click(el);
      return { ok: true, detail: name ? `Clicked ${name}` : "Clicked" };
    }
    case "hover": {
      const el = element(req.id, req.gen);
      const name = accessibleName(el);
      hover(el);
      return { ok: true, detail: name ? `Hovering over ${name}` : "Hovering" };
    }
    case "type": {
      const target = req.id !== undefined ? element(req.id, req.gen) : null;
      if (req.guard && req.submit) guardSubmit(target ?? deepActiveElement());
      return { ok: true, detail: typeText(target, req.text, req.submit, req.clear) };
    }
    case "select":
      return { ok: true, detail: selectOption(element(req.id, req.gen), req.option) };
    case "scroll":
      return { ok: true, detail: scroll(req.direction, req.amount, req.id !== undefined ? element(req.id, req.gen) : undefined) };
    case "google":
      return { ok: true, ...(await google(req.op)) };
    case "pressKey":
      if (req.guard && (req.key === "Enter" || req.key === "Space")) {
        guardClick(deepActiveElement());
        if (req.key === "Enter") guardSubmit(deepActiveElement());
      }
      if (onGoogleFile() && !inOrdinaryField()) {
        googleKey(req.key);
        return { ok: true, detail: `pressed ${req.key}` };
      }
      return { ok: true, detail: pressKey(req.key) };
    case "typeKeys":
      if (req.guard && req.submit) guardSubmit(deepActiveElement());
      return { ok: true, detail: typeKeys(req.text, req.submit) };
    case "place":
      return { ok: true, detail: String(place(req.to)) };
    case "unsaved":
      return { ok: true, unsaved: hasUnsavedTyping() };
    case "readPage":
      return { ok: true, text: readPage(req.maxChars) };
    case "media":
      return { ok: true, detail: await media(req.action, req.seconds, req.volume, req.ifPlaying) };
    case "grid": {
      const detail = await runGrid(req.action, req.cells, req.image);
      return { ok: true, detail, gridActive: gridActive() };
    }
    case "clickAt":
      if (req.guard) guardClick(document.elementFromPoint(req.x, req.y));
      return { ok: true, detail: clickAtPoint(req.x, req.y) };
    case "autoScroll":
      return { ok: true, ...autoScroll(req.action) };
    case "find":
      return { ok: true, detail: findOnPage(req.text) };
    case "edit":
      if (onGoogleFile() && !inOrdinaryField()) return { ok: true, detail: googleEdit(req.action, req.count) };
      return { ok: true, detail: edit(req.action, req.count) };
    case "print":
      window.setTimeout(() => window.print(), 50);
      return { ok: true, detail: "printing" };
    case "structure":
      return { ok: true, ...structure(req.what, req.action, req.name) };
  }
}

// A newer copy of this script replaces this one: with two, every click and every typed word would happen
// twice. A copy from the same extension is stopped through this isolated world (which the page can't see);
// one left over from before an update or dev reload, by the event below.
const world = globalThis as { __naviStop?: () => void };
world.__naviStop?.();
window.dispatchEvent(new CustomEvent("navi:teardown"));

const onMessage = (
  req: ContentRequest | PillUpdate,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (r: ContentResponse) => void,
) => {
  if ("type" in req) {
    if (req.type === "pill:update") updatePill(req);
    return false;
  }
  handle(req)
    .then(sendResponse)
    .catch((err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }));
  return true; // keep the channel open for the async response
};
chrome.runtime.onMessage.addListener(onMessage);
startPill();

// Keep badges in sync when single-page apps swap content without scrolling.
let mutationTimer: number | undefined;
const observer = new MutationObserver(() => {
  if (!badgesVisible()) return;
  window.clearTimeout(mutationTimer);
  mutationTimer = window.setTimeout(() => refreshBadges(takeSnapshot()), 400);
});
observer.observe(document.documentElement, { childList: true, subtree: true });

const stop = () => {
  observer.disconnect();
  window.clearTimeout(mutationTimer);
  destroyOverlay();
  destroyPill();
  hideGrid();
  autoScroll("stop");
  resetStructure();
  window.removeEventListener("navi:teardown", onTeardown);
  try {
    chrome.runtime.onMessage.removeListener(onMessage);
  } catch {
    // This copy's extension context is already gone.
  }
};
const onTeardown = () => {
  // The page can send this too: while this copy still works, only a dev reload means it.
  if (__DEV__ || !chrome.runtime?.id) stop();
};
window.addEventListener("navi:teardown", onTeardown);
world.__naviStop = stop;
