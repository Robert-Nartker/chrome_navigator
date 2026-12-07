// Moving through a page by its structure, the way screen reader users do: headings, links, form fields,
// buttons and regions. "Next heading" moves to the next one after where the user is, scrolls it into
// view, briefly outlines it, focuses it when it can take focus (so "type …" goes into a field), and
// says what it is.

import type { StructureAction, StructureKind } from "../lib/protocol";
import { accessibleName } from "./snapshot";

const SELECTORS: Record<StructureKind, string> = {
  heading: "h1, h2, h3, h4, h5, h6, [role=heading]",
  link: "a[href], [role=link]",
  field:
    "input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]), textarea, select, " +
    "[contenteditable=''], [contenteditable=true], [role=textbox], [role=searchbox], [role=combobox], [role=checkbox], [role=radio], [role=switch], [role=slider], [role=spinbutton]",
  button: "button, [role=button], input[type=submit], input[type=button], input[type=reset], input[type=image], summary",
  landmark:
    "main, nav, aside, header, footer, form[aria-label], form[aria-labelledby], section[aria-label], section[aria-labelledby], search, " +
    "[role=main], [role=navigation], [role=banner], [role=contentinfo], [role=complementary], [role=search], [role=region], [role=form]",
};

const PLURAL: Record<StructureKind, string> = { heading: "headings", link: "links", field: "form fields", button: "buttons", landmark: "regions" };
const SINGULAR: Record<StructureKind, string> = { heading: "heading", link: "link", field: "form field", button: "button", landmark: "region" };

/** Where the user is: the last thing moved to, else what has focus, else the top of what's on screen. */
let cursor: Element | null = null;
/** What had focus, and how far the page was scrolled, right after the last move. */
let movedFocus: Element | null = null;
let movedScrollY = 0;

function shown(el: Element): boolean {
  if (el.closest("[aria-hidden=true], [hidden]")) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 || rect.height > 0;
}

function collect(kind: StructureKind): Element[] {
  const all = Array.from(document.querySelectorAll(SELECTORS[kind])).filter(shown);
  // Landmarks: a header or footer counts only at the top level (not inside an article).
  if (kind === "landmark") return all.filter((el) => !/^(header|footer)$/i.test(el.tagName) || !el.closest("article, aside, main, nav, section"));
  return all;
}

function headingLevel(el: Element): number {
  const m = /^H([1-6])$/.exec(el.tagName);
  return m ? Number(m[1]) : Number(el.getAttribute("aria-level")) || 2;
}

/** Where the user is now, in document order. */
function here(): Element | null {
  const focused = document.activeElement;
  const hasFocus = !!focused && focused !== document.body && focused !== document.documentElement;
  // The user moved on since (clicked into something else, or scrolled well away): start from there.
  if (cursor?.isConnected && (hasFocus ? focused === movedFocus : true) && Math.abs(scrollY - movedScrollY) < innerHeight / 2) return cursor;
  cursor = null;
  return hasFocus ? focused : null;
}

const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** The first element at or below the top of the screen: where "next" starts when nothing was visited yet. */
function firstOnScreen(items: Element[]): number {
  const i = items.findIndex((el) => el.getBoundingClientRect().bottom > 0);
  return i < 0 ? items.length : i;
}

function landmarkName(el: Element): string {
  const role = el.getAttribute("role") ?? "";
  const tag = el.tagName.toLowerCase();
  const kind =
    role === "main" || tag === "main"
      ? "Main content"
      : role === "navigation" || tag === "nav"
        ? "Navigation"
        : role === "banner" || tag === "header"
          ? "Page header"
          : role === "contentinfo" || tag === "footer"
            ? "Page footer"
            : role === "complementary" || tag === "aside"
              ? "Side panel"
              : role === "search" || tag === "search"
                ? "Search"
                : role === "form" || tag === "form"
                  ? "Form"
                  : "Region";
  const label = (el.getAttribute("aria-label") ?? "").trim() || (el.getAttribute("aria-labelledby") ? accessibleName(el) : "");
  return label ? `${kind}: ${label}` : kind;
}

function fieldState(el: Element): string {
  const role = el.getAttribute("role");
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    return `${el.type === "radio" ? "radio button" : "checkbox"}, ${el.checked ? "checked" : "not checked"}`;
  }
  if (role === "checkbox" || role === "radio" || role === "switch") {
    return `${role}, ${el.getAttribute("aria-checked") === "true" ? "checked" : "not checked"}`;
  }
  if (el instanceof HTMLSelectElement) return `menu, ${el.selectedOptions[0]?.textContent?.trim() || "nothing chosen"}`;
  const value =
    el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value : (el as HTMLElement).isContentEditable ? (el.textContent ?? "") : "";
  const kind = el instanceof HTMLInputElement && el.type === "password" ? "password field" : "text field";
  // A password is never read out.
  if (kind === "password field") return `${kind}, ${value ? "filled in" : "empty"}`;
  return `${kind}, ${value.trim() ? `says “${value.trim().slice(0, 80)}”` : "empty"}`;
}

/** What the user hears about an element: what it is, what it says, and where it is in the list. */
function describe(el: Element, kind: StructureKind, index: number, total: number): string {
  const name = kind === "landmark" ? landmarkName(el) : accessibleName(el) || unnamed(el);
  const where = `${index + 1} of ${total}`;
  switch (kind) {
    case "heading":
      return `${name}, heading level ${headingLevel(el)} (${where})`;
    case "link":
      return `${name}, link (${where})`;
    case "button":
      return `${name}, button (${where})`;
    case "field":
      return `${name}, ${fieldState(el)} (${where})`;
    case "landmark":
      return `${name} (${where})`;
  }
}

let outline: HTMLDivElement | null = null;
let outlineTimer: number | undefined;

/** A brief outline around the element, for anyone watching. */
function highlight(el: Element) {
  const rect = el.getBoundingClientRect();
  outline ??= Object.assign(document.createElement("div"), { id: "navi-structure-outline" });
  Object.assign(outline.style, {
    position: "fixed",
    left: `${rect.left - 4}px`,
    top: `${rect.top - 4}px`,
    width: `${rect.width + 8}px`,
    height: `${rect.height + 8}px`,
    border: matchMedia("(prefers-contrast: more), (forced-colors: active)").matches ? "5px solid #ffd60a" : "3px solid #4f46e5",
    borderRadius: "6px",
    pointerEvents: "none",
    zIndex: "2147483646",
    boxShadow: "0 0 0 3px rgba(255,255,255,.8)",
  });
  document.documentElement.append(outline);
  window.clearTimeout(outlineTimer);
  outlineTimer = window.setTimeout(() => outline?.remove(), 1800);
}

function moveTo(el: Element, kind: StructureKind, items: Element[]): string {
  cursor = el;
  el.scrollIntoView({ block: "center", behavior: "instant" as ScrollBehavior });
  // Links, fields and buttons take focus, so the next "type …" or "press enter" goes there.
  if (kind !== "heading" && kind !== "landmark") (el as HTMLElement).focus?.({ preventScroll: true });
  movedFocus = document.activeElement;
  movedScrollY = scrollY;
  highlight(el);
  return describe(el, kind, items.indexOf(el), items.length);
}

/** Words a name has in common with what was asked for, as a share of the asked words. */
function overlap(name: string, asked: string): number {
  const words = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 1);
  const want = words(asked);
  if (!want.length) return 0;
  const have = new Set(words(name));
  return want.filter((w) => have.has(w) || [...have].some((h) => h.startsWith(w) || w.startsWith(h))).length / want.length;
}

/** The text of the section the user is in: from its heading to the next heading of the same or a higher level. */
function sectionText(maxChars: number): string {
  const headings = collect("heading");
  const at = here();
  let start = at ? [...headings].reverse().find((h) => h === at || before(h, at)) : undefined;
  start ??= headings[Math.max(0, firstOnScreen(headings) - 1)] ?? headings[0];
  if (!start) throw new Error("This page has no headings, so it has no sections to read. Say “read this page” instead.");
  const level = headingLevel(start);
  const end = headings.slice(headings.indexOf(start) + 1).find((h) => headingLevel(h) <= level);
  // The words on the page from the heading to the end of the section: never script or style code, or hidden text.
  const parts: string[] = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  walker.currentNode = start;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (end && !before(node as unknown as Element, end) && !end.contains(node)) break;
    if (end?.contains(node)) break;
    const parent = node.parentElement;
    if (!parent || parent.closest("script, style, noscript, template, [hidden], [aria-hidden=true], #navi-structure-outline")) continue;
    if (!parent.checkVisibility?.()) continue;
    const words = (node.textContent ?? "").replace(/\s+/g, " ").trim();
    // Footnote marks ("[57]", "[a]") aren't read out.
    if (/^\[\s*[\w\s]{1,4}\]$/.test(words) || parent.closest("sup.reference")) continue;
    // Each block on its own line (a heading, a paragraph, an image's caption), so it's said as its own sentence.
    if (words) parts.push(/^(?:P|LI|H[1-6]|TD|TH|DT|DD|DIV|FIGCAPTION|CAPTION|BLOCKQUOTE)$/.test(parent.tagName) ? `\n${words}` : words);
  }
  const text = parts.join(" ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  cursor = start;
  movedFocus = document.activeElement;
  movedScrollY = scrollY;
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n[truncated]` : text;
}

/** The page's shape in a sentence or two: its main heading, its sections, and whether it has a form. */
function pageOutline(): string {
  const headings = collect("heading");
  const name = (el: Element) => accessibleName(el).slice(0, 60);
  const main = headings.find((h) => headingLevel(h) === 1) ?? headings[0];
  const rest = headings.filter((h) => h !== main);
  const top = rest.length ? Math.min(...rest.map(headingLevel)) : 0;
  const sections = rest.filter((h) => headingLevel(h) === top).map(name).filter(Boolean);
  const fields = collect("field").length;
  return [
    main ? `The main heading is “${name(main)}”.` : "",
    sections.length ? `Sections: ${sections.slice(0, 6).join(", ")}${sections.length > 6 ? `, and ${sections.length - 6} more` : ""}.` : "",
    fields ? `There's a form with ${fields} ${fields === 1 ? "field" : "fields"}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export function structure(kind: StructureKind, action: StructureAction, name?: string): { detail?: string; text?: string } {
  if (action === "readSection") return { text: sectionText(6000) };
  if (action === "outline") return { detail: pageOutline() };
  const items = collect(kind);
  if (!items.length) throw new Error(`There are no ${PLURAL[kind]} on this page.`);
  switch (action) {
    case "list": {
      const shownItems = items.slice(0, 12).map((el, i) => `${i + 1}, ${kind === "landmark" ? landmarkName(el) : accessibleName(el) || unnamed(el)}`);
      const more = items.length > 12 ? `. The first 12: ` : ": ";
      return { detail: `${items.length} ${items.length === 1 ? SINGULAR[kind] : PLURAL[kind]}${more}${shownItems.join(". ")}.` };
    }
    case "first":
      return { detail: moveTo(items[0], kind, items) };
    case "last":
      return { detail: moveTo(items[items.length - 1], kind, items) };
    case "next":
    case "previous": {
      const at = here();
      let index: number;
      if (at) {
        index =
          action === "next"
            ? items.findIndex((el) => el !== at && !el.contains(at) && before(at, el))
            : lastIndex(items, (el) => el !== at && !at.contains(el) && before(el, at));
      } else {
        const top = firstOnScreen(items);
        index = action === "next" ? (top < items.length ? top : -1) : top - 1;
      }
      if (index < 0) throw new Error(`No ${action === "next" ? "more" : "earlier"} ${PLURAL[kind]} ${action === "next" ? "after" : "before"} this point.`);
      return { detail: moveTo(items[index], kind, items) };
    }
    case "jump": {
      const asked = (name ?? "").trim();
      const scored = items.map((el) => ({ el, score: overlap(kind === "landmark" ? landmarkName(el) : accessibleName(el), asked) }));
      const best = scored.reduce((a, b) => (b.score > a.score ? b : a), { el: items[0], score: 0 });
      if (best.score < 0.5) throw new Error(`There's no ${SINGULAR[kind]} called “${asked}” on this page.`);
      return { detail: moveTo(best.el, kind, items) };
    }
  }
}

function lastIndex<T>(items: T[], test: (item: T) => boolean): number {
  for (let i = items.length - 1; i >= 0; i--) if (test(items[i])) return i;
  return -1;
}

/** Forget where the user was (a new page). */
export function resetStructure() {
  cursor = null;
  outline?.remove();
}

/**
 * What to say for a control with no name. A link says where it goes, as screen readers do (Hacker News's
 * logo is an image with no text: "no label, goes to this site's home page").
 */
function unnamed(el: Element): string {
  if (!(el instanceof HTMLAnchorElement) || !el.href) return "no label";
  try {
    const url = new URL(el.href);
    if (url.protocol === "mailto:") return "no label, an email link";
    if (url.protocol === "tel:") return "no label, a phone link";
    if (url.protocol !== "http:" && url.protocol !== "https:") return "no label";
    if (url.host !== location.host) return `no label, goes to ${url.host.replace(/^www\./, "")}`;
    if (url.pathname === location.pathname && url.hash) return "no label, goes to a part of this page";
    const last = url.pathname.split("/").filter(Boolean).pop();
    return last ? `no label, goes to ${decodeURIComponent(last).replace(/\.\w+$/, "").replace(/[_-]+/g, " ")}` : "no label, goes to this site's home page";
  } catch {
    return "no label";
  }
}
