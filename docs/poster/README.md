# Gala poster

`poster.html` is the 48" x 36" poster for the BDAA Research Gala (Dec 12, 2026), laid out on the BDAA AI-track template: Problem Statement, Methodology, Results, In Action, Privacy & Safety, Technology Stack, Next Steps, references, two QR codes.

- **Results** come from `data/`: NaviBench's agent suite (`scripts/bench.mjs --suite agent --tasks all --agents gpt-6.1-sol@low --repeat 3`), its router suite (`--suite router --routers gpt-6-luna --repeat 3`), and Browser Use on the same 23 tasks (`bench/compare/browser_use_bench.py --repeat 3`), all on 2026-12-07.
- **Figure 2** is drawn by `src/results.py` (matplotlib): `python3 src/results.py data/navibench-agent-2026-12-07.json data/browser-use-2026-12-07.json img/`. It also prints the numbers used in Table 1.
- **Figure 1** (`img/architecture.svg`) is drawn by hand.
- `img/` also holds one-color OSU and BDAA logos (from the track's template) and frames from the demo video. `qr.svg` links to the site, `qr-github.svg` to the repository.

To make the print PDF (headless Chromium, fonts from Google Fonts):

```js
const page = await browser.newPage();
await page.goto("file://" + path.resolve("docs/poster/poster.html"), { waitUntil: "networkidle" });
await page.pdf({ path: "poster.pdf", width: "48in", height: "36in", printBackground: true, preferCSSPageSize: true });
```
