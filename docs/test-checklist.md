# Test checklist (real Chrome)

What the automated tests can't show: Chrome's real recognizer, your mic and voice, real sites. About 20 minutes. Use Navi the way you normally would, with these along the way.

**Before you start:** `npm run dev` running (it picks up the latest version by itself). When Navi gets something wrong, say **"that's not what I said"** right away: it marks the mistake in the log. **"What did you hear?"** tells you exactly what Chrome wrote down.

## Version 0.2.0, before it goes to the Web Store (about 15 minutes)

**First run, on a new Chrome profile** (⋮ → profile picture → Add profile; load the extension there):

- [ ] The setup opens by itself. Go through every step: allow the mic *before* the downloads finish, then do the practice round. "Hey Navi" should work as soon as the download is done, without turning anything off and on.
- [ ] Leave "Read aloud" on (top right). Navi shouldn't react to what the page says.

**Answers and undo:**

- [ ] Ask for something Navi has to ask about ("reply to … saying …"). Answer "perfect" or "sounds good": it goes ahead. Another time say "cancel": nothing is sent, and a "yeah" to somebody else a minute later does nothing.
- [ ] "Close tab", then "undo that". "Scroll down", then "undo that". "Type hello there" in a box, then "undo that".
- [ ] In a tab that was open *before* you loaded the extension: "scroll down" scrolls once, not twice.

**Google Sheets and Docs** (use a spare copy; this was built against stand-ins, never the real editors):

- [ ] In a sheet: "go to cell B5", "put 1200 in B2", "what's in B2?", "set B2 to paid", "undo that", "next cell".
- [ ] "Put 5 in B2" when B2 already has something: Navi should say so, not replace it.
- [ ] With Pro: "how much did I spend on food?" (check the number), then "add a total at the bottom".
- [ ] In a doc: click into it, "type Dear Sarah", "delete that", "read this page".
- [ ] If Navi says the text didn't arrive, that's the answer I need: tell me which of these said it.

**Free:** switch to Free, then "play wordle" and "what is this page about?". It should answer or say why it can't, never go quiet.

## Listening (most important)

- [ ] Chrome opens with Navi **off**. The power button in the panel turns it on, awake. After two quiet minutes it falls asleep; "wake up" wakes it. "Stay awake" keeps it awake.
- [ ] Ctrl+Space (push to talk) takes one command while Navi is asleep, and while it's off.
- [ ] Short commands, said naturally: "scroll down", "scroll up", "go back", "close tab", "new tab", "next tab", "pause". Does each run the right thing? How long after you stop talking?
- [ ] Numbers: "click 5", "type 8 thousand".
- [ ] Talk over Navi while it's speaking: "stop", and a command like "go to sleep".
- [ ] A few minutes with other people talking or a video playing: does Navi act on things you didn't say to it?
- [ ] AirPods: does your audio sound worse while Navi listens? If so, try Settings → Listening → Microphone → your computer's mic.

## Chrome's recognizer vs Parakeet

Do the listening checks above twice, once with each, in the same place with the same mic (your AirPods), so the only difference is the recognizer.

1. **Chrome's first** (the default). Say "which recognizer are you using?" to be sure.
2. **Then say "use Parakeet"** (or Settings → Listening → Recognizer → Parakeet). The first time it downloads once (about 2.5 GB with a graphics chip, 0.7 GB without); Chrome's recognizer keeps listening meanwhile, and Navi says "Parakeet is ready." The panel's voice card then says "Hears: Parakeet".
3. **Repeat the same checks.** Expect its live caption to update in jumps (about once a second) rather than word by word; what matters is whether the command that runs is right, and how soon after you stop.
4. **Watch the computer:** Chrome's task manager (Shift+Esc on Windows; ⋮ → More tools → Task manager on a Mac) shows Navi's memory as "Extension: Navi". Fans or a hot laptop are worth telling me about.
5. **Back any time:** "use Chrome's recognizer".

Compare: which got commands right first time more often, which felt faster, which woke more reliably on "Hey Navi", and which acted on talk not meant for it. The usage log records which recognizer heard each command, so one CSV covers both.

## New on December 9: Cohere Transcribe (about 5 minutes, plus a 0.5 GB download)

- [ ] Say "use Cohere" (or choose it in Settings → Recognizer). Navi says "Switching to Cohere." Chrome's recognizer listens while it downloads; then the panel's "Hears:" line says "Cohere (on-device, graphics chip)". If it says "processor" on your MacBook, tell me.
- [ ] Say "check my speech" and repeat the 12 commands. The results table compares Parakeet, Whisper and Cohere on your voice, mic and graphics chip: commands understood and the wait after you stop talking. That's the timing I couldn't measure without a graphics chip. Save the results (tick "Include my recordings") and send me the file.
- [ ] Say ten everyday commands with Cohere on: does the wait feel like the table says?
- [ ] Turn Navi off and on: Cohere loads again without downloading.
- [ ] "Which recognizer are you using?" says Cohere. "Use Parakeet" switches back.

## New on December 7 (about 10 minutes; Navi Pro needs credit in the OpenAI account)

- [ ] On a Wikipedia article: "read this page". It should start with the article's title and "From Wikipedia, the free encyclopedia", not "110 languages, Article, Talk…". Then "stop".
- [ ] On Wikipedia: "click main menu", then "click tools". Both open their menus.
- [ ] Click a link by voice, then right away say "list the headings" (or "scroll down"): it should act on the new page. Then "go back" right after clicking a link: you land on the page you clicked from.
- [ ] Something with two parts: "look up giant pandas and tell me what they eat". Navi answers (about bamboo) instead of searching for the whole sentence. "Click save and close" on a form with that button still clicks it at once.
- [ ] A YouTube video embedded in an article or a course page (not on youtube.com): "pause", "mute", "volume 30".
- [ ] A feed or a shop grid: "what's on this page?" or "which one has the best reviews?" should know about every item, not just the first.
- [ ] Have a video or TV talking nearby for a minute while Navi is awake: does anything run that you didn't say?
- [ ] The gala playground in a Chrome window with Navi's panel open: the try card's commands. Open `/play` on the website once it's deployed, or serve the repo's site: `cd site && python3 -m http.server 8000`, then `localhost:8000/play` (Navi doesn't run on pages opened as files).

## New this week

- [ ] Dictation: click into a text box (or say "next field"), say "type Dear Sarah, thanks!", then "type see you soon". Expect "Dear Sarah, thanks! see you soon". Then "delete that" and "delete the last word".
- [ ] On a news or shopping page: "list the headings", "next heading", "go to the reviews section", "read this section", "next field", "next link", "go to main content".
- [ ] A menu that opens on hover (Amazon's "Account & Lists"): "hover over account".
- [ ] Ask the AI for a helper, then while it works: "also check Best Buy".
- [ ] A helper that has to choose ("have a helper find me a standing desk under $400 and put the best one in the cart"): if it asks, you hear a ding and see a card; "what does the helper want?", then "option 1" or "tell the helper …". Keep talking to Navi meanwhile: the helper should never talk over you.

## Afterwards

Settings → **Usage log** → **Export CSV**, and send the file. It has, for each spoken command, what Chrome heard, its other guesses, whether Chrome hesitated, and the timings, so the next round of fixes can come from your real use. Nothing said while Navi was asleep is in it.

Tell me, too: the three things that annoyed you most, and anything that felt slow.
