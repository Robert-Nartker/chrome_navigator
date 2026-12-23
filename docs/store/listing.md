# Chrome Web Store listing

Everything to paste into the [Chrome Web Store developer dashboard](https://chrome.google.com/webstore/devconsole), field by field. The upload zip is built with `scripts/store-zip.sh` (it builds a git ref, by default the current commit, with `manifest.json` at the zip's root and no source maps).

## Before the first upload (once)

1. Sign in to the developer dashboard with the Google account that will own Navi, accept the developer agreement and pay the one-time $5 registration fee.
2. Turn on 2-step verification for that account (required to publish).
3. Account → contact email (verified), and the trader declaration: Navi is free and not sold, so "non-trader" fits.

## Package

- **Upload:** the zip from `scripts/store-zip.sh`.
- **Version:** from `manifest.json`. Each upload needs a higher version than the last (published: 0.1.0; next: 0.2.0).

## Updating to 0.2.0

Permissions are the same as 0.1.0's, so nobody is asked to accept new ones. In order:

1. Try the build in real Chrome, on a fresh profile too (`docs/test-checklist.md`).
2. Fast-forward `main`, then `scripts/store-zip.sh main`.
3. Deploy the site first: its privacy policy covers reading an open Google Doc or Sheet, which is new in 0.2.0.
4. Dashboard → Navi → Package → Upload new package → Submit for review.

The description below doesn't mention Google Docs and Sheets. Add them only once they've been tried on the real editors.

## Store listing tab

**Name** (from the manifest): Navi: Voice Browser Agent

**Summary** (manifest description, 132 characters at most): Navigate Chrome hands-free with your voice.

**Description:**

> Talk to Chrome. It does the rest.
>
> Navi lets you browse the web by voice, built for people who can't use a mouse or can't see the screen, and for anyone who'd rather just say it.
>
> EVERYDAY COMMANDS RUN INSTANTLY, ON YOUR COMPUTER
> "scroll down", "go back", "next tab", "open YouTube", "search for red pandas", "pause". Say "show numbers" and every link and button gets a number: "click 12". Move through a page like a screen reader: "next heading", "list the links", "go to the main content", "read this page". No AI and no network needed for any of these.
>
> ANYTHING ELSE GOES TO THE AI
> Ask about the page ("what do red pandas eat?"), have it describe the screen, or give it whole tasks in one sentence: "add the cheapest sneakers in size 10 to my cart", "reply to Sarah saying I'll be there at 7". It asks before anything you can't undo: sending, posting, buying, deleting.
>
> PRIVATE BY DESIGN
> • Your voice never leaves your computer: speech is recognized on-device (Chrome's on-device recognizer, or open models like Parakeet, Whisper or Cohere Transcribe running in your browser).
> • Navi Free uses Gemini Nano, the AI built into Chrome, at no cost. Navi Pro uses your own OpenAI or Anthropic key; the AI gets button and link names, and page text only when your request needs it. Password fields are never sent.
> • No accounts, no analytics, no servers of our own.
>
> WORKS WITH THE PANEL CLOSED
> Navi's side panel shows what it heard and did, but everything works by voice, with spoken replies. Push to talk with Ctrl+Space.
>
> Open source: github.com/Robert-Nartker/chrome_navigator · Website and demo: chrome-navigator.vercel.app

**Category:** Accessibility (alternative: Productivity → Tools).

**Language:** English.

**Graphics** (in this folder):

| Field | File |
|---|---|
| Store icon (128×128) | `src/icons/icon128.png` |
| Screenshots (1280×800, up to 5) | `screenshot-1.png` … `screenshot-5.png` |
| Small promo tile (440×280) | `promo-small-440x280.png` |

**Official URL / homepage:** https://chrome-navigator.vercel.app
**Support URL:** https://github.com/Robert-Nartker/chrome_navigator/issues
**YouTube video (optional):** upload `site/media/navi-demo.mp4` to YouTube (unlisted is fine) and paste the link.

## Privacy practices tab

**Single purpose:**

> Navi lets people control and browse Chrome by voice: it turns speech into commands (scrolling, clicking, opening pages, reading pages aloud) and, for requests that need it, an AI agent that acts on the page for the user.

**Permission justifications:**

| Permission | Justification |
|---|---|
| `sidePanel` | Navi's interface (what it heard, what it did, settings shortcuts) is a side panel next to the page. |
| `tabs` | Voice commands act on tabs: "next tab", "close tab", "switch to YouTube", "what tabs are open", and opening pages in the user's window. |
| `scripting` | Injects Navi's page script into tabs where it isn't running yet (tabs that were open before Navi was installed or updated), and runs small media controls inside embedded video frames, so “pause” or “volume 30” works on a video player inside an article. |
| `storage` | Saves the user's settings, their API key, their own voice commands and a local usage log, on their computer. |
| `tts` | Speaks Navi's replies with the computer's voices, for users who can't see the screen. |
| `sessions` | "Reopen closed tab" by voice. |
| `offscreen` | The microphone, the on-device speech recognizer and Navi's voice run in an offscreen document, so listening works with no Navi window open (service workers can't use the microphone or play audio). |
| Host permission `<all_urls>` and the content script on all pages | The user can ask Navi to act on any page they visit: click a numbered link, fill a field, scroll, read the page aloud, move by headings. The page script reads the page only to carry out the user's request or show number flags, on the page the user is on. |

**Remote code:** No, I am not using remote code. (All JavaScript and WebAssembly are in the package. Speech and voice model weights are downloaded from Hugging Face as data and run by the bundled ONNX Runtime; no code is fetched.)

**Data usage:** check these (they reach the AI provider the user chose, with the user's own key, only for Pro requests that need them):

- **Website content** (page text, the names of buttons and links, screenshots of the page when needed).
- **Web history**: the titles and addresses of open tabs are sent with an AI request so it understands "that tab". If unsure, check it.
- **User activity**: the text of spoken or typed requests.

Leave unchecked: personally identifiable information, health, financial, authentication information (the API key stays on the computer and goes only to its own provider), personal communications (only if the user asks the AI to read an email page, as website content), location.

Then certify all three: not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used to determine creditworthiness or for lending.

**Privacy policy URL:** https://chrome-navigator.vercel.app/privacy

## Distribution tab

Public, all regions. (Or "Unlisted" first if you'd rather share the link before announcing it.)

## Review

With access to all sites, expect an in-depth review: a few days, sometimes a few weeks. Until it's approved, "submitted to the Chrome Web Store, in review" is accurate.
