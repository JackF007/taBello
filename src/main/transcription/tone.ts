import type { NoteEvent } from '../../shared/ipc';
import { Crossover, type ToneProfile } from '../../shared/tone';

/** Use the isolated stem when available. Skip pick clicks and count a strum once.
 * At most 48 short windows, even on a full concert. Only the median and count persist. */
export function estimateTone(audio: Float32Array, sampleRate: number, notes: NoteEvent[]): ToneProfile | undefined {
  const starts: number[] = [];
  for (const note of notes) {
    if (note.duration < 0.1 || note.velocity < 0.25 || note.start + 0.1 > audio.length / sampleRate) continue;
    if (!starts.length || note.start - starts[starts.length - 1] >= 0.12) starts.push(note.start);
  }
  const ratios: number[] = [];
  const count = Math.min(48, starts.length);
  for (let i = 0; i < count; i++) {
    const start = starts[Math.floor((i + 0.5) * starts.length / count)];
    const split = new Crossover(sampleRate);
    let low = 0;
    let high = 0;
    const end = Math.floor((start + 0.1) * sampleRate);
    for (let j = Math.floor((start + 0.015) * sampleRate); j < end; j++) {
      const bass = split.low(audio[j]);
      low += bass ** 2;
      high += (audio[j] - bass) ** 2;
    }
    if (low + high < 1e-7 * sampleRate * 0.085) continue;
    const ratio = 10 * Math.log10(high / low);
    if (Number.isFinite(ratio) && Math.abs(ratio) <= 60) ratios.push(ratio);
  }
  if (ratios.length < 3) return;
  ratios.sort((a, b) => a - b);
  const mid = Math.floor(ratios.length / 2);
  return { balanceDb: (ratios[mid] + ratios[ratios.length - 1 - mid]) / 2, windows: ratios.length };
}
