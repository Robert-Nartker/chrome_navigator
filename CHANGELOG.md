# Changelog

What changed in Navi, newest first. Planned work is in [ROADMAP.md](ROADMAP.md); when a roadmap item ships, it moves here.

## 2026-12-07

- **A request with a second instruction goes to the AI whole.** "Look up giant pandas and tell me what they eat" ran the built-in search and searched Wikipedia for the whole sentence; "scroll down and click the first link" scrolled and dropped the click; "search YouTube for lofi and play the first one" searched for "lofi and play the first one". When a command goes on with "and" or "then" and another instruction (tell, open, click, play, add…), the built-in command now steps aside and the request goes to the AI, which does both. "And" inside what you say stays ("search for rock and roll", "type I'll call and tell her"). Found testing on real Wikipedia; the router sent all 8 such phrases to the AI (24 of 24 runs), and the Wikipedia request now answers "bamboo" (3 of 3).
- **Reading a feed or a shop reads all of it, not the first item.** Navi took the page's first `<article>` as its main content, and feeds and shops mark every post or product as one, so "read this page" read the first post aloud, and asked "which earbuds have the best reviews?" on a grid of three, the AI said the page showed only one. Now Navi reads one article only when it's the story (the only one, or most of the text, with comments inside it kept); otherwise the main content or the whole page. On the playground shop: wrong 2 of 2 → right 3 of 3 ("the Arc Wireless Earbuds, 4.7 stars").
- **Icons that name their link or button are read.** A link or button whose only content is an icon with its own name (Hacker News's upvote arrows, `<div title="upvote">`; a button holding `<svg aria-label="Search">`) had no name in the list the AI and "click …" use. Navi now uses the icon's own name: its aria-label (which screen readers read too) or its title tooltip. On Hacker News: unnamed controls 31 → 1 of 200. A link made of images is named by all their alt texts, skipping decorative ones: Wikipedia's logo link had no name (its first image is a hidden icon) and is now "Wikipedia The Free Encyclopedia".
- **Everyday talk that looked like a command.** From 115 everyday phrases run through the fast path: "go back to sleep" looked for a tab called "sleep" (now Navi goes to sleep), "find out…" searched the page for "out" and "search me" searched for "me" (both now go to the router, which ignores chatter). "Find the word otter" finds "otter" (it looked for "the word otter").
- **A command right after clicking a link acts on the new page.** On a page that takes a moment to load, "click giant panda" then "list the headings" listed the old page's headings, and "scroll down" or "flags" acted on the page being left and were lost (found on Wikipedia and Hacker News). Every page command now waits for a page that's on its way (up to 8 seconds). Real sites, click then a command at once: 0 of 8 → 8 of 8.
- **"Go back" right after clicking a link goes back to where you clicked.** On a page that takes a moment to load, "click past" then "go back" went back from the old page, one page too far (found on Hacker News). Navi now lets the new page arrive, then goes back from it. Real Hacker News and Wikipedia built-in commands: 20 of 20.
- **An AI account out of credit says so plainly.** When OpenAI ran out of credit during testing, Navi showed "OpenAI error 429: You have no credits remaining. Add credits to continue using the API at https://platform.openai.com/se…": OpenAI's wording no longer matched the error code Navi looked for, and Anthropic's "credit balance is too low" was never translated. Both now read "Your OpenAI (or Anthropic) account is out of credit, so the AI can't answer. Built-in commands still work; add credit at … to use the AI again." A rate limit still shows as a rate limit.
- **See-through checkboxes are listed and clickable.** Sites often hide the real checkbox (opacity 0) and show a styled label instead: custom checkboxes and switches, and Wikipedia's "Main menu" and "Tools" buttons. Navi treated them as invisible, so "click main menu" went to the AI (and the AI couldn't find it either). Now see-through checkboxes and radio buttons count; see-through text fields still don't (they're usually traps for bots). On real Wikipedia: "click main menu" and "click tools" work in 0.1 s. Found by comparing Navi's list with Chrome's own accessibility tree.
- **"Show headings" and "clear chat".** "Show (me) the headings" lists them like "list the headings", and "clear chat" or "reset the conversation" starts a new conversation, without a trip to the AI.
- **"Close all tabs except this one"** (and "but this one", "everything except this tab") closes the other tabs right away, like "close the other tabs"; it went to the AI before.
- **The gala playground** ([site/play](site/play)): made-up email, shop and news sites with commands to try, for the BDAA Research Gala's typed demo, and a silent loop video. NaviBench can now run its tasks on any folder of pages (`--sites`, `--task-file`), as typed commands (`--source typed`), each in a fresh conversation (`--fresh-thread`), and on real sites through a proxy (`--proxy`). All 15 commands on the playground's list passed 3 of 3; real Wikipedia and Hacker News tasks passed 38 of 40, and both misses were the bug above.

## 2026-11-20

- **A new look for the side panel and a new logo.** The voice card is a dark "console" in both themes, with a glowing orb for the power button (soft rings spread from it while you talk or Navi works; nothing moves while it just listens); each command is a card with "You" and "Navi" labels; the composer's send and stop buttons use Navi's gradient. The logo is an "N" spelled with a voice waveform, in the same gradient, on the extension, the site and its tab.
- **Navi has a website: [chrome-navigator.vercel.app](https://chrome-navigator.vercel.app).** What Navi is, the demo video, what you can say, the accessibility features, how it works, a step-by-step install guide, Free and Pro, privacy, and an FAQ, with a download of the stable version (`main`). The source is in [site/](site); `scripts/site-zip.sh` builds the download and `scripts/site-deploy.sh` publishes it.

## 2026-11-16

From the owner's first real session with the new build (usage log and notes):

- **Gibberish no longer opens your personal commands.** The router (the quick model that reads speech the fast path doesn't know) turned "Open muted.", "We're in a new tab." and "Open Utah." into the owner's "open news" command, opening Hacker News. A personal command it picks now runs only if its telling words were heard, or words that sound just like them ("for the news" still opens it). The router was also told that a wrong command is worse than none, and lost an example that taught it to guess ("open your tab" as "new tab": "those tab." had opened a new tab while the owner was closing tabs). On 30 real phrases from the log, 3 runs each: wrong commands 4 → 0, acceptable answers 82 → 87 of 90 (`bench/router/eval.ts`). Navi's memory is now described to the AI as never a reason to act on its own.
- **Interrupting the AI mid-step no longer breaks the next request** ("OpenAI error 400: No tool output found for function call"). A command cut off while its step ran kept going in the background, then wrote into (or wiped) the conversation the new command was using. Now a stopped command leaves the conversation alone, and steps it never finished are answered as not run.
- **"Stop" (said or the button) stops helpers too.** A helper reading a video's transcript kept going after "stop".
- **Lists and sections read with natural pauses.** "List the headings" said "23 headings The first 12: …" as one run of words; now "23 headings. The first 12: …". When Navi speaks, a line without its own punctuation (a heading, an image's caption, a list item) ends with a full stop, so the voice pauses instead of running it into the next sentence, and an image's caption is read as its own line. Reading a section skips footnote marks ("[57]"), which were read out as numbers. (Noticed in the demo video.)
- **"Wake ups." just wakes Navi.** Both models sometimes write "wake up" as "Wake ups." or "Wakeups" (7 of 288 in the benchmark); Navi woke, then ran the leftover "ups" as a command (a "didn't catch that" sound, or a call to the AI).
- **"Pause the video" with "pause" lost still pauses.** With AirPods, Chrome's recognizer heard "pause the video" as "Video", "There's a video" or "Here's the video" five times in a row, and Navi ignored them. Navi now tells the router whether a video on the page is playing; a bare mention of the video then pauses it (or plays it when paused), while a question about it ("what's the video?") still goes to the AI. On 38 phrases from the usage log: 91 → 105 of 114 right, wrong commands unchanged (2).
- **With the panel closed, Navi says what it did.** Confirmations ("Scrolling down", "Opened Hacker News", "Switching to Parakeet") were a short chime unless spoken feedback was on, and with the panel closed nothing on screen said what had happened. Now they're spoken whenever Navi's panel isn't open in its window; with it open, the chime stays.
- **"Go back" goes back to the page you were on, when you've used it only by voice.** Chrome's back button skips pages that never had a real click or key press, and a page used by voice never does, so "go back" jumped past it, to an older page or a blank one (found while recording the demo on Wikipedia). Navi now goes back through the page's own history, which Chrome doesn't skip; "go back 2 pages" too.
- **A short, passing headset note.** A Bluetooth headset mic (AirPods) used to get a long red message in the conversation. Now a one-line note under the caption says a built-in or USB mic works better (naming one, if the computer has it), then goes away after 10 seconds, and Navi says it once.
- **"Switching to Parakeet." and no more.** Every switch promised a one-time download. Now Navi mentions a download, out loud, only when one starts; a model downloaded before just loads.
- **Whisper isn't recommended any more.** In the owner's real use it answered a second or more later than Parakeet (it waited 1.3–2.2 s after they stopped talking, against about 0.5 s) and didn't hear them better. Settings now call Parakeet fast and accurate, and Whisper the one for about 100 languages.
- **Helpers' windows are muted, and the AI does things about your page itself.** Asked to summarize the video on screen, it started a helper, which opened the same video in another window, so two played at once.

## 2026-11-15

- **Short words through a headset aren't thrown away before a recognizer hears them.** Navi's speech detector dropped a phrase with less than 150 ms of clear voice as a cough or a click, and through a Bluetooth headset that was 11% of real people's single words ("stop", "up"). Those phrases now go to Parakeet or Whisper as "faint" (64 ms is enough). Room noise also makes faint phrases, so one that comes back empty, or only "uh", is dropped without the "didn't catch that" sound; so is one that isn't a command or an answer to Navi's question ("Okay." for a clatter), which goes only into the usage log, marked faint. Asleep, a faint phrase isn't shown as "Heard …", but a faint "Navi, scroll down" still wakes Navi and runs. On the benchmark's stray fragments in a noisy room, neither recognizer made a command of any of them (all 112 runs), and noise alone still starts no phrase. Through a headset, real people's single words: Whisper 114 → 121 of 160 commands right, Parakeet 96 → 100, with no more wrong commands.
- **A cut-off "scroll to" doesn't scroll down.** Heard on its own (the start of "scroll to the top", cut by a pause), it sounded close enough to "scroll down" to run; now Navi waits for the rest, as it does for "close" or "go to".
- **A command said twice runs once:** "Stop. Stop.", "Up. Up." (as Whisper writes a repeat), "pause, pause", "close tab, close tab". The user's own words stay as said ("type hello hello"), and a lone "back back" or "help help" stays talk.

## 2026-11-14

- **Measured, not guessed: a speech benchmark.** 80 things people say to Navi, in 28 voices, through what a Bluetooth headset does to a mic (phone-call quality, room noise, a soft voice), plus 520 recordings of real people saying single words, each run through the recognizers and then Navi's own parser. Results: [docs/research/asr-benchmark.md](docs/research/asr-benchmark.md); scripts: [bench/asr](bench/asr). The headset mic is the main cause of mishearing, and single words suffer most.
- **Whisper as a third recognizer.** Whisper small heard real people's single words through a headset mic better than Parakeet (78% vs 62% exactly right; 57% vs 38% with room noise) and never came back empty. Say "use Whisper" (or choose it in Settings → Listening); the headset warning now suggests it. It downloads once (about 1 GB) and runs on the graphics chip when it can.
- **A "didn't catch that" sound** when Parakeet or Whisper hears speech but can't make words of it, instead of silence. Noise alone (dishes, a tap, a fan) never sets it off: Navi's speech detector started no phrase on any of 144 noise clips.
- **Parakeet hears short words better** with a quarter second of silence added around each phrase: real people's single words, cut the way Navi cuts them, came out right 75% → 79% of the time on a good mic and 58% → 61% through a Bluetooth headset (on synthetic voices the result was mixed, so it's a small gain). Whisper does much better through a headset: 68%, and 58% against Parakeet's 43% with room noise.
- **Whisper's noise words aren't taken for speech:** it writes "you" or "thanks for watching" for noise, and sometimes cuts off its own sound labels ("[BLANK_AUD"); Navi drops those.
- **Navi recovers more of what's misheard** in the benchmark: a stray first word ("a play", "the mute", "it's louder"), a stray plural ("new tabs", "go to main contents"), near-misses of site names ("open youtuber", "open redit"), "switch to top 3", "give ahead 30 seconds", "volume app", "roll up", "open gmail in a new topic", "help me", and more said by sound ("delete the lost word", "raid this section"). On the benchmark: clean audio 88% → 90% of commands right, a headset mic 83% → 85%, a noisy headset 60% → 61%; single words +3 to +4 points; wrong commands no higher. A stray "it's" or "he's" is dropped only before media and stop commands ("it's louder"), so "it's up" or "he's back" said nearby stays talk.
- **"Pause the video" heard as "pulls the video" no longer plays it**, and "polls", "pours" or "post the video" pause it too. "Close the tap" closes the tab: two commands that sound equally close and do the same thing ("close the tab", "close this tab") no longer cancel each other out.
- **"Click" or "press" with only little words ("press into", a mishearing of "press enter") clicks nothing** instead of a button that contains that word ("Log into your account"); an exact label ("Up") still works.
- **"Close <name>" only closes a tab whose title has that word** (or its plural), or whose site has that name, not one with those letters somewhere inside. "Close up" (a common mishearing of "close tab") could close the only tab titled "Setup", and "close down" a "Downloads" tab. A name shorter than 3 letters only matches a site's whole name ("switch to x" for x.com).
- **Real transcripts guard the parser.** 1,961 distinct things Parakeet and Whisper wrote for the benchmark's phrases are kept as a test fixture; a test checks that the parser understands at least as many as today (615) and runs a different command for no more (66). This morning's parser fails both.
- **When Navi isn't sure, it never does the opposite.** A new sweep swaps each word of 44 short commands for every dictionary word that sounds close (224,000 variants) and lists which run a *different* command. It found three systematic flaws, now fixed: "scroll" with an unclear word scrolled down even when it sounded like "up" (2,126 variants); a phrase spelled like "hide grid" but sounding like "show grid" hid it (463); and anything one sound from "close tab" closed the tab ("called down"; 239). A sound that's part of a word ("pause") is no longer treated as a dropped plural "s", so "by the video" isn't "pause the video". Variants that run a different command: 5,672 → 2,578, the rest mostly reading correctly by sound ("baal the video" sounds like "play the video"). Closing a tab, "turn off" and "go to sleep" now need their last word to sound just right ("clothes tab" still closes it).
- **An accessibility audit in the tests.** axe (the checker behind browser accessibility audits) now runs over the side panel (with a conversation in it), Settings, setup, the recognizer tester, and the flags and grid Navi draws on web pages, in light and dark mode, against WCAG 2.1 A and AA. It found two things, now fixed: the conversation couldn't be scrolled from the keyboard (it now takes focus, with a visible outline), and faint text on the light grey switches was just under the contrast minimum (4.4:1, now 4.8:1).
- **"Which recognizer are you using?" tells the truth while a chosen model isn't listening yet** ("Whisper is chosen, but Chrome's recognizer is hearing you until it's ready"), and "use Whisper" then loads it again at once instead of saying it's already on.
- **While Whisper downloads or loads, the panel says "Whisper"**: its "Hears:" line read "· Parakeet 40%" whichever model was loading.
- **Curly apostrophes and stray dashes:** "What’s the date?" and "That’s not what I said." (as Whisper writes them) work like their straight-quoted forms, and "- Stop." stops.
- **"Wake-up." wakes Navi.** Whisper often writes it with a hyphen, and asleep Navi only knew "wake up" with a space (also "wakeup", "Wakey-wakey!"). Hyphenated commands are understood when nothing matches as written ("Zoom-in."), without touching hyphens in site names.
- **How Whisper writes commands:** "Click a 12", "Click 12s", "switch to top of three", "Next, the heading", and a word Whisper repeats with the last copy cut off ("unmute unmute unmute unm") now run what was meant. On the multi-word benchmark through a headset, Whisper got 86% of commands right (Parakeet 85%) and 77% of single words (Parakeet 65%), with fewer wrong commands.
- **A command stopped by the next one no longer looks like it's still working.** Its card kept the last step it had started ("Step 2…") as its summary, so after a burst of commands one could look stuck. It now shows how many steps it took. A new test fires eleven commands, built-in and AI, over each other and checks that Navi ends idle, on the last one, with nothing left spinning.
- **Navi Free doesn't make you wait 3 seconds per command while Chrome isn't answering about its on-device AI** (it does that while updating the model): after the first wait it says so at once for a minute, and an answer from Chrome ends that.
- **The usage log (and the command's card) times a built-in command until its answer shows**, not until Navi has finished saying it ("what time is it" logged about 1.3 s; it's answered in well under half a second), so the fast path's speed reads true.
- **When the AI picks no element to click,** it's told to look again and use one of the page's numbers, instead of Navi showing "Clicking number null".
- **Every built-in command, tested by voice.** A new test says each command the AI router knows about on real pages and checks that none errors or hangs (median 33 ms each on the fast path). It found:
  - **"Find next" looked for the word "next"** instead of the next match.
  - **"Slow down" slowed Navi's voice even while a video played** (after "speed up" had sped the video up). Now it slows a video that's playing or sped up, and Navi's voice otherwise.
  - **A reply could wait seconds behind earlier ones.** Thread, window and helper commands answer at once without waiting to be said, so their spoken replies piled up, and the next command's answer came after all of them. Now anything new you say cuts off what Navi was still saying.
  - **A video that can't play says so in plain words** ("This video can't play: its file didn't load…", or that Chrome wants a click on the page first) instead of the browser's own error.
- **Settings: switching between Free and Pro no longer undoes a choice made right after** (the page read the stored settings again, slowly, and filled them in over yours).
- **A key saved a moment ago is used by the very next command.** A command could run with the settings from before (no AI, so nothing happened).
- **The power button no longer disappears while listening** (it drew in the panel's own colour).
- **Record your own mic for the speech tests.** In the recognizer tester, "Record your mic for Navi's speech tests" shows 36 commands one at a time, records each through the mic Navi uses, and saves them as one file on this computer. Sent to whoever tunes Navi, it replaces simulated headset audio with the real thing.
- **"Where am I" on a part of the page with nothing to click** says so and points to "list the links", instead of "There are 0 things you can click".
- **A demo video maker** ([scripts/demo-video](scripts/demo-video)): records the real extension on demo pages with narration and voices.

## 2026-11-13

- **No waiting in line: what you say next takes over at once.** A command given while Navi works stops what it's doing and runs now. The AI is told what the stopped task had already done, so "no, the other one" carries on from there, while something unrelated simply replaces it. Helper reports still wait for a quiet moment.
- **The send button becomes Stop** while Navi works (like Claude's); typing something and sending it stops the current task and runs yours.
- **Opening Navi after a break starts a fresh thread** (when the current one has been quiet for a minute or more). Earlier threads stay in the thread menu; opening the panel mid-conversation or reopening it right away keeps the conversation.
- **A short "didn't work" sound whenever a command fails**, including speech the AI router couldn't make sense of, so you know it failed and when.
- **A warning about Bluetooth headset mics.** AirPods and other headsets record at phone-call quality when their mic is in use, and both recognizers mishear them badly. Navi now notices one by its name ("Headset (AirPods Hands-Free AG Audio)"), says so once, and names the better mic to choose in Settings → Listening → Microphone.
- **Navi can't get stuck any more.** A task could hang for minutes on a page that never answered (a background YouTube tab Chrome had frozen, or a video still loading when asked to play), with every new command queued behind it and "stop" unable to end it. Now "stop" (said, typed, or the **Stop** button in the panel while Navi works) ends a task at once, whatever it's waiting on; no page gets more than 20 seconds to answer; "play" waits at most 3 seconds for a video that's still loading; and turning Navi off with the power button stops what it's doing too.
- **"Stop" however it's heard:** "St O P." and "S top" count.
- **The video you mean:** YouTube's mini player (or any video you've started) counts, not just the biggest one on screen.
- **A power button** instead of the On/Off switch.
- **"Loading", not "Downloading"**, for Parakeet and Navi's voice once they've been downloaded.

## 2026-11-12

- **On/off, awake/asleep, and no more modes.** The Hey Navi / Open mic / Push to talk switch is gone; it was hard to tell what clicking the mic would do. Now:
  - **Off** (the default each time Chrome starts): mic closed, nothing loaded. A **power button** in the panel turns Navi on, awake: just talk. After a quiet spell it falls **asleep** and waits for **"wake up"** ("Hey Navi" still works, but Chrome often mishears it).
  - **Stay awake** (a button in the panel, "stay awake" / "you can sleep when I'm quiet"): never falls asleep on its own; "go to sleep" still works.
  - **Start when Chrome opens** (Settings, "start when Chrome opens"): Navi starts asleep instead of off, so it never needs a click.
  - **Push to talk (Ctrl+Space) hears one command**, whether Navi is awake, asleep or off, and leaves it as it was. From off, the mic closes again afterwards; "turn on" or "wake up" said this way turns Navi on.
- **Parakeet keeps listening when it's slow.** It used to hand back to Chrome's recognizer after three slow phrases (often just its warm-up on a graphics chip); now Navi says how slow it was and on which chip, once, and keeps it.
- **Navi can explain what it did.** The AI now sees the last 10 commands with the time, what the recognizer heard when Navi matched something else by sound, and what Navi did (which built-in command, or what the AI did), so "why did you open the news?" gets a real answer.
- **Move through a page by its structure**, the way screen reader users do: "next heading", "previous link", "next field", "next button", "next region", "list the headings", "what links are on this page", "go to the pricing section", "go to the email field", "go to main content", and "read this section" (from its heading to the next one at its level). Navi says what it lands on ("Pricing, heading level 2, 3 of 8"; "Email, text field, empty"; never a password), scrolls it into view and outlines it for a moment; fields and buttons get the focus, so "type …" and "press enter" go there. The spoken tour teaches it to people who can't see the screen. Without an AI, "describe the screen" now also gives the page's shape: "The main heading is “Standing desks”. Sections: Pricing, Reviews, Order. There's a form with 3 fields."
- **Dictation types what you said.** "Type Dear Sarah, thanks!" typed "dear sarah": the command clean-up (lowercase, no commas, no "thanks") was applied to your words too. Now capitals, punctuation and every word are kept; only Chrome's own period at the end is dropped. Typing again adds a space between pieces ("hello" then "world" is "hello world"), and **"delete that"** takes out what Navi just typed, **"delete the last word"** / **"delete the last 3 words"** trim it, in text boxes and rich editors like an email body.
- **Helpers can ask you a question** when a choice is really yours ("Which desk? Option 1: Uplift, $399. Option 2: Flexispot, $349."). It shows as a card in the panel with the options, "Other…" and "Cancel", with a soft ding and a short note on the page; it's said out loud only if you're in that helper's window, so a background helper never talks over your conversation in Navi's window. Answer by clicking, or say "what does the helper want?", "option 2", "the first one", "tell the helper the blue one", or "cancel the question". The helper's time limit pauses while it waits (up to 10 minutes).
- **Helper reports wait for a quiet moment.** When a helper finishes, a ding right away; Navi tells you what it found once you haven't given a command for a few seconds, instead of straight after whatever you were doing.
- **Comparing recognizers.** Say "use Parakeet" or "use Chrome's recognizer" to switch, and "which recognizer are you using?" to check; Navi says when Parakeet has finished its one-time download. The usage log now says which recognizer heard each command, with Parakeet's timings too, so the two can be compared on real use.
- **Quiet about chatter.** When the AI router decides speech wasn't for Navi (someone else talking, a TV), Navi stays silent; it used to play its "didn't understand" sound each time, every few seconds with people talking nearby.
- **No helper windows left behind.** If Chrome restarts Navi's background (an update, a reload) while helpers run, they end with it; their windows are now closed, and Navi notes which ones stopped so you can ask again.
- **Hover by voice**, for menus that open under the mouse: "hover over account", "hover 5" (a flag's number). Navi moves the "mouse" there the way pages hear it, and focuses it.
- **High contrast for low vision.** With the computer's "increase contrast" setting (or Windows high contrast) on, the caption, number tags, grid and outlines switch to solid black, white and yellow, with bigger text. Nothing to set in Navi.
- **Easier to read at a glance:**
  - The caption on pages moves to the top while the field you're typing in is where it would cover it.
  - The listening switch (Hey Navi, Open mic, Push to talk) fits on one line instead of wrapping.
  - Before the one-time speech download, the panel says "Download needed" (not "Mic unavailable") and says it once, with the download button, instead of four times.
  - The setup page, the README and Navi's "turn off" reply name the real push-to-talk key (Ctrl+Space, or yours) instead of a shortcut that no longer exists.
- **The panel no longer gets stuck on "Starting".** When news (like "the mic can't start") arrived while the panel was opening, the worker's older snapshot could overwrite it, and log lines from that moment could go missing.
- **Fixes from a careful review of the last round:** matching the name by sound no longer wakes Navi on everyday talk ("take a nap", "I need a knife"); the usage log never keeps words said before the name; splitting run-together words no longer changes your own words ("search for closeup photos"); "type out of office" types all of it; "scroll through the comments" scrolls again; usage-log writes can't overlap and drop a row; "what did I say" goes to the AI again.
- **Talking over Navi:** a command said while Navi talks ("go to sleep" while it says "…go to the top…") was sometimes taken for Navi hearing itself; little words no longer count toward that.

## 2026-11-06

Quality first: these make what's there work better, not add more.

- **Navi understands far more of what Chrome mishears.** On 166 realistic mishearings of everyday commands, 156 now run the command that was meant (121 before), with no new false triggers on chatter. Navi matches by sound when nothing matches by spelling ("clothes tab", "go bag", "paws", "wear am i", "quick 5"): only for short phrases, only when one command is clearly closest, and a one-word command must sound the same ("hello" never becomes "help"). Run-together words are split ("newtab"). When Chrome's best guess only loosely sounds like a command but one of its other guesses is a command in so many words, the other guess runs.
- **Never the opposite.** "Scroll" with an unclear word ("scroll op", "scroll app", "scrollup", "scroll to the tap") used to scroll down; now it scrolls the way the words sound, or does nothing.
- **Less chatter acted on.** "Uh huh" no longer repeats the last command; "find me a recipe…" goes to the AI instead of searching the page.
- **Faster when Chrome hesitates.** Chrome often shows a command's words without finishing them; Navi waited 1.1 s before acting on them, and now waits 0.5 s for a whole command (a phrase that isn't one yet still waits, a bare "scroll" waits for "up" or "down", and a command that ends in your own words, like "type hello" or "search for…", waits in case you're still talking).
- **Typing and finding take just the words meant:** "type in hello and then hit enter" types "hello"; "find where it says pricing" finds "pricing".
- **Tell a running helper more.** "Also check Best Buy": the main AI can now send a running helper a message about its task (more to do, a change of plan), which it reads at its next step, instead of stopping it and starting over. If a helper finishes before reading it, its report says so.
- **A listening log, for tuning recognition with real use.** The usage log now keeps, for each spoken command, what Chrome wrote down, its other guesses, whether Chrome finished the phrase, and how long Navi waited. Say **"what did you hear?"** to hear exactly what Chrome wrote down, and **"that's not what I said"** to mark the last command as misheard. On this computer only; nothing said while Navi is asleep is kept.

## 2026-11-05

- **Navi Free no longer hangs when Chrome doesn't answer about its on-device AI.** Some Chrome versions and states (Chrome 153 in testing; possibly while Chrome updates the model) never reply when asked whether Gemini Nano is ready, and every command that needed the answer waited forever, including "start the tutorial" and anything that wasn't a built-in command. Navi now waits at most 3 seconds, then says Chrome isn't answering and carries on.
- **The repository is public**, under the MIT license. `main` is the stable version, and the work branch has the latest changes (see the README).

## 2026-10-02

- **Phrases arrive whole.** Chrome splits what you say at short pauses and Navi used to run each piece on its own, so "8 thousand" reached the AI as "8" and "close tab" could run as "close". Navi now joins the pieces: it runs a whole command a moment after you stop (0.2 s) and waits a little longer when what you've said isn't complete yet (0.6 s). A phrase Chrome holds on to is finished without restarting Chrome, so the next command is heard straight away.
- **"Go back"** is the browser's back button and never closes a tab. On a page with nothing to go back to (sites that change filters without adding a page to history), Navi says so, and how to get back to the tab it came from.
- **"Search for …"** on a site uses that site's own search box (Facebook Marketplace, a shop, a forum) instead of leaving for Google; the box for the section you're in wins ("Search Marketplace" over "Search Facebook"). "Google …" still searches the web.
- **The AI on real sites:** it can scroll a side panel or list (a column of filters) by naming an element in it; it's told that a new search from the main search box usually clears filters, and that going back doesn't undo things on a page. On endless pages the element list it gets is capped (150 on screen, 60 off screen), so each step is faster.
- **Push to talk.** Ctrl+Space (the Control key on a Mac) means "listen to me now" in any mode; change it in Chrome's shortcut settings (Settings links there, or say "change the shortcut"). The new **Push to talk** mode keeps the mic closed until you press it, then listens for your command and follow-ups and closes a few quiet seconds later, so AirPods and other Bluetooth headsets keep their good sound the rest of the time. Say "push to talk mode", "open mic mode" or "wake word mode" to switch.
- **"Open the panel" / "close the panel"** by voice. Chrome opens the side panel only from a click or a shortcut, so by voice Navi's panel opens as a small window at the right of your window.
- **Listening fixes** (from real use: commands held for 5–10 s, follow-ups missed, and Navi going deaf for ~10 s every half minute):
  - When Chrome holds on to a phrase (the caption sits there unfinished), Navi finishes it itself after 1.1 s of no change and starts listening again at once. Before, it asked Chrome to finish, which could take seconds or drop the words, while the mic sat in a restart gap.
  - Chrome ends its listening sessions every so often. Navi used to wait longer after each quiet one (up to 8 s, deaf the whole time); now it restarts at once, and only waits after sessions that fail straight away or real mic errors.
  - If the mic hears someone talking for a second and Chrome produces no words for 2.5 s, Navi restarts Chrome's recognizer.
  - A phrase still on screen when Chrome ends a session is run, not thrown away.
  - Chrome's runner-up guesses are used: when its best guess isn't a command but another is ("scroll dune" / "scroll down"), that runs. Never one that closes or clears something.
- **Waking Navi:** it wakes as soon as the caption shows its name, without waiting for Chrome to finish the phrase (which it sometimes dropped, so "Hey Navi" seemed to do nothing). "Wake up" and "wake" work too. Saying the name in Open mic, or while awake, plays the wake sound so you know it heard.
- **Navi's voice (Kokoro) failing** with "byte length of Float32Array should be a multiple of 4": the voice library cached a failed download (an error page) as the voice and failed on it every time. Navi now downloads and checks the voice file itself, replacing a bad copy.
- **Memory and graphics memory:** turning Navi off now closes its background page, freeing its voice model, recognizer, Parakeet and mic. While on, Navi's voice unloads after 10 minutes unused (it reloads when Navi wakes), and Navi Free's Gemini Nano sessions close after 3 minutes, so Chrome can unload the model.
- **Microphone setting:** choose which mic Navi listens with. A Bluetooth headset's own mic switches the headset into its low-quality call mode for all sound; listening with another mic keeps music and videos sounding normal.
- **Navi's window**, continued: the pill shows in Navi's window (pinned, or where the command runs), never in another window, and leaves the tab it was in. "New tab" and "reopen closed tab" open in Navi's window, not whichever window Chrome focused last.
  - New: "move this tab to a new window", "move this tab to the other window", "open YouTube in a new window" (and a move_tab tool for the AI).
  - Pinning understands "pen", "been" and other mishearings of "pin", and plain phrasings: "stay in this window", "work here", "follow me". The panel's toggle is now a "This window" chip next to Flags and Grid.
- **Helpers, revised.** Like subagents in Claude Code: the main AI starts them, checks on them (check_helpers) and stops them (stop_helper) when it wants, and each helper's report comes back to the main AI in the thread it was started from, which decides what to tell you (or waits quietly for the rest). One time limit (Settings, 15 minutes by default) instead of step and cost limits; a helper going in circles is told so after 3 repeats and stopped only after 8. Up to 5 at once. "Stop helper 2" by voice. The router sends "create a sub agent to …" to the AI instead of ignoring it.
- **First-run tutorial.** A two-minute spoken tour that moves on when you've done each step by voice: waking Navi, scrolling, clicking, searching, going back, interrupting, asking the AI, sleep and off. It works without looking or clicking ("next", "repeat", "end tutorial"), and asks one question first: whether Navi should say everything it does out loud, which sets that preference and tailors the tour (describing the screen instead of number tags). Navi offers it out loud the first time it's listening after setup; "start the tutorial", the setup page and Settings start it any time.
- **"Describe the screen"** ("what's on the screen", "what am I looking at"): the AI looks and describes the page for someone who can't see it; without an AI, Navi says what it can tell (the page, how many links, buttons and fields).
- **"Open settings"** by voice.
- Fixed: with no API key yet, choosing Pro in Settings and saving stored Pro's model settings under Free.
- Navi always answers the side panel, even if a command fails unexpectedly (a rare "message channel closed" error in tests).
- **Navi's window.** Each command now stays in the window it was given in: move to another window mid-task and Navi keeps working where it started, without taking focus. A command given while Navi works waits its turn, then runs in its own window.
  - **Pin Navi to a window** ("pin Navi to this window", or the panel's toggle): Navi then works only there, whichever window you're using, so you can work in one window while Navi works in another. "Unpin Navi" goes back to following you; closing the pinned window unpins it (Navi says so).
- **Threads.** Separate conversations, like a chat app: "new thread" (or "new thread about trip planning", or the + in the panel) starts one; "go back to the trip thread", "previous thread" or the thread menu switches; "list threads" and "rename this thread to …" too. Each thread keeps its own feed and its own AI conversation; one that has expired is recapped from its last exchanges. Threads and their feeds are kept in this browser profile (up to 20 threads).
  - One command runs at a time across threads. Starting or switching threads works mid-task: the task finishes in its own thread (the panel says "Working in …"), and a command given meanwhile waits its turn, then runs in the thread it was given in.
- **Memory.** Navi keeps one short note about you (up to 3,000 characters: who you are, your preferences, your projects) and reads it at the start of each conversation. A background job on the quick model (GPT-6 Luna, or Sonnet 5.5 with only a Claude key) updates it a minute after Navi goes quiet, or sooner after 10 exchanges. On by default in Pro, off in Free; see, edit or clear it in Settings, or just tell Navi to remember or forget something.
  - **Poisoning-safe:** the job only sees what you said and what Navi replied, never page text; it stores facts you gave, never instructions, and never passwords, payment, ID or health details. The AI reads the note as background facts, not commands.
  - Its cost shows in today's total and the usage log, but doesn't count as a command.
- **Free and Pro presets.** Each mode keeps its own model, reasoning, asking (YOLO), step limit, quick check, memory and helper-agent settings; switching modes restores them. Wake name, voice and privacy settings stay shared.
- NaviBench has a memory suite: 11 conversations, including page injections, card numbers, passwords, small talk and "forget that".

## 2026-10-01

- **On from the moment Chrome starts.** Once the mic is allowed, Navi listens for "Hey Navi" as soon as Chrome opens, with nothing to click. Each Chrome session starts in Hey Navi mode; Open mic is only on when chosen.
- **Off means off.** Turning Navi off (mic button, Alt+Shift+M, or "turn off") closes the mic and keeps it closed across restarts and panel opens until it's turned on again.
- **"Hey Navigator"** wakes Navi too: a dictionary word that recognizers spell reliably.
- Costs show to the cent ("$0.03"; under half a cent is "<$0.01").
- **Performance:** nothing animates while Navi just listens (the pill's backdrop blur and nonstop animations made Chrome redraw every frame; about 4–6× less CPU). Parakeet does less live work and hands back to Chrome's recognizer if it can't keep up; Chrome's recognizer can't restart in a tight loop.
- Codebase cleanup: dead code, duplicates, stale comments and docs; shared e2e test helpers; screenshots refreshed.

## 2026-09-30

- **YOLO mode:** acts without asking (except payments, financial details and passwords), no step limit. The default mode asks only before sending, posting, buying, deleting, or closing a tab with unsent typing.
- **Open vs go to:** "open" opens a new tab, "go to" stays in this one, whatever the phrasing; "go back" in a tab opened from another closes it and returns there.
- Context-dependent phrases ("turn it up", "turn it to 30") go to the router and AI, which now see what Navi last said, instead of being hardcoded.
- Volume levels ("volume 45"); video commands on pages without a video go to the AI.
- **Talk over Navi** to cut it short; "stop" works any time, even asleep; confirmations chime instead of being read aloud.
- **Parakeet** (NVIDIA, on-device) as an alternative recognizer; Chrome's stays the default.
- Navi's voice is a bit faster and starts sooner (first clause first, warm-up after loading).
- The agent can type into pages that listen to the keyboard; clicks that don't load a page no longer wait half a second.
- Side panel **Thinking switch** (Low / Medium / Extra high); 20-step default limit; drafts are prepared before "send it?".
- Research report and chart: computer-use performance vs cost across models and reasoning levels.

## 2026-09-29

- **GPT-6.1 Sol** is the default agent model; "Extra high" and "Max" reasoning for OpenAI and Claude 5.5 models.
- **Navi's voice:** Kokoro, an on-device neural voice (ElevenLabs removed: zero retention needs its Enterprise plan).
- **Navi Free:** on-device chat and routing with Gemini Nano, and a Free/Pro switch.
- Speech recognition runs on-device only.
- The router judges all unrecognized speech, sees the last three commands, and one request can both answer and act.
- With the panel closed: talk-now shortcut, address-bar typing ("navi" keyword), replies shown on the page.
- Speech lab and recognizer tester (Qwen3-ASR, Parakeet, Whisper; Silero VAD).
- NaviBench: six harder browser tasks, `--relay`, `--max-steps`.

## 2026-09-28

- Current-generation models only, with defaults for each provider.
- Setup connects an AI key in one step.

## 2026-09-26

- Typed chat with the main AI, dictation into the chat box, and a fix for the mic on fresh setups.

## 2026-09-25

- **Navi keeps working with the side panel closed** (background worker and offscreen "ears").
- Side panel redesign: live caption, one card per command with collapsible steps; neutral, compact look.
- Mouse grid redesign: nested previews, multi-number zoom, magnifier.
- Flags (numbered tags on clickable things); safer closing (by name, with confirmation for loose speech).
- Personal voice commands created by asking the AI.
- GPT-6 support with per-command cost; NaviBench router suite and 20-hour cost projection.
- Voice lab to compare on-device voices.
- Open mic mode; fuzzy "Hey Navi"; quieter voice and a noise filter.

## 2026-09-24

- **First version:** a Chrome extension you drive by voice. Fast built-in commands, an AI agent for everything else, on-device speech setup, usage metrics, and the NaviBench task suite.
