// "Undo that": puts back what Navi's last command changed in the browser. Speech gets misheard, so any
// command may be the wrong one; being able to take it back in two words makes that harmless.
//
// Undoing the wrong thing would be worse than not undoing, so: only what that command can change is compared
// (a scroll never closes a tab), only in its window, only if it's still as the command left it, and a command
// there's no way back from is remembered as such, so "undo" never skips past it to an older one.

import { activateTab, goBack, hostOf, pageRequest, sleep, tabsWithUnsavedTyping, wasNavis, waitForLoad } from "./browser";
import type { Intent } from "./parser";

interface TabNote {
  id: number;
  url: string;
  title: string;
}

/** How things were just before a command, in its window. */
export interface Moment {
  at: number;
  window?: number;
  tabs: TabNote[];
  front?: TabNote;
  zoom?: number;
  place?: number;
}

/** What a command did: how to take it back, or that Navi can't. */
export interface Change {
  /** The run it belongs to. */
  run: number;
  at: number;
  /** The command it was ("closeTab", "type"). */
  did: string;
  /** Takes it back, and says what happened. Null: there's no way back (or it's not as it was left). */
  undo: (() => Promise<string | null>) | null;
}

/** Commands that only tell the user something, or only change what Navi shows: "undo" looks past them. */
const TELLING = new Set<string>([
  "time", "date", "listTabs", "listCommands", "help", "repeat", "whatHeard", "misheard", "whereAmI", "describeScreen", "structure", "ack", "readPage", "listThreads",
  "listHelpers", "helperQuestion", "wake", "sleep", "stop", "confirm", "undo", "undoLast", "showNumbers", "hideNumbers", "showGrid", "hideGrid", "panel", "shortcuts",
  "tutorial", "cell:read", "cell:go", "cell:move", "grid:zoom", "grid:back", "grid:hide", "grid:show",
]);
export const onlyTells = (intent: string) => TELLING.has(intent);

/** Commands that open, close, switch or load tabs. */
const TABS = new Set<string>([
  "newTab", "closeTab", "closeNamedTab", "closeOtherTabs", "open", "search", "siteSearch", "switchTab", "nextTab", "prevTab", "switchBack", "duplicateTab", "clickText",
  "clickNumber", "grid:click", "reopenTab", "siteHome", "nextPage", "back", "backN", "forward", "custom",
]);

const note = (t: chrome.tabs.Tab): TabNote => ({ id: t.id!, url: t.pendingUrl ?? t.url ?? "", title: t.title ?? "" });
/** The page, whatever part of it the address points to (Google Sheets moves between cells that way). */
const page = (url?: string) => (url ?? "").replace(/#.*$/, "");
const called = (t: TabNote) => t.title || hostOf(t.url) || "the tab";

/**
 * `acting`: the tab Navi is about to act on. Called just before the command and not waited for, so it adds no
 * delay: Chrome answers these in the order they're asked, so they still show how things were before it.
 */
export async function moment(acting: Promise<chrome.tabs.Tab>): Promise<Moment> {
  const at = Date.now();
  const everything = chrome.tabs.query({});
  const front = await acting.catch(() => undefined);
  const id = front?.id;
  const [tabs, zoom, place] = await Promise.all([
    everything,
    id === undefined ? undefined : chrome.tabs.getZoom(id).catch(() => undefined),
    // (A page that's slow to answer doesn't hold up the command.)
    front ? Promise.race([pageRequest(front, { kind: "place" }).then((r) => Number(r.detail), () => undefined), sleep(120).then(() => undefined)]) : undefined,
  ]);
  return { at, window: front?.windowId, tabs: tabs.filter((t) => t.id !== undefined && (!front || t.windowId === front.windowId) && !wasNavis(t.url)).map(note), front: front ? note(front) : undefined, zoom, place };
}

/** How to take back what this command did since `before`, or null if there's no way. */
export async function wayBack(before: Moment, intent: Intent["type"] | string): Promise<Change["undo"]> {
  const front = before.front;
  if (!front) return null;
  if (intent === "scroll") return before.place === undefined ? null : () => backToPlace(front, before.place!);
  if (intent === "zoom") return before.zoom === undefined ? null : () => backToZoom(front, before.zoom!);
  if (!TABS.has(intent)) return null;

  const now = await chrome.tabs.query(before.window === undefined ? {} : { windowId: before.window });
  const closed = before.tabs.filter((t) => !now.some((n) => n.id === t.id));
  const opened = now.filter((n) => n.id !== undefined && !wasNavis(n.url) && !before.tabs.some((t) => t.id === n.id)).map(note);
  if (closed.length) return () => reopen(closed, front);
  if (opened.length) return () => closeAgain(opened, front);
  const active = now.find((n) => n.active);
  if (active?.id !== undefined && active.id !== front.id) return () => switchBack(front);
  if (active && page(note(active).url) !== page(front.url)) return () => returnTo(front, note(active), intent);
  return null;
}

async function backToPlace(front: TabNote, place: number): Promise<string | null> {
  const tab = await chrome.tabs.get(front.id).catch(() => undefined);
  if (!tab || page(tab.url) !== page(front.url)) return null;
  await pageRequest(tab, { kind: "place", to: place });
  return "Back where you were on the page";
}

async function backToZoom(front: TabNote, zoom: number): Promise<string | null> {
  if (!(await chrome.tabs.get(front.id).catch(() => undefined))) return null;
  await chrome.tabs.setZoom(front.id, zoom);
  return `Zoom is back to ${Math.round(zoom * 100)}%`;
}

async function reopen(closed: TabNote[], front: TabNote): Promise<string | null> {
  const recent: chrome.sessions.Session[] = await chrome.sessions.getRecentlyClosed().catch(() => []);
  let back = 0;
  for (const t of closed) {
    const session = recent.find((s) => (s.tab ? s.tab.url === t.url : s.window?.tabs?.some((w) => w.url === t.url)));
    const id = session?.tab?.sessionId ?? session?.window?.sessionId;
    if (!id) continue;
    recent.splice(recent.indexOf(session!), 1);
    if (await chrome.sessions.restore(id).catch(() => undefined)) back++;
  }
  if (!back) return null;
  const was = await chrome.tabs.get(front.id).catch(() => undefined);
  if (was) await activateTab(was);
  return back === 1 ? `Reopened ${called(closed[0])}` : `Reopened ${back} tabs`;
}

async function closeAgain(opened: TabNote[], front: TabNote): Promise<string | null> {
  const open = (await Promise.all(opened.map((t) => chrome.tabs.get(t.id).catch(() => undefined)))).filter((t): t is chrome.tabs.Tab => !!t);
  if (!open.length) return null;
  // The user has been writing in it since: "undo" can't mean throwing that away.
  if ((await tabsWithUnsavedTyping(open)).length) return `${called(note(open[0]))} has typing that isn't sent or saved, so I left it open. To close it anyway, say: close tab`;
  const was = await chrome.tabs.get(front.id).catch(() => undefined);
  if (was) await activateTab(was);
  await chrome.tabs.remove(open.map((t) => t.id!));
  return `Closed ${open.length === 1 ? called(note(open[0])) : `${open.length} tabs`}`;
}

async function switchBack(front: TabNote): Promise<string | null> {
  const was = await chrome.tabs.get(front.id).catch(() => undefined);
  if (!was) return null;
  await activateTab(was);
  return `Back to ${called(note(was))}`;
}

/** The page the tab was on. Only from the page the command left it on: the user may have gone on since. */
async function returnTo(front: TabNote, after: TabNote, intent: string): Promise<string | null> {
  let tab = await chrome.tabs.get(front.id).catch(() => undefined);
  if (tab?.pendingUrl) tab = await waitForLoad(front.id);
  if (!tab || page(tab.url) === page(front.url)) return null;
  // (The address may have changed while loading: a redirect. A different site is the user's doing.)
  if (page(tab.url) !== page(after.url) && hostOf(tab.url) !== hostOf(after.url)) return null;
  if (intent === "back" || intent === "backN") {
    await chrome.tabs.goForward(front.id).catch(() => undefined);
    tab = await waitForLoad(front.id);
  } else tab = await goBack(tab);
  return page(tab.url) === page(front.url) ? `Back to ${called(note(tab))}` : `Went to ${called(note(tab))}, which may not be where you were`;
}
