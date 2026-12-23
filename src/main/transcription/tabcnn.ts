// GuitarProFX TabCNN supplies independent string/fret evidence. Basic Pitch
// still determines attacks, dynamics and techniques. Both run locally.
import { readFile } from 'node:fs/promises';
import * as ort from 'onnxruntime-web';
import { INSTRUMENTS } from '../../shared/instruments';
import type { NoteEvent, Sensitivity } from '../../shared/ipc';
import { configureRuntime } from '../onnx';
import { BINS, HOP, cqt } from './cqt';
import { modelActivations, notesFromActivations, SAMPLE_RATE, type Activations, type DetectNotesOptions } from './pipeline';

const guitar = INSTRUMENTS.guitar;
const tuning = guitar.tunings[0].strings;
const STEP = HOP / SAMPLE_RATE;
const CLASSES = 21; // mute, open, frets 1..19
const ROW = 6 * CLASSES;

export interface TabAssets {
  modelPath: string;
  wasmDir: string;
  threads?: number;
  signal?: AbortSignal;
}

export async function estimateFrets(audio: Float32Array, assets: TabAssets, progress?: (fraction: number) => void) {
  assets.signal?.throwIfAborted();
  configureRuntime(assets.wasmDir, assets.threads);
  const features = cqt(audio);
  const count = features.length / BINS;
  const output = new Float32Array(count * ROW);
  // Read via fs for packaged Electron (model lives inside app.asar).
  const model = await ort.InferenceSession.create(await readFile(assets.modelPath), { executionProviders: ['wasm'] });
  try {
    const batch = 64;
    const windows = new Float32Array(batch * BINS * 9);
    for (let offset = 0; offset < count; offset += batch) {
      assets.signal?.throwIfAborted();
      const size = Math.min(count - offset, batch);
      for (let j = 0; j < size; j++) {
        for (let p = 0; p < BINS; p++) {
          for (let k = 0; k < 9; k++) windows[(j * BINS + p) * 9 + k] = features[(offset + j + k - 4) * BINS + p] ?? 0;
        }
      }
      const input = new ort.Tensor('float32', windows.subarray(0, size * BINS * 9), [size, BINS, 9, 1]);
      try {
        const result = await model.run({ input });
        try {
          output.set(result.output.data as Float32Array, offset * ROW);
        } finally {
          result.output.dispose();
        }
      } finally {
        input.dispose();
      }
      progress?.((offset + size) / count);
    }
    return output;
  } finally {
    await model.release();
  }
}

interface Position {
  pitch: number;
  string: number;
  start: number;
  end: number;
  confidence: number;
}

function positions(scores: Float32Array) {
  const found: Position[] = [];
  for (let s = 0; s < 6; s++) {
    let active: Position | undefined;
    for (let t = 0; t < scores.length / ROW; t++) {
      const at = t * ROW + CLASSES * s;
      let k = 0;
      for (let f = 1; f < CLASSES; f++) if (scores[at + f] > scores[at + k]) k = f;
      if (!k || scores[at + k] < Math.log(0.45)) {
        active = undefined;
        continue;
      }
      const pitch = tuning[s] + k - 1;
      if (active?.pitch !== pitch) {
        active = { pitch, string: s, start: t * STEP, end: 0, confidence: 0 };
        found.push(active);
      }
      active.end = (t + 1) * STEP;
      active.confidence = Math.max(active.confidence, Math.exp(scores[at + k]));
    }
  }
  return found.filter((n) => n.confidence > 0.65 && n.end - n.start >= 0.045);
}

export function combineGuitarNotes(acts: Activations, notes: NoteEvent[], scores: Float32Array, sensitivity: Sensitivity = 'normal') {
  const candidates = positions(scores);
  const byPitch = new Map<number, Position[]>();
  for (const c of candidates) {
    if (!byPitch.has(c.pitch)) byPitch.set(c.pitch, []);
    byPitch.get(c.pitch)!.push(c);
  }
  const combined = notes.map((n) => {
    const match = byPitch.get(n.pitch)?.filter((c) => c.start <= n.start + 0.1 && c.end > n.start + 0.025)
      .sort((a, b) => Math.abs(a.start - n.start) - Math.abs(b.start - n.start))[0];
    return match ? { ...n, suggestedString: match.string } : { ...n };
  });
  // When the two models mostly disagree, avoid deleting a whole passage or
  // guessing a tuning. A very short clip gives little evidence either way.
  const confirmed = combined.filter((n) => n.suggestedString !== undefined).length;
  if (confirmed < 0.65 * notes.length || confirmed < 3) return notes;
  const end = acts.audio.length / SAMPLE_RATE;
  const result = combined.filter((n) =>
    n.suggestedString !== undefined || n.pitch > 83 || n.pitch < 40 || n.bend || n.vibrato || n.slideIn || n.slideOut ||
    n.duration < 0.1 || (n.onset ?? 0) >= 0.8 || sensitivity === 'high',
  );
  const duplicate = (n: { pitch: number; start: number }) => result.some((o) => o.pitch === n.pitch && Math.abs(o.start - n.start) < 0.1);
  if (sensitivity === 'normal') {
    // Re-decode quiet attacks from the same tensors, without rerunning the net.
    for (const n of notesFromActivations(acts, { ...guitar, sensitivity: 'high' })) {
      const c = byPitch.get(n.pitch)?.find((c) => Math.abs(c.start - n.start) < 0.08);
      if (c && !duplicate(n)) result.push({ ...n, suggestedString: c.string });
    }
  }
  if (sensitivity !== 'low') {
    for (const c of candidates) {
      if (c.confidence < 0.84 || c.end - c.start < 0.085 || duplicate(c)) continue;
      if (result.some((o) => o.pitch === c.pitch && o.start < c.start && o.start + o.duration > c.start + 0.03)) continue;
      const t = Math.round((c.start * 2) / STEP);
      let peak = 0.45, frame = -1;
      for (let f = t - 4; f <= t + 4; f++) {
        const v = acts.onsets[f]?.[c.pitch - 21] ?? 0;
        if (v > peak) { frame = f; peak = v; }
      }
      const start = (frame * STEP) / 2;
      if (frame < 0 || start >= end || duplicate({ pitch: c.pitch, start })) continue;
      // A bend and its destination are one gesture, not two plucks.
      if (result.some((o) => o.start < start && o.start + o.duration >= start &&
        (o.suggestedString === c.string || (o.bend && c.pitch > o.pitch && c.pitch <= o.pitch + o.bend)))) continue;
      result.push({ pitch: c.pitch, start, duration: c.end - start, suggestedString: c.string, velocity: 0.55, onset: peak });
    }
  }
  // Compensate for short tails in the pitch decoder without crossing a re-attack.
  result.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const next = new Map<number, number>();
  for (let i = result.length - 1; i >= 0; i--) {
    const n = result[i];
    const room = (next.get(n.pitch) ?? end) - n.start;
    if (room > 0) n.duration = Math.min(room, n.duration + STEP);
    next.set(n.pitch, n.start);
  }
  return result;
}

export async function detectGuitarNotes(audio: Float32Array, options: DetectNotesOptions, assets: TabAssets) {
  const acts = await modelActivations(audio, { ...options, onProgress: (p) => options.onProgress?.(0.4 * p) });
  const notes = notesFromActivations(acts, options);
  if (notes.length < 3) return { notes };
  const scores = await estimateFrets(acts.audio, assets, (p) => options.onProgress?.(0.4 + 0.6 * p));
  const hybrid = combineGuitarNotes(acts, notes, scores, options.sensitivity);
  return hybrid === notes ? { notes } : { notes: hybrid, basicNotes: notes };
}
