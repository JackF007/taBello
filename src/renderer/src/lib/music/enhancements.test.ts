import { describe, expect, it } from 'vitest';
import { Midi } from '@tonejs/midi';
import type { NoteEvent } from '../../../../shared/ipc';
import { INSTRUMENTS } from '../../../../shared/instruments';
import { arrange, isReentrantTuning } from './arrange';
import { allNoteLocations, insertNote } from './edit';
import { toAlphaTex, toMidi } from './export';
import { detectKey, detectMeter, estimateTempo, makeKey } from './theory';

const n = (start: number, pitch: number, duration = 0.25, velocity = 0.8): NoteEvent => ({ start, duration, pitch, velocity });

describe('beta audit music engine enhancements', () => {
  it('auto-detects 6/8 compound duple meter', () => {
    // 8 bars of 6/8 at dotted-quarter = 80 BPM (eighth = 0.25s, beat = 0.75s, bar = 1.5s)
    const notes: NoteEvent[] = [];
    for (let bar = 0; bar < 8; bar++) {
      const t = bar * 1.5;
      // Strong bass on beat 1 (t), lighter accent on beat 2 (t + 0.75), triplet eighths between
      notes.push(n(t, 45, 0.7, 0.95), n(t + 0.25, 64, 0.2, 0.55), n(t + 0.5, 69, 0.2, 0.55));
      notes.push(n(t + 0.75, 57, 0.7, 0.7), n(t + 1.0, 64, 0.2, 0.55), n(t + 1.25, 69, 0.2, 0.55));
    }
    const meter = detectMeter(notes, { bpm: 80, offset: 0 });
    expect(meter.meter).toBe('6/8');
  });

  it('estimates tempo reliably even when a longer recording drifts gradually', () => {
    // 60 seconds of quarter notes drifting smoothly from 118 BPM to 122 BPM
    const notes: NoteEvent[] = [];
    let t = 0;
    for (let i = 0; i < 120; i++) {
      const bpm = 118 + (4 * i) / 119;
      notes.push(n(t, 60 + (i % 4) * 2, 0.4, 0.8));
      t += 60 / bpm;
    }
    const est = estimateTempo(notes);
    expect(est.bpm).toBeGreaterThanOrEqual(117);
    expect(est.bpm).toBeLessThanOrEqual(123);
  });

  it('identifies re-entrant ukulele tunings accurately and avoids bass-root key bias', () => {
    const ukeHighG = INSTRUMENTS.ukulele.tunings[0].strings; // [67, 60, 64, 69]
    const ukeLowG = INSTRUMENTS.ukulele.tunings[1].strings; // [55, 60, 64, 69]
    expect(isReentrantTuning(ukeHighG)).toBe(true);
    expect(isReentrantTuning(ukeLowG)).toBe(false);
    expect(isReentrantTuning(INSTRUMENTS.guitar.tunings[0].strings)).toBe(false);

    // G major chord on high-G uke has D4 as its lowest pitch; re-entrant key detection should still pick G major
    const gMajorNotes = [
      n(0, 67, 1), n(0, 62, 1), n(0, 67, 1), n(0, 71, 1),
      n(1, 67, 1), n(1, 60, 1), n(1, 64, 1), n(1, 67, 1),
      n(2, 69, 1), n(2, 62, 1), n(2, 66, 1), n(2, 69, 1),
      n(3, 67, 1), n(3, 62, 1), n(3, 67, 1), n(3, 71, 1),
    ];
    expect(detectKey(gMajorNotes, true).name).toBe('G major');
  });

  it('aligns MIDI tempo marks accurately when bar 1 is a pickup bar and handles empty arrangements', () => {
    const guitar = INSTRUMENTS.guitar;
    const tuning = guitar.tunings[0].strings;
    // Empty arrangement must never crash MIDI export
    const emptyArr = arrange([], { tuning, frets: guitar.frets, bpm: 120, offset: 0 });
    const emptyMidi = toMidi([], { title: 'Empty', bpm: 120, instrument: guitar }, emptyArr);
    expect(emptyMidi.byteLength).toBeGreaterThan(0);

    // Variable tempo with a 1-beat pickup (bar 0 = 1 quarter, bar 1 = 4 quarters, bar 2 speeds up)
    const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 2.9, 3.3, 3.7, 4.1];
    const notes = [n(0, 64, 0.4), n(0.5, 67, 0.4), n(2.5, 69, 0.4), n(3.3, 71, 0.4)];
    const arr = arrange(notes, { tuning, frets: guitar.frets, bpm: 120, offset: 0, beats, barPhase: 1 });
    expect(arr.pickup).toBeGreaterThan(0);
    const bytes = toMidi(notes, { title: 'Pickup', bpm: 120, instrument: guitar }, arr);
    const parsed = new Midi(bytes);
    expect(parsed.header.tempos.length).toBeGreaterThanOrEqual(2);
    // Bar 2 starts after 1 pickup quarter + 4 quarters of bar 1 = 5 quarters (not 8 quarters!)
    const bar2Mark = parsed.header.tempos.find((tm) => tm.ticks > 0);
    expect(bar2Mark).toBeDefined();
    expect(bar2Mark!.ticks).toBe(Math.round(5 * parsed.header.ppq));
  });

  it('inserts missing notes and lists all note locations for keyboard navigation', () => {
    const guitar = INSTRUMENTS.guitar;
    const tuning = guitar.tunings[0].strings;
    const context = { tuning, capo: 0, frets: guitar.frets };
    const inserted = insertNote([], { start: 0, duration: 0.5, string: 5, fret: 5 }, context);
    expect(inserted).not.toBeNull();
    expect(inserted!.notes[0].pitch).toBe(69); // A4 on high E fret 5
    const second = insertNote(inserted!.notes, { start: 0.5, duration: 0.5, string: 5, fret: 7 }, context);
    expect(second).not.toBeNull();
    const arr = arrange(second!.notes, { tuning, frets: guitar.frets, bpm: 120, offset: 0 });
    expect(allNoteLocations(arr)).toHaveLength(2);
  });

  it('supports tab-only / notation-only staffMode and omits chord grip boxes on bass', () => {
    const bass = INSTRUMENTS.bass;
    const tuning = bass.tunings[0].strings;
    const notes = [n(0, 40, 0.5), n(0.5, 43, 0.5), n(1, 47, 0.5)];
    const arr = arrange(notes, { tuning, frets: bass.frets, bpm: 120, offset: 0 });
    const tex = toAlphaTex(arr, { title: 'Bass\nLine', bpm: 120, key: makeKey(4, 'minor'), instrument: bass, tuning, staffMode: 'tabs' });
    expect(tex).toContain('\\staff {tabs}');
    expect(tex).toContain('\\title "Bass Line"');
    expect(tex).not.toContain('\\chord (');
  });
});
