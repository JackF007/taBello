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

  it('carries expression and velocity only from the corresponding heard pitch of a chord', () => {
    const played = heard.map((n) => {
      if (n.pitch === 50) return { ...n, bend: 1 };
      if (n.pitch === 65) return { ...n, pitch: 77, vibrato: true };
      if (n.pitch === 60) return { ...n, velocity: 0.52, bend: 2, release: true, suggestedString: 1 };
      return { ...n, slideIn: -1 };
    });
    const chord = notesFromVideoTab(tab, played, STANDARD)!.notes.filter((n) => n.start === 2.27);
    expect(chord[0].bend).toBeUndefined();
    expect(chord[1].slideIn).toBe(-1);
    expect(chord[2]).toMatchObject({ pitch: 60, string: 4, velocity: 0.52, bend: 2, release: true });
    expect(chord[2].suggestedString).toBeUndefined();
    expect(chord[3].vibrato).toBeUndefined();
  });

  it('recovers the missing stroke of a dense engraved rhythm only with audio support', () => {
    const pattern = [4, 2, 1, 1, 4, 2, 1, 1];
    const widths = pattern.map(Math.sqrt);
    const unit = 0.9 / widths.reduce((a, b) => a + b);
    const columns = widths.map((_, i) => ({
      at: 0.1 + unit * widths.slice(0, i).reduce((a, b) => a + b, 0),
      notes: [{ line: 0, fret: 1, tied: false }, { line: 1, fret: 1, tied: false }],
    }));
    const chart: VideoTab = { ...tab, bars: [{ start: 0, end: 4, columns }] };
    const times = [0, 1, 1.5, 1.75, 2, 3, 3.5, 3.75];
    const attacks = times.filter((t) => t !== 1).map((t) => heardNote(t, 65));
    const read = (audio: NoteEvent[]) => notesFromVideoTab(chart, audio, STANDARD)!.notes.filter((n) => n.pitch === 65).map((n) => n.start);
    expect(read(attacks)).toEqual(times);
    expect(read([])[1]).not.toBe(1);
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

  it('refines tempo from audio downbeats and ignores ±0.5s video frame jitter', () => {
    // 8 bars of a steady 60 BPM song (4.00 s per bar), with raw 2 fps video timestamps alternating
    // between 4.0 s and 4.5 s and a clipped 1.5 s first bar plus a clipped 2.5 s last bar.
    const rawStarts = [2.5, 4.0, 8.5, 12.5, 16.5, 21.0, 25.0, 29.0, 31.5];
    const jitteredTab: VideoTab = {
      version: 1,
      strings: 6,
      bars: rawStarts.slice(0, -1).map((start, i) => ({
        start,
        end: rawStarts[i + 1],
        columns: [
          { at: 0.09, notes: [{ line: 5, fret: 3, tied: false }] },
          { at: 0.55, notes: [{ line: 3, fret: 2, tied: false }] },
        ],
      })),
    };
    // Audio plays steadily at exact 60.0 BPM (downbeats at 4.10, 8.10, 12.10, …, 28.10).
    const steadyHeard: NoteEvent[] = [];
    for (let i = 1; i < rawStarts.length - 1; i++) {
      const db = 0.1 + i * 4.0;
      steadyHeard.push(heardNote(db, 43), heardNote(db + 2.0, 52));
    }
    const result = notesFromVideoTab(jitteredTab, steadyHeard, STANDARD)!;
    // Exact 60 BPM (4.00 s per bar, 1.00 s per beat), not skewed by 2 fps rounding or clipped ends.
    expect(result.barSeconds).toBeCloseTo(4.0, 2);
    expect(result.clicks.period).toBeCloseTo(1.0, 2);
    const barDurs = result.clicks.accents.slice(1).map((t, i) => t - result.clicks.accents[i]);
    for (const d of barDurs) expect(d).toBeCloseTo(4.0, 2);
  });

  it('counts four beats in bars seen four and a half then three and a half beats long', () => {
    // 80 BPM (3 s a bar); each bar lights up 0.05 s or 0.45 s after its downbeat, so the bars look
    // 4.5 and 3.5 beats long in turn. The open A is played on every beat: only one of them is the
    // downbeat, and no bar moves the others by a beat.
    const downbeat = (i: number) => 1 + 3 * i;
    const seenAt = (i: number) => downbeat(i) + (i % 2 === 0 ? 0.05 : 0.45);
    const bars = Array.from({ length: 12 }, (_, i) => ({
      start: seenAt(i),
      end: seenAt(i + 1),
      columns: [
        { at: 0.1, notes: [{ line: 4, fret: 0, tied: false }] },
        { at: 0.6, notes: [{ line: 2, fret: 2, tied: false }] },
      ],
    }));
    const everyBeat = Array.from({ length: 12 * 4 }, (_, b) => heardNote(1 + 0.75 * b, 45));
    const { clicks, barSeconds } = notesFromVideoTab({ version: 1, strings: 6, bars }, everyBeat, STANDARD)!;
    expect(barSeconds).toBeCloseTo(3, 2);
    expect(clicks.accents).toHaveLength(12);
    clicks.accents.forEach((t, i) => expect(t).toBeCloseTo(downbeat(i), 2));
  });

  it('keeps an interior 2/4 bar at 2 beats even when 2 fps sampling clips it to 1.5 s', () => {
    // 6 bars at 60 BPM (4 s per 4/4 bar), with bar 3 being a 2/4 bar (2.0 s) sampled as 1.5 s.
    const boundaries = [0, 4.0, 8.0, 12.0, 13.5, 18.0, 22.0];
    const mixedTab: VideoTab = {
      version: 1,
      strings: 6,
      bars: boundaries.slice(0, -1).map((start, i) => ({
        start,
        end: boundaries[i + 1],
        columns: [{ at: i === 3 ? 0.25 : 0.09, notes: [{ line: 5, fret: 1, tied: false }] }],
      })),
    };
    const downbeatTimes = [0.2, 4.2, 8.2, null, 14.2, 18.2];
    const mixedHeard = downbeatTimes.filter((t): t is number => t !== null).map((t) => heardNote(t, 41));
    const result = notesFromVideoTab(mixedTab, mixedHeard, STANDARD)!;
    expect(result.barSeconds).toBeCloseTo(4.0, 2);
    // Bar 3 (index 3) lasts exactly 2.0 s (2 beats), not 1.0 s (1 beat).
    expect(result.clicks.accents[4] - result.clicks.accents[3]).toBeCloseTo(2.0, 2);
  });

  it('aligns non-linearly spaced engraved bars and lets slow whole notes ring a full bar', () => {
    // Slow 58 BPM bar (~4.14 s): half+8th hold compressed visually to 0.09..0.47, followed by
    // six 16th notes spaced evenly across 0.47..0.91, plus a whole-note bar after it.
    const barLen = 240 / 58;
    const sixteenth = barLen / 16;
    const b0 = 4.0;
    const slowTab: VideoTab = {
      version: 1,
      strings: 6,
      bars: [
        {
          start: b0,
          end: b0 + barLen,
          columns: [
            { at: 0.09, notes: [{ line: 0, fret: 1, tied: false }, { line: 3, fret: 0, tied: false }] },
            { at: 0.47, notes: [{ line: 0, fret: 1, tied: false }] },
            { at: 0.56, notes: [{ line: 1, fret: 1, tied: false }, { line: 0, fret: 1, tied: false }] },
            { at: 0.64, notes: [{ line: 0, fret: 1, tied: false }, { line: 3, fret: 0, tied: false }] },
            { at: 0.73, notes: [{ line: 0, fret: 1, tied: false }, { line: 3, fret: 0, tied: false }] },
            { at: 0.82, notes: [{ line: 0, fret: 1, tied: false }, { line: 3, fret: 0, tied: false }] },
            { at: 0.91, notes: [{ line: 2, fret: 2, tied: false }] },
          ],
        },
        {
          start: b0 + barLen,
          end: b0 + 2 * barLen,
          columns: [{ at: 0.09, notes: [{ line: 5, fret: 3, tied: false }] }],
        },
      ],
    };
    const slowHeard = [
      heardNote(b0, 50),
      heardNote(b0, 65),
      heardNote(b0 + 10 * sixteenth, 65),
      heardNote(b0 + 11 * sixteenth, 60),
      heardNote(b0 + 11 * sixteenth, 65),
      heardNote(b0 + 14 * sixteenth, 50),
      heardNote(b0 + 15 * sixteenth, 57),
      heardNote(b0 + barLen, 43),
    ];
    const result = notesFromVideoTab(slowTab, slowHeard, STANDARD)!;
    // Column 1 (F4 at visual 0.47) lands at slot 10, not mis-placed early around slot 7.
    const highE = result.notes.filter((n) => n.string === 5).map((n) => Math.round((n.start - b0) / sixteenth));
    expect(highE).toEqual([0, 10, 11, 12, 13, 14]);
    // Whole note in bar 2 rings for the full 4.14 s bar instead of cutting off at 3.0 s.
    const whole = result.notes.find((n) => n.string === 0)!;
    expect(whole.duration).toBeCloseTo(barLen, 1);
  });

  it('never emits negative click or note timestamps when bar 1 starts slightly before t = 0', () => {
    // Clipped bar 1 (2.5..4.0 s) before steady 58 BPM bars starting at 4.139 s:
    // extrapolating bar 0 back 4 beats lands at -0.002 s, which must stay >= 0 for IPC validation.
    const barLen = 240 / 58;
    const clippedTab: VideoTab = {
      version: 1,
      strings: 6,
      bars: [
        { start: 2.5, end: 4.0, columns: [{ at: 0.24, notes: [{ line: 3, fret: 6, tied: false }] }] },
        ...Array.from({ length: 5 }, (_, k) => ({
          start: 4.0 + k * 4.0,
          end: 8.0 + k * 4.0,
          columns: [{ at: 0.09, notes: [{ line: 5, fret: 3, tied: false }] }],
        })),
      ],
    };
    const steadyHeard = Array.from({ length: 5 }, (_, k) => heardNote(4.136 + k * barLen, 43));
    const result = notesFromVideoTab(clippedTab, steadyHeard, STANDARD)!;
    expect(result.clicks.clicks.every((t) => t >= 0)).toBe(true);
    expect(result.clicks.accents.every((t) => t >= 0)).toBe(true);
    expect(result.notes.every((n) => n.start >= 0)).toBe(true);
    expect(result.clicks.period).toBeGreaterThan(0.15);
    expect(result.clicks.period).toBeLessThan(3);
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

  it('requires independent audio evidence for repeated digits', () => {
    const repeated = {
      ...repeatedTab,
      bars: repeatedTab.bars.map((bar) => ({
        ...bar,
        columns: Array.from({ length: 5 }, (_, i) => ({ at: 0.1 + i * 0.06, notes: [{ line: 0, fret: 1, tied: false }] })),
      })),
    };
    const sparse = repeated.bars.map((bar) => heardNote(bar.start + 0.4, 65));
    const tunings = INSTRUMENTS.guitar.tunings;
    expect(evaluateVideoTab(repeated, sparse, tunings)).toMatchObject({ preferVideoTab: false, audioMatchRatio: 0.2 });
    expect(evaluateVideoTab(repeated, [], tunings)?.preferVideoTab).toBe(false);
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

it('stops projected notes and clicks at a real media cut in the last measure', () => {
  const end = 5.35;
  const reading = notesFromVideoTab(tab, [], STANDARD, 4, end)!;
  expect(reading.end).toBe(end);
  expect(reading.notes.length).toBeGreaterThan(0);
  expect(reading.notes.every((n) => n.duration > 0 && n.start + n.duration <= end + 1e-6)).toBe(true);
  expect(reading.clicks.clicks.every((t) => t < end)).toBe(true);
});

it('aligns a chord displaced by a printed time signature when the attack confirms beat one', () => {
  const opening = { ...tab.bars[0].columns[0], at: 0.33 };
  const bars = Array.from({ length: 5 }, (_, i) => ({ start: i * 4, end: i * 4 + 4, columns: [opening] }));
  const r = notesFromVideoTab({ ...tab, bars }, bars.map((b) => heardNote(b.start, 58)), STANDARD)!;
  expect(r.notes.filter((n) => n.pitch === 58).map((n) => n.start)).toEqual([0, 4, 8, 12, 16]);
});
