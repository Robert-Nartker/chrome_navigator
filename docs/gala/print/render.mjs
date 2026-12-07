// Renders the gala printables to PDF next to their HTML: node docs/gala/print/render.mjs
import { chromium } from "@playwright/test";
import path from "node:path";
import { existsSync } from "node:fs";

const dir = path.resolve("docs/gala/print");
const sandboxChromium = "/opt/pw-browsers/chromium";
const browser = await chromium.launch(existsSync(sandboxChromium) ? { executablePath: sandboxChromium } : {});
const page = await browser.newPage();
for (const name of ["try-card", "table-sign", "presenter-card"]) {
  await page.goto(`file://${path.join(dir, `${name}.html`)}`);
  await page.evaluate(() => document.fonts.ready);
  await page.pdf({ path: path.join(dir, `${name}.pdf`), preferCSSPageSize: true, printBackground: true });
  // A PNG preview too, for checking without a PDF viewer.
  const size = await page.evaluate(() => ({ w: document.body.offsetWidth, h: document.body.offsetHeight }));
  await page.setViewportSize({ width: size.w, height: size.h });
  await page.screenshot({ path: path.join(dir, `${name}.png`) });
}
await browser.close();
