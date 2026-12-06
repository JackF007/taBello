import { describe, expect, it } from 'vitest';
import type { NoteEvent, VideoTab } from '../../../../shared/ipc';
import { INSTRUMENTS } from '../../../../shared/instruments';
import { evaluateVideoTab, notesFromVideoTab, tabTuning } from './videoTab';

const STANDARD = INSTRUMENTS.guitar.tunings[0].strings;
const heardNote = (start: number, pitch: number, velocity = 0.8): NoteEvent => ({ start, duration: 0.4, pitch, velocity });

// Two bars of two seconds: a B♭ chord (D string open, G 3, B 1, high E 1), then a single note,
// then the open low E, held (tied) into the next bar.
const tab: VideoTab = {
  version: 1,
  strings: 6,
  bars: [
    {
      start: 2,
      end: 4,
      columns: [
        { at: 0.1, notes: [{ line: 0, fret: 1, tied: false }, { line: 1, fret: 1, tied: false }, { line: 2, fret: 3, tied: false }, { line: 3, fret: 0, tied: false }] },
        { at: 0.5, notes: [{ line: 1, fret: 3, tied: false }] },
        { at: 0.75, notes: [{ line: 5, fret: 0, tied: false }, { line: 4, fret: null, tied: false }] },
      ],
    },
    { start: 4, end: 6, columns: [{ at: 0.1, notes: [{ line: 5, fret: 0, tied: true }] }, { at: 0.5, notes: [{ line: 2, fret: 2, tied: false }] }] },
  ],
};

describe('notesFromVideoTab', () => {
  // What the recording plays: the same notes, a little off the tab's grid, plus a bass under them
  // before the tab starts.
  const heard = [heardNote(0.5, 40), heardNote(2.27, 50), heardNote(2.27, 58), heardNote(2.28, 60), heardNote(2.28, 65), heardNote(3.05, 62, 0.6), heardNote(3.66, 40), heardNote(5.05, 57)];

  it('writes the numbers on their strings, timed by the notes heard', () => {
    const result = notesFromVideoTab(tab, heard, STANDARD)!;
    const fromTab = result.notes.filter((n) => n.string !== undefined);
    expect(fromTab.map((n) => [n.start, n.pitch, n.string])).toEqual([
      [2.27, 50, 2],
      [2.27, 58, 3],
      [2.27, 60, 4],
      [2.27, 65, 5],
      [3.05, 62, 4],
      [3.66, 40, 0],
      [5.05, 57, 3],
    ]);
    // The B string rings until its next note; the tied low E holds on through the next bar.
    expect(fromTab[2].duration).toBeCloseTo(0.78, 2);
    expect(fromTab[5].duration).toBeCloseTo(2.61, 2);
    // Velocity of the note heard; muted notes (X) are not written.
    expect(fromTab[4].velocity).toBe(0.6);
    expect(result.count).toBe(7);
    // Before the tab, the notes heard stay.
    expect(result.notes[0]).toMatchObject({ start: 0.5, pitch: 40 });
    expect(result.notes.filter((n) => n.string === undefined)).toHaveLength(1);
  });

  it('gives the bars as beats, from their first notes', () => {
    const { clicks, barSeconds } = notesFromVideoTab(tab, heard, STANDARD)!;
    expect(barSeconds).toBe(2);
    expect(clicks.accents[0]).toBe(2.27);
    // The next bar has no note heard on its downbeat: it starts four beats on.
    expect(clicks.clicks.slice(0, 5)).toEqual([2.27, 2.77, 3.27, 3.77, 4.27]);
    expect(clicks.period).toBe(0.5);
  });

  it('leaves no gap in the beats, so the bars stay the tab’s one for one', () => {
    // A pause of three bars' time after the second bar (the video showed something else).
    const paused: VideoTab = { ...tab, bars: [...tab.bars, { start: 12, end: 14, columns: [{ at: 0.1, notes: [{ line: 3, fret: 2, tied: false }] }] }] };
    const { clicks } = notesFromVideoTab(paused, [], STANDARD)!;
    const steps = clicks.clicks.slice(1).map((t, i) => t - clicks.clicks[i]);
    expect(Math.max(...steps)).toBeLessThan(0.75);
    // Two bars, three empty bars for the pause, then the last one: four beats each.
    expect(clicks.accents).toEqual([2, 4, 6, 8, 10, 12]);
    expect(clicks.clicks).toHaveLength(6 * 4);
  });

  it('places a column where the tab puts it when nothing is heard there', () => {
    const result = notesFromVideoTab(tab, [], STANDARD)!;
    // The first column, at the tab's margin, is on the downbeat: when the bar lit up.
    expect(result.notes[0]).toMatchObject({ start: 2, pitch: 50 });
  });

  it('refuses a tab for another number of strings', () => {
    expect(notesFromVideoTab(tab, heard, INSTRUMENTS.bass.tunings[0].strings)).toBeNull();
  });
});

describe('tabTuning', () => {
  it('finds the tuning whose pitches are the ones heard', () => {
    const heard = [heardNote(2.2, 50), heardNote(2.2, 58), heardNote(3, 62), heardNote(3.5, 40), heardNote(5, 57)];
    expect(tabTuning(tab, heard, INSTRUMENTS.guitar.tunings)?.id).toBe('standard');
    // The same tab played half a step down.
    expect(tabTuning(tab, heard.map((n) => ({ ...n, pitch: n.pitch - 1 })), INSTRUMENTS.guitar.tunings)?.id).toBe('half-down');
  });
});

describe('evaluateVideoTab', () => {
  const repeatedTab: VideoTab = {
    version: 1,
    strings: 6,
    bars: Array.from({ length: 4 }, (_, b) => ({
      start: 2 + b * 2,
      end: 4 + b * 2,
      columns: [
        { at: 0.1, notes: [{ line: 0, fret: 1, tied: false }, { line: 1, fret: 1, tied: false }, { line: 2, fret: 3, tied: false }, { line: 3, fret: 0, tied: false }] },
        { at: 0.5, notes: [{ line: 1, fret: 3, tied: false }] },
      ],
    })),
  };

  it('prioritizes the video tab when it matches the played audio', () => {
    const heard = repeatedTab.bars.flatMap((bar) => [
      heardNote(bar.start + 0.2, 50),
      heardNote(bar.start + 0.2, 58),
      heardNote(bar.start + 0.2, 60),
      heardNote(bar.start + 0.2, 65),
      heardNote(bar.start + 1.0, 62),
    ]);
    const evalResult = evaluateVideoTab(repeatedTab, heard, INSTRUMENTS.guitar.tunings)!;
    expect(evalResult.preferVideoTab).toBe(true);
    expect(evalResult.audioMatchRatio).toBeGreaterThanOrEqual(0.8);
    expect(evalResult.tuning.id).toBe('standard');
  });

  it('does not prioritize an unrelated on-screen tab that disagrees with the audio', () => {
    // Audio plays completely unrelated pitches (e.g. a semitone/tritone off everywhere).
    const unrelatedHeard = repeatedTab.bars.flatMap((bar) => [
      heardNote(bar.start + 0.2, 42),
      heardNote(bar.start + 0.2, 47),
      heardNote(bar.start + 1.0, 49),
    ]);
    const evalResult = evaluateVideoTab(repeatedTab, unrelatedHeard, INSTRUMENTS.guitar.tunings)!;
    expect(evalResult.preferVideoTab).toBe(false);
    expect(evalResult.audioMatchRatio).toBeLessThan(0.25);
  });
});
