# Gala poster

`poster.html` is the 48" x 36" poster for the BDAA Research Gala (Dec 12, 2026), in the website's style. Every number comes from `docs/research/asr-benchmark.md` or `CHANGELOG.md`.

To make the print PDF (headless Chromium, fonts from Google Fonts):

```js
const page = await browser.newPage();
await page.goto("file://" + path.resolve("docs/poster/poster.html"), { waitUntil: "networkidle" });
await page.pdf({ path: "poster.pdf", width: "48in", height: "36in", printBackground: true, preferCSSPageSize: true });
```

`qr.svg` links to https://chrome-navigator.vercel.app and `qr-github.svg` to the repository. `img/` holds the OSU and BDAA logos (from the track's template) and frames from the demo video. The layout follows the BDAA AI-track template: Problem Statement, Methodology, Results, Technology Stack, Next Steps, two QR codes.
