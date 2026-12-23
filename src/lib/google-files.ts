// Google Docs, Sheets and Slides. Google draws these files itself (a canvas), so the page has almost no
// text to read and no text field to type into. Navi reads them through Google's own export of the open
// file (exact, with the user's sign-in), and types through the hidden editor Google listens on
// (src/content/google.ts). Runs in Navi's background worker.
//
// Google can change how its editor takes text, so what Navi writes is checked by reading the file back:
// if one way of typing didn't arrive, the other is tried, and Navi never says it typed something it didn't.

import type { ContentRequest } from "./protocol";
import { pageRequest, sleep } from "./browser";

export type GoogleKind = "document" | "spreadsheets" | "presentation";

export interface GoogleFile {
  kind: GoogleKind;
  /** The file's address up to its id, with the account it's open in (/u/1/). */
  base: string;
  /** Sheets: the open sheet (the tabs at the bottom). Docs: the open document tab. */
  sheet?: string;
  docTab?: string;
}

export const GOOGLE_NAMES: Record<GoogleKind, string> = {
  document: "Google Doc",
  spreadsheets: "Google Sheet",
  presentation: "Google Slides deck",
};

/** The Google file open at this address, if it is one. */
export function googleFile(address?: string): GoogleFile | null {
  if (!address) return null;
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "docs.google.com") return null;
  // "/d/e/…" is a published copy: an ordinary page.
  const m = /^(\/(?:a\/[^/]+\/)?(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/(?!e\/)[\w-]+)(?:\/|$)/.exec(url.pathname);
  if (!m) return null;
  const hash = new URLSearchParams(url.hash.slice(1));
  return {
    kind: m[2] as GoogleKind,
    base: `${url.origin}${m[1]}`,
    ...(m[2] === "spreadsheets" ? { sheet: hash.get("gid") ?? url.searchParams.get("gid") ?? "" } : {}),
    ...(m[2] === "document" && url.searchParams.get("tab") ? { docTab: url.searchParams.get("tab")! } : {}),
  };
}

/** Where Google serves the file's contents, best first. */
export function exportUrls(file: GoogleFile): string[] {
  switch (file.kind) {
    case "spreadsheets": {
      const gid = file.sheet ? `&gid=${encodeURIComponent(file.sheet)}` : "";
      return [`${file.base}/export?format=csv${gid}`, `${file.base}/gviz/tq?tqx=out:csv&headers=0${gid}`];
    }
    case "document":
      return [`${file.base}/export?format=txt${file.docTab ? `&tab=${encodeURIComponent(file.docTab)}` : ""}`];
    case "presentation":
      return [`${file.base}/export/txt`];
  }
}

const EXPORT_MS = 15_000;

async function exported(file: GoogleFile): Promise<string> {
  let problem = "";
  for (const url of exportUrls(file)) {
    try {
      const res = await fetch(url, { credentials: "include", signal: AbortSignal.timeout(EXPORT_MS) });
      // A sign-in or "you need access" page instead of the file.
      if (res.ok && !/text\/html/i.test(res.headers.get("content-type") ?? "")) return (await res.text()).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
      problem = `Google answered ${res.status}`;
    } catch (err) {
      problem = err instanceof Error ? err.message : String(err);
    }
  }
  throw new Error(`Google didn't let me read this file (its owner may have turned off downloads). ${problem}`);
}

// ---------- Sheets: rows and cells ----------

export function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) rows.push([...row, cell]);
  while (rows.length && rows[rows.length - 1].every((c) => !c.trim())) rows.pop();
  return rows;
}

/** 0 is A, 25 is Z, 26 is AA. */
export function columnName(index: number): string {
  let name = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name;
  return name;
}

export function parseCell(ref: string): { column: number; row: number } | null {
  const m = /^\$?([a-z]{1,3})\$?([1-9]\d{0,6})$/i.exec(ref.trim());
  if (!m) return null;
  let column = 0;
  for (const ch of m[1].toUpperCase()) column = column * 26 + ch.charCodeAt(0) - 64;
  return { column: column - 1, row: Number(m[2]) - 1 };
}

export const cellName = (column: number, row: number) => `${columnName(column)}${row + 1}`;

/** "$1,200.50", "45%", "(30)" as numbers; null for anything that isn't one (dates, words). */
export function toNumber(text: string): number | null {
  const t = text.trim();
  if (!t) return null;
  const negative = /^\(.*\)$/.test(t) || /^[-−]/.test(t);
  const bare = t.replace(/^\(|\)$/g, "").replace(/^[-−+]/, "").replace(/^[$€£¥₹]\s?|\s?(?:[$€£¥₹]|%)$/g, "");
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^\.\d+$/.test(bare)) return null;
  return (negative ? -1 : 1) * Number(bare.replace(/,/g, ""));
}

const tidy = (n: number) => String(Math.round(n * 100) / 100);

/** Totals worked out here, because an AI adding up a column gets it wrong. */
export function sheetTotals(rows: string[][]): string[] {
  if (rows.length < 3) return [];
  const [header, ...body] = rows;
  // A row that says it's the total isn't one more item. (Lunch at "Total Wine" is: a total adds up to the rows above.)
  const items: string[][] = [];
  for (const row of body) {
    const labelled = row.some((c) => /^(?:grand |sub-?)?totals?\b|\btotals?:?$/i.test(c.trim()));
    const adds = row.map((c, i) => {
      const n = toNumber(c);
      return n === null ? null : Math.abs(n - items.reduce((sum, r) => sum + (toNumber(r[i] ?? "") ?? 0), 0)) < 0.01;
    }).filter((a) => a !== null);
    if (labelled && (!adds.length || adds.some(Boolean))) continue;
    // Called a total, and it isn't one that can be checked: no figures rather than wrong ones.
    if (labelled && !/^total \w/i.test(row.find((c) => /\btotal/i.test(c))?.trim() ?? "")) return [];
    items.push(row);
  }
  const width = Math.max(...rows.map((r) => r.length));
  const numeric: number[] = [];
  const groups: number[] = [];
  for (let c = 0; c < width; c++) {
    const filled = items.map((r) => r[c]?.trim() ?? "").filter(Boolean);
    if (filled.length < 2) continue;
    if (filled.filter((v) => toNumber(v) !== null).length >= filled.length * 0.9) {
      // "1.250" is a thousand in much of the world: no total is better than a wrong one.
      if (!filled.some((v) => /^\D*\d{1,3}\.\d{3}\D*$/.test(v))) numeric.push(c);
    }
    else {
      const kinds = new Set(filled.map((v) => v.toLowerCase()));
      if (kinds.size >= 2 && kinds.size <= 15 && kinds.size < filled.length) groups.push(c);
    }
  }
  const title = (c: number) => (header[c]?.trim() ? `${columnName(c)} (${header[c].trim().slice(0, 40)})` : columnName(c));
  const lines: string[] = [];
  for (const c of numeric.slice(0, 8)) {
    const values = items.map((r) => toNumber(r[c] ?? "")).filter((n): n is number => n !== null);
    const sum = values.reduce((a, b) => a + b, 0);
    lines.push(
      `Column ${title(c)}: ${values.length} numbers, sum ${tidy(sum)}, average ${tidy(sum / values.length)}, lowest ${tidy(Math.min(...values))}, highest ${tidy(Math.max(...values))}`,
    );
  }
  for (const g of groups.slice(0, 2)) {
    for (const c of numeric.slice(0, 2)) {
      const sums = new Map<string, { name: string; sum: number }>();
      for (const r of items) {
        const name = r[g]?.trim();
        const n = toNumber(r[c] ?? "");
        if (!name || n === null) continue;
        const entry = sums.get(name.toLowerCase()) ?? { name, sum: 0 };
        entry.sum += n;
        sums.set(name.toLowerCase(), entry);
      }
      if (sums.size) lines.push(`${title(c)} added up by ${title(g)}: ${[...sums.values()].map((s) => `${s.name} ${tidy(s.sum)}`).join("; ")}`);
    }
  }
  return lines;
}

function describeSheet(rows: string[][], maxChars: number): string {
  if (!rows.length) return "Google Sheet: this sheet is empty.";
  const width = Math.max(...rows.map((r) => r.length));
  const totals = sheetTotals(rows);
  const head = [
    `Google Sheet, every cell of the open sheet (${rows.length} rows, ${width} columns). Each line is a row: its number, then its cells from column A on, split by |.`,
    `Columns: ${Array.from({ length: Math.min(width, 30) }, (_, c) => columnName(c)).join(" | ")}`,
  ];
  const tail = totals.length ? ["Worked out exactly from all rows (use these, don't add up yourself):", ...totals] : [];
  let room = maxChars - [...head, ...tail].join("\n").length;
  const lines: string[] = [];
  for (const [i, row] of rows.entries()) {
    const line = `${i + 1}: ${row.map((c) => c.replace(/\s+/g, " ").trim()).join(" | ")}`;
    room -= line.length + 1;
    if (room < 0) {
      lines.push(`[rows ${i + 1} to ${rows.length} left out; the figures below still count them]`);
      break;
    }
    lines.push(line);
  }
  return [...head, ...lines, ...tail].join("\n");
}

/** The open file's contents for the AI. */
export async function readGoogleFile(file: GoogleFile, maxChars: number): Promise<string> {
  const text = await exported(file);
  if (file.kind === "spreadsheets") return describeSheet(parseCsv(text), maxChars);
  const trimmed = text.replace(/\n{3,}/g, "\n\n").trim();
  const name = GOOGLE_NAMES[file.kind];
  if (!trimmed) return `${name}: it's empty.`;
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars)}\n[truncated]` : trimmed;
}

/** The same, to be read out loud. */
export async function speakableGoogleFile(file: GoogleFile, maxChars: number): Promise<string> {
  if (file.kind !== "spreadsheets") return readGoogleFile(file, maxChars);
  const rows = parseCsv(await exported(file));
  if (!rows.length) return "This sheet is empty.";
  const text = rows
    .map((row, i) => ({ i, cells: row.map((c) => c.trim()).filter(Boolean) }))
    .filter((r) => r.cells.length)
    .map((r) => `Row ${r.i + 1}: ${r.cells.join(", ")}.`)
    .join(" ");
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/**
 * The page's text for the AI: a Google file's real contents, any other page's main text. Google's export
 * can be off for a file; then the page itself is read (little more than its menus) and says so.
 */
export async function pageText(tab: chrome.tabs.Tab, maxChars: number, aloud = false): Promise<string> {
  const file = googleFile(tab.url);
  if (file) return aloud ? speakableGoogleFile(file, maxChars) : readGoogleFile(file, maxChars);
  return (await pageRequest(tab, { kind: "readPage", maxChars })).text ?? "";
}

// ---------- Typing ----------

type GoogleRequest = Extract<ContentRequest, { kind: "google" }>;
const ask = (tab: chrome.tabs.Tab, op: GoogleRequest["op"]) => pageRequest(tab, { kind: "google", op });

/** The two ways to put text in, and the one that worked last for each kind of file (it's tried first). */
type How = "paste" | "keys";
const works = new Map<GoogleKind, How>();
/** Files (this address) where typing has been seen to arrive: later phrases needn't wait for a check. */
const checked = new Set<string>();
const ways = (kind: GoogleKind): How[] => (works.get(kind) === "keys" ? ["keys", "paste"] : ["paste", "keys"]);

/** Tests start from nothing learned. */
export function forgetGoogleTyping() {
  works.clear();
  checked.clear();
}

/** How long Google may take to save what was typed, after which the export shows it. */
const SAVED_MS = 10_000;
const CHECK_EVERY_MS = 500;

const plain = (text: string) =>
  text
    .normalize("NFKC")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, " ")
    .toLowerCase();
const count = (text: string, part: string) => (part ? plain(text).split(plain(part)).length - 1 : 0);

/** Whether the user's keyboard is in an ordinary box on the page (find, a comment), not the file itself. */
export async function inOrdinaryField(tab: chrome.tabs.Tab): Promise<boolean> {
  return (await ask(tab, { do: "where" })).detail === "field";
}

/**
 * Types into the open Doc or deck at the cursor. The first time, it's checked against the file, and the
 * other way is tried if the text didn't arrive; after that, the way that worked is simply used.
 */
export async function typeInDocument(tab: chrome.tabs.Tab, file: GoogleFile, text: string, at: "cursor" | "start" | "end" = "cursor", signal?: AbortSignal): Promise<string> {
  if (at !== "cursor") await ask(tab, { do: "key", key: at === "start" ? "Home" : "End", ctrl: true });
  const known = checked.has(file.base) ? works.get(file.kind) : undefined;
  if (known) {
    await ask(tab, { do: "insert", text, how: known });
    return "typed";
  }
  const sample = text.trim().split("\n")[0].slice(0, 80);
  const before = await exported(file).then(
    (t) => count(t, sample),
    () => null,
  );
  for (const [tried, how] of ways(file.kind).entries()) {
    await ask(tab, { do: "insert", text, how, again: tried > 0 });
    // Can't be read back (downloads off): say what was done, not that it worked.
    if (before === null) return "sent the text, but Google doesn't let me read this file to check that it arrived";
    let looked = 0;
    const seen = () =>
      exported(file).then(
        (t) => count(t, sample),
        () => null,
      );
    for (const until = Date.now() + SAVED_MS; Date.now() < until; ) {
      await sleep(CHECK_EVERY_MS);
      // Cut off by the next command: never types again after what that one typed.
      if (signal?.aborted) return "typed";
      let now = await seen();
      if (now === null) continue;
      looked++;
      if (now > before) {
        // After a second try, the first may still turn up.
        if (tried) {
          await sleep(3000);
          now = (await seen()) ?? now;
        }
        works.set(file.kind, how);
        checked.add(file.base);
        return now > before + 1 && tried ? "typed, but it may be in there twice (the first try was slow to show up): have the user check" : "typed, and checked that it's in the file";
      }
    }
    // Typing it again is only right when the file was seen without it, not when Google wasn't answering.
    if (looked < 3) return "sent the text, but Google isn't answering, so I couldn't check that it arrived";
  }
  throw new Error(`I couldn't type into this ${GOOGLE_NAMES[file.kind]}: nothing I typed arrived. It may be view-only, or the cursor may not be in it.`);
}

const MAX_CELLS = 500;
const squeeze = (formula: string) => formula.replace(/\s+/g, "").toLowerCase();

/** Whether a cell shows what was put in it (Google rewrites numbers and dates its own way). */
export function shows(shown: string, wanted: string, before: string): boolean {
  if (plain(shown).trim() === plain(wanted).trim()) return true;
  const [a, b] = [toNumber(shown), toNumber(wanted)];
  if (a !== null && b !== null) {
    // At the precision the cell shows ("1,201" for 1200.50).
    const half = 0.5 / 10 ** (/\.(\d+)/.exec(shown)?.[1].length ?? 0) + 1e-9;
    return Math.abs(a - b) <= half || (/%/.test(shown) && Math.abs(a - b * 100) <= half);
  }
  // A formula's result, or a date or time written another way, only has to be something new. Words have to match.
  const rewritten = wanted.startsWith("=") || (/\d/.test(wanted) && /^[\d\s/.:,-]+(?:[ap]m)?$|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(wanted));
  return rewritten && shown.trim() !== "" && shown !== before;
}

/** Fills cells from `start` (its top left), and reads the sheet back to check. Won't replace what's there unless told to. */
export async function writeCells(tab: chrome.tabs.Tab, file: GoogleFile, start: string, values: string[][], overwrite: boolean): Promise<string> {
  const corner = parseCell(start);
  if (!corner) throw new Error(`"${start}" isn't a cell. Use a letter and a number, like B2.`);
  const rows = values.map((r) => r.map((v) => String(v ?? "").replace(/[\t\r\n]+/g, " ").trim()));
  const cells = rows.flatMap((r, y) => r.map((value, x) => ({ name: cellName(corner.column + x, corner.row + y), row: corner.row + y, column: corner.column + x, value })));
  if (!cells.length) throw new Error("There's nothing to write.");
  if (cells.length > MAX_CELLS) throw new Error(`That's ${cells.length} cells; write at most ${MAX_CELLS} at a time.`);
  const read = async () => {
    const sheet = parseCsv(await exported(file));
    return (c: { row: number; column: number }) => sheet[c.row]?.[c.column] ?? "";
  };
  const before = await read();
  const taken = cells.filter((c) => before(c).trim() && plain(before(c)) !== plain(c.value));
  if (taken.length && !overwrite) {
    return `Nothing written: these cells already have something in them: ${taken
      .slice(0, 12)
      .map((c) => `${c.name}="${before(c).slice(0, 40)}"`)
      .join(", ")}. Use empty cells, or, only if the user asked to replace them, call again with overwrite true.`;
  }
  const name = cells[0].name;
  const range = cells.length > 1 ? `${name}:${cells[cells.length - 1].name}` : name;
  for (const how of ways(file.kind)) {
    // Never types without knowing where: Sheets has to show that this cell is the selected one.
    const there = (await ask(tab, { do: "goto", cell: name })).detail;
    if (there !== name) throw new Error(`I couldn't get to cell ${name}, so I didn't type anything.`);
    await ask(tab, { do: "cells", start: name, rows, how });
    for (const until = Date.now() + SAVED_MS; Date.now() < until; ) {
      await sleep(CHECK_EVERY_MS);
      const now = await read().catch(() => null);
      if (!now) continue;
      const missing = cells.filter((c) => c.value && !shows(now(c), c.value, before(c)));
      // A formula with the same result as before ("300" made a real sum) looks unchanged: its cell says which it is.
      if (missing.length && missing.length <= 12 && missing.every((c) => c.value.startsWith("=") && now(c).trim())) {
        for (const c of [...missing]) {
          await ask(tab, { do: "goto", cell: c.name });
          if (squeeze((await ask(tab, { do: "where" })).text ?? "") === squeeze(c.value)) missing.splice(missing.indexOf(c), 1);
        }
      }
      if (missing.length) continue;
      works.set(file.kind, how);
      const formulas = cells.filter((c) => c.value.startsWith("="));
      const broken = formulas.filter((c) => /^#[A-Z/0!?]+/i.test(now(c)));
      const results = formulas.length
        ? ` ${formulas.slice(0, 12).map((c) => `${c.name} shows ${now(c)}`).join(", ")}.${broken.length ? " A formula that shows an error needs fixing." : ""}`
        : "";
      return `Filled ${range}, and checked it in the sheet.${results}`;
    }
  }
  throw new Error(`I couldn't fill ${range}: what I typed didn't show up in the sheet. It may be view-only or protected.`);
}

// ---------- Spoken cell commands ----------

export type CellCommand =
  | { do: "go"; cell: string }
  | { do: "read"; cell: string | null }
  /** `replace`: "set B2 to…" says to change what's there; "put … in B2" doesn't. */
  | { do: "put"; cell: string; value: string; replace?: boolean }
  | { do: "move"; key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight" };

/** Letters and numbers as recognizers write them down ("be five" for B5). */
const LETTER_WORDS: Record<string, string> = { eh: "a", bee: "b", be: "b", see: "c", sea: "c", dee: "d", ee: "e", ef: "f", gee: "g", jay: "j", kay: "k", el: "l", em: "m", en: "n", pea: "p", pee: "p", cue: "q", tea: "t", tee: "t", you: "u", vee: "v", ex: "x", why: "y" };
const NUMBER_WORDS: Record<string, string> = { one: "1", two: "2", to: "2", too: "2", three: "3", four: "4", for: "4", five: "5", six: "6", seven: "7", eight: "8", ate: "8", nine: "9", ten: "10", eleven: "11", twelve: "12", thirteen: "13", fourteen: "14", fifteen: "15", sixteen: "16", seventeen: "17", eighteen: "18", nineteen: "19", twenty: "20" };
const REF = `(?:([a-z]{1,2})[ -]?(\\d{1,4})|(${[..."abcdefghijklmnopqrstuvwxyz", ...Object.keys(LETTER_WORDS)].join("|")})[ -](\\d{1,4}|${Object.keys(NUMBER_WORDS).join("|")}))`;
const cellFrom = (m: RegExpExecArray, at: number) => {
  const letters = (m[at] ?? m[at + 2]).toLowerCase();
  const digits = (m[at + 1] ?? m[at + 3]).toLowerCase();
  return `${(LETTER_WORDS[letters] ?? letters).toUpperCase()}${NUMBER_WORDS[digits] ?? digits}`;
};

const GO = new RegExp(`^(?:please )?(?:(?:go|jump|move) to|select|click(?: on)?)(?: the)?(?: cell)? ${REF}$|^cell ${REF}$`, "i");
const PUT = new RegExp(`^(?:please )?(?:put|enter|write) (.+?) (?:in|into|to|at|on)(?: the)?(?: cell)? ${REF}$`, "i");
/** "Type" is also dictation ("type meet me at a ten"), so the cell has to be unmistakable: "cell B2", "B2". */
const TYPE = new RegExp(`^(?:please )?type (.+?) (?:in|into)(?: the)? (?:cell ${REF}|([a-z]{1,2}\\d{1,4}))$`, "i");
const SET = new RegExp(`^(?:please )?(?:set|change|make)(?: the)?(?: cell)? ${REF} (?:to|equal to|as) (.+)$`, "i");
const READ = new RegExp(`^(?:what'?s|what is|what does|read|read me|check|tell me what'?s)(?: in| inside)?(?: the)?(?: cell)? ${REF}(?: say)?$`, "i");

/**
 * What's said about a cell rather than put in it: "it", "the total", "today's date", "bold", "a percentage",
 * "5 in b3 and 6". The AI works out what goes there; the words themselves mustn't.
 */
const NOT_A_VALUE = /^(?:it|this|that|them|these|those|nothing|something|the|a|an|my|your|his|her|their|our|today'?s?|tomorrow'?s?|yesterday'?s?|bold|italics?|red|green|blue|yellow|orange|purple|black|white|gr[ae]y|center(?:ed)?|bigger|smaller|currency|dollars|percent(?:age)?|date|same|whatever|blank|empty|uppercase|lowercase|underlined?|all|both|each)\b|^(?!=).*\b[a-z]{1,2}\d{1,4}\b|^(?!=).*\b[a-z] \d{1,4}\b.*\band\b|\b(?:sum|average|total|count|percent) of\b/i;

/** A command about cells, for when a sheet is open ("put 1200 in B2", "what's in B5", "next cell"). */
export function cellCommand(said: string): CellCommand | null {
  const t = said.trim().replace(/[.!?]+$/, "").replace(/^(?:hey |ok |okay )?navi[, ]+/i, "");
  let m = GO.exec(t);
  if (m) return { do: "go", cell: cellFrom(m, m[1] || m[3] ? 1 : 5) };
  if ((m = SET.exec(t))) return NOT_A_VALUE.test(m[5]) ? null : { do: "put", cell: cellFrom(m, 1), value: m[5], replace: true };
  if ((m = TYPE.exec(t))) {
    const cell = m[6] ? m[6].toUpperCase() : cellFrom(m, 2);
    return NOT_A_VALUE.test(m[1]) ? null : { do: "put", cell, value: m[1] };
  }
  if ((m = PUT.exec(t))) return NOT_A_VALUE.test(m[1]) ? null : { do: "put", cell: cellFrom(m, 2), value: m[1] };
  if ((m = READ.exec(t))) return { do: "read", cell: cellFrom(m, 1) };
  if (/^(?:what'?s|what is|read|read me)(?: in)? (?:this|the current|the selected) cell$|^(?:which|what) cell (?:am i (?:on|in)|is (?:this|selected))$/i.test(t)) return { do: "read", cell: null };
  if (/^(?:go to )?(?:the )?(?:next cell|cell (?:to|on) the right)$/i.test(t)) return { do: "move", key: "ArrowRight" };
  if (/^(?:go to )?(?:the )?(?:previous cell|cell (?:to|on) the left)$/i.test(t)) return { do: "move", key: "ArrowLeft" };
  if (/^(?:go to )?(?:the )?(?:cell below|next row)$/i.test(t)) return { do: "move", key: "ArrowDown" };
  if (/^(?:go to )?(?:the )?(?:cell above|previous row)$/i.test(t)) return { do: "move", key: "ArrowUp" };
  return null;
}

/** Runs a spoken cell command; what to say about it. */
export async function runCellCommand(tab: chrome.tabs.Tab, file: GoogleFile, command: CellCommand): Promise<{ text: string; speak: boolean; wrote?: boolean }> {
  const said = (cell: string, value: string) => `${cell}: ${value.trim() || "empty"}`;
  if (command.do === "put") {
    const result = await writeCells(tab, file, command.cell, [[command.value]], !!command.replace);
    const taken = /already have something in them: (?:\w+)="(.*?)"/.exec(result);
    // Said, not just chimed: nothing was written, and how to do it anyway.
    if (taken) return { text: `${command.cell} already says ${taken[1]}. To replace it, say: set ${command.cell} to ${command.value}.`, speak: true };
    return { text: `Put ${command.value} in ${command.cell}`, speak: false, wrote: true };
  }
  if (command.do === "go" || (command.do === "read" && command.cell)) {
    const there = (await ask(tab, { do: "goto", cell: command.cell! })).detail;
    if (there !== command.cell) throw new Error(`I couldn't get to cell ${command.cell}.`);
  }
  if (command.do === "move") {
    await ask(tab, { do: "key", key: command.key });
    await sleep(150);
  }
  // Where you are and what's there, for someone who can't see the sheet.
  const now = await ask(tab, { do: "where" });
  return { text: said(now.cell ?? command.do, now.text ?? ""), speak: true };
}
