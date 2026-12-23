// Google Docs and Sheets, against stand-ins for their editors. The real ones need a Google account, so these
// copy what's known about them: the file is drawn, not in the page's text; the keyboard is read from a
// hidden editor (Docs: inside a frame; Sheets: #waffle-rich-text-editor); a cell link in the address moves
// the selection; what's typed is saved a moment later, and only then shows in Google's export.
import { type BrowserContext, type Page, chromium, expect, test as base } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DIST, CHROMIUM, unmarked } from "./helpers";

const SHEET = "https://docs.google.com/spreadsheets/d/sheet1/edit?gid=0#gid=0";
const DOC = "https://docs.google.com/document/d/doc1/edit?tab=t.0";

/** How the stand-in behaves: `paste` or `keys` it ignores, or a file that can't be edited or downloaded. */
interface Mode {
  ignores?: "paste" | "keys";
  viewOnly?: boolean;
  noExport?: boolean;
}
interface Google {
  cells: string[][];
  doc: string;
  mode: Mode;
  exports: string[];
}

const SHEET_PAGE = (mode: Mode) => `<!doctype html><title>Budget - Google Sheets</title>
<input id="t-name-box" value="A1"><div id="t-formula-bar-input"><div class="cell-input" contenteditable></div></div>
<button aria-label="Bold">B</button><canvas width="600" height="300"></canvas>
<div id="waffle-rich-text-editor" contenteditable style="position:absolute;opacity:0;width:1px;height:1px"></div>
<script>
  const mode = ${JSON.stringify(mode)};
  let cells = [], at = [0, 0], saving;
  const editor = document.getElementById("waffle-rich-text-editor"), box = document.getElementById("t-name-box"), bar = document.querySelector(".cell-input");
  const name = (r, c) => String.fromCharCode(65 + c) + (r + 1);
  const select = (r, c) => { at = [Math.max(0, r), Math.max(0, c)]; box.value = name(...at); bar.textContent = cells[at[0]]?.[at[1]] ?? ""; editor.textContent = ""; editor.focus(); };
  const put = (r, c, v) => { while (cells.length <= r) cells.push([]); while (cells[r].length <= c) cells[r].push(""); cells[r][c] = v; };
  const save = () => { clearTimeout(saving); saving = setTimeout(() => fetch("/spreadsheets/d/sheet1/save", { method: "POST", body: JSON.stringify(cells) }), 600); bar.textContent = cells[at[0]]?.[at[1]] ?? ""; };
  const go = (ref) => { const m = /^([A-Z])(\\d+)$/.exec(ref ?? ""); if (m) select(m[2] - 1, m[1].charCodeAt(0) - 65); };
  fetch("/spreadsheets/d/sheet1/load").then((r) => r.json()).then((c) => { cells = c; select(0, 0); });
  addEventListener("hashchange", () => go(new URLSearchParams(location.hash.slice(1)).get("range")));
  editor.addEventListener("paste", (e) => {
    if (mode.ignores === "paste" || mode.viewOnly) return;
    e.preventDefault();
    e.clipboardData.getData("text/plain").split("\\n").forEach((row, y) => row.split("\\t").forEach((v, x) => put(at[0] + y, at[1] + x, v)));
    save();
  });
  editor.addEventListener("keydown", (e) => {
    if (mode.viewOnly) return;
    // By key code, as Google does: an event without one does nothing.
    const move = { 37: [0, -1], 38: [-1, 0], 39: [0, 1], 40: [1, 0], 9: [0, 1] }[e.keyCode];
    if (move) return select(at[0] + move[0], at[1] + move[1]);
    if (e.keyCode === 13 && mode.ignores !== "keys" && editor.textContent) { put(...at, editor.textContent); save(); select(at[0] + 1, at[1]); }
    if (e.keyCode === 46) { put(...at, ""); save(); }
  });
</script>`;

const DOC_PAGE = (mode: Mode) => `<!doctype html><title>Essay - Google Docs</title><button aria-label="Bold">B</button><canvas width="600" height="300"></canvas>
<input id="find" aria-label="Find in document">
<iframe class="docs-texteventtarget-iframe" style="width:1px;height:1px;border:0"></iframe>
<script>
  const mode = ${JSON.stringify(mode)};
  let text = "", caret = 0, saving;
  const inside = document.querySelector("iframe").contentDocument;
  inside.body.innerHTML = '<div contenteditable="true"></div>';
  const editor = inside.body.firstChild;
  const save = () => { clearTimeout(saving); saving = setTimeout(() => fetch("/document/d/doc1/save", { method: "POST", body: text }), 600); };
  const add = (t) => { text = text.slice(0, caret) + t + text.slice(caret); caret += t.length; save(); };
  fetch("/document/d/doc1/load").then((r) => r.text()).then((t) => { text = t; caret = 0; document.querySelector("iframe").focus(); editor.focus(); });
  editor.addEventListener("paste", (e) => { if (mode.ignores === "paste" || mode.viewOnly) return; add(e.clipboardData.getData("text/plain")); });
  editor.addEventListener("keypress", (e) => { if (mode.ignores === "keys" || mode.viewOnly) return; add(e.keyCode === 13 ? "\\n" : String.fromCharCode(e.charCode)); });
  editor.addEventListener("keydown", (e) => {
    if (e.keyCode === 8 && caret) { text = text.slice(0, caret - 1) + text.slice(caret); caret--; save(); }
    if (e.ctrlKey && e.keyCode === 35) caret = text.length;
    if (e.ctrlKey && e.keyCode === 36) caret = 0;
  });
</script>`;

const csv = (rows: string[][]) => rows.map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(",")).join("\n");

const test = base.extend<{ google: Google; context: BrowserContext; panel: Page; page: Page }>({
  google: async ({}, use) => {
    await use({ cells: [], doc: "", mode: {}, exports: [] });
  },
  context: async ({ google }, use) => {
    const dir = await mkdtemp(path.join(tmpdir(), "navi-google-"));
    const context = await chromium.launchPersistentContext(dir, { executablePath: CHROMIUM, headless: true, args: [`--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`] });
    await context.route("https://huggingface.co/**", (route) => route.abort());
    await context.route("https://docs.google.com/**", (route) => {
      const url = new URL(route.request().url());
      const doc = url.pathname.startsWith("/document/");
      if (/\/(?:export|gviz)/.test(url.pathname)) {
        google.exports.push(url.pathname + url.search);
        if (google.mode.noExport) return route.fulfill({ contentType: "text/html", body: "<title>Sign in</title>" });
        return route.fulfill(doc ? { contentType: "text/plain", body: google.doc } : { contentType: "text/csv", body: csv(google.cells) });
      }
      if (url.pathname.endsWith("/load")) return route.fulfill(doc ? { contentType: "text/plain", body: google.doc } : { json: google.cells });
      if (url.pathname.endsWith("/save")) {
        const body = route.request().postData() ?? "";
        if (doc) google.doc = body;
        else google.cells = JSON.parse(body) as string[][];
        return route.fulfill({ body: "" });
      }
      return route.fulfill({ contentType: "text/html", body: doc ? DOC_PAGE(google.mode) : SHEET_PAGE(google.mode) });
    });
    await use(context);
    await context.close();
    await rm(dir, { recursive: true, force: true });
  },
  page: async ({ context }, use) => {
    await use(context.pages()[0] ?? (await context.newPage()));
  },
  panel: async ({ context, page }, use) => {
    let [worker] = context.serviceWorkers();
    worker ??= await context.waitForEvent("serviceworker");
    for (const p of context.pages()) if (p.url().includes("setup.html")) await p.close();
    await page.bringToFront();
    const panel = await context.newPage();
    await panel.goto(`chrome-extension://${new URL(worker.url()).host}/sidepanel.html`);
    await panel.waitForFunction(() => "navi" in window);
    await use(panel);
  },
});

const say = (panel: Page, text: string) => panel.evaluate((t) => (window as unknown as { navi: { run(t: string, s: string): Promise<void> } }).navi.run(t, "voice"), text);
const reply = (panel: Page) => panel.locator("#log li.navi .text").last();
const BUDGET = [["Item", "Category", "Cost"], ["Rent", "Home", "$1,200"], ["Pizza", "Food", "30"], ["Milk", "Food", "4.50"]];

test("Sheets by voice, with no AI: go to a cell, hear it, fill it, and never replace what's there unasked", async ({ google, page, panel }) => {
  google.cells = structuredClone(BUDGET);
  await page.goto(SHEET);
  await say(panel, "go to cell C2");
  await expect(reply(panel)).toHaveText("C2: $1,200");
  await say(panel, "next row");
  await expect(reply(panel)).toHaveText("C3: 30");
  await say(panel, "what's in A4");
  await expect(reply(panel)).toHaveText("A4: Milk");

  await say(panel, "put Bus pass in A5");
  await expect(reply(panel)).toHaveText("Put Bus pass in A5");
  expect(google.cells[4][0]).toBe("Bus pass");

  // Something's there already: said, and left alone, until the user says to change it.
  await say(panel, "put Coffee in A3");
  await expect(reply(panel)).toHaveText("A3 already says Pizza. To replace it, say: set A3 to Coffee.");
  expect(google.cells[2][0]).toBe("Pizza");
  await say(panel, "set A3 to Coffee");
  await expect(reply(panel)).toHaveText("Put Coffee in A3");
  expect(google.cells[2][0]).toBe("Coffee");

  // "Type …" goes in the selected cell.
  await say(panel, "go to cell B5");
  await say(panel, "type Travel");
  await expect(reply(panel)).toHaveText("Typed Travel");
  expect(google.cells[4][1]).toBe("Travel");
  expect(google.cells.slice(0, 2)).toEqual(BUDGET.slice(0, 2));
});

test("if Sheets ignores pasting, Navi types cell by cell; if nothing arrives, it says so instead of claiming it worked", async ({ google, page, panel }) => {
  google.mode.ignores = "paste";
  await page.goto(SHEET);
  await say(panel, "put 45 in B2");
  await expect(reply(panel)).toHaveText("Put 45 in B2", { timeout: 15_000 });
  expect(google.cells[1][1]).toBe("45");

  google.mode = { viewOnly: true };
  await page.reload();
  await say(panel, "put 46 in B3");
  await expect(panel.locator("#log li.error").last()).toContainText("didn't show up in the sheet", { timeout: 20_000 });
  expect(google.cells[2]).toBeUndefined();
});

test("Docs by voice: dictate, delete that, and read the document aloud; a box on the page still gets the typing", async ({ google, page, panel }) => {
  await page.goto(DOC);
  await say(panel, "type Dear Sarah,");
  await expect(reply(panel)).toHaveText("Typed Dear Sarah,");
  await say(panel, "type thanks for lunch");
  await expect.poll(() => google.doc).toBe("Dear Sarah, thanks for lunch");
  await say(panel, "delete that");
  await expect.poll(() => google.doc).toBe("Dear Sarah,");
  await say(panel, "read this page");
  await expect(reply(panel)).toHaveText("Dear Sarah,");

  await page.locator("#find").focus();
  await say(panel, "type lunch");
  await expect(page.locator("#find")).toHaveValue("lunch");
  expect(google.doc).toBe("Dear Sarah,");
});

test("Docs that ignore pasting get keystrokes, once: nothing is typed twice", async ({ google, page, panel }) => {
  google.mode.ignores = "paste";
  google.doc = "Notes\n";
  await page.goto(DOC);
  await say(panel, "type hello there");
  await expect(reply(panel)).toHaveText("Typed hello there", { timeout: 15_000 });
  await expect.poll(() => google.doc).toBe("hello thereNotes\n");
});

test("the AI reads a sheet exactly, with totals worked out in code, and fills cells", async ({ google, page, panel, context }) => {
  google.cells = structuredClone(BUDGET);
  await page.goto(SHEET);
  const bodies: string[] = [];
  const answer = (output: unknown[]) => ({ json: { id: "r", status: "completed", output, usage: { input_tokens: 10, output_tokens: 5 } } });
  const call = (id: string, name: string, args: object) => answer([{ type: "function_call", id: `f${id}`, call_id: id, name, arguments: JSON.stringify(args) }]);
  await context.route("https://api.openai.com/v1/responses", (route) => {
    const body = JSON.stringify(unmarked(route.request().postDataJSON()));
    bodies.push(body);
    if (bodies.length === 1) return route.fulfill(call("1", "read_page", {}));
    if (bodies.length === 2) return route.fulfill(call("2", "write_cells", { start: "A3", rows: [["Taxi", "Travel", "12"]], overwrite: false }));
    if (bodies.length === 3) return route.fulfill(call("3", "write_cells", { start: "A5", rows: [["Taxi", "Travel", "12"], ["Total", "", "=SUM(C2:C5)"]], overwrite: false }));
    return route.fulfill(answer([{ type: "message", role: "assistant", content: [{ type: "output_text", text: "You spent 34.50 on food. I added the taxi and a total." }] }]));
  });
  await panel.evaluate(() => chrome.storage.local.set({ settings: { openaiKey: "sk-openai-test", model: "gpt-6-luna", effort: "none", routerModel: "off" } }));
  await panel.waitForFunction(() => document.getElementById("key-banner")?.hidden === true);
  await say(panel, "how much did I spend on food, and add a 12 dollar taxi and a total");
  await expect(reply(panel)).toContainText("34.50 on food", { timeout: 15_000 });

  // The model knows this page's contents aren't in the list, and gets them from the export.
  expect(bodies[0]).toContain("This is a Google Sheet");
  expect(bodies[1]).toContain("2: Rent | Home | $1,200");
  expect(bodies[1]).toContain("Food 34.5");
  // The first try would have replaced the pizza row.
  expect(bodies[2]).toContain("Nothing written");
  expect(bodies[3]).toContain("Filled A5:C6, and checked it in the sheet");
  expect(google.cells.slice(0, 4)).toEqual(BUDGET);
  expect(google.cells[5]).toEqual(["Total", "", "=SUM(C2:C5)"]);
});

test("a file Google won't export is reported, not made up", async ({ google, page, panel }) => {
  google.mode.noExport = true;
  await page.goto(DOC);
  await say(panel, "read this page");
  await expect(panel.locator("#log li.error").last()).toContainText("didn't let me read this file");
});
