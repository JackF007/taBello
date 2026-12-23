import { describe, expect, it } from 'vitest';
import { asGuitarPart, rejoinPart } from './guitarPart';

const standard = [40, 45, 50, 55, 59, 64];
const note = (start: number, pitch: number, velocity = 0.6) => ({ start, duration: 0.4, pitch, velocity });

describe('another part written for guitar', () => {
  it('brings a violin line above the 22nd fret down an octave', () => {
    const line = [88, 91, 93].map((p, i) => note(i * 0.5, p));
    expect(asGuitarPart(line, standard, 22).map((n) => n.pitch)).toEqual([76, 79, 81]);
    // Already on the neck: unchanged.
    expect(asGuitarPart([note(0, 64)], standard, 22)[0].pitch).toBe(64);
  });

  it('keeps the top and bottom of a piano chord too big for six strings', () => {
    const chord = [36, 48, 55, 60, 64, 67, 72, 76].map((p, i) => note(0.01 * (i % 2), p, p === 60 ? 0.2 : 0.6));
    const pitches = asGuitarPart(chord, standard, 22).map((n) => n.pitch);
    expect(pitches.length).toBeLessThanOrEqual(6);
    expect(Math.max(...pitches)).toBe(76);
    expect(Math.max(...pitches) - Math.min(...pitches)).toBeLessThanOrEqual(24);
    // Seven notes within reach: the quietest inner one goes.
    const seven = [45, 48, 52, 55, 57, 60, 64].map((p) => note(0, p, p === 57 ? 0.2 : 0.6));
    expect(asGuitarPart(seven, standard, 22).map((n) => n.pitch)).toEqual([45, 48, 52, 55, 60, 64]);
  });
});

it('rejoins a saved violin part once and keeps local edits', () => {
  const part = [note(1, 67), note(2, 69)];
  const edited = { ...part[1], duration: 2, string: 4 };
  const main = [note(1, 42), edited];
  const result = rejoinPart(main, part);
  expect(result).toEqual([main[0], part[0], edited]);
  expect(rejoinPart(result, part)).toBe(result);
  expect(main).toHaveLength(2);
});
