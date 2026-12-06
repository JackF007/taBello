import ffmpegPath from 'ffmpeg-static';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NoteEvent } from '../../shared/ipc';
import { checkAudioSignal, hasMusicalNotes, type AudioWindowStats } from './musicCheck';
import { decodeAudio, SAMPLE_RATE } from './pipeline';

const SAMPLES_DIR = path.resolve(import.meta.dirname, '../../../resources/samples');

const makeSignal = (seconds: number, fn: (i: number) => number) => {
  const out = new Float32Array(Math.floor(seconds * SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) out[i] = fn(i);
  return out;
};

describe('checkAudioSignal', () => {
  it('rejects silence and broadband noise immediately', () => {
    expect(checkAudioSignal(makeSignal(6, () => 0), SAMPLE_RATE)).toMatchObject({ musical: false, reason: 'silence' });
    let seed = 42;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32) * 2 - 1;
    expect(checkAudioSignal(makeSignal(6, () => rand() * 0.3), SAMPLE_RATE)).toMatchObject({ musical: false, reason: 'noise' });
  });

  it('accepts tonal musical recordings including solo guitar and full band mixes', async () => {
    for (const file of ['blues-lick.ogg', 'greensleeves.ogg', 'saints-band.ogg']) {
      const pcm = await decodeAudio(ffmpegPath!, path.join(SAMPLES_DIR, file));
      expect(checkAudioSignal(pcm, SAMPLE_RATE).musical).toBe(true);
    }
  });
});

describe('hasMusicalNotes', () => {
  const speechWindow: AudioWindowStats = { start: 0, end: 8, highZcr: 0.16, zcrStd: 0.12, p90Harmonicity: 0.92 };
  const musicWindow: AudioWindowStats = { start: 8, end: 16, highZcr: 0.01, zcrStd: 0.015, p90Harmonicity: 0.97 };

  const speechNotes = (offset = 0): NoteEvent[] =>
    Array.from({ length: 12 }, (_, i) => ({
      start: offset + i * 0.55,
      duration: 0.15,
      pitch: 50 + (i % 4),
      velocity: 0.55,
      slideOut: i % 2 === 0 ? -0.9 : 0.7,
    }));

  const guitarNotes = (offset = 0): NoteEvent[] =>
    Array.from({ length: 10 }, (_, i) => ({
      start: offset + i * 0.65,
      duration: 0.55,
      pitch: [52, 55, 59, 64, 59][i % 5],
      velocity: 0.75,
    }));

  it('rejects pure speech recordings whose detected notes are short, gliding vocal fragments', () => {
    expect(hasMusicalNotes(speechNotes(0), 8, [speechWindow])).toBe(false);
    // Even muted/low-pass speech with lower ZCR is rejected when notes are overwhelmingly short glides.
    expect(hasMusicalNotes(speechNotes(0), 8, [{ ...speechWindow, highZcr: 0.02, zcrStd: 0.02 }])).toBe(false);
  });

  it('rejects long non-musical videos with only a few scattered stray detections', () => {
    const stray: NoteEvent[] = [
      { start: 3, duration: 0.2, pitch: 55, velocity: 0.4 },
      { start: 29, duration: 0.2, pitch: 58, velocity: 0.4 },
      { start: 54, duration: 0.2, pitch: 52, velocity: 0.4 },
    ];
    expect(hasMusicalNotes(stray, 60, [])).toBe(false);
  });

  it('accepts guitar lessons that mix talking with actual instrument playing', () => {
    const mixed = [...speechNotes(0), ...guitarNotes(8)];
    expect(hasMusicalNotes(mixed, 16, [speechWindow, musicWindow])).toBe(true);
  });

  it('accepts fast 16th-note guitar runs and bend-heavy blues licks', () => {
    const fastShred: NoteEvent[] = Array.from({ length: 32 }, (_, i) => ({
      start: i * 0.1,
      duration: 0.095,
      pitch: 60 + (i % 7),
      velocity: 0.8,
    }));
    expect(hasMusicalNotes(fastShred, 4, [{ start: 0, end: 4, highZcr: 0.02, zcrStd: 0.02, p90Harmonicity: 0.95 }])).toBe(true);

    const bluesBends: NoteEvent[] = Array.from({ length: 12 }, (_, i) => ({
      start: i * 0.6,
      duration: 0.42,
      pitch: 64 + (i % 5),
      velocity: 0.78,
      bend: i % 2 === 0 ? 1 : undefined,
    }));
    expect(hasMusicalNotes(bluesBends, 8, [{ start: 0, end: 8, highZcr: 0.0, zcrStd: 0.016, p90Harmonicity: 0.99 }])).toBe(true);
  });
});
