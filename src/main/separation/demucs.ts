// Source separation with Hybrid Transformer Demucs (htdemucs, Meta) running on ONNX Runtime's
// WebAssembly backend. Adapted from demucs-js by Kevin Gibbons (MIT): the model takes 7.8 s stereo
// chunks at 44.1 kHz plus their spectrogram, and returns per-source spectrogram masks and waveforms.
// Only the parts asked for are rebuilt (never the drums), each mixed down to mono. Both the
// four-part export of demucs-js and the six-part htdemucs_6s export of unblend are read.
import * as ort from 'onnxruntime-web';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { PipelineError } from '../transcription/pipeline';
import { ispec, magnitude, spec, type ComplexTensor, type Tensor } from './demucs-js/dsp.js';

export const DEMUCS_SAMPLE_RATE = 44100;
/** The model's sources, in output order (4-stem htdemucs; 6-stem htdemucs_6s appends guitar, piano). */
const DEMUCS_SOURCES = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'] as const;
export type DemucsSource = (typeof DEMUCS_SOURCES)[number];

const SEGMENT = Math.floor(7.8 * DEMUCS_SAMPLE_RATE);

export interface SeparateOptions {
  /** Path of the model (htdemucs_6s.onnx or htdemucs.onnx). */
  modelPath: string;
  /** Folder with ONNX Runtime's `ort-wasm-simd-threaded.{mjs,wasm}`. */
  wasmDir: string;
  /** Overlap between chunks (0–0.5): more is smoother and slower. */
  overlap?: number;
  /** WebAssembly threads (default: ONNX Runtime's choice). */
  threads?: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

let configured = false;

function configureRuntime(wasmDir: string, threads = 0): void {
  if (configured) return;
  const url = (file: string) => pathToFileURL(path.join(wasmDir, file)).href;
  ort.env.wasm.wasmPaths = { mjs: url('ort-wasm-simd-threaded.mjs'), wasm: url('ort-wasm-simd-threaded.wasm') };
  ort.env.wasm.numThreads = threads;
  ort.env.logLevel = 'error';
  configured = true;
}

/** Chunk [offset, offset + length) of a planar [2, total] signal, centred in `target` samples. */
function paddedChunk(left: Float32Array, right: Float32Array, offset: number, length: number, target: number): Tensor {
  const total = left.length;
  const start = offset - Math.floor((target - length) / 2);
  const data = new Float32Array(2 * target);
  for (let i = Math.max(0, -start); i < target && start + i < total; i++) {
    data[i] = left[start + i];
    data[target + i] = right[start + i];
  }
  return { data, shape: [1, 2, target] };
}

/** The masks of one source, as complex spectrogram [1, 1, 2, freq, time]. */
function sourceMask(outX: Tensor, source: number): ComplexTensor {
  const [, , channels, freq, time] = outX.shape;
  const half = channels / 2;
  const plane = freq * time;
  const shape = [1, 1, half, freq, time];
  const real = new Float32Array(half * plane);
  const imag = new Float32Array(half * plane);
  const base = source * channels * plane;
  for (let c = 0; c < half; c++) {
    real.set(outX.data.subarray(base + 2 * c * plane, base + (2 * c + 1) * plane), c * plane);
    imag.set(outX.data.subarray(base + (2 * c + 1) * plane, base + (2 * c + 2) * plane), c * plane);
  }
  return { real: { data: real, shape }, imag: { data: imag, shape } };
}

/** Receives each part's separated audio in order, a stretch at a time, as soon as it is final. */
export type PartSink = (part: DemucsSource, samples: Float32Array) => void | Promise<void>;

/**
 * The two input/output layouts of htdemucs exports. demucs-js (four parts): the mix and its
 * spectrogram with real and imaginary parts interleaved per channel, out as one spectrogram mask
 * tensor and one waveform tensor. unblend (six parts): `spec_real`, `spec_imag` and `audio`, out as
 * `out_spec_real`, `out_spec_imag` and `out_wave`.
 */
type Layout = 'interleaved' | 'split';

/** The masks of one source from separate real and imaginary outputs [1, sources, channels, freq, time]. */
function splitSourceMask(real: Tensor, imag: Tensor, source: number): ComplexTensor {
  const [, , channels, freq, time] = real.shape;
  const size = channels * freq * time;
  const shape = [1, 1, channels, freq, time];
  return {
    real: { data: real.data.subarray(source * size, (source + 1) * size), shape },
    imag: { data: imag.data.subarray(source * size, (source + 1) * size), shape },
  };
}

/**
 * Separates parts from a stereo 44.1 kHz recording, each mixed down to mono 44.1 kHz. The model
 * computes every part of a chunk in one run, so asking for more parts costs only their rebuilding.
 * Chunks overlap and are cross-faded: once a chunk is added, the audio before the next chunk's
 * start is final and goes to `sink`, so memory holds one chunk per part, not whole parts.
 * Takes roughly 1–2 × the recording's duration on a recent CPU.
 */
export async function separateParts(left: Float32Array, right: Float32Array, parts: readonly DemucsSource[], options: SeparateOptions, sink: PartSink): Promise<void> {
  configureRuntime(options.wasmDir, options.threads);
  const session = await ort.InferenceSession.create(options.modelPath, { executionProviders: ['wasm'] });
  try {
    const layout: Layout = session.inputNames.includes('spec_real') ? 'split' : 'interleaved';
    const length = left.length;
    const overlap = Math.min(0.75, Math.max(0, options.overlap ?? 0.25));
    const stride = Math.max(1, Math.floor((1 - overlap) * SEGMENT));

    // Triangular weights cross-fade overlapping chunks.
    const weight = new Float32Array(SEGMENT);
    for (let i = 0; i < SEGMENT; i++) weight[i] = Math.min(i + 1, SEGMENT - i);
    const peak = weight.reduce((max, w) => Math.max(max, w), 0);
    for (let i = 0; i < SEGMENT; i++) weight[i] /= peak;

    // The audio not yet final, from `base` on: at most one chunk.
    const pending = parts.map(() => new Float32Array(SEGMENT));
    const weights = new Float32Array(SEGMENT);
    let base = 0;
    const total = Math.ceil(length / stride);
    for (let chunk = 0, offset = 0; offset < length; chunk++, offset += stride) {
      if (options.signal?.aborted) throw new PipelineError('cancelled', 'Transcription cancelled.');
      const chunkLength = Math.min(SEGMENT, length - offset);
      const mix = paddedChunk(left, right, offset, chunkLength, SEGMENT);
      const z = spec(mix);
      const owned: ort.Tensor[] = [];
      const tensor = (data: Float32Array, shape: readonly number[]) => {
        const t = new ort.Tensor('float32', data, shape as number[]);
        owned.push(t);
        return t;
      };
      let results: ort.InferenceSession.OnnxValueMapType | undefined;
      try {
        if (layout === 'split') {
          results = await session.run({ spec_real: tensor(z.real.data, z.real.shape), spec_imag: tensor(z.imag.data, z.imag.shape), audio: tensor(mix.data, mix.shape) });
        } else {
          const [mixName, specName] = session.inputNames;
          const magspec = magnitude(z);
          results = await session.run({ [mixName]: tensor(mix.data, mix.shape), [specName]: tensor(magspec.data, magspec.shape) });
        }
        const wave = layout === 'split' ? results.out_wave : results[session.outputNames[1]];
        const stemCount = wave.dims[1] ?? 4;
        const trim = Math.floor((SEGMENT - chunkLength) / 2);
        const at = offset - base;
        for (let t = 0; t < chunkLength; t++) weights[at + t] += weight[t];
        parts.forEach((part, k) => {
          // A four-part model has no guitar or piano: they are in "other".
          const sourceIndex = DEMUCS_SOURCES.indexOf(part);
          const index = sourceIndex < stemCount ? sourceIndex : DEMUCS_SOURCES.indexOf('other');
          const mask =
            layout === 'split'
              ? splitSourceMask(
                  { data: results!.out_spec_real.data as Float32Array, shape: results!.out_spec_real.dims },
                  { data: results!.out_spec_imag.data as Float32Array, shape: results!.out_spec_imag.dims },
                  index,
                )
              : sourceMask({ data: results![session.outputNames[0]].data as Float32Array, shape: results![session.outputNames[0]].dims }, index);
          // Spectrogram branch (inverse STFT of the masked spectrum) + waveform branch, for one source.
          const fromSpec = ispec(mask, SEGMENT);
          const samples = wave.data as Float32Array;
          const waveBase = index * 2 * SEGMENT;
          const out = pending[k];
          for (let t = 0; t < chunkLength; t++) {
            const i = trim + t;
            const sample = (samples[waveBase + i] + samples[waveBase + SEGMENT + i] + fromSpec.data[i] + fromSpec.data[SEGMENT + i]) / 2;
            out[at + t] += weight[t] * sample;
          }
        });
      } finally {
        for (const t of owned) t.dispose();
        if (results) {
          for (const t of Object.values(results)) t.dispose();
        }
      }
      // Final up to where the next chunk starts (or the end).
      const finalEnd = Math.min(length, offset + stride);
      const ready = finalEnd - base;
      for (let k = 0; k < parts.length; k++) {
        const stretch = new Float32Array(ready);
        for (let i = 0; i < ready; i++) stretch[i] = weights[i] > 0 ? pending[k][i] / weights[i] : 0;
        await sink(parts[k], stretch);
        pending[k].copyWithin(0, ready);
        pending[k].fill(0, SEGMENT - ready);
      }
      weights.copyWithin(0, ready);
      weights.fill(0, SEGMENT - ready);
      base = finalEnd;
      options.onProgress?.(Math.min(1, (chunk + 1) / total));
    }
  } finally {
    await session.release();
  }
}

/** Separates one source from a stereo 44.1 kHz recording and returns it as mono 44.1 kHz. */
export async function separateSource(left: Float32Array, right: Float32Array, source: DemucsSource, options: SeparateOptions): Promise<Float32Array> {
  const out = new Float32Array(left.length);
  let at = 0;
  await separateParts(left, right, [source], options, (_part, samples) => {
    out.set(samples, at);
    at += samples.length;
  });
  return out;
}

/**
 * Halves the sample rate (44.1 → 22.05 kHz) with a windowed-sinc low-pass filter, for Basic Pitch.
 */
export function createHalfRateSink(inputLength: number) {
  const taps = 31;
  const half = (taps - 1) / 2;
  // Cut-off at 90% of the new Nyquist frequency (≈ 9.9 kHz), in cycles per input sample; Blackman window.
  const cutoff = 0.45 * 0.5;
  const kernel = Array.from({ length: taps }, (_, i) => {
    const n = i - half;
    const sinc = n === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * n) / (Math.PI * n);
    const blackman = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
    return sinc * blackman;
  });
  const sum = kernel.reduce((s, v) => s + v, 0);
  const out = new Float32Array(Math.floor(inputLength / 2));
  // A stretch may end on either sample of a pair. Keep the 15 samples either side of
  // the next output centre so the filter sees exactly the same signal at every seam.
  let tail = new Float32Array(0);
  let received = 0;
  let written = 0;
  function write(samples: Float32Array) {
    if (received + samples.length > inputLength) throw new RangeError('Too many samples for the separated track.');
    const base = received - tail.length;
    const block = new Float32Array(tail.length + samples.length);
    block.set(tail);
    block.set(samples, tail.length);
    received += samples.length;
    while (written < out.length && (received === inputLength || 2 * written + half < received)) {
      const first = 2 * written - half - base;
      let acc = 0;
      for (let k = Math.max(0, -first); k < taps && first + k < block.length; k++) acc += block[first + k] * kernel[k];
      out[written++] = acc / sum;
    }
    tail = block.slice(Math.max(0, 2 * written - half - base));
  }
  function finish() {
    if (received !== inputLength) throw new RangeError('Incomplete separated track.');
    return out;
  }
  return { write, finish };
}

export function halveSampleRate(input: Float32Array): Float32Array {
  const sink = createHalfRateSink(input.length);
  sink.write(input);
  return sink.finish();
}
