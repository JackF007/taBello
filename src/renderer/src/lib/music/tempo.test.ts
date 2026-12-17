import { describe, expect, it } from 'vitest';
import type { NoteEvent } from '../../../../shared/ipc';
import { chooseTempoMode, followPlayer } from './tempo';

/** Seeded pseudo-random numbers in [0, 1). */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 2 ** 32;
    return state / 2 ** 32;
  };
}

const rand = random(5);
const jitter = () => (rand() - 0.5) * 0.02;
// A chord on each beat, the downbeats accented.
const playOn = (beats: number[]): NoteEvent[] =>
  beats.flatMap((t, i) => {
    const length = (beats[i + 1] ?? t + 0.5) - t - 0.03;
    return [52, 55, 59].map((pitch) => ({ start: t + jitter(), duration: length, pitch, velocity: i % 4 === 0 ? 0.9 : 0.6 }));
  });
const fromIntervals = (intervals: number[]) => intervals.reduce((beats, d) => [...beats, beats.at(-1)! + d], [0.5]);

describe('tempo modes', () => {
  it('keeps steady and gradually changing tempos by sections', () => {
    expect(chooseTempoMode(playOn(fromIntervals(Array(64).fill(0.5))), 120)).toBe('sections');
    // Slowing down by a fifth over eight bars, then back: the 8-beat tempo follows it.
    const ritardando = Array.from({ length: 64 }, (_, i) => 0.5 * (1 + 0.2 * Math.sin((Math.PI * i) / 32)));
    expect(chooseTempoMode(playOn(fromIntervals(ritardando)), 110)).toBe('sections');
  });

  it('follows a player who stretches and pushes every phrase', () => {
    // Bars alternately held back and pushed on by about 15% (rubato).
    const rubato = Array.from({ length: 64 }, (_, i) => 0.5 * (Math.floor(i / 4) % 2 === 0 ? 1.15 : 0.87) * (1 + 0.05 * Math.sin(i)));
    const truth = fromIntervals(rubato);
    const notes = playOn(truth);
    expect(chooseTempoMode(notes, 120)).toBe('player');
    const followed = followPlayer(notes, 120);
    expect(followed.variable).toBe(true);
    const inside = followed.beats.slice(1, -1);
    // Most beats on a played one (within 40 ms).
    const close = inside.filter((b) => Math.min(...truth.map((t) => Math.abs(t - b))) < 0.04).length;
    expect(close / inside.length).toBeGreaterThan(0.8);
    expect(followed.range[1] / followed.range[0]).toBeGreaterThan(1.2);
  });
});
