// Google Docs, Sheets and Slides in the page: finding the hidden editor Google listens on, and giving it
// text and keys. Google draws the file on a canvas and reads the keyboard from an unseen editable element:
// in Docs and Slides inside a small frame, in Sheets one named "waffle-rich-text-editor" (the same one the
// SheetKeys extension drives).

import type { GoogleOp } from "../lib/protocol";
import { deepActiveElement } from "./snapshot";

const IS_MAC = /mac/i.test(navigator.platform);

export function onGoogleFile(): boolean {
  return location.hostname === "docs.google.com" && /\/(?:document|spreadsheets|presentation)\/.*\bd\//.test(location.pathname);
}

const onSheet = () => /\/spreadsheets\//.test(location.pathname);
const sheetEditor = () => document.getElementById("waffle-rich-text-editor");
const nameBox = () => document.querySelector<HTMLInputElement>("#t-name-box, input.waffle-name-box");

function editor(): HTMLElement {
  if (onSheet()) {
    const el = sheetEditor();
    if (el) return el;
  } else {
    const frame = document.querySelector<HTMLIFrameElement>("iframe.docs-texteventtarget-iframe");
    const inside = frame?.contentDocument;
    const el = inside?.querySelector<HTMLElement>("[contenteditable=true]") ?? inside?.body;
    if (el) return el;
  }
  throw new Error("This file isn't open for editing, so I can't type in it.");
}

/** Whether the keyboard is in an ordinary box (find, a comment, the file's name), not the file itself. */
export function inOrdinaryField(): boolean {
  const el = deepActiveElement();
  if (!el || el === sheetEditor() || el === nameBox() || el.closest("#t-formula-bar-input, .cell-input")) return false;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable;
}

const KEY_CODES: Record<string, number> = {
  Enter: 13, Escape: 27, Tab: 9, Space: 32, Backspace: 8, Delete: 46, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, PageUp: 33, PageDown: 34, Home: 36, End: 35,
};

/** Presses a key in the file. `ctrl` is the platform's own (Command on a Mac). */
export function googleKey(key: string, { ctrl = false, times = 1 }: { ctrl?: boolean; times?: number } = {}) {
  const el = editor();
  el.focus();
  const letter = key.length === 1;
  const keyCode = KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0);
  // On a Mac, the start and end of a file are Command with the arrows.
  const macEdge = IS_MAC && ctrl && (key === "Home" || key === "End");
  const init: KeyboardEventInit & { keyCode: number; which: number } = {
    key: macEdge ? (key === "Home" ? "ArrowUp" : "ArrowDown") : key === "Space" ? " " : key,
    code: letter ? `Key${key.toUpperCase()}` : macEdge ? (key === "Home" ? "ArrowUp" : "ArrowDown") : key,
    keyCode: macEdge ? (key === "Home" ? 38 : 40) : keyCode,
    which: macEdge ? (key === "Home" ? 38 : 40) : keyCode,
    ctrlKey: ctrl && !IS_MAC,
    metaKey: ctrl && IS_MAC,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
  for (let i = 0; i < times; i++) {
    el.dispatchEvent(new KeyboardEvent("keydown", init));
    if (!ctrl && (letter || key === "Enter" || key === "Space")) el.dispatchEvent(new KeyboardEvent("keypress", init));
    el.dispatchEvent(new KeyboardEvent("keyup", init));
  }
}

function paste(text: string) {
  const el = editor();
  el.focus();
  const data = new DataTransfer();
  data.setData("text/plain", text);
  el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true }));
}

/** Character by character, as a keyboard would. */
function typeCharacters(text: string) {
  const el = editor();
  el.focus();
  for (const ch of text) {
    if (ch === "\n") {
      googleKey("Enter");
      continue;
    }
    const init = { key: ch, charCode: ch.charCodeAt(0), keyCode: ch.charCodeAt(0), which: ch.charCodeAt(0), bubbles: true, cancelable: true, composed: true };
    el.dispatchEvent(new KeyboardEvent("keypress", init));
  }
}

/** What Navi typed last in this file, and when: the next phrase gets a space before it, and "delete that" takes it out. */
interface Typed {
  length: number;
  end: string;
}
let last: Typed | null = null;
let beforeInsert: Typed | null = null;
// Any key or click of the user's own: the cursor may be anywhere now.
for (const type of ["keydown", "mousedown"]) window.addEventListener(type, (e) => e.isTrusted && (last = null), true);

function insert(text: string, how: "paste" | "keys", again = false) {
  if (again) last = beforeInsert;
  beforeInsert = last;
  const spaced = !onSheet() && last && /\S$/.test(last.end) && !/^[\s.,!?;:)\]'’”]/.test(text) ? ` ${text}` : text;
  if (how === "paste") paste(spaced);
  else typeCharacters(spaced);
  last = { length: [...spaced].length, end: spaced };
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Selects a cell, and returns the one Sheets says is selected. */
async function goToCell(cell: string): Promise<string> {
  const shown = () => nameBox()?.value.trim().toUpperCase() ?? "";
  const arrived = async () => {
    for (let i = 0; i < 15 && shown() !== cell; i++) await pause(100);
    return shown() === cell;
  };
  // Sheets' own link to a cell (…#gid=0&range=B2) moves the selection without loading the page again.
  const hash = new URLSearchParams(location.hash.slice(1));
  hash.set("range", cell);
  location.hash = hash.toString().replace(/%3A/gi, ":");
  if (await arrived()) return cell;
  // Else the cell box at the top left, as a person would.
  const box = nameBox();
  if (box) {
    box.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(box, cell);
    box.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: cell }));
    const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    box.dispatchEvent(new KeyboardEvent("keydown", enter));
    box.dispatchEvent(new KeyboardEvent("keyup", enter));
    // The box shows what was typed in it either way: only once the keyboard is back in the grid did it work.
    await pause(200);
    if (deepActiveElement() !== box && (await arrived())) return cell;
  }
  return "";
}

const formulaBar = () => document.querySelector<HTMLElement>("#t-formula-bar-input .cell-input, #t-formula-bar-input-container .cell-input, #t-formula-bar-input");

async function fillCells(start: string, rows: string[][], how: "paste" | "keys") {
  if (how === "paste") return paste(rows.map((r) => r.join("\t")).join("\n"));
  const m = /^([A-Z]+)(\d+)$/.exec(start)!;
  const letters = (n: number): string => (n < 0 ? "" : letters(Math.floor(n / 26) - 1) + String.fromCharCode(65 + (n % 26)));
  const first = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  for (const [y, row] of rows.entries()) {
    for (const [x, value] of row.entries()) {
      const cell = `${letters(first + x)}${Number(m[2]) + y}`;
      if (!value || (await goToCell(cell)) !== cell) continue;
      const el = editor();
      el.focus();
      // Real text input (Chrome marks it as such), then Enter to keep it.
      document.execCommand("insertText", false, value);
      googleKey("Enter");
      await pause(60);
    }
  }
}

export async function google(op: GoogleOp): Promise<{ detail?: string; text?: string; cell?: string }> {
  switch (op.do) {
    case "where":
      return onSheet()
        ? { detail: inOrdinaryField() ? "field" : "file", cell: nameBox()?.value.trim().toUpperCase(), text: formulaBar()?.innerText?.trim() ?? "" }
        : { detail: inOrdinaryField() ? "field" : "file" };
    case "goto":
      return { detail: await goToCell(op.cell) };
    case "insert":
      insert(op.text, op.how, op.again);
      return { detail: "typed" };
    case "cells":
      await fillCells(op.start, op.rows, op.how);
      return { detail: "typed" };
    case "key":
      googleKey(op.key, { ctrl: op.ctrl, times: op.times });
      if (op.ctrl) last = null;
      return { detail: `pressed ${op.key}` };
  }
}

/** Voice editing in a Google file. */
export function googleEdit(action: string, count = 1): string {
  switch (action) {
    case "deleteLast":
      if (!last) throw new Error("I haven't typed anything here to delete.");
      googleKey("Backspace", { times: last.length });
      last = null;
      return "deleted what I typed";
    case "deleteWords": {
      const el = editor();
      el.focus();
      // Option+Backspace on a Mac, Ctrl+Backspace elsewhere.
      const init = { key: "Backspace", code: "Backspace", keyCode: 8, which: 8, ctrlKey: !IS_MAC, altKey: IS_MAC, bubbles: true, cancelable: true, composed: true };
      for (let i = 0; i < count; i++) {
        el.dispatchEvent(new KeyboardEvent("keydown", init));
        el.dispatchEvent(new KeyboardEvent("keyup", init));
      }
      last = null;
      return count === 1 ? "deleted the last word" : `deleted the last ${count} words`;
    }
    case "selectAll":
      googleKey("a", { ctrl: true });
      last = null;
      return "selected all";
    case "undo":
      googleKey("z", { ctrl: true });
      last = null;
      return "undone";
    case "newline":
      googleKey("Enter");
      last = null;
      return "new line";
    case "clear":
      // In a sheet, the selected cells. A whole document is never wiped by one short phrase.
      if (!onSheet()) throw new Error("I won't clear a whole document. Say select all, then press backspace, if you really want that.");
      googleKey("Delete");
      return "cleared";
    default:
      throw new Error("I can't do that in a Google file.");
  }
}
