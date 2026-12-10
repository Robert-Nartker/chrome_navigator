# Cohere Transcribe 2 Nano: what the community says (December 10, 2026)

Released December 7, 2026. Collected from Hacker News (the launch thread: 444 points, 129 comments), GitHub issues in apps that adopted it (Handy, Hex, Orca), the model card, and the browser ports on Hugging Face. **Reddit couldn't be read**: Reddit blocks the tools used here (search and fetch both refused), so r/LocalLLaMA and similar threads aren't in this note. Navi's own measurements are in [asr-benchmark.md](asr-benchmark.md#cohere-transcribe-2-nano-december-9-2026).

## The short version

- **Accuracy: mostly better than Parakeet, not unanimously.** Cohere's numbers put Nano ahead on every benchmark it ran (English Open ASR 5.77% vs Parakeet v3's 7.04%). Users agree it hears technical words and accents better ("C plus plus" and "Gödel" where Parakeet wrote "C<unk>"). One careful test on 100 real dictation clips found 75 identical transcripts, with each model recovering speech the other missed. One user's private benchmark had it doing "very poorly" against Whisper large-v3. Navi's own test agrees with the majority: 11–13 more words in 100 right than Parakeet on real people's single words.
- **Speed: not faster than Parakeet for short phrases, as far as anyone has measured.** The "20,000× real time" figure is bulk throughput on a data-center GPU. The only short-clip numbers people have posted (a MacBook Air): Parakeet 56 ms vs Nano 76 ms for a 3.6 s clip, and 179 ms vs 647 ms for 37.6 s. The 100-clip comparison on an M1 Pro "tied on speed". Another user says Parakeet via FluidAudio or parakeet-mlx is "still significantly faster on Apple M-series". So the online praise is about accuracy and language coverage more than speed.
- **On a graphics chip in Chrome it can be quick**, if the decoder is done well. The Earshot app (rjwittams) runs Nano in Chrome on WebGPU at about 83× real time on an M4 MacBook (a 25 s clip in 0.31 s), using hand-written WebGPU code for the decoder: 1.5 ms per word piece, against 6 ms with ONNX Runtime's own decoder. For a one-second command that's tens of milliseconds either way, so on a Mac's graphics chip Navi's version should be fast enough. That still needs the speech check on a real Mac to confirm.
- **On a processor in the browser, nobody has published faster numbers than Navi's** (1.1 s for a one-second word). Earshot has a processor mode but no timings for it.

## Problems people have hit, and what they mean for Navi

| Reported | Where | Navi |
|---|---|---|
| Adds "thank you" or "yeah" at the end of some utterances (Whisper-style) | HN | Not seen in Navi's 431-word test, but worth watching in the usage log. "Scroll down. Thank you." wouldn't run as a built-in command; it would go to the router. |
| Sometimes returns nothing for clear speech (4–5 s clips, a 34 s one) | Handy #2648, open | Navi plays its "didn't catch that" sound and the user repeats. In Navi's test, Cohere came back empty 6–10 times in 431, Parakeet 6–25. |
| Invents a sentence for pure silence (muted mic) | Hex, about the older model | Navi only sends phrases its speech detector found, never silence. Cohere's own test of non-speech clips: Nano 0.61% produced text, the older model 48.71%. |
| Repeats a phrase many times on long audio | dev.to (couldn't be read; from search snippets) | Navi's phrases are short (cut at 12 s). |
| Worse on clips under 3–4 s (+2.29 points of errors), mostly from writing a word in another language when it has to guess the language | Model card | Navi always tells it the language, which is what the card recommends for short clips. |
| Weak at switching languages mid-sentence (14.91% vs the big model's 7.05%) | Model card | Rare in voice commands. |
| No custom vocabulary or prompt | Model card, Hex #3676 | Navi doesn't bias Parakeet either yet. |
| Garbage output on Apple's Neural Engine (an FP16 issue) | FluidAudio #1242 | Navi uses WebGPU, not the Neural Engine. |

## Who's adopting it

- **Orca** (dictation app): a proposal to make Nano the default (issue #60958), citing the smaller download (528 MB vs 740 MB) and better accuracy in French and Portuguese. It **keeps Parakeet for English on Apple silicon**, where Parakeet's English-only variant was still more accurate in their catalog (2.8% vs 3.7%), and for European languages Nano lacks (Russian, Swedish…).
- **Hex, Handy, Superwhisper, Spokenly, MacParakeet** and others added it in the first days, all as one choice among several.

## Faster ways to run it in the browser, for later

| Option | What's different | Worth trying for |
|---|---|---|
| **Earshot / rjwittams 4-bit export** (Apache-2.0) | Encoder 4-bit (fp16 on capable GPUs), 286 MB; a hand-written WebGPU decoder (7 kernels, the whole step in one GPU pass) | The graphics-chip path if the speech check shows Navi's is slow on a Mac. It's an app, not a library, so the decoder would be lifted out. |
| **neavo export** | Encoder in plain 8-bit integers (the format ONNX Runtime runs fast on a processor, as Parakeet's files are), decoder 4-bit; 416 MB | The processor path: likely a much faster encoder in WebAssembly. Its decoder has the same slow 4-bit layers, so it would be paired with unpacking the decoder at load. |
| **onnx-community Nano** (official Transformers.js layout) | `pipeline("automatic-speech-recognition", …, { dtype: "q4" })` | Simplest code, but needs a Transformers.js release with `cohere_asr_v2` support, and its browser paths are untested by its authors. |

Tips from these authors: keep weights in separate `.onnx.data` files, because weights inside the `.onnx` get copied through WebAssembly's memory (about 450 MB for Nano's encoder, enough to crash a phone's tab). Put the decoder on the processor when the graphics chip runs the encoder (neavo). Pad speech segments by ±200 ms.

## What this means for Navi

1. **Nothing here changes the plan**: Cohere stays a choice, and the speech check on a real Mac decides whether it becomes the recommended model. The community's accuracy reports match Navi's test. Speed for short commands on a graphics chip is the open question, and the evidence points to "fine on a Mac".
2. **If the processor path matters** (computers without a usable graphics chip), try the neavo encoder with an unpacked decoder. That could plausibly halve Cohere's 1.1 s there, but it wouldn't catch Parakeet's 0.2 s.
3. **Watch the usage log for trailing "thank you"/"yeah"** once people use Cohere. If it shows up, strip it at the end of a phrase only for Cohere, the way Navi already strips Whisper's "thanks for watching".

## Sources

- Hacker News launch thread: https://news.ycombinator.com/item?id=50799662
- Model card: https://huggingface.co/CohereLabs/cohere-transcribe-2.0-nano · Cohere's announcement: https://cohere.com/blog/transcribe-2
- Handy, empty transcripts: https://github.com/cjpais/Handy/issues/2648
- Orca, Nano as the default: https://github.com/stablyai/orca/issues/60958
- Hex: https://github.com/anomalyco/hex/issues/3533, https://github.com/anomalyco/hex/issues/3716, https://github.com/anomalyco/hex/issues/3676
- FluidAudio, Neural Engine output: https://github.com/FluidInference/FluidAudio/issues/1242
- Earshot: https://github.com/rjwittams/earshot · its export: https://huggingface.co/rjwittams/cohere-transcribe-2-nano-onnx-q4
- neavo export: https://huggingface.co/neavo/Cohere-Transcribe-2.0-Nano-ONNX
- onnx-community: https://huggingface.co/onnx-community/cohere-transcribe-2.0-nano-ONNX
- Independent tests (search summaries only): https://kingy.ai/blog/cohere-transcribe-2/, https://computingforgeeks.com/cohere-transcribe-2-self-hosted/, https://github.com/BradleyFarquharson/cohere-metal, https://superwhisper.com/benchmarks/cohere-transcribe
