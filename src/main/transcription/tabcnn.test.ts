import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BINS, cqt } from './cqt';
import { combineGuitarNotes, estimateFrets } from './tabcnn';
import { SAMPLE_RATE, type Activations } from './pipeline';

const modelPath = path.join(import.meta.dirname, '../../../resources/tabcnn/tabcnn-gpfx.onnx');
const wasmDir = path.dirname(createRequire(import.meta.url).resolve('onnxruntime-web'));
const tone = Float32Array.from({ length: SAMPLE_RATE }, (_, t) => Math.sin(2 * Math.PI * 440 * t / SAMPLE_RATE));

describe('Guitar+ local model', () => {
  it('maps A4 to bin 90 and avoids NaNs on silence', () => {
    const row = cqt(tone).slice(20 * BINS, 21 * BINS);
    expect(row.indexOf(Math.max(...row))).toBe(90);
    expect(cqt(new Float32Array(4000)).every((v) => v === 0)).toBe(true);
  });

  it('loads the pinned model and returns six normalized log distributions per frame', async () => {
    expect(createHash('sha256').update(readFileSync(modelPath)).digest('hex')).toBe('8d9ce59157bdab37fb4816d32d7f29f3da0cdbf3c7876707c819af4d1f88e6b7');
    const scores = await estimateFrets(tone, { modelPath, wasmDir, threads: 1 });
    expect(scores.length).toBe(44 * 6 * 21);
    for (let i = 0; i < scores.length; i += 21) {
      expect(scores.slice(i, i + 21).reduce((sum, v) => sum + Math.exp(v), 0)).toBeCloseTo(1, 4);
    }
    await expect(estimateFrets(tone, { modelPath, wasmDir, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('backs off on disagreement, preserves bends and never modifies the base transcription', () => {
    const acts: Activations = { audio: tone, metronome: null, frames: [], onsets: [], contours: [] };
    const notes = [40, 45, 50, 76].map((pitch, i) => ({ pitch, start: 0.2 * i, duration: 0.19, velocity: 0.8, ...(i === 3 ? { bend: 2 } : {}) }));
    const scores = new Float32Array(44 * 126).fill(-10);
    expect(combineGuitarNotes(acts, notes, scores, 'low')).toBe(notes);
    for (let s = 0; s < 3; s++) for (let j = 0; j < 7; j++) scores[(9 * s + j) * 126 + s * 21 + 1] = 0;
    const hybrid = combineGuitarNotes(acts, notes, scores, 'low');
    expect(hybrid.map((n) => n.suggestedString)).toEqual([0, 1, 2, undefined]);
    expect(hybrid[3].bend).toBe(2);
    expect(notes[0]).not.toHaveProperty('suggestedString');
    expect(notes[0].duration).toBe(0.19);
  });
});
