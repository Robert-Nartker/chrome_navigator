# Speech benchmark results (November 2026)

How well Navi understands spoken commands, measured on audio instead of guessed: what each recognizer writes down, and then **what Navi's own parser does with it**. Method and scripts: [bench/asr/README.md](../../bench/asr/README.md). Chrome's own recognizer can't run outside Chrome, so it isn't measured here; Parakeet and Whisper run exactly the models Navi uses (Parakeet TDT 0.6B v2; Whisper small), on the processor, int8.

**Why this exists:** with AirPods on a Windows desktop, single-word commands "didn't register 90% of the time" and multi-word ones were misunderstood about half the time, with both Chrome's recognizer and Parakeet.

## The short version

1. **The headset's mic is the main cause.** A Bluetooth headset records at phone-call quality (8–16 kHz, compressed). Through it, with a little room noise or a soft voice, Parakeet + Navi got **56–63% of commands** and **25–33% of single words** right (one voice), which matches the reported experience.
2. **Single words are the hardest, and short words come back empty.** Real people saying single words: Parakeet wrote nothing at all for 22% of them through a noisy headset, and "uh"/"um"/"oh" for many more. Now Navi plays its "didn't catch that" sound when that happens, instead of staying silent.
3. **Whisper small hears headsets better than Parakeet.** Real people's single words, exactly right: 78% vs 62% through a narrowband headset, 57% vs 38% with room noise, 86% vs 79% clean. It never comes back empty. Navi now offers it ("use Whisper"), and the headset warning suggests it.
4. **Navi's parser now recovers more of what's misheard** ("a play", "new tabs", "delete the lost word", "switch to top 3", "open youtuber"): +2 points overall, +4 to +9 points on single words.
5. **Cohere Transcribe 2 Nano (added December 9) hears about as well as Whisper small, and is faster than it on a processor.** Real people's single words: 91% / 73% / 61% exact (good mic / headset / headset with noise), against Whisper's 89 / 74 / 63 and Parakeet's 78 / 61 / 50. A one-second word on a processor: 1.1 s, against Whisper's 5.8 and Parakeet's 0.2. [Details](#cohere-transcribe-2-nano-december-9-2026).
6. **Not the cause, mostly:** on synthetic voices Navi's speech detector found the phrase in 99–100% of clips; on real people's single words through a headset it lost 11% as too short, which it now hands on as faint phrases (below). Turning the audio up first changed nothing.

## Commands (80 phrases, Kokoro voices)

"Correct": the command meant ran. "Right command, words off": the right kind of command with its free text slightly off (a search query, what to type). "Wrong command": a different built-in command ran (the dangerous case). "Not understood": no built-in command matched, so it goes to the AI router, which may still recover it.

All 28 voices, Parakeet, before and after tonight's parser changes:

| Audio | Correct (before → after) | Wrong command (after) | Not understood (after) | Single words correct (before → after) |
|---|---|---|---|---|
| Clean | 88% → **90%** | 1% | 6% | 76% → **80%** |
| Bluetooth narrowband (CVSD 8 kHz) | 83% → **85%** | 1% | 10% | 68% → **70%** |

One voice (af_bella), the harder conditions:

| Audio | Correct | Wrong command | Single words correct |
|---|---|---|---|
| Bluetooth wideband (mSBC 16 kHz) | 91% | 4% | 83% |
| Narrowband + room noise (10 dB) | 56% → 59% | 5% | 25% → 33% |
| Soft voice | 89% | 4% | 75% |
| Narrowband + soft voice | 63% | 8% | 33% |

## Real people, single words (Google Speech Commands, 520 recordings, 13 words)

Exactly the word said:

| Recognizer | Their mic | + Bluetooth narrowband | + narrowband and room noise |
|---|---|---|---|
| Parakeet TDT 0.6B v2 | 79% | 62% | 38% |
| **Whisper small (English)** | **86%** | **78%** | **57%** |
| Whisper base | 66% | 70% | 52% |
| Moonshine base | 66% | 26% | 17% |

Per word, through the narrowband headset: "stop" Parakeet 70% / Whisper small 90%; "up" 30% / 75%; "down" 60% / 85%; "off" 10% / 38%.

What came back instead: Parakeet, nothing at all (44 of 520 through the headset, 112 with noise) or fillers ("uh", "um", "oh", "yeah"). Whisper small: short wrong words ("oh", "of"), occasionally a sound label ("[BLANK_AUDIO]", "static"), which Navi now strips. Whisper base sometimes loops a word ("stop stop stop …"), so Navi uses small.

## End to end, as Navi really hears it (real people, single words)

The tables above give each recognizer a ready-cut clip. In Navi, the speech detector first decides that a phrase happened and cuts it (with a 300 ms lead-in and the 350 ms pause that ends it). `navicut.py` reproduces that: each recording gets a second of silence on either side, goes through the headset simulation as a whole, and is cut by Navi's detector. A recording the detector never turns into a phrase counts as a miss. Commands are "stop", "up", "down" and "forward" (160 recordings); "exact word" is over all 520.

| Audio | Detector found it | Parakeet: exact / commands | Parakeet + silence padding | Whisper small |
|---|---|---|---|---|
| Their mic | 98% | 75% / 118 of 160 | 79% / 124 | **85% / 140** |
| Bluetooth narrowband | 89% | 58% / 83 | 61% / 96 | **68% / 114** |
| Narrowband + room noise | 95% | 41% / 54 | 43% / 55 | **58% / 88** |

Wrong commands stayed at 1–3% in every column.

- **The detector lost 11% of single words through a narrowband headset** before any recognizer saw them: it started on them, then discarded them as too short (under 150 ms of clear voice). A looser start (0.35) adds little; the minimum is what matters. **Shipped (2026-11-15): phrases from 64 ms of clear voice go on as "faint"**, and a faint phrase that comes back empty or only "uh" is dropped without a sound. The catch was noise: at 64 ms, noisy recordings got an extra phrase three times as often (9 → 32 of 520), but run through both recognizers, none of those 56 stray fragments (in human and synthetic noisy clips) made a command or any words but "okay"/"yeah"; Whisper wrote only sound labels. Noise alone (144 clips) still starts no phrase. End to end (same parser for both):

  | Audio | Detector found it | Parakeet commands (150 ms → faint) | Whisper commands (150 ms → faint) |
  |---|---|---|---|
  | Their mic | 98% → 100% | 124 → 123 of 160 | 140 → 142 |
  | Bluetooth narrowband | 89% → 94% | 96 → **100** | 114 → **121** |
  | Narrowband + room noise | 95% → 97% | 55 → 55 | 88 → 90 |

  Wrong commands: unchanged (0–3%).
- **Silence padding for Parakeet (shipped, 0.25 s):** better on real people (above), mixed on synthetic voices (multi-word commands about the same; single words through narrowband 73% → 65% on 96 clips). The effect on short words is partly a reshuffle of near-misses, so expect a small gain, not a fix.
- **Whisper is the clear win**, on a good mic too (16 more commands of 160), and most on headset audio: 18 more through narrowband, 33 more with room noise. Its cost is the bigger download (about 1 GB on a graphics chip) and more work per phrase.
- **Noise alone:** on 144 clips of dishes, a running tap, an exercise bike and white or pink noise, Navi's detector started no phrase at all. Run directly, neither model produced a command; Whisper wrote "you" five times and sound labels, which Navi now drops.

### Multi-word commands, cut the same way (8 synthetic voices, 640 clips per condition)

| Audio | Parakeet (padded): correct / wrong / single words | Whisper small: correct / wrong / single words |
|---|---|---|
| Clean | 90% / 1% / 80% | 89% / 1% / 80% |
| Bluetooth narrowband | 85% / 1% / 65% | **86%** / 1% / **77%** |
| Narrowband + room noise | 55% / 3% / 29% | **62%** / 5% / **34%** |

Whisper doesn't lose on longer commands. With room noise it gets more right, but also runs a wrong command slightly more often (5% vs 3%), something to watch in the usage log.

## Cohere Transcribe 2 Nano (December 9, 2026)

Cohere's open model (450M parameters), as Navi runs it (`bench/asr/transcribe-cohere.mjs`: the same browser files, ONNX Runtime Web, features, prompt and decoding), against Parakeet and Whisper small, on a fresh real-people set: 431 single words from Speech Commands' test split as Hugging Face hosts it (its file names differ, so these aren't the 520 clips above; compare within this table only), each given a second of silence on either side, put through the headset simulation, and cut by Navi's speech detector (`navicut.py`, faint phrases from 64 ms). A recording the detector dropped counts as a miss.

| Audio | Exact word: Parakeet (padded, as Navi) | Whisper small | **Cohere** | Cohere + 0.25 s padding |
|---|---|---|---|---|
| Their mic | 78% | 89% | **91%** | 92% |
| Bluetooth narrowband | 61% | 74% | **73%** | 75% |
| Narrowband + room noise | 50% | 63% | **61%** | 60% |

The command meant ran (Navi's parser on the transcript, of the phrases the detector found): their mic Parakeet 90%, Whisper 96%, Cohere 95%; narrowband 83% / 94% / 90%; with room noise 79% / 88% / 85%. Wrong commands 1–3% for all three. Cohere came back empty 6–10 times of 431 (Parakeet 6–25, Whisper 0–1).

- **Accuracy: about Whisper small's, well above Parakeet's.** Cohere gets 11–13 points more single words right than Parakeet in every condition, and within 2 points of Whisper (ahead on a good mic, just behind through a headset).
- **Speed, on a processor** (this test machine, 2 threads as Navi uses, in Chromium; a one-second word, median of 10): Parakeet 0.2 s, **Cohere 1.1 s**, Whisper small 5.8 s. Cohere's encoder takes about 0.7 s and each word piece of output about 0.1 s here. On a graphics chip all three are much faster; that couldn't be measured here (no graphics chip), so how Cohere compares with Parakeet there is still to be tried on a real computer.
- **Padding** (Parakeet's 0.25 s of silence around the phrase) was mixed for Cohere: +6 words on a good mic, −7 with room noise, and wrong commands 2% → 4% with noise. Navi doesn't pad for Cohere.

## Things tried that didn't help (enough)

- **Turning the audio up before recognition:** no change (80% → 82%, noise 63% → 64%). Both models normalize their input.
- **Contextual biasing (hotwords) for Parakeet:** noisy narrowband 56% → 68% correct, single words 25% → 50%, but wrong commands 8% → 13%, since it pulls noise toward command words. Promising with tuning, but it needs beam-search decoding Navi's Parakeet doesn't have yet.
- **Giving Whisper the commands as a prompt** (as earlier context, the way Whisper's "initial prompt" works; `whisper_prompt.py`): real people's single words through a noisy headset, exactly right 57% → 68%, but words turned into a *different* command 4% → 11% ("off" heard as "up" 11 times of 40, "follow" and "on" as "pause"). Not shipped: a wrong command is worse than a missed one.
- **A keyword spotter built for commands** (3.3M parameters): 84–88% on clean or narrowband audio, but 36% with noise, and it fired on 7–13% of other phrases.

## What a user can do

- **Another mic beats any software fix:** a webcam's mic, any wired or USB mic. Navi now notices a Bluetooth headset mic by its name and says so.
- **Windows 11 uses wideband speech (mSBC, 16 kHz) for AirPods when the hardware supports it** ([Microsoft: Bluetooth classic audio](https://learn.microsoft.com/windows-hardware/drivers/bluetooth/bluetooth-classic-audio); [AirPods wideband support](https://www.howtogeek.com/778575/windows-11-is-getting-better-support-for-airpods/)). That's the better of the two headset conditions above.
- **Say commands in a few words** ("pause the video", "close this tab"): multi-word commands survive headset audio far better than single words.
