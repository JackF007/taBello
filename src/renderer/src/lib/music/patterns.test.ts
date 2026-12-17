import { describe, expect, it } from 'vitest';
import { patternGroups, type PatternEvent } from './patterns';

/** An arpeggio of a chord's notes in 8ths, one bar of 4/4 (8 slots). */
const arpeggio = (bar: number, notes: number[]): PatternEvent[] => Array.from({ length: 8 }, (_, i) => ({ bar, position: i, pitches: [notes[i % notes.length]] }));
const Am = [45, 52, 57, 60];
const C = [48, 52, 55, 60];

describe('accompaniment patterns', () => {
  it('groups the bars that repeat an arpeggio over the same chord', () => {
    const groups = patternGroups([...arpeggio(0, Am), ...arpeggio(1, C), ...arpeggio(2, Am), ...arpeggio(3, C)]);
    expect(groups.get(0)).toBe(0);
    expect(groups.get(2)).toBe(0);
    expect(groups.get(1)).toBe(1);
    expect(groups.get(3)).toBe(1);
  });

  it('finds no pattern in a melodic run', () => {
    const run = Array.from({ length: 32 }, (_, i) => ({ bar: Math.floor(i / 8), position: i % 8, pitches: [60 + i] }));
    expect(patternGroups(run).size).toBe(0);
  });
});
