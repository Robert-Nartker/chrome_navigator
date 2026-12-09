// Runs Cohere Transcribe 2 Nano over a folder of clips, as Navi runs it on the processor (src/asr-lab/cohere.ts:
// the same ONNX files, ONNX Runtime Web 1.24 on WebAssembly, transformers.js's Parakeet features, the same
// prompt and greedy decoding), and saves what it heard in transcribe.py's format, for score.mjs.
//
// Usage: node bench/asr/transcribe-cohere.mjs <model dir> <clips dir> <out json> [--mode clean|verbatim] [--pad seconds] [--threads n]
// The model dir holds danyalmalik/Cohere-Transcribe-2-Nano-ONNX-WebGPU's encoder.onnx, decoder.onnx,
// cohere.json, tokenizer.json and tokenizer_config.json.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ort = require("onnxruntime-web");
const { ParakeetFeatureExtractor, PreTrainedTokenizer } = await import("@huggingface/transformers");

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  if (i < 0) return d;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const mode = opt("--mode", "clean");
const pad = Number(opt("--pad", "0"));
ort.env.wasm.numThreads = Number(opt("--threads", "4"));
const [dir, clips, outFile] = args;

function readWav(file) {
  const b = fs.readFileSync(file);
  let p = 12;
  let fmt;
  let data;
  while (p < b.length) {
    const id = b.toString("ascii", p, p + 4);
    const size = b.readUInt32LE(p + 4);
    if (id === "fmt ") fmt = { ch: b.readUInt16LE(p + 10), rate: b.readUInt32LE(p + 12), bits: b.readUInt16LE(p + 22) };
    if (id === "data") data = b.subarray(p + 8, p + 8 + size);
    p += 8 + size + (size & 1);
  }
  if (fmt.rate !== 16000) throw new Error(`${file}: ${fmt.rate} Hz, not 16000`);
  const n = data.length / (fmt.bits / 8) / fmt.ch;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = fmt.bits === 16 ? data.readInt16LE(i * 2 * fmt.ch) / 32768 : data.readFloatLE(i * 4 * fmt.ch);
  return out;
}

const read = (f) => fs.readFileSync(path.join(dir, f));
const prompt = JSON.parse(read("cohere.json"));
const tokenizer = new PreTrainedTokenizer(JSON.parse(read("tokenizer.json")), JSON.parse(read("tokenizer_config.json")));
const features = new ParakeetFeatureExtractor({ feature_size: 128, sampling_rate: 16000, n_fft: 512, win_length: 400, hop_length: 160, preemphasis: 0.97, padding_value: 0 });
const encoder = await ort.InferenceSession.create(new Uint8Array(read("encoder.onnx")));
const decoder = await ort.InferenceSession.create(new Uint8Array(read("decoder.onnx")));
const layers = decoder.inputNames.filter((n) => n.startsWith("past_key.")).length;
const promptIds = [prompt.decoder_start_token_id, ...prompt.prefix, prompt.modes[mode], prompt.languages.en];

async function transcribe(pcm) {
  const { input_features, attention_mask } = await features._call(pcm);
  let frames = 0;
  for (const v of attention_mask.data) frames += Number(v);
  const cross = await encoder.run({ input_features: new ort.Tensor("float32", input_features.data.slice(0, frames * 128), [1, frames, 128]) });
  let past = {};
  for (let i = 0; i < layers; i++) {
    past[`past_key.${i}`] = new ort.Tensor("float32", new Float32Array(0), [1, 4, 0, 128]);
    past[`past_value.${i}`] = new ort.Tensor("float32", new Float32Array(0), [1, 4, 0, 128]);
  }
  const words = [];
  let ids = promptIds;
  for (let step = 0; step < prompt.max_length - promptIds.length; step++) {
    const feeds = { input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]), ...past };
    for (let i = 0; i < layers; i++) {
      feeds[`cross_key.${i}`] = cross[`cross_key.${i}`];
      feeds[`cross_value.${i}`] = cross[`cross_value.${i}`];
    }
    const out = await decoder.run(feeds);
    const [, tokens, vocab] = out.logits.dims;
    const scores = out.logits.data.subarray((tokens - 1) * vocab, tokens * vocab);
    let best = 0;
    for (let v = 1; v < vocab; v++) if (scores[v] > scores[best]) best = v;
    if (best === prompt.eos_token_id) break;
    words.push(best);
    past = {};
    for (let i = 0; i < layers; i++) {
      past[`past_key.${i}`] = out[`present_key.${i}`];
      past[`past_value.${i}`] = out[`present_value.${i}`];
    }
    ids = [best];
  }
  return tokenizer.decode(words, { skip_special_tokens: true }).trim();
}

const index = JSON.parse(fs.readFileSync(path.join(clips, "index.json"), "utf8"));
const results = [];
let audio = 0;
const started = performance.now();
for (const it of index) {
  let pcm = readWav(path.join(clips, it.file));
  audio += pcm.length / 16000;
  if (pad) {
    const z = Math.round(16000 * pad);
    const padded = new Float32Array(pcm.length + 2 * z);
    padded.set(pcm, z);
    pcm = padded;
  }
  results.push({ ...it, heard: await transcribe(pcm) });
}
const seconds = (performance.now() - started) / 1000;
const model = `cohere-nano${mode === "clean" ? "" : ` ${mode}`}${pad ? ` +pad${pad}` : ""}`;
fs.writeFileSync(outFile, JSON.stringify({ model, clips, seconds, audio_seconds: audio, results }));
console.log(`${model} ${path.basename(clips)}: ${results.length} clips in ${seconds.toFixed(0)}s (${(audio / seconds).toFixed(1)}x realtime)`);
