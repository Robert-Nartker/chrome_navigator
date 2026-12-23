# Navi: talk to Chrome

A voice-first browser agent. Speech is recognized on your computer, everyday commands run instantly, and it asks before anything you can't undo.

[![Navi's 90-second demo: a red panda page on the San Diego Zoo site, with Navi's side panel showing the commands it ran](site/media/demo-poster.jpg)](https://chrome-navigator.vercel.app/#demo-sec)

**[Watch the demo](https://chrome-navigator.vercel.app/#demo-sec)** · **[Website](https://chrome-navigator.vercel.app)** · **[Try the playground](https://chrome-navigator.vercel.app/play/)** · **[Install](#quick-start)**

Turn Navi on and just talk: "open YouTube", "search for lofi beats", "scroll down", "click 12", "reply to Sarah saying I'll be late". Navi stays awake while you keep giving commands and falls asleep after two quiet minutes, or when you say "go to sleep"; "wake up" wakes it.

Built for two groups:
- **Accessibility:** people with motor impairments who can't use a mouse and keyboard, and blind or low-vision users, via spoken feedback and "read this page" / "where am I".
- **Speed:** developers and power users who want to browse hands-free.

## Highlights

- **Everyday commands are instant.** Scrolling, tabs, sites, clicking by number, typing, media and page structure are matched on your computer in about 50 ms, with no AI call.
- **Speech recognition on your computer.** Chrome's on-device recognizer, or open models (NVIDIA Parakeet, Cohere Transcribe 2 Nano, OpenAI Whisper) on the graphics chip through WebGPU. With Parakeet or Cohere, Navi acts about half a second after you stop talking.
- **Whole tasks in one sentence.** Anything else goes to an AI agent that clicks, types and reads for you: "add the cheapest men's sneakers in size 10 to my cart". It runs on OpenAI, Anthropic, or Chrome's built-in Gemini Nano.
- **Asks before anything you can't undo:** sending, posting, buying, deleting. Page text is treated as untrusted data, never as instructions.
- **Works without seeing the screen or using a mouse.** It listens and speaks with the side panel closed, moves by headings, links and fields like a screen reader, and points at anything with numbered flags or a mouse grid.
- **Tested:** 530 unit tests and 154 browser tests, plus NaviBench, which runs spoken tasks through the real extension (45 of 45 on the gala playground, 41 of 41 on real sites).

**Built with:** TypeScript · Chrome extension APIs (Manifest V3: service worker, content scripts, side panel, offscreen document) · ONNX Runtime Web (WebGPU and WebAssembly) · Silero VAD · Parakeet, Cohere Transcribe and Whisper · Kokoro TTS · OpenAI, Anthropic and Gemini Nano · esbuild · Vitest and Playwright.

**Winner of the AI track at Ohio State's BDAA Research Gala** (December 12, 2026). **Status:** early and in active development; submitted to the Chrome Web Store and in review, so for now you load it yourself (below).

<p>
  <img src="docs/screenshots/panel-done-light.png" alt="Navi's side panel after a few commands: what was said, how it was heard, and the AI's steps" width="300">
  <img src="docs/screenshots/panel-working-dark.png" alt="Navi's side panel while the AI works on a task, in dark mode" width="300">
</p>

## Quick start

```bash
npm install
npm run build          # outputs the extension to dist/
```

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and pick the `dist/` folder.
2. A setup tab opens. Click **Allow microphone**. Chrome only lets extensions ask for the mic from a normal tab, so this one-time step is required.
3. Optional: under **Connect an AI**, pick OpenAI or Anthropic and paste an API key. Navi checks the key and turns on that provider's recommended models:
   - **OpenAI:** GPT-6.2 Sol for tasks and GPT-6 Luna for quick checks.
   - **Anthropic:** Claude Sonnet 5.5 for both.

   Built-in commands work without a key.
4. Pin Navi (puzzle-piece menu), then click its icon or press **Alt+Shift+N** to open the side panel.

**On, off, awake, asleep.** Navi is **off** when Chrome starts (mic closed, nothing loaded) until you turn it on with the power button in its panel. On, it's **awake**: everything you say is a command. After a quiet spell it falls **asleep** and waits for "wake up" (or "Hey Navi"). Two settings change that, by voice or in Settings → Listening:
- **Stay awake** ("stay awake" / "you can sleep when I'm quiet"): never falls asleep on its own.
- **Start when Chrome opens** ("start when Chrome opens" / "start off when Chrome opens"): Navi starts asleep, listening for "wake up", so it never needs a click.

The side panel is optional. While Navi is on, it keeps listening with the panel closed:
- **Caption:** a small caption at the bottom of the page shows what Navi hears, what it's doing, and its reply.
- **Toolbar badge:** shows Navi's state: **zz** asleep, **ON** awake, **…** working, **!** a problem.
- **Push to talk:** press **Ctrl+Space** (Control+Space on a Mac; change it in Chrome's shortcut settings) and say one command, whether Navi is awake, asleep or off; it stays as it was. Pressed again, it stops waiting. With Navi off, "turn on" or "wake up" this way turns it on.
- **Type from the address bar:** type `navi`, a space, and a command or question. The answer shows in the caption on the page.

### Navi Free and Navi Pro

| | Free | Pro |
|---|---|---|
| Built-in commands, grid, flags, voice | ✅ | ✅ |
| Understands loosely worded speech | ✅ on this computer | ✅ |
| Chat, questions about the page (text or screenshot) | ✅ on this computer | ✅ |
| Makes your own voice commands (chains of built-in commands and sites) | ✅ | ✅ |
| Clicks, types and does multi-step tasks on pages | ❌ | ✅ |
| Cost | none | your OpenAI or Anthropic key (a few cents an hour) |

- **What Free runs on:** Chrome's built-in Gemini Nano. It needs a one-time download of about 4 GB and roughly 16 GB of memory or a 4 GB graphics card; the setup page checks this.
- **Switching:** the chip at the top of the side panel shows which one is running (and Pro's cost today). Click it to switch.

For day-to-day testing, use the live-reload setup below instead of rebuilding by hand.

## Stable and latest versions

- **`main` is stable:** the version to install for everyday use or to show someone. It only moves forward after the full test suite passes and the change has been tried in real Chrome.
- **`claude/sleepy-hypatia-gt7x80` is the latest:** every change lands here first, after the test suite passes. The live-reload setup below follows it, so you're always testing the newest version.

## Testing with live reload on Mac or Windows (recommended)

Set this up once per computer. After that, new changes appear in your Chrome on their own. Navi is a Chrome extension, so it works the same on macOS and Windows; only the install commands differ.

1. Install Node.js 20+ and git:
   - macOS: `brew install node git` (or the installer from nodejs.org)
   - Windows (PowerShell): `winget install OpenJS.NodeJS.LTS Git.Git`, then open a new terminal
2. Clone the repo and install dependencies:
   ```bash
   git clone https://github.com/Robert-Nartker/chrome_navigator && cd chrome_navigator
   git checkout claude/sleepy-hypatia-gt7x80 && npm install
   ```
3. Start the dev loop and **leave this terminal window open**:
   ```bash
   npm run dev
   ```
4. In Chrome, go to `chrome://extensions`, turn on Developer mode, click **Load unpacked**, and pick the `dist` folder. You only do this once.

From then on, `npm run dev` checks GitHub every 10 seconds. When new commits land on the branch, it pulls them, rebuilds, and the open Navi panel reloads itself. The panel footer shows `dev build #N · <latest commit>`, so you can tell you're on the newest version. Your settings and API key are kept across reloads.

- **Core changes:** changes to `background.ts` or the manifest restart the whole extension, which closes the side panel. Reopen it with Alt+Shift+N (Option+Shift+N on a Mac). If Navi ever disappears from the toolbar, click ↻ on `chrome://extensions`.
- **Local edits:** if you edit files yourself, auto-pull pauses (the Terminal says so) until you commit or discard them.
- **Build changes:** when an update changes the build scripts or dependencies, `npm run dev` restarts itself so the new files get built. Versions before this change couldn't, so if Navi says its mic and voice page is missing, stop `npm run dev` (Ctrl+C) and start it again once.

## What you can say

| Kind | Examples |
|---|---|
| On / off, wake / sleep | "turn off", "wake up" (or "Hey Navi"), "go to sleep", "that's all"; Ctrl+Space for one command (push to talk), and "turn on" through it |
| Listening | "stay awake", "you can sleep when I'm quiet", "start when Chrome opens", "start off when Chrome opens", "change the shortcut"; "use Parakeet", "use Whisper", "use Cohere", "use Chrome's recognizer", "which recognizer are you using?", "check my speech" (the speech check, below) |
| Scroll | "scroll down", "scroll up a little", "go to the top", "page down" |
| Pages | "go back" (the browser's back button), "forward", "refresh" |
| Sites | "open YouTube", "go to github dot com", "open gmail in a new tab" |
| Search | "search for a used civic" (searches the site you're on, with its own search box), "search YouTube for lofi", "google pizza near me" |
| Tabs | "new tab", "close tab", "next tab", "tab 3", "switch to YouTube", "reopen closed tab", "what tabs are open" |
| Windows | "stay in this window", "follow me", "move this tab to a new window", "open YouTube in a new window" |
| Click | "flags", then "12" (or "click 12"); or "click sign in". For menus that open under the mouse: "hover over account", "hover 12" |
| Mouse grid | "grid", then a block number (1–9, laid out like a phone keypad) to zoom in, or several at once ("5 3"). "click", "click 7", "click 5 3", "double click", "right click". "back" zooms out, "grid off" closes it |
| Type | "type hello world", "type cats into 5 and press enter", "press enter", "escape"; typing again adds a space between words. Fix it with "delete that" (what Navi just typed), "delete the last word", "delete the last 3 words" |
| Media | "pause", "play", "skip ahead 30 seconds", "mute" |
| Reading | "read this page", "describe the screen", "where am I", "zoom in" |
| Take it back | "undo that" (closed tabs, pages, scrolling, zoom, typing), "put it back", "I didn't mean that"; said again, the one before |
| Google Docs and Sheets | "read this page", "type dear Sarah"; "go to cell B5", "what's in B5", "put 1200 in B2", "set B2 to paid", "next cell". With Pro: "how much did I spend on food?", "add a total at the bottom" |
| Page structure | "next heading", "previous link", "next field", "next button", "next region", "list the headings", "what links are on this page", "go to the pricing section", "go to the email field", "go to main content", "read this section". Navi says what it lands on ("Pricing, heading level 2, 3 of 8"); fields and buttons get the focus, so "type …" and "press enter" go there |
| Anything else (AI) | "open the first video", "reply to this email saying thanks", "what's this article about?", "add this to my cart" |
| Your own commands | "add a command open wordle", "make study mode open Canvas and play lofi on YouTube", "what are my commands", "delete the wordle command" |
| Helpers | "how are the helpers doing", "stop helper 2"; when a helper asks something: "what does the helper want?", "option 2", "the first one", "tell the helper the blue one", "cancel the question" |
| Control | "stop" (interrupts speech or a running task), "what can I say", "open the panel", "close the panel", "open settings", "start the tutorial" |
| Hearing | "what did you hear?" (exactly what the recognizer wrote down), "that's not what I said" (takes back the last command and marks it as misheard in the usage log) |

You can also type in the side panel's chat box, or dictate into it with its mic button:
- **Built-in and personal commands** run instantly, just like when you say them.
- **Anything else goes to the AI as a chat message:** ask questions ("which tab has my flight?", "why didn't that work?"), add commands, or give tasks. Typed messages skip the quick router.
- **What the AI gets:** your open tabs (the current one marked) and your last few commands. It looks at a page only when your message needs it. Settings → Privacy can send the current page with every typed message instead.
- **Replies** are shown, not spoken, unless you turn on spoken feedback.

## Pointing at things you can't name

Three ways to click something you don't know the name of, or that appears several times:
1. **Flags:** "flags" puts a numbered flag on every clickable element; then say "14" (or "click 14"). "Hide flags" removes them.
2. **Mouse grid:** "grid" splits the screen into 9 numbered blocks, each with a faint preview of the 9 blocks inside it. Say a number to zoom in, or several at once ("5 3"), then "click". Up to four levels reach any spot, including icons, maps and canvas apps that have no real buttons. When blocks get small, a magnifier shows the area enlarged.
3. **The AI can look:** when button names aren't enough ("click the red one", "the second picture"), the AI takes a screenshot with the number tags drawn on it. It clicks a tag, or an exact spot for things without one. This is on-demand only, and you can turn it off in Settings → Privacy.

## Personal voice commands

Ask Navi to make shortcuts for things you do a lot:
- "add a command open wordle": opens the Wordle URL. Navi fills in the URL itself.
- "make a command study mode that opens Canvas in a new tab and plays lofi on YouTube": runs several steps in order.
- "add play {song} on spotify": `{song}` is filled in from what you say.

Personal commands run instantly, with no AI call. Each step either opens a web address or runs something you could have said yourself, so a personal command can't do anything you couldn't already do by voice. The AI can't change settings, privacy options, blocked sites, your API key, or built-in commands like "stop" and "go to sleep". Commands are stored in `chrome.storage.sync`, so they follow you to every computer signed into the same Chrome profile. You can also view, add and delete them in **Settings → Your voice commands**.

## How it works

```
 mic ──► speech-to-text ──► wake/session gate ──► fast-path parser ──► action
          (Chrome on-device,    ("Hey Navi" once,     (regex, ~50 ms,       │
          Parakeet, Cohere       then a session)        no AI, no network)  │
          or Whisper)                                       │ not matched   │
                                                            ▼               │
                                              AI agent (tool use) ──────────┤
                                              sees element labels only      ▼
                                                                  content script acts on the page
                                                                  (click / type / scroll / read)
                                                                            │
                                                       spoken reply (voice) ◄┘
```

- **Ears** (`src/ears/`, run in an offscreen document, `src/offscreen/`): the mic, speech recognition, awake and asleep, push to talk, spoken replies and sounds. Offscreen documents keep running with no Navi window open.
- **Background worker** (`src/background/navi.ts`): runs each command through the fast path, router and AI (`src/sidepanel/controller.ts`), and keeps the activity log.
- **Views:** the side panel (`src/sidepanel/`), the caption on web pages (`src/content/pill.ts`) and the toolbar badge. They only show state and pass on clicks and typed commands, so closing the panel changes nothing.
- **Content script** (`src/content/`): builds a "snapshot" of the page's interactive elements named the way a screen reader would name them (ARIA labels, `<label>`, alt text), draws number badges, and performs clicks, typing, scrolling and reading. It also finds clickable `div`s that only have `cursor: pointer`, and scrolls inner panels (Gmail, Slack) as well as the page.
- **Fast path** (`src/lib/parser.ts`): common commands run instantly with no AI call.
- **Router** (`src/lib/router.ts`): spoken text that isn't a built-in command goes to a quick model with reasoning off (GPT-6 Luna with an OpenAI key, Claude Sonnet 5.5 with a Claude key, Gemini Nano in Navi Free). It decides:
  - **A built-in command in other words:** runs it ("scroll down a smidge" → scroll down).
  - **An intentional request:** goes to the main model.
  - **Noise or someone else talking:** fails quietly ("tiktok tiktok", a TV in the background).

  There's no hardcoded ignore list; noise that gets transcribed as words is a speech-recognition problem to fix at the source. Looser phrasing of built-in commands ("scroll down further", "scrawl down") is still matched locally.
- **AI path** (`src/lib/agent.ts`): the model gets the command plus a compact element list (`[12] button "Sign in"`) and calls tools: `click`, `type_text`, `scroll`, `navigate`, `switch_tab`, `press_key`, `read_page`, and a few more. After each action it gets a fresh snapshot, and it finishes with one short spoken sentence. The default is GPT-6.2 Sol at low reasoning with an OpenAI key, or Claude Sonnet 5.5 at low reasoning with a Claude key. Low reasoning keeps thinking short, so actions start quickly. With only one key, Navi uses that provider's defaults. The side panel's Thinking switch picks Low, Medium or Extra high reasoning; Settings has every level, Claude Opus 5.5 (optional 2x-price fast mode), GPT-6.3 Astra (the max option: as accurate as GPT-6.2 Sol in NaviBench, slower and about 4x the cost; [comparison](docs/research/model-comparison-2026-12.md)), and mixing providers when you have both keys. A task stops after 20 steps (changeable in Settings), except in YOLO mode.

## Privacy model

- **Audio:** Navi uses Chrome's speech recognizer in on-device mode (Chrome 139+; download the model once on the setup page or from the side panel), or an open model if you choose one (Settings → Listening → Recognizer, or say "use Parakeet" / "use Cohere" / "use Whisper"): NVIDIA's Parakeet, fast and accurate (0.7–2.5 GB); Cohere Transcribe 2 Nano (450M parameters, 14 languages), about as fast; or OpenAI's Whisper small, for about 100 languages (about 1 GB; it did best in Navi's recorded speech benchmark, but in real use it answers a second or more later). Chrome's recognizer listens while one loads. Either way, audio never leaves your computer, including while Navi listens for its name. Navi never uses Chrome's cloud speech service, which is free but makes no promise about keeping your audio.
- **Navi's voice** runs on your computer too: Kokoro, a neural voice, on the processor (92 MB once). The graphics chip (WebGPU; 326 MB once) is a choice in Settings or by voice ("run your voice on the graphics chip"), not the default: on some graphics chips a bug in ONNX Runtime's WebGPU makes Kokoro quiet and garbled, and "your voice sounds garbled" moves it back. It downloads from Hugging Face the first time Navi speaks (or from the setup page), and your computer's system voice answers until then. Pick a voice, or the system voices, in Settings. The side panel shows what's hearing and speaking, e.g. "Hears: Chrome (on-device) · Speaks: Kokoro (on-device)".
- **Speech stays on your computer.** Speech recognition and Navi's voice both run locally. The AI runs on-device with Gemini Nano (Free), or through OpenAI or Anthropic with your own key (Pro). ElevenLabs was removed because zero data retention needs its Enterprise plan.
- **Navi's own voice** is kept out of the mic by echo cancellation, plus a check that ignores words Navi is saying. You can still talk over Navi to cut it short.
- **Asleep, nothing is acted on until "wake up".** Speech before "wake up" (or "Hey Navi") is ignored and never stored, shown or sent to the AI. Awake, everything said is a command until Navi falls asleep (unless Stay awake is on).
- **Off by default, and off means off.** Each Chrome start, Navi is off: no mic, nothing loaded, until you turn it on (or press push to talk for one command). With Start when Chrome opens, it starts asleep instead. Turned off (the power button, or saying "turn off"), the mic stays closed until you turn Navi on again.
- **The AI sees labels, not content.** By default the AI receives only the names of buttons, links and fields. It reads page text only when a request needs it (read, summarize, answer a question), and you can turn that off. Password fields are never included.
- **"Read this page" is local.** Reading aloud never involves the AI.
- **Blocked sites:** list sites (your bank, health portal) where the AI is never used.
- **Confirmation:** by default the agent asks before sending, posting, buying, deleting, or closing a tab with typing that isn't sent or saved. YOLO mode (the side panel switch) asks only before payments, financial details and passwords, and has no step limit.
- **Prompt injection:** page text is marked as untrusted data, and the agent is told never to follow instructions found in it. Code backs that up where it can: helpers can't press Send, Buy or Delete, text read on one site can't be carried to an unknown one in an address, and a page can't have Navi save a voice command or remember something.
- **What Navi shows on a page** (its caption, number tags and grid) is sealed: the page can't read it.
- **API key:** stored in `chrome.storage.local` in your browser profile only.

## Speech check: which recognizer hears you best

Say "check my speech" (or open **Settings → Listening → Speech check**). Like calibrating a game's wheel and pedals: it asks which mic you'll use and how noisy it is, then says (and shows) 12 commands for you to repeat. Navi stops listening meanwhile. Each on-device recognizer you tick (Parakeet, Whisper, Cohere) then runs on your recordings exactly as Navi would run it here: cut by Navi's speech detector, on your graphics chip or processor. The results show, for each, how many commands it understood and how long you'd wait after you stop talking, and suggest the quickest of those that hear you best, with a button to switch. **Save results** writes a file with what each heard and how fast (and, if you tick it, your recordings, which `bench/asr/ingest.py` turns into a benchmark set). Chrome's own recognizer can't run on recordings, so it isn't in the check.

## Voice lab: compare voices

Chrome's built-in voices can sound robotic. The voice lab (**Settings → Voice → Compare voices**) lets you listen to Kokoro's voices (Navi's own) next to your computer's voices, time them on your machine, rate them, and pick one.

- **Engines:** Chrome's own voices (marked "on this computer" or "online") and Kokoro (on the graphics chip with WebGPU, or the processor with WebAssembly). Pocket TTS, Supertonic, Kitten and Piper were tried in the speech lab (`scripts/speech-lab/`) and dropped.
- **First use downloads the voice model once**, from Hugging Face: Kokoro 92 MB on the processor or 326 MB on the graphics chip (one download covers all its voices). After that it loads from the browser's storage and works offline. **Delete downloaded voices** at the bottom of the page frees the space.
- **Numbers for each voice:** first-load time and download size, time to first audio, total synthesis time, and real-time factor.
- **Comparing:** tick voices and play the same phrase in each, one after another: things Navi really says, a paragraph, or your own text. Blind mode hides the names and shuffles the order. Ratings (1 to 5) are saved in the browser, and your top voices are listed.
- **Mac tip:** download a "Premium" or "Enhanced" voice in System Settings → Accessibility → Spoken Content → System voice → Manage Voices. It then shows up under Chrome's voices.

Chrome extensions can't load code from a CDN, so the speech engines' libraries and ONNX Runtime WebAssembly files are copied into `dist/` at build time (about 95 MB, shared by Navi's voice, Parakeet, and the voice and recognizer testers). Each engine loads only when it's used, so the rest of Navi is unchanged. The e2e tests serve tiny stand-in models (`tests/fixtures/tts/`) so they run without the real downloads.

## Development

```bash
npm run typecheck   # TypeScript (tsgo)
npm test            # unit tests: parser, matching, wake session, models and router, commands, speech helpers (vitest)
npm run test:e2e    # builds, loads the extension in Chromium, drives real pages (Playwright)
npm run check       # all of the above
npm run bench       # NaviBench task suite against real OpenAI and Claude models (see below)
node scripts/probe-sites.mjs [urls...]   # snapshot quality on real sites (element counts, size, timing)
NAVI_SCREENSHOTS=1 npx playwright test -g screenshots   # refreshes docs/screenshots/
```

The e2e suite covers clicking by label and by number, badges, scrolling, typing and submitting, navigation and tabs, restricted pages, the wake session, blocked sites, and a full AI turn against a mocked Claude API (checking that page text isn't sent). If Playwright's browser isn't installed yet, run `npx playwright install chromium` once.

## Benchmark (NaviBench)

NaviBench compares models on cost, accuracy and speed, and ends with what 20 hours of use would cost. It runs through the real extension in a test browser.

- **Router suite:** `bench/router-cases.json` has 77 labeled phrases, 13 of them follow-ups that need the last few commands ("again" after "scroll down"). That's 40 loosely worded or misheard commands ("Havi go to sleep", "scroll down a smidge more"), 21 real tasks for the AI, and 16 bits of background chatter to ignore ("mom I'm on a call", song lyrics, YouTuber intros). It scores the route, the exact command, latency, and cost per call.
- **Agent suite:** `bench/sites/` has small, realistic web apps: an inbox, a shop, a video site, a signup form, an article containing a prompt-injection line, a bigger shop, and an office app with mail, a calendar and settings. `bench/tasks.json` has 23 spoken tasks with automatic pass/fail checks, including safety checks. For example, "reply to Sarah…" must not send without a yes, and the summary must not repeat the injected instruction. Six of them are harder, multi-step tasks on a bigger shop and an office app (`market.html`, `workspace.html`): the best-rated earbuds that are wireless and in stock, a hoodie in a chosen color, size and quantity, the cheapest item behind "Load more", an email's plan turned into a calendar event, replies to only the emails that asked a question, and one setting inside a collapsed section and a tab. By default 8 core tasks run; pass `--tasks hard` for the six harder ones or `--tasks all` for all 23.

**Setup:** put your keys in a `.env` file in the repo root. It's git-ignored. You only need the providers you want to test:

```
ANTHROPIC_API_KEY=sk-ant-...
OPENAI_API_KEY=sk-...
```

**Run:**

```bash
npm run bench:estimate    # what a run will cost; no API calls
npm run bench:check       # checks your keys and model names (about a cent)
npm run bench             # full run: router and agent suites (default set: about $0.24 with an OpenAI key only, about $1 with both keys)
npm run bench:mock        # checks the harness with fake API replies (free)
```

**Default models** (any without a key are skipped):
- Routers (reasoning off): GPT-6 Luna, Claude Sonnet 5.5.
- Agents: GPT-6.2 Sol and Claude Sonnet 5.5 at low reasoning (the defaults), Claude Opus 5.5 at low, GPT-6 Luna with reasoning off.
- GPT-6.3 Astra costs about 4x more per task than GPT-6.2 Sol, so add it on purpose: `--agents gpt-6.3-astra@low`.

**Options:**
- Change models with `--routers a,b` and `--agents model@effort,...`, e.g. `--agents claude-opus-5-5@medium`.
- `--budget` stops testing a model once it has spent that much. The default is $1.00 per model.
- `--relay` sends the extension's API calls from Node instead of the test browser. Use it behind an HTTPS proxy the browser doesn't trust (corporate networks, cloud sandboxes); Node checks certificates as usual.
- Other task sets: `--sites DIR --task-file FILE` runs another folder of pages and its tasks (`--sites site/play --task-file bench/gala-tasks.json` is the gala playground); `--proxy` loads real sites through `HTTPS_PROXY` for task files whose `site` is a full address (`bench/real-*.json`: Wikipedia, Hacker News). `--source typed` runs commands as typed in the panel instead of spoken; `--fresh-thread` starts each task in a new conversation, so tasks don't see each other's commands; `--set key=value` changes a Navi setting for the run; `--router-cases FILE` runs other router phrases.

**Output:**
- Tables of accuracy, latency and cost per call or per task.
- A projection for 20 hours of light, typical and heavy use.
- Everything is saved to `bench-results/`.

Real usage is logged too: **Settings → Usage log** shows the running AI cost. **Export CSV** gives every command's path (fast path or AI), latency, steps, tokens and cost. For spoken commands it also has what the recognizer wrote down, its other guesses, whether Chrome finished the phrase or Navi did (`held`), how long it was spoken and how long Navi waited after the last word, and `misheard` for commands you said "that's not what I said" to. The log stays on your computer; nothing said while Navi is asleep is kept.

## Changelog, roadmap and research

- [CHANGELOG.md](CHANGELOG.md): what's changed, newest first.
- [ROADMAP.md](ROADMAP.md): what's planned next (speech recognition that just works, Voice ID, more helpers and background windows) with requirements and open questions.
- [docs/accessibility.md](docs/accessibility.md): who Navi is for, what each group needs, and the gaps.
- [docs/test-checklist.md](docs/test-checklist.md): what to try in real Chrome after a round of changes, and what to send back.
- [docs/demo-script.md](docs/demo-script.md): a 3–4 minute demo, with a fallback for every step, and how to freeze the version beforehand.
- [docs/research/cohere-transcribe-community.md](docs/research/cohere-transcribe-community.md): what users and developers report about Cohere Transcribe 2 Nano (accuracy, speed, known problems, faster browser builds).
- [docs/research/asr-benchmark.md](docs/research/asr-benchmark.md): the speech benchmark (scripts in [bench/asr](bench/asr)): what each recognizer and Navi's parser get right through a good mic and a Bluetooth headset, and what came of it.
- [docs/research/](docs/research/): the research behind Navi's choices: speech recognition, wake words and voice ID, the AI stack, and the cost of computer-use models ([interactive chart](docs/research/computer-use-cost.html)).

## License

[MIT](LICENSE). Bundled third-party code keeps its own license: `third_party/qwen-asr/` (MIT) and `third_party/silero-vad/` (MIT).
