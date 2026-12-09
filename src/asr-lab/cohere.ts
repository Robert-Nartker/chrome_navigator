// Cohere Transcribe 2 Nano (Apache 2.0, 450M parameters) in the browser, on ONNX Runtime Web: a
// FastConformer encoder and a 4-layer Transformer decoder, exported for WebGPU by a community member
// (danyalmalik/Cohere-Transcribe-2-Nano-ONNX-WebGPU: encoder 8-bit, decoder 4-bit, 473 MB; on 73
// LibriSpeech clips 2.8% words wrong against the original's 2.7%). Pinned to one revision, so the files
// can't change under Navi. Features are NeMo's log-mel (transformers.js's Parakeet extractor, which
// Cohere's own extends with a dither of 1e-5); decoding is greedy, as transformers' generate.

import type * as Ort from "onnxruntime-web";

const REVISION = "42705b9fbaa9a4084e9117528d657d5626a42f3f";
/** Where downloaded model files are kept (the browser's storage for this extension). */
export const MODEL_CACHE = "navi-models";

/** The decoder prompt's token ids, from the repository's cohere.json. */
interface Prompt {
  decoder_start_token_id: number;
  eos_token_id: number;
  max_length: number;
  prefix: number[];
  modes: Record<"verbatim" | "clean", number>;
  languages: Record<string, number>;
  unknown_language: number;
}

const fileUrl = (repo: string, file: string) => `https://huggingface.co/${repo}/resolve/${REVISION}/${file}`;

/** A model file, from the extension's storage if it was downloaded before, else from Hugging Face (then kept). */
async function download(url: string, onProgress: (loaded: number, total: number) => void): Promise<ArrayBuffer> {
  const cache = await caches.open(MODEL_CACHE).catch(() => undefined);
  const hit = await cache?.match(url).catch(() => undefined);
  if (hit) {
    const buf = await hit.arrayBuffer();
    onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`Couldn't download ${url.split("/").pop()} (${res.status}).`);
  const total = Number(res.headers.get("content-length")) || 0;
  const chunks: Uint8Array[] = [];
  let loaded = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, Math.max(total, loaded));
  }
  const blob = new Blob(chunks as BlobPart[]);
  // Kept for next time; if storage is full it just downloads again.
  await cache?.put(url, new Response(blob, { headers: { "content-type": "application/octet-stream" } })).catch(() => undefined);
  return blob.arrayBuffer();
}

export interface CohereOptions {
  device: "webgpu" | "wasm";
  /** The extension's vendor/ folder (ONNX Runtime's WebAssembly files). */
  vendor: string;
  threads?: number;
  /** A language code ("en", "de"…), or undefined to have the model detect it. */
  lang?: string;
  /** "clean" leaves out fillers ("uh", "um") and false starts; "verbatim" keeps them. */
  mode?: "clean" | "verbatim";
  onProgress: (file: string, loaded: number, total: number) => void;
}

export interface CohereModel {
  detail: string;
  transcribe(pcm: Float32Array): Promise<string>;
}

export async function loadCohere(repo: string, opts: CohereOptions): Promise<CohereModel> {
  // transformers.js only for the features and the tokenizer; its own ONNX Runtime stays unused, but is
  // pointed at the extension's copy (extensions can't load code from its default, a CDN).
  const { ParakeetFeatureExtractor, PreTrainedTokenizer, env } = await import("@huggingface/transformers");
  if (env.backends.onnx.wasm) env.backends.onnx.wasm.wasmPaths = `${opts.vendor}transformers/`;
  // On the graphics chip, ONNX Runtime 1.30's WebGPU build (its own copy, "onnxruntime-web-cohere"):
  // 1.24's WebGPU only runs 4-bit layers, and this encoder's are 8-bit. On the processor, 1.24 (as
  // Parakeet): 1.30's WebGPU build has no processor version of the decoder's 4-bit word table.
  const runtime = async (backend: "webgpu" | "wasm"): Promise<typeof Ort> => {
    const mod = backend === "webgpu" ? await import("onnxruntime-web-cohere/webgpu") : await import("onnxruntime-web");
    const ort = ((mod as unknown as { default?: typeof Ort }).default ?? mod) as typeof Ort;
    ort.env.wasm.wasmPaths = `${opts.vendor}${backend === "webgpu" ? "ort-1.30" : "ort-1.24"}/`;
    if (opts.threads) ort.env.wasm.numThreads = opts.threads;
    return ort;
  };

  const text = async (file: string) => new TextDecoder().decode(await download(fileUrl(repo, file), (l, t) => opts.onProgress(file, l, t)));
  const [promptJson, tokenizerJson, tokenizerConfig, encoderBytes, decoderBytes] = await Promise.all([
    text("cohere.json"),
    text("tokenizer.json"),
    text("tokenizer_config.json"),
    download(fileUrl(repo, "encoder.onnx"), (l, t) => opts.onProgress("encoder.onnx", l, t)),
    download(fileUrl(repo, "decoder.onnx"), (l, t) => opts.onProgress("decoder.onnx", l, t)),
  ]);
  const prompt = JSON.parse(promptJson) as Prompt;
  const tokenizer = new PreTrainedTokenizer(JSON.parse(tokenizerJson), JSON.parse(tokenizerConfig));
  // Cohere's processor_config.json (its dither, 1e-5 of noise, is left out: it changes nothing audible).
  const features = new ParakeetFeatureExtractor({
    feature_size: 128,
    sampling_rate: 16000,
    n_fft: 512,
    win_length: 400,
    hop_length: 160,
    preemphasis: 0.97,
    padding_value: 0,
  });
  const lang = opts.lang && prompt.languages[opts.lang] !== undefined ? prompt.languages[opts.lang] : prompt.unknown_language;
  const promptIds = [prompt.decoder_start_token_id, ...prompt.prefix, prompt.modes[opts.mode ?? "clean"], lang];

  const open = async (backend: "webgpu" | "wasm") => {
    const ort = await runtime(backend);
    // On the graphics chip, what the encoder and each decoder step hand on stays there; only the
    // next-word scores are read back.
    const options = { executionProviders: [backend], ...(backend === "webgpu" ? { preferredOutputLocation: "gpu-buffer" as const } : {}) };
    const encoder = await ort.InferenceSession.create(new Uint8Array(encoderBytes), options);
    const decoder = await ort.InferenceSession.create(new Uint8Array(decoderBytes), options);
    return { ort, encoder, decoder, backend };
  };

  const run = async (s: Awaited<ReturnType<typeof open>>, pcm: Float32Array): Promise<string> => {
    const { ort } = s;
    const { input_features, attention_mask } = await features._call(pcm);
    let frames = 0;
    for (const v of attention_mask.data as BigInt64Array) frames += Number(v);
    const input = new ort.Tensor("float32", (input_features.data as Float32Array).slice(0, frames * 128), [1, frames, 128]);
    const cross = await s.encoder.run({ input_features: input });
    const layers = s.decoder.inputNames.filter((n) => n.startsWith("past_key.")).length;
    const kvHeads = 4;
    const empty = () => new ort.Tensor("float32", new Float32Array(0), [1, kvHeads, 0, 128]);
    let past: Record<string, Ort.Tensor> = {};
    for (let i = 0; i < layers; i++) Object.assign(past, { [`past_key.${i}`]: empty(), [`past_value.${i}`]: empty() });
    const words: number[] = [];
    let ids = promptIds;
    try {
      for (let step = 0; step < prompt.max_length - promptIds.length; step++) {
        const feeds: Record<string, Ort.Tensor> = { input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]), ...past };
        for (let i = 0; i < layers; i++) {
          feeds[`cross_key.${i}`] = cross[`cross_key.${i}`];
          feeds[`cross_value.${i}`] = cross[`cross_value.${i}`];
        }
        const out = await s.decoder.run(feeds);
        const [, tokens, vocab] = out.logits.dims;
        const logits = (await out.logits.getData()) as Float32Array;
        out.logits.dispose();
        const scores = logits.subarray((tokens - 1) * vocab, tokens * vocab);
        let best = 0;
        for (let v = 1; v < vocab; v++) if (scores[v] > scores[best]) best = v;
        for (const t of Object.values(past)) t.dispose();
        past = {};
        for (let i = 0; i < layers; i++) Object.assign(past, { [`past_key.${i}`]: out[`present_key.${i}`], [`past_value.${i}`]: out[`present_value.${i}`] });
        if (best === prompt.eos_token_id) break;
        words.push(best);
        ids = [best];
      }
    } finally {
      for (const t of Object.values(past)) t.dispose();
      for (const t of Object.values(cross)) t.dispose();
    }
    return tokenizer.decode(words, { skip_special_tokens: true }).trim();
  };

  // The graphics chip if there is one; the processor if it can't run the model there. A second of
  // silence goes through first, which also gets the graphics chip's programs compiled.
  const tries: ("webgpu" | "wasm")[] = opts.device === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
  let lastError: unknown;
  for (const backend of tries) {
    try {
      const session = await open(backend);
      await run(session, new Float32Array(16000));
      let queue: Promise<unknown> = Promise.resolve();
      return {
        detail: `${backend === "webgpu" ? "graphics chip" : "processor"}, 8-bit`,
        // One at a time: a session isn't safe to run twice at once.
        transcribe: (pcm) => {
          const next = queue.then(() => run(session, pcm));
          queue = next.catch(() => undefined);
          return next;
        },
      };
    } catch (err) {
      lastError = err;
      console.warn(`Cohere couldn't run on the ${backend === "webgpu" ? "graphics chip" : "processor"}:`, err);
    }
  }
  throw lastError;
}
