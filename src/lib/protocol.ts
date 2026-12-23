// Message protocol between Navi's background worker (which runs the command pipeline) and
// the content script (which reads and acts on the page).

export type ScrollDirection = "up" | "down" | "left" | "right" | "top" | "bottom";
export type ScrollAmount = "small" | "page" | "large";

export const KEYS = [
  "Enter",
  "Escape",
  "Tab",
  "Space",
  "Backspace",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
] as const;
export type Key = (typeof KEYS)[number];

export type MediaAction =
  | "play"
  | "pause"
  | "toggle"
  | "mute"
  | "unmute"
  | "forward"
  | "rewind"
  | "fullscreen"
  | "exitFullscreen"
  | "faster"
  | "slower"
  | "normalSpeed"
  | "volumeUp"
  | "volumeDown"
  | "volume"
  | "restart";

/** "deleteLast": what Navi last typed there; "deleteWords": the last `count` words. */
export type EditAction = "selectAll" | "undo" | "clear" | "newline" | "deleteLast" | "deleteWords";

/** What "next heading", "list links" and the like move through. */
export type StructureKind = "heading" | "link" | "field" | "button" | "landmark";
/**
 * "jump": to the one with a name ("go to the pricing section"); "readSection": read the section the user is
 * in; "outline": a sentence or two about the page's shape, for "describe the screen" without an AI.
 */
export type StructureAction = "next" | "previous" | "first" | "last" | "list" | "jump" | "readSection" | "outline";

/** How the mouse grid presses the mouse at the chosen spot. */
export type GridClick = "click" | "doubleClick" | "rightClick";
export type GridAction = "show" | "zoom" | "back" | "hide" | GridClick;

/**
 * In a Google Doc, Sheet or deck (see google-files.ts). "where": the selected cell and its contents, and
 * whether the keyboard is in the file or an ordinary box; "insert" types at the cursor; "cells" fills cells.
 */
export type GoogleOp =
  | { do: "where" }
  | { do: "goto"; cell: string }
  /** `again`: the first way didn't arrive, so this isn't one more phrase after it. */
  | { do: "insert"; text: string; how: "paste" | "keys"; again?: boolean }
  | { do: "cells"; start: string; rows: string[][]; how: "paste" | "keys" }
  | { do: "key"; key: string; ctrl?: boolean; times?: number };

export type ContentRequest =
  | { kind: "google"; op: GoogleOp }
  | { kind: "ping" }
  | { kind: "snapshot" }
  | { kind: "showBadges" }
  | { kind: "hideBadges" }
  /** `guard` (helpers): refuse what the user can't take back, like Send or Buy (see content/guard.ts). */
  | { kind: "click"; id: number; gen?: number; guard?: boolean }
  | { kind: "hover"; id: number; gen?: number }
  | { kind: "type"; id?: number; gen?: number; text: string; submit: boolean; clear: boolean; guard?: boolean }
  | { kind: "select"; id: number; gen?: number; option: string }
  /** `id`: scroll the panel or list this element is in (a sidebar of filters), not the page. */
  | { kind: "scroll"; direction: ScrollDirection; amount: ScrollAmount; id?: number; gen?: number }
  | { kind: "pressKey"; key: Key; guard?: boolean }
  | { kind: "typeKeys"; text: string; submit: boolean; guard?: boolean }
  /** Where the page is scrolled to; `to`: back to there. */
  | { kind: "place"; to?: number }
  | { kind: "unsaved" }
  | { kind: "readPage"; maxChars: number }
  /** `ifPlaying`: only if a video is playing or sped up (else an empty detail and nothing done). */
  | { kind: "media"; action: MediaAction; seconds?: number; volume?: number; ifPlaying?: boolean }
  // Cells are keypad numbers 1-9, one per grid level: [5, 3] is block 3 inside block 5.
  // `image` (on show) is a picture of the tab taken before the grid covers it, to magnify small blocks.
  | { kind: "grid"; action: GridAction; cells?: number[]; image?: string }
  | { kind: "clickAt"; x: number; y: number; guard?: boolean }
  | { kind: "autoScroll"; action: "start" | "stop" | "faster" | "slower" }
  | { kind: "find"; text?: string }
  | { kind: "edit"; action: EditAction; count?: number }
  | { kind: "print" }
  | { kind: "structure"; what: StructureKind; action: StructureAction; name?: string };

export interface ElementInfo {
  /** Number shown on the badge; valid for the snapshot generation it came from. */
  id: number;
  role: string;
  name: string;
  tag: string;
  inputType?: string;
  href?: string;
  value?: string;
  checked?: boolean;
  inViewport: boolean;
}

export interface PageSnapshot {
  gen: number;
  url: string;
  title: string;
  elements: ElementInfo[];
  scrollY: number;
  scrollMax: number;
  focusedId?: number;
  dialogOpen: boolean;
  /** A fingerprint of the page's text: whether something an element list doesn't show has changed. */
  textKey?: string;
  /** Viewport size in CSS pixels (to map screenshot coordinates back to the page). */
  viewport: { width: number; height: number };
}

export type ContentResponse =
  | { ok: true; snapshot?: PageSnapshot; text?: string; detail?: string; cell?: string; gridActive?: boolean; active?: boolean; unsaved?: boolean }
  | { ok: false; error: string };
