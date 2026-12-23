// Browser-level control (tabs, navigation) plus a typed channel to the content
// script in the tab being controlled. Runs in Navi's background service worker.

import { resolveSite } from "./sites";
import type { ContentRequest, ContentResponse, ElementInfo, MediaAction, PageSnapshot } from "./protocol";

const WEB_URL = /^(https?|file|ftp):/;

class RestrictedPageError extends Error {
  constructor(url?: string) {
    super(
      url?.startsWith("chrome")
        ? "Chrome doesn't let extensions control its own pages. Open a website first."
        : "I can't control this page.",
    );
  }
}

export function isWebUrl(url?: string): boolean {
  return !!url && WEB_URL.test(url) && !url.startsWith("https://chromewebstore.google.com");
}

/**
 * The window Navi acts in for the command running now: the one it was given in, or the one Navi is
 * pinned to. Unset between commands.
 */
let workWindow: number | undefined;
/** The window Navi is pinned to, if it is (see window-pin.ts). */
let pinnedWindow: number | undefined;
/** Tests: stands in for the window with focus (headless Chrome doesn't move focus). */
let focusForTests: number | undefined;

export function setWorkWindow(id: number | undefined) {
  workWindow = id;
}

export function setPinnedWindow(id: number | undefined) {
  pinnedWindow = id;
}

export function setFocusedWindowForTests(id: number | undefined) {
  focusForTests = id;
}

/** The window the user is using. */
export async function focusedWindowId(): Promise<number | undefined> {
  if (focusForTests !== undefined) return focusForTests;
  return (await chrome.windows.getCurrent().catch(() => undefined))?.id;
}

/**
 * Navi's window: where the command running now was given, else the window Navi is pinned to, else the
 * one the user is using. Everything Navi shows or opens goes there (the pill, new tabs, the AI's work).
 */
export async function naviWindowId(): Promise<number | undefined> {
  return workWindow ?? pinnedWindow ?? (await focusedWindowId());
}
const windowId = naviWindowId;

/**
 * The tab Navi acts on: the active tab in its window, else that window's (or any) most recent web tab.
 * `inWindow`: a helper agent's own window instead.
 */
export async function targetTab(inWindow?: number): Promise<chrome.tabs.Tab> {
  const win = inWindow ?? (await windowId());
  const [active] = await chrome.tabs.query(win !== undefined ? { active: true, windowId: win } : { active: true, lastFocusedWindow: true });
  if (active && !isExtensionPage(active.url)) return active;
  const tabs = await chrome.tabs.query({});
  const web = tabs
    .filter((t) => isWebUrl(t.url))
    .sort((a, b) => Number(b.windowId === win) - Number(a.windowId === win) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  if (web[0]) return web[0];
  if (active) return active;
  throw new Error("No tab to control.");
}

function isExtensionPage(url?: string) {
  return !!url && url.startsWith(`chrome-extension://${chrome.runtime.id}/`);
}

/** Tabs getting the page script right now: two requests at once must not put in two copies. */
const injecting = new Map<number, Promise<unknown>>();
async function inject(tabId: number) {
  const running = injecting.get(tabId) ?? chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] }).finally(() => injecting.delete(tabId));
  injecting.set(tabId, running);
  await running;
}

/** Longest Navi waits for a page to answer: a frozen or busy page mustn't leave Navi stuck. */
const PAGE_TIMEOUT_MS = 20_000;

/** Sends a request to the page, injecting the content script first if needed. */
async function sendToPage(tab: chrome.tabs.Tab, req: ContentRequest): Promise<ContentResponse> {
  if (tab.id === undefined) throw new Error("No tab to control.");
  // A page still on its way (a link clicked a moment ago): act on it once it's there, not on the page
  // being left, where the action is lost ("click past", then "scroll down" on Hacker News scrolled the
  // old page).
  const tabId = tab.id;
  const live = await chrome.tabs.get(tabId).catch(() => undefined);
  if (live?.pendingUrl) tab = await waitForLoad(tabId);
  if (!isWebUrl(tab.url)) throw new RestrictedPageError(tab.url);
  const send = () =>
    new Promise<ContentResponse | undefined>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`The page didn't answer within ${PAGE_TIMEOUT_MS / 1000} seconds.`)), PAGE_TIMEOUT_MS);
      (chrome.tabs.sendMessage(tabId, req) as Promise<ContentResponse | undefined>).then(
        (res) => (clearTimeout(timer), resolve(res)),
        (err: unknown) => (clearTimeout(timer), reject(err)),
      );
    });
  let res: ContentResponse | undefined;
  try {
    res = await send();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/port closed|message channel closed/i.test(message)) {
      // The action navigated away before the page could reply; it did run.
      return { ok: true, detail: "Done" };
    }
    if (!/Receiving end does not exist|Could not establish connection/i.test(message)) throw err;
    // Tabs opened before the extension was installed have no content script yet.
    try {
      await inject(tabId);
    } catch {
      throw new RestrictedPageError(tab.url);
    }
    res = await send();
  }
  if (!res) throw new Error("The page didn't respond.");
  return res;
}

export async function pageRequest(tab: chrome.tabs.Tab, req: ContentRequest): Promise<ContentResponse & { ok: true }> {
  const res = await sendToPage(tab, req);
  if (!res.ok) throw new Error(res.error);
  return res;
}

export async function snapshot(tab: chrome.tabs.Tab): Promise<PageSnapshot> {
  const res = await pageRequest(tab, { kind: "snapshot" });
  if (!res.snapshot) throw new Error("Couldn't read the page.");
  return res.snapshot;
}

/** Waits until the tab finishes loading (or a timeout), then lets the page settle. */
export async function waitForLoad(tabId: number, timeoutMs = 8000): Promise<chrome.tabs.Tab> {
  const started = Date.now();
  const before = (await chrome.tabs.get(tabId).catch(() => undefined))?.url;
  // Give navigations triggered by a click a moment to start.
  await sleep(250);
  let first = true;
  while (Date.now() - started < timeoutMs) {
    const tab = await chrome.tabs.get(tabId);
    if (tab.status === "complete") {
      // Nothing started loading (a menu, a button on the page): no page to let settle.
      if (first && tab.url === before) return tab;
      await sleep(300);
      return chrome.tabs.get(tabId);
    }
    first = false;
    await sleep(150);
  }
  return chrome.tabs.get(tabId);
}

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A tab with nothing in it yet: a new tab page or a blank one. */
function isBlankTab(url?: string): boolean {
  return !url || /^(?:about:blank|chrome:\/\/(?:newtab|new-tab-page)|chrome-search:\/\/local-ntp)/.test(url);
}

/**
 * Opens a URL in this tab, or with `newTab` in a new one next to it (a blank tab is simply reused).
 * Spoken commands decide by their verb: "open" opens a new tab, "go to" stays in this one.
 */
export async function navigate(url: string, newTab: boolean, inWindow?: number): Promise<chrome.tabs.Tab> {
  const current = await targetTab(inWindow).catch(() => undefined);
  const usable = !!current?.id && !isExtensionPage(current.url);
  if (!usable || (newTab && !isBlankTab(current.url))) {
    const tab = await chrome.tabs.create({
      url,
      active: true,
      ...(usable ? { index: current.index + 1, openerTabId: current.id, windowId: current.windowId } : { windowId: inWindow ?? (await windowId()) }),
    });
    return loaded(await waitForLoad(tab.id!), url);
  }
  await chrome.tabs.update(current.id!, { url, active: true });
  return loaded(await waitForLoad(current.id!), url);
}

/**
 * The tab, if the page came up. Chrome's own error page ("This site can't be reached") has the address and
 * a title like any other, so "Opened cnn.com" would be said over it, and someone who can't see it believes it.
 */
async function loaded(tab: chrome.tabs.Tab, url: string): Promise<chrome.tabs.Tab> {
  if (tab.id === undefined || tab.status !== "complete" || !isWebUrl(tab.url)) return tab;
  const problem = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => true }).then(
    () => "",
    (err: unknown) => (err instanceof Error ? err.message : String(err)),
  );
  if (/error page/i.test(problem)) throw new Error(`${hostOf(url) || "That page"} didn't load. The address may be wrong, or the internet connection may be down.`);
  return tab;
}

/**
 * The tabs among these with typing that hasn't been sent or saved, which closing would lose. Tabs that
 * don't answer quickly (Chrome pages, tabs asleep in the background) count as having none.
 */
export async function tabsWithUnsavedTyping(tabs: chrome.tabs.Tab[]): Promise<chrome.tabs.Tab[]> {
  const ask = async (t: chrome.tabs.Tab) => {
    if (t.id === undefined || !isWebUrl(t.url) || t.discarded) return false;
    const reply = chrome.tabs.sendMessage(t.id, { kind: "unsaved" } satisfies ContentRequest) as Promise<ContentResponse | undefined>;
    const res = await Promise.race([reply.catch(() => undefined), sleep(500).then(() => undefined)]);
    return !!(res?.ok && res.unsaved);
  };
  const unsaved = await Promise.all(tabs.map(ask));
  return tabs.filter((_, i) => unsaved[i]);
}

/**
 * Goes back a page, exactly like Chrome's back button. With nothing to go back to (some sites change
 * filters and views without adding a page to go back to), it says so: it never closes the tab.
 */
export async function goBack(tab: chrome.tabs.Tab, steps = 1): Promise<chrome.tabs.Tab> {
  // A page still on its way (a link clicked a moment ago): go back from it once it's there. From the old
  // page, "go back" went one page too far (found on Hacker News: "click past", then "go back").
  const now = await chrome.tabs.get(tab.id!).catch(() => tab);
  if (now.pendingUrl) tab = await waitForLoad(tab.id!);
  // A page used only by voice never gets a real click or key press, and Chrome's back button (and
  // chrome.tabs.goBack) skips such pages, so "go back" jumped past the page just left. The page's own
  // history.go() doesn't skip them.
  if (await historyGo(tab, -steps)) return waitForLoad(tab.id!);
  try {
    for (let i = 0; i < steps; i++) await chrome.tabs.goBack(tab.id!);
  } catch {
    const opener = tab.openerTabId !== undefined ? await chrome.tabs.get(tab.openerTabId).catch(() => undefined) : undefined;
    const tip = opener ? ` To get back to “${opener.title || "the tab it came from"}”, say “close tab”.` : "";
    throw new Error(`There's no previous page in this tab.${tip}`);
  }
  return waitForLoad(tab.id!);
}

/**
 * A media command for a video inside an embedded frame (a YouTube player in an article, a course page):
 * Navi's page script runs only in the top frame. Acts in one frame only, so "play" never starts two: the
 * biggest video for "play", else the one playing (then the biggest). Null when no frame has a video.
 * Full screen needs a real click, so it isn't done here.
 */
export async function mediaInFrames(tab: chrome.tabs.Tab, action: MediaAction, seconds = 10, volume = 50): Promise<string | null> {
  if (tab.id === undefined || !isWebUrl(tab.url) || action === "fullscreen" || action === "exitFullscreen") return null;
  const tabId = tab.id;
  const found = await chrome.scripting
    .executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        // What shows inside the frame, not the video's own size: a small frame crops a big video.
        const area = (v: HTMLVideoElement) => {
          const r = v.getBoundingClientRect();
          return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        };
        const videos = [...document.querySelectorAll("video")];
        if (!videos.length) return null;
        return { playing: videos.some((v) => !v.paused && !v.ended), area: Math.max(...videos.map(area)) };
      },
    })
    .catch(() => []);
  const frames = found
    .filter((r) => r.frameId !== 0 && r.result)
    .map((r) => ({ frameId: r.frameId, ...(r.result as { playing: boolean; area: number }) }))
    // "Play" means the big player, not a small ad already playing beside it; the rest, what's playing.
    .sort((a, b) => (action === "play" || action === "restart" ? 0 : Number(b.playing) - Number(a.playing)) || b.area - a.area);
  if (!frames.length) return null;
  const [result] = await chrome.scripting
    .executeScript({
      target: { tabId, frameIds: [frames[0].frameId] },
      func: async (act: string, secs: number, vol: number) => {
        const videos = [...document.querySelectorAll("video")];
        // What shows inside the frame, not the video's own size: a small frame crops a big video.
        const area = (v: HTMLVideoElement) => {
          const r = v.getBoundingClientRect();
          return Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        };
        // "Play" means the big player in this frame, not a small preview already playing in it.
        const starting = act === "play" || act === "restart";
        const video = videos.sort((a, b) => (starting ? 0 : Number(!b.paused) - Number(!a.paused)) || area(b) - area(a))[0];
        if (!video) return null;
        // A video that never loads mustn't hold Navi up: every play() gets 3 seconds.
        const start = () => Promise.race([video.play(), new Promise((resolve) => setTimeout(resolve, 3000))]);
        const play = async () => {
          try {
            await start();
          } catch (err) {
            const name = err instanceof DOMException ? err.name : "";
            if (name === "NotAllowedError" && !video.muted) {
              // Without a click on the page, Chrome lets a video start only without sound.
              video.muted = true;
              await start().catch(() => undefined);
              return "playing without sound: Chrome only allows sound once the page has been clicked or typed in";
            }
            if (name === "NotSupportedError") return "This video can't play: its file didn't load, or Chrome can't play it.";
            return `The video didn't start (${name || "unknown error"}).`;
          }
          return video.paused ? "asked the video to play (it's still loading)" : "playing";
        };
        switch (act) {
          case "play":
            return play();
          case "pause":
            video.pause();
            return "paused";
          case "toggle":
            if (video.paused) return play();
            video.pause();
            return "paused";
          case "mute":
            video.muted = true;
            return "muted";
          case "unmute":
            video.muted = false;
            return "unmuted";
          case "forward":
            video.currentTime = Math.min(video.duration || Infinity, video.currentTime + secs);
            return `skipped ahead ${secs} seconds`;
          case "rewind":
            video.currentTime = Math.max(0, video.currentTime - secs);
            return `went back ${secs} seconds`;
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
            video.muted = vol === 0;
            video.volume = Math.min(1, Math.max(0, vol / 100));
            return `volume ${Math.round(video.volume * 100)}%`;
          case "restart":
            video.currentTime = 0;
            await start().catch(() => undefined);
            return "restarted";
          default:
            return null;
        }
      },
      args: [action, seconds, volume],
    })
    .catch(() => [{ result: null }]);
  return (result?.result as string | null) ?? null;
}

/** Whether the page has a video, and if it's playing (for reading a garbled "…the video"). Quick, or nothing. */
export async function videoState(tab: chrome.tabs.Tab | undefined): Promise<"playing" | "paused" | undefined> {
  if (!tab?.id || !isWebUrl(tab.url)) return undefined;
  const ask = chrome.scripting
    .executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => {
        const videos = [...document.querySelectorAll("video")];
        if (!videos.length) return undefined;
        return videos.some((v) => !v.paused && !v.ended) ? "playing" : "paused";
      },
    })
    .then((results) => {
      const states = results.map((r) => r.result as "playing" | "paused" | undefined);
      return states.includes("playing") ? "playing" : states.includes("paused") ? "paused" : undefined;
    })
    .catch(() => undefined);
  return Promise.race([ask, sleep(300).then(() => undefined)]);
}

/** Moves through the tab's history from inside the page. False if it can't (no web page, nothing to go to). */
async function historyGo(tab: chrome.tabs.Tab, delta: number): Promise<boolean> {
  const tabId = tab.id!;
  if (!isWebUrl(tab.url)) return false;
  const before = tab.url;
  let stop = () => {};
  const moved = new Promise<boolean>((resolve) => {
    const onUpdated = (id: number, change: { url?: string }) => {
      if (id === tabId && change.url && change.url !== before) stop();
    };
    const timer = setTimeout(() => finish(false), 2000);
    const finish = (ok: boolean) => {
      chrome.tabs.onUpdated.removeListener(onUpdated);
      clearTimeout(timer);
      resolve(ok);
    };
    stop = () => finish(true);
    chrome.tabs.onUpdated.addListener(onUpdated);
  });
  const [result] = await chrome.scripting
    .executeScript({
      target: { tabId },
      func: (d: number) => {
        // Only the page's own history: with nothing before it, there's nothing to do here.
        if (history.length <= 1) return false;
        history.go(d);
        return true;
      },
      args: [delta],
    })
    .catch(() => [{ result: false }]);
  if (!result?.result) {
    stop = () => {};
    return false;
  }
  return moved;
}

/**
 * The page's own search box, for "search for …" on a site Navi doesn't know: a search field, preferring
 * one named for the part of the site you're in ("Search Marketplace" over "Search Facebook" on
 * facebook.com/marketplace).
 */
export function pickSearchBox(elements: ElementInfo[], url: string | undefined): ElementInfo | undefined {
  const isSearch = (e: ElementInfo) =>
    e.role === "searchbox" || e.inputType === "search" || (["textbox", "combobox"].includes(e.role) && /\bsearch\b/i.test(e.name));
  let path: string[] = [];
  try {
    path = new URL(url ?? "").pathname.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
  } catch {
    // No URL: no preference.
  }
  const score = (e: ElementInfo) => {
    const name = e.name.toLowerCase();
    return path.filter((w) => name.includes(w)).length * 4 + (e.inViewport ? 2 : 0) + (e.role === "searchbox" ? 1 : 0);
  };
  return elements.filter(isSearch).sort((a, b) => score(b) - score(a))[0];
}

/** The tabs in Navi's window (or `inWindow`). */
export async function listTabs(inWindow?: number): Promise<chrome.tabs.Tab[]> {
  const win = inWindow ?? (await windowId());
  const tabs = await chrome.tabs.query(win !== undefined ? { windowId: win } : { currentWindow: true });
  return tabs.filter((t) => !isExtensionPage(t.url));
}

/**
 * Moves a tab into a new window, or into the user's other window (the one used most recently), and
 * shows it there. Returns the window it went to.
 */
export async function moveTab(tab: chrome.tabs.Tab, to: "new" | "other"): Promise<number> {
  if (tab.id === undefined) throw new Error("No tab to move.");
  if (to === "new") {
    const win = await chrome.windows.create({ tabId: tab.id, focused: true });
    return win!.id!;
  }
  const others = (await chrome.tabs.query({ active: true, windowType: "normal" }))
    .filter((t) => t.windowId !== tab.windowId)
    .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
  const target = others[0]?.windowId;
  if (target === undefined) throw new Error("There's no other window. Say “move this tab to a new window”.");
  await chrome.tabs.move(tab.id, { windowId: target, index: -1 });
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(target, { focused: true });
  return target;
}

/** Shows a tab. Its window comes to the front only if it's the one the user is using: Navi working in another window never takes focus. */
export async function activateTab(tab: chrome.tabs.Tab) {
  if (tab.id === undefined) return;
  await chrome.tabs.update(tab.id, { active: true });
  if (tab.windowId !== undefined && tab.windowId === (await focusedWindowId())) {
    await chrome.windows.update(tab.windowId, { focused: true });
  }
}

export async function cycleTab(offset: 1 | -1): Promise<chrome.tabs.Tab | undefined> {
  const tabs = await listTabs();
  const current = await targetTab();
  const idx = tabs.findIndex((t) => t.id === current.id);
  const next = tabs[(idx + offset + tabs.length) % tabs.length];
  if (next) await activateTab(next);
  return next;
}

export async function findTab(query: string): Promise<chrome.tabs.Tab | undefined> {
  const q = query.toLowerCase().replace(/\s+/g, " ").trim();
  const compact = q.replace(/\s+/g, "");
  const tabs = await listTabs();
  // A tab named in whole words first; letters inside a title only for a longer name (switching to the
  // wrong tab is easy to undo, but "switch to a" shouldn't pick the first tab with an "a" in it).
  // By its site before its title: any page can call itself "Gmail", but only Gmail is at mail.google.com.
  const site = resolveSite(q);
  const atSite = site ? tabs.find((t) => hostOf(t.url).replace(/^www\./, "") === hostOf(site).replace(/^www\./, "")) : undefined;
  if (atSite) return atSite;
  const named = tabs.find((t) => tabMatches({ url: t.url }, query)) ?? tabs.find((t) => tabMatches(t, query));
  if (named || compact.length < 4) return named;
  // (Longer names: also letters inside a title, as before.)
  return (
    tabs.find((t) => (t.title ?? "").toLowerCase().includes(q)) ??
    tabs.find((t) => hostOf(t.url).includes(compact)) ??
    tabs.find((t) => (t.title ?? "").toLowerCase().replace(/\s+/g, "").includes(compact))
  );
}

/** All tabs whose title or site matches the name (for actions that must not guess). */
export async function matchingTabs(query: string): Promise<chrome.tabs.Tab[]> {
  return (await listTabs()).filter((t) => tabMatches(t, query));
}

/**
 * Whether a tab is the one named: whole words of its title ("recipe" in "Easy Pasta Recipes"), or a part of
 * its site's address ("youtube" in youtube.com). Not letters inside a word: "close up", misheard "close
 * tab", mustn't close a tab called "Setup".
 */
export function tabMatches(tab: { title?: string; url?: string }, query: string): boolean {
  const q = query.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const compact = q.replace(/\s+/g, "");
  if (!compact) return false;
  const host = hostOf(tab.url).split(".");
  // A short name ("x", "hn") only as a site's whole name: as a title word it's too often a mishearing ("up").
  if (compact.length < 3) return host.includes(compact);
  const title = (tab.title ?? "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ");
  // Whole words, give or take a plural ("recipe" for "Recipes"; not "set" for "Setup", "down" for
  // "Downloads"). Only letters, digits and spaces are left in the name, so it's safe in a pattern.
  if (new RegExp(`(?:^|\\s)${q}(?:s|es)?(?:\\s|$)`, "u").test(title)) return true;
  // Said as one word ("youtube") for a title with spaces ("You Tube").
  const words = title.split(" ");
  if (compact.length >= 5 && words.some((_, i) => [1, 2, 3].some((n) => words.slice(i, i + n).join("") === compact))) return true;
  return host.some((part) => part === compact || part === `${compact}s`);
}

export function hostOf(url?: string): string {
  try {
    return new URL(url ?? "").hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

export async function zoom(direction: "in" | "out" | "reset") {
  const tab = await targetTab();
  if (tab.id === undefined) return;
  if (direction === "reset") return chrome.tabs.setZoom(tab.id, 0);
  const current = await chrome.tabs.getZoom(tab.id);
  const next = direction === "in" ? current * 1.2 : current / 1.2;
  await chrome.tabs.setZoom(tab.id, Math.min(5, Math.max(0.25, next)));
}

/** Where search_web searches (the query goes on the end). */
let searchUrl = "https://www.google.com/search?q=";

/** Tests search a page of their own (Playwright can't stand in for a tab the extension opens itself in time). */
export function setSearchUrlForTests(url: string) {
  searchUrl = url;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

/**
 * Searches the web in a background tab (the user's page stays in front) and returns the top results,
 * so the AI picks a page in one step instead of opening and reading a results page.
 */
export async function searchWeb(query: string, inWindow?: number): Promise<SearchResult[]> {
  const win = inWindow ?? (await windowId());
  const tab = await chrome.tabs.create({ url: searchUrl + encodeURIComponent(query), active: false, ...(win !== undefined ? { windowId: win } : {}) });
  try {
    await waitForLoad(tab.id!, 10_000);
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: collectSearchResults });
    return (res?.result as SearchResult[] | undefined) ?? [];
  } finally {
    // (The search page may have redirected: the address it ended on is the one Chrome remembers.)
    closedNavis((await chrome.tabs.get(tab.id!).catch(() => undefined))?.url);
    void chrome.tabs.remove(tab.id!).catch(() => undefined);
  }
}

/** Addresses of tabs Navi opened for itself and closed (searches, helpers' windows): "reopen tab" skips them. */
const navis: string[] = [];
export function closedNavis(url?: string) {
  if (!url || navis.includes(url)) return;
  navis.push(url);
  if (navis.length > 60) navis.shift();
}
export const wasNavis = (url?: string) => !!url && navis.includes(url);

/** Runs in the results page: each result is a link with a heading in it. */
function collectSearchResults(): SearchResult[] {
  const results: SearchResult[] = [];
  const seen = new Set<string>();
  for (const heading of document.querySelectorAll("a h3, a h2")) {
    const link = heading.closest("a");
    if (!link) continue;
    let url: URL;
    try {
      url = new URL(link.href);
      // Some results go through a redirect: /url?q=<the page>.
      const target = url.pathname === "/url" ? (url.searchParams.get("q") ?? url.searchParams.get("url")) : null;
      if (target) url = new URL(target);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(url.protocol) || url.hostname === location.hostname || seen.has(url.href)) continue;
    seen.add(url.href);
    const title = (heading.textContent ?? "").replace(/\s+/g, " ").trim();
    const block = link.closest("[data-hveid], .g, li, article") ?? link.parentElement?.parentElement;
    const snippet = (block?.textContent ?? "").replace(/\s+/g, " ").replace(title, "").trim().slice(0, 240);
    results.push({ title, url: url.href, snippet });
    if (results.length >= 8) break;
  }
  return results;
}
