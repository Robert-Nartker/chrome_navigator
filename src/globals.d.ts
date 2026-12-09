/** True in `npm run dev` builds (enables live reload); false in production builds. */
declare const __DEV__: boolean;

// ONNX Runtime 1.30's WebGPU build, installed under its own name for Cohere Transcribe (asr-lab/cohere.ts):
// the same API as the 1.24 Navi uses elsewhere.
declare module "onnxruntime-web-cohere/webgpu" {
  export * from "onnxruntime-web";
}
