// Renders each <section> of cards.html to <out-dir>/<id>.png at 1920x1080 (used by make-loop.sh).
import { chromium } from "@playwright/test";
import path from "node:path";
import { existsSync } from "node:fs";

const out = process.argv[2];
if (!out) throw new Error("usage: node render-cards.mjs <out-dir>");
const sandboxChromium = "/opt/pw-browsers/chromium";
const browser = await chromium.launch(existsSync(sandboxChromium) ? { executablePath: sandboxChromium } : {});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
await page.goto(`file://${path.resolve("docs/gala/loop/cards.html")}`);
await page.evaluate(() => document.fonts.ready);
for (const id of await page.$$eval("section", (s) => s.map((x) => x.id))) {
  await page.locator(`#${id}`).screenshot({ path: path.join(out, `${id}.png`) });
}
await browser.close();
