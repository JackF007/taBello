import { outputToNotesPoly } from '@spotify/basic-pitch';
import { describe, expect, it } from 'vitest';
import { prepareEvents } from './residualNotes';

describe('residual energy search', () => {
  it('matches the SDK on simultaneous onsets, tied peaks, gaps and frequency limits', () => {
    let seed = 12;
    const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    for (const min of [6, 11]) {
      const frames = Array.from({ length: 170 }, () => Array.from({ length: 88 }, () => rand() < 0.1 ? Math.floor(rand() * 6) / 5 : 0));
      const onsets = frames.map((row) => row.map(() => rand() < 0.005 ? 0.9 : 0));
      const expected = outputToNotesPoly(structuredClone(frames), structuredClone(onsets), 0.6, 0.4, min, true, 1400, 70);
      expect(prepareEvents(frames, onsets, 0.6, 0.4, 1400, 70)(min)).toEqual(expected);
    }
  });
});
