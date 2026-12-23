// A single WASM runtime is shared by the models in a transcription worker.
import * as ort from 'onnxruntime-web';
import { pathToFileURL } from 'node:url';
import path from 'node:path';

let configured = false;

export function configureRuntime(wasmDir: string, threads = 0): void {
  if (configured) return;
  const url = (file: string) => pathToFileURL(path.join(wasmDir, file)).href;
  ort.env.wasm.wasmPaths = { mjs: url('ort-wasm-simd-threaded.mjs'), wasm: url('ort-wasm-simd-threaded.wasm') };
  ort.env.wasm.numThreads = threads;
  ort.env.logLevel = 'error';
  configured = true;
}
