# Where Navi fits: assistive tech and AI browsers (December 2026)

*Gala prep, written 2026-12-07. What people already use to browse without a mouse, keyboard or screen, what the new AI browsers do, and where Navi is different. Sources are linked; a few points rest on forum reports and are marked that way.*

## The short version

- **People who can't use their hands already have voice control built into their computer:** Windows Voice Access, macOS Voice Control, Dragon, and Talon for power users. On the web, all of them work the same basic way: say what's written on a button, or show numbers on everything and say a number, or show a grid and zoom in. They are free and dependable. Their weak spot is that you have to drive every single step yourself, and that web pages expose controls unevenly.
- **People who can't see the screen use a screen reader** (JAWS, NVDA, VoiceOver, TalkBack). They move through a page by its structure with keyboard shortcuts. Every page they use is many key presses, and badly labelled sites are walls.
- **The new AI browsers** (Gemini in Chrome's auto browse, Claude in Chrome, Perplexity Comet; ChatGPT Atlas earlier) can do whole tasks, but they're built for sighted typists: you type in a chat box and watch. Their own accessibility has been criticized, and the research says they don't account for blind users yet.
- **Navi sits between the two:** the voice-control basics (numbers, a grid, commands that run instantly with no AI), screen-reader-style movement by headings, links and fields, *and* an agent for whole tasks, all by voice, with speech recognized on the computer.
- **Navi's best integration story is that it doesn't replace these tools, it works with them:** any key or switch can be its push-to-talk, any dictation tool (Wispr Flow, macOS Dictation, Voice Access) can type its commands, and it understands pages through the same labels screen readers use. One gap worth closing: Navi's replies can't yet go through the user's own screen reader (see "Integrations" below).

## Built-in voice control

| | What it is | How it handles the web | Notes |
|---|---|---|---|
| **Windows Voice Access** | Free, built into Windows 11; on-device recognition | Reads Chrome's controls through UI Automation, which Chrome has used natively since version 138 (August 2025) ([Chrome blog](https://developer.chrome.com/blog/windows-uia-support-update)). "Show numbers", "show grid", say a control's name | On Copilot+ PCs it now accepts looser wording ("Can you open Edge", "switch to Microsoft Edge") and suggests close matches when unsure ([Microsoft: voice access updates](https://support.microsoft.com/en-us/accessibility/windows/voice-access/history-of-voice-access-updates); [TechRadar](https://www.techradar.com/computing/windows/microsoft-is-supercharging-windows-11s-voice-commands-on-copilot-pcs-with-snapdragon-cpus-and-fine-tuning-a-few-recall-features)). It still runs one command per step, not tasks |
| **macOS Voice Control** | Free, built into macOS; on-device | "Show numbers", "show names", "show grid", "show window grid" ([Apple](https://support.apple.com/guide/mac-help/mh40719)); Apple says the overlays make complex interfaces such as web pages easier | Forum reports: works better with native apps than web apps, and some overlay commands are unreliable on macOS 26 ([Apple Community](https://discussions.apple.com/thread/256317435)). Forum reports, not Apple's word |
| **Dragon** (Nuance/Microsoft) | Paid dictation and command software, long the standard for professional dictation | Browser extensions for Chrome | Expensive; the professional option |
| **Talon + Rango** | Free power-user voice control, popular with programmers with RSI | Rango, an open-source extension, puts short letter hints on every clickable thing; say the hint to click ([Rango](https://github.com/david-tejada/rango)) | Very fast once learned, but you learn a command language first |
| **Wispr Flow** | Paid AI dictation (free tier; Pro about $12/month); Mac, Windows, iPhone, Android | Types wherever the cursor is, in any app; cleans up filler words. Not a browser controller | Recognition runs in the cloud and needs an internet connection ([Wispr docs](https://docs.wisprflow.ai/articles/2772472373-what-is-flow)). Wispr markets it for people with pain, fatigue or mobility limits ([Wispr: accessibility](https://wisprflow.ai/accessibility)) |

**What Navi shares with them:** flags (numbers on every clickable thing), a 3×3 mouse grid that zooms, and instant built-in commands. Someone who knows Voice Access or Voice Control already knows how to use Navi's basics.

**What Navi adds:** commands in your own words that still run instantly ("scroll down a smidge"), whole tasks in one sentence ("reply to Sarah that I'll be late", asking before it sends), moving through a page by its structure ("next heading", "go to the email field"), and the same behaviour on Mac, Windows and ChromeOS, because it lives in Chrome.

**What they do better:** they control the whole computer, not just Chrome, and they've had years of polish. Navi doesn't try to replace them outside the browser.

## Screen readers

- **Who uses what:** in WebAIM's 2024 survey (1,539 people), the primary desktop screen reader was JAWS for 40.5%, NVDA for 37.7%, VoiceOver for 9.7%; on phones, 34.7% use TalkBack ([WebAIM survey 10](https://webaim.org/projects/screenreadersurvey10/)). WebAIM's newer survey reports JAWS rebounding since 2024 ([WebAIM survey 11](https://webaim.org/projects/screenreadersurvey11/)).
- **How they browse:** keyboard shortcuts to jump by heading, link, landmark and form field, with speech (often very fast) or a braille display.
- **What Chrome adds:** screen readers can now read scanned PDFs in Chrome thanks to built-in text recognition ([Google, May 2025](https://blog.google/outreach-initiatives/accessibility/android-gemini-ai-gaad-2025/)); Live Caption; image descriptions. Gemini answering questions about the screen is in Android's TalkBack, not in Chrome's own screen reader.

**What Navi shares:** Navi reads pages the way a screen reader does. Its list of a page's controls uses the same accessible names (ARIA labels, `<label>`, alt text), and "next heading", "list the links", "next field" mirror screen reader keys, by voice.

**What Navi adds:** tasks without hunting ("add this to my cart" instead of tabbing through 40 controls), and "describe the screen" or questions about the page.

**The gap (Navi's to close):** Navi speaks with its own voice. A screen reader user already has a voice they trust, at a speed they've tuned (often far faster than default), maybe with a braille display. Today Navi deliberately keeps its on-page caption silent to screen readers so replies aren't said twice (`src/content/pill.ts`). An option to send replies *through* the screen reader instead would fix that (proposal 1 below).

## AI browsers and browser agents

| | What it does | Who it's built for |
|---|---|---|
| **Gemini in Chrome, auto browse** (preview since January 2026, US, paid Google AI plans) | Does multi-step chores in Chrome; pauses before purchases and posting ([Google blog](https://blog.google/products-and-platforms/products/chrome/gemini-3-auto-browse/)) | Typists; chat in a side panel |
| **Claude in Chrome** (generally available August 26, 2026, paid Claude plans) | Acts in the user's Chrome; a safety check on each action and prompt-injection screening ([Anthropic](https://claude.com/blog/claude-in-chrome-generally-available)) | Typists; chat in a side panel |
| **Perplexity Comet** | AI browser with a voice interface | A university study tried its voice interface with a blind participant ([Politecnico di Milano](https://re.public.polimi.it/retrieve/b4ca60ef-3d11-4b1c-a167-a8214119a5bd/2606.24870v1.pdf)) |
| **ChatGPT Atlas** (October 2025) | OpenAI's AI browser with an agent mode; OpenAI says it reads pages through ARIA labels ([OpenAI](https://openai.com/index/introducing-chatgpt-atlas/)) | A blind reviewer found VoiceOver couldn't use its text box at launch ([iAccessibility](https://iaccessibility.net/tag/openai)); one OpenAI page now calls it deprecated |
| **Browser Use** (open source; what the poster compares against) | A library for developers: the model writes Python code that drives Chrome, reads the accessibility tree, and takes screenshots when it needs them (from its 1.0.9 source) | Developers automating tasks, not end users |

Research on these agents and disability:
- *A11y-CUA* (2026): computer-use agents don't reflect how blind and low-vision people use assistive tech, so the two can't easily work together ([arXiv 2602.09310](https://arxiv.org/abs/2602.09310)).
- *Morae* (CMU, 2025): agents that pause to ask blind users at decision points, instead of choosing for them ([paper](https://www.cs.cmu.edu/~jbigham/pubs/pdfs/2025/morae-pausing-ui-agents.pdf)). Navi's "asks before sending" and helper questions are the same idea.
- Google now ships an experimental Lighthouse audit for **"agentic browsing"** (Chrome 150+). It says agents rely on the accessibility tree as their main view of a page, and it reuses accessibility checks such as "every control has a name" ([Chrome docs](https://developer.chrome.com/docs/lighthouse/agentic-browsing)). That's a good line for judges: **a site that's accessible to a screen reader is also the site an AI agent can use.** Navi benefits from the same thing.

**Where Navi differs from all of them:** voice is the main way in, not an add-on; everyday commands never touch the AI (instant, free, private); speech is recognized on the computer; and it's built for people who can't see the screen or use a mouse.

## Integrations: what already works and what's worth adding

### Works today (say this at the gala)

1. **Any switch, pedal or key can be push-to-talk.** Navi's push-to-talk is a Chrome keyboard shortcut (Ctrl+Space by default, changeable at `chrome://extensions/shortcuts`). Adaptive switch interfaces and USB foot pedals act as keyboards and can send any key ([X-Keys switch interface](https://www.adorama.com/x-keys-usb-three-switch-interface-red-commercial-foot-pedal-kit/p/xk1307cfrdbu)), so a person who can press one switch gets the most reliable way to talk to Navi. Worth a line in the docs; nothing to build.
2. **Any dictation tool can give Navi commands.** Typed commands in the side panel, or `navi` plus a command in the address bar, run exactly like spoken ones. Someone who already trusts Wispr Flow, Dragon or their OS's dictation can use it as Navi's ears. That is also the gala's typed-command station.
3. **Navi understands pages the way screen readers do**, so every accessibility fix a site makes helps Navi too.
4. **Navi keeps to Chrome.** It doesn't fight Voice Access or Voice Control for the rest of the computer. (When both listen at once, both hear every command: put Navi to sleep, or use push-to-talk, while using the other.)

### Proposals (small; none started without the owner's OK)

1. **Replies through your screen reader** *(most valuable; about half a day with tests).* A setting and a voice command ("use my screen reader"): Navi stops speaking replies itself and puts them in an on-page live region, so JAWS, NVDA or VoiceOver says them in the user's own voice and speed, and braille displays show them. Navi keeps its short sounds. Test: a browser test checks that a reply lands in the live region and isn't spoken by Navi.
2. **A switch-access page in the docs** *(an hour).* How to map a switch or pedal to push-to-talk, tested with a keyboard-emulating switch.
3. **"Bring your own dictation" note** *(an hour).* Wispr Flow, Dragon, macOS Dictation and Voice Access dictation into Navi's text box or address bar; a shortcut that opens the panel with the text box focused, if one doesn't exist.
4. **Coexisting with OS voice control** *(idea).* A "name first" mode where only phrases starting with "Navi …" act, so Voice Access and Navi can share a mic.
5. **Kokoro as a Chrome voice for everything** *(idea).* Chrome lets an extension register as a text-to-speech engine (`chrome.ttsEngine`), which would let other read-aloud extensions use Navi's on-device neural voice. Interesting, but off the main path.
