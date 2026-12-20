import * as alphaTab from '@coderline/alphatab';
import { Midi } from '@tonejs/midi';
import { describe, expect, it } from 'vitest';
import type { NoteEvent } from '../../../../shared/ipc';
import { INSTRUMENTS } from '../../../../shared/instruments';
import { METERS, type MeterId } from '../../../../shared/meters';
import { arrange, detectCapo, handAgreement, detectTuning, meterTicks, type ArrangeOptions, type TabBeat } from './arrange';
import { applyEdit, findNote, locateSource, otherPositions, staffStep } from './edit';
import { tempoMarks, toAlphaTex, toMidi } from './export';
import { clickBarPhase, clickGrid, detectTempoChanges } from './tempo';
import { alphaTexPitch, chordName, detectKey, detectMeter, estimateTempo, harmonyName, makeKey } from './theory';

const guitar = INSTRUMENTS.guitar;
const standard = guitar.tunings[0].strings;
const note = (start: number, pitch: number, duration = 0.2, velocity = 0.8): NoteEvent => ({ start, duration, pitch, velocity });

/** Deterministic pseudo-random numbers, so failures are reproducible. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

const ticks = (beat: TabBeat) => (48 / beat.value) * (beat.dotted ? 1.5 : 1) * (beat.tuplet ? 2 / 3 : 1);
const METER_IDS = Object.keys(METERS) as MeterId[];

function parseAlphaTex(tex: string) {
  const importer = new alphaTab.importer.AlphaTexImporter();
  importer.initFromString(tex, new alphaTab.Settings());
  return importer.readScore();
}

describe('theory', () => {
  it('names pitches in alphaTex notation', () => {
    expect(alphaTexPitch(64)).toBe('e4');
    expect(alphaTexPitch(40)).toBe('e2');
    expect(alphaTexPitch(61)).toBe('c#4');
  });

  it('detects major and minor keys', () => {
    const cMajor = [60, 62, 64, 65, 67, 69, 71, 72, 67, 64, 60].map((p, i) => note(i * 0.5, p, 0.5));
    expect(detectKey(cMajor).name).toBe('C major');

    const aMinor = [57, 60, 64, 57, 59, 60, 62, 64, 57, 52, 57].map((p, i) => note(i * 0.5, p, 0.5));
    expect(detectKey(aMinor)).toMatchObject({ name: 'A minor', alphaTex: 'aminor' });
  });

  it('hears the key a piece starts and ends in, and its final cadence', () => {
    // An arpeggio over Am – C/G – D/F# – D7/F# – G/D – D/F# – E – Am, as in a fingerpicked ballad: the
    // long D chords alone make it sound like D major (as it was transcribed before).
    const shapes = [[45, 52, 57, 60], [43, 52, 55, 62], [42, 50, 57, 62], [42, 50, 57, 60], [43, 50, 55, 62], [42, 50, 57, 62], [40, 52, 56, 59], [45, 52, 57, 60]];
    const notes = shapes.flatMap((shape, bar) => [...shape, ...shape].map((p, i) => note(bar * 2.4 + i * 0.3, p, i % 4 === 0 ? 2.4 : 1.2)));
    expect(detectKey(notes).name).toBe('A minor');
  });

  it('puts the beat on the bass notes of an even stream of 8ths', () => {
    // 8ths at 100 BPM: the bass (long, low) on the beats, louder treble notes on the off-beats.
    const period = 0.6;
    const notes = Array.from({ length: 32 }, (_, i) =>
      i % 2 === 0 ? note(1 + i * (period / 2), 45, period * 2, 0.6) : note(1 + i * (period / 2), 64, period / 2, 0.9),
    );
    const { bpm, offset } = estimateTempo(notes);
    expect(bpm).toBeCloseTo(100, 0);
    // The grid's beats fall on the bass notes (times 1, 1.6, 2.2…), not between them.
    const phase = (((offset - 1) % period) + period) % period;
    expect(Math.min(phase, period - phase)).toBeLessThan(0.05);
  });

  it.each([90, 100, 128, 150])('estimates a steady %i BPM', (bpm) => {
    const rand = random(bpm);
    const beat = 60 / bpm;
    // Eighth notes with accented downbeats and ±10 ms of human timing.
    const notes = Array.from({ length: 64 }, (_, i) =>
      note(0.37 + (i * beat) / 2 + (rand() - 0.5) * 0.02, 60, beat / 2, i % 2 === 0 ? 0.9 : 0.5),
    );
    expect(estimateTempo(notes).bpm).toBeCloseTo(bpm, -0.5);
  });
});

describe('arrange', () => {
  const at120: ArrangeOptions = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };
  const bars = (notes: NoteEvent[], options: ArrangeOptions = at120) => arrange(notes, options).bars;

  it('quantizes a melody into full 4/4 bars', () => {
    const notes = [40, 45, 50, 55].map((p, i) => note(i * 0.5 + 0.01, p, 0.45));
    const [bar, ...rest] = bars(notes);
    expect(rest).toHaveLength(0);
    expect(bar.map((b) => b.value)).toEqual([4, 4, 4, 4]);
    // Open strings, lowest to highest.
    expect(bar.map((b) => [b.notes[0].string, b.notes[0].fret])).toEqual([[0, 0], [1, 0], [2, 0], [3, 0]]);
  });

  it('places notes where the video shows the fretting hand', () => {
    // A3 and C4: 2nd fret of the G string and 1st of the B string, or 7th and 10th of the D string.
    const notes = [note(0.01, 57, 0.45), note(0.51, 60, 0.45)];
    const placed = (options: ArrangeOptions) => bars(notes, options)[0].flatMap((b) => b.notes.map((n) => [n.string, n.fret]));
    expect(placed(at120)).toEqual([[3, 2], [4, 1]]);
    const handAt7 = [{ time: 0, low: 7, high: 9 }, { time: 0.5, low: 7, high: 9 }];
    expect(placed({ ...at120, handWindows: handAt7 })).toEqual([[2, 7], [2, 10]]);
    // Seen long before or after, the hand says nothing about these notes.
    expect(placed({ ...at120, handWindows: [{ time: 5, low: 7, high: 9 }] })).toEqual([[3, 2], [4, 1]]);
    // With a capo on the 2nd fret, the hand seen at the 9th–11th frets is at 7–9 above it: B3 there
    // is the D string's 7th fret above the capo, not the G string's 2nd.
    const b3 = [note(0.01, 59, 0.45)];
    const capo2 = (handWindows?: ArrangeOptions['handWindows']) => bars(b3, { ...at120, capo: 2, handWindows })[0][0].notes.map((n) => [n.string, n.fret]);
    expect(capo2()).toEqual([[3, 2]]);
    expect(capo2([{ time: 0, low: 9, high: 11 }])).toEqual([[2, 7]]);
    // Interpolates hand position across a brief 1.5 s occlusion gap and folds an impossible
    // fret-15 octave-up overtone (G5=79) back to G4 (fret 8 on B) when hand is confirmed at 7–8.
    const bridged = [note(0.01, 67, 0.45), note(0.75, 66, 0.45), note(1.5, 79, 0.45)];
    const handAt78 = [{ time: 0, low: 7, high: 8 }, { time: 1.5, low: 7, high: 8 }];
    const fretsWithHand = bars(bridged, { ...at120, handWindows: handAt78 })
      .flat()
      .flatMap((b) => b.notes.filter((n) => !n.tied).map((n) => n.fret));
    expect(fretsWithHand).toEqual([8, 7, 8]);
  });

  it('checks the tab against the hand seen in the video', () => {
    // A3 and C4 written in first position (2nd fret of G, 1st of B).
    const notes = [note(0.01, 57, 0.45), note(0.51, 60, 0.45)];
    const tab = arrange(notes, at120);
    // The hand seen at the 1st–3rd frets for both notes: the tab agrees.
    expect(handAgreement(tab, notes, [{ time: 0, low: 1, high: 3 }, { time: 0.5, low: 1, high: 3 }])).toEqual({ checked: 2, agree: 2 });
    // Seen at the 7th–9th frets: the first-position tab is not where the hand is.
    expect(handAgreement(tab, notes, [{ time: 0, low: 7, high: 9 }, { time: 0.5, low: 7, high: 9 }])).toEqual({ checked: 2, agree: 0 });
    // Seen only for the first note, or long after: only what was in sight is checked.
    expect(handAgreement(tab, notes, [{ time: 0, low: 1, high: 3 }])).toEqual({ checked: 1, agree: 1 });
    expect(handAgreement(tab, notes, [{ time: 9, low: 1, high: 3 }])).toEqual({ checked: 0, agree: 0 });
    // A capo on the 2nd fret: A3 is the open G string (not checked: no finger), C4 the G string's 3rd
    // fret above the capo, i.e. the 5th from the nut, under a hand seen at the 3rd–5th frets.
    const withCapo = arrange(notes, { ...at120, capo: 2 });
    expect(withCapo.bars[0].flatMap((b) => b.notes.map((n) => [n.string, n.fret]))).toEqual([[3, 0], [3, 3]]);
    expect(handAgreement(withCapo, notes, [{ time: 0, low: 3, high: 5 }, { time: 0.5, low: 3, high: 5 }], 2)).toEqual({ checked: 1, agree: 1 });
    expect(handAgreement(withCapo, notes, [{ time: 0.5, low: 8, high: 10 }], 2)).toEqual({ checked: 1, agree: 0 });
  });

  it('plays an open E major chord in first position', () => {
    const eMajor = [40, 47, 52, 56, 59, 64].map((p) => note(0, p, 2));
    const [[beat]] = bars(eMajor);
    expect(beat.notes.map((n) => n.fret)).toEqual([0, 2, 2, 1, 0, 0]);
  });

  it('drops the quietest notes when there are more notes than strings', () => {
    const cluster = [40, 45, 50, 55, 59, 64, 69].map((p, i) => note(0, p, 1, 0.9 - i * 0.1));
    const { bars: [[beat]], droppedNotes } = arrange(cluster, at120);
    expect(droppedNotes).toBe(1);
    expect(beat.notes).toHaveLength(6);
  });

  it('ties notes that cross a bar line', () => {
    // The second note starts on beat 4 and lasts two beats.
    const [first, second] = bars([note(0, 60, 0.4), note(1.5, 64, 1.0)]);
    expect(second).toBeDefined();
    expect(first.at(-1)?.notes[0]).toMatchObject({ pitch: 64, tied: false });
    expect(second[0].notes[0]).toMatchObject({ pitch: 64, tied: true });
  });

  it('avoids large jumps between consecutive notes', () => {
    const melody = [57, 60, 62, 64, 67, 69, 72, 69, 67, 64, 62, 60, 57].map((p, i) => note(i * 0.25, p, 0.25));
    const fretted = bars(melody).flat().flatMap((b) => b.notes.filter((n) => n.fret > 0).map((n) => n.fret));
    const jumps = fretted.slice(1).map((f, i) => Math.abs(f - fretted[i]));
    expect(Math.max(...jumps)).toBeLessThanOrEqual(5);
  });

  it('keeps the hand in position across open strings', () => {
    // C5 G4 (open E) C4 (open E) C5...: C4 could be the 1st fret of the B string, but the hand is up the neck.
    const melody = [72, 67, 64, 60, 64, 72, 67, 64, 60, 64, 72].map((p, i) => note(i * 0.25, p, 0.25));
    const fretted = bars(melody).flat().flatMap((b) => b.notes.filter((n) => n.fret > 0).map((n) => n.fret));
    expect(Math.max(...fretted) - Math.min(...fretted)).toBeLessThanOrEqual(5);
  });

  it('folds out-of-range pitches into the instrument range', () => {
    const [[beat]] = bars([note(0, 20, 2)], { ...at120, tuning: INSTRUMENTS.bass.tunings[0].strings, frets: 20 });
    expect(beat.notes[0].pitch).toBe(32);
  });

  it('writes frets relative to the capo', () => {
    // G major played as an open "E shape" with a capo on the 3rd fret.
    const [[beat]] = bars([43, 50, 55, 59, 62, 67].map((p) => note(0, p, 2)), { ...at120, capo: 3 });
    expect(beat.notes.map((n) => n.fret)).toEqual([0, 2, 2, 1, 0, 0]);
  });
});

describe('arrange: ukulele (re-entrant tuning)', () => {
  const ukulele = INSTRUMENTS.ukulele;
  const [highG, lowG] = ukulele.tunings;
  const options: ArrangeOptions = { tuning: highG.strings, frets: ukulele.frets, bpm: 120, offset: 0 };

  it('plays an open C chord as 0-0-0-3', () => {
    // G4 C4 E4 C5: the 4th string (G) is higher than the 3rd (C).
    const [[beat]] = arrange([67, 60, 64, 72].map((p) => note(0, p, 2)), options).bars;
    expect(beat.notes.map((n) => [n.string, n.fret])).toEqual([[0, 0], [1, 0], [2, 0], [3, 3]]);
  });

  it('moves notes below the lowest string (C4, not the 4th string) up an octave', () => {
    const [[beat]] = arrange([note(0, 50, 2)], options).bars;
    expect(beat.notes[0].pitch).toBe(62);
    // With low G tuning the same D is playable as written.
    expect(arrange([note(0, 57, 2)], { ...options, tuning: lowG.strings }).bars[0][0].notes[0].pitch).toBe(57);
  });
});

describe('transposing with a capo', () => {
  it('keeps the same shapes when the part and the capo move up together', () => {
    const G = [43, 47, 50, 55, 59, 67];
    const C = [48, 52, 55, 60, 64];
    const D = [50, 57, 62, 66];
    const melody = [67, 69, 71, 74, 72, 71, 69, 67];
    const notes = [
      ...[G, C, D, G].flatMap((chord, bar) => chord.map((p, i) => note(bar * 2 + i * 0.01, p, 0.9))),
      ...melody.map((p, i) => note(1 + i * 0.5, p, 0.45)),
    ];
    const options = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };
    const frets = (a: ReturnType<typeof arrange>) => a.bars.flat().map((b) => b.notes.map((n) => `${n.string}:${n.fret}`).join(' '));
    const original = arrange(notes, { ...options, capo: 0 });
    const higher = arrange(notes.map((n) => ({ ...n, pitch: n.pitch + 3 })), { ...options, capo: 3 });
    expect(frets(higher)).toEqual(frets(original));
  });
});

describe('detectCapo', () => {
  // Open chord shapes in standard tuning.
  const G = [43, 47, 50, 55, 59, 67];
  const C = [48, 52, 55, 60, 64];
  const D = [50, 57, 62, 66];
  const Em = [40, 47, 52, 55, 59, 64];
  const strum = (chords: number[][], transpose: number) =>
    chords.flatMap((chord, bar) => chord.map((p, i) => note(bar * 2 + i * 0.01, p + transpose, 1.9)));
  const options = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };

  it('finds a capo when open shapes are played higher up', () => {
    expect(detectCapo(strum([G, C, D, Em, G, C, D, G], 3), options, 9)).toBe(3);
    expect(detectCapo(strum([C, G, Em, D, C, G, D, C], 2), options, 9)).toBe(2);
  });

  it('suggests no capo for open chords or for parts using the low strings', () => {
    expect(detectCapo(strum([G, C, D, Em, G, C, D, G], 0), options, 9)).toBe(0);
    expect(detectCapo(strum([G, C, D, G], 0), options, 9)).toBe(0);
  });

  it('suggests no capo for a high melody, even though a capo would put it on open strings', () => {
    const melody = [60, 64, 67, 72, 67, 64, 60, 64, 67, 72].map((p, i) => note(i * 0.5, p, 0.5));
    expect(detectCapo(melody, options, 9)).toBe(0);
  });
});

describe('export', () => {
  it('produces valid alphaTex for random input on every instrument, tuning and key', () => {
    const rand = random(42);
    for (const instrument of Object.values(INSTRUMENTS)) {
      for (const tuning of instrument.tunings) {
        for (let tonic = 0; tonic < 12; tonic++) {
          for (const mode of ['major', 'minor'] as const) {
            const notes = Array.from({ length: 40 }, () =>
              note(rand() * 20, 20 + Math.floor(rand() * 80), 0.05 + rand() * 2, rand()),
            );
            const bpm = 60 + rand() * 120;
            const capo = Math.floor(rand() * 6);
            const meter = METER_IDS[Math.floor(rand() * METER_IDS.length)];
            const barPhase = Math.floor(rand() * 4);
            const arrangement = arrange(notes, {
              tuning: tuning.strings, frets: instrument.frets, bpm, offset: rand(), capo, meter, barPhase,
            });
            for (const voice of [arrangement.bars, ...(arrangement.bass ? [arrangement.bass] : [])]) {
              voice.forEach((bar, i) => {
                expect(bar.reduce((sum, b) => sum + ticks(b), 0)).toBe(meterTicks(METERS[meter]).bar - (i === 0 ? arrangement.pickup : 0));
              });
            }

            const tex = toAlphaTex(arrangement, {
              title: 'Test "song"', bpm, key: makeKey(tonic, mode), instrument, tuning: tuning.strings, capo,
            });
            const track = parseAlphaTex(tex).tracks[0];
            const staff = track.staves[0];
            expect(track.playbackInfo.program).toBe(instrument.midiProgram);
            expect(staff.bars).toHaveLength(arrangement.bars.length);
            expect(staff.stringTuning.tunings).toEqual([...tuning.strings].reverse());
            expect(staff.capo).toBe(capo);
            // Standard notation: guitar and bass an octave above how they sound, ukulele at pitch.
            expect(staff.displayTranspositionPitch + 0).toBe(instrument.id === 'ukulele' ? 0 : -12);
            // alphaTab agrees that every bar is complete, triplets included.
            for (const bar of staff.bars) {
              for (const voice of bar.voices) {
                const length = voice.beats.reduce((sum, b) => sum + b.playbackDuration, 0);
                expect(length).toBe(bar.masterBar.calculateDuration());
              }
            }
          }
        }
      }
    }
  });

  it('plays back the pitches that were detected, on every tuning', () => {
    for (const instrument of Object.values(INSTRUMENTS)) {
      for (const tuning of instrument.tunings) {
        const lowest = Math.min(...tuning.strings);
        const pitches = [lowest, lowest + 4, lowest + 7, lowest + 12];
        const capo = 2;
        const arrangement = arrange(pitches.map((p, i) => note(i * 0.5, p + capo, 0.45)), {
          tuning: tuning.strings, frets: instrument.frets, bpm: 120, offset: 0, capo,
        });
        const tex = toAlphaTex(arrangement, { title: 't', bpm: 120, key: makeKey(0, 'major'), instrument, tuning: tuning.strings, capo });
        const played = parseAlphaTex(tex).tracks[0].staves[0].bars[0].voices[0].beats.map((b) => b.notes[0].realValue);
        expect(played).toEqual(pitches.map((p) => p + capo));
      }
    }
  });

  it('writes a MIDI file with tempo and all notes', () => {
    const notes = [note(0, 60), note(0.5, 64), note(1, 67)];
    const bytes = toMidi(notes, { title: 'Test', bpm: 96, instrument: guitar });
    const midi = new Midi(bytes);
    expect(Math.round(midi.header.tempos[0].bpm)).toBe(96);
    expect(midi.tracks[0].notes.map((n) => n.midi)).toEqual([60, 64, 67]);
    expect(midi.tracks[0].instrument.number).toBe(guitar.midiProgram);
  });
});

describe('Guitar Pro export', () => {
  it('round-trips through alphaTab', async () => {
    const { toGuitarPro } = await import('./guitarPro');
    const notes = [40, 45, 50, 55].map((p, i) => note(i * 0.5, p, 0.45));
    const tex = toAlphaTex(arrange(notes, { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 }), {
      title: 'Round trip', bpm: 120, key: makeKey(4, 'minor'), instrument: guitar, tuning: standard,
    });
    const score = alphaTab.importer.ScoreLoader.loadScoreFromBytes(toGuitarPro(tex));
    expect(score.title).toBe('Round trip');
    const frets = score.tracks[0].staves[0].bars[0].voices[0].beats.map((b) => b.notes[0].fret);
    expect(frets).toEqual([0, 0, 0, 0]);
  });
});

describe('meters', () => {
  const options: ArrangeOptions = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };

  it('writes a waltz in 3/4 bars', () => {
    const notes = [40, 55, 59, 45, 57, 60].map((p, i) => note(i * 0.5, p, 0.45));
    const { bars } = arrange(notes, { ...options, meter: '3/4' });
    expect(bars).toHaveLength(2);
    expect(bars.map((bar) => bar.map((b) => b.value))).toEqual([[4, 4, 4], [4, 4, 4]]);
  });

  it('writes 6/8 as two dotted-quarter beats of three eighth notes', () => {
    // At 60 BPM (dotted quarters) the eighth notes are 1/3 s apart.
    const notes = Array.from({ length: 6 }, (_, i) => note(i / 3, 52 + i, 0.3));
    const { bars } = arrange(notes, { ...options, bpm: 60, meter: '6/8' });
    expect(bars).toHaveLength(1);
    expect(bars[0].map((b) => b.value)).toEqual([8, 8, 8, 8, 8, 8]);
  });

  it('writes swung eighths as triplets in a triplet feel', () => {
    // Long-short pairs: on the beat and on its last third.
    const notes = Array.from({ length: 8 }, (_, i) => note(Math.floor(i / 2) * 0.5 + (i % 2) * (1 / 3), 52 + i, 0.3));
    const [bar] = arrange(notes, { ...options, meter: '4/4-triplets' }).bars;
    expect(bar.map((b) => [b.value, b.tuplet])).toEqual(
      Array.from({ length: 4 }, () => [[4, true], [8, true]]).flat(),
    );
  });

  it('starts bars on the chosen downbeat, with the pickup in a bar of its own', () => {
    // One pickup beat, then a full bar.
    const notes = [0, 0.5, 1, 1.5, 2].map((t, i) => note(t, 52 + i, 0.45));
    const { bars, startTime, pickup } = arrange(notes, { ...options, barPhase: 1 });
    expect(bars).toHaveLength(2);
    // Bar 1 is an anacrusis holding just the pickup note; the score starts with it.
    expect(pickup).toBe(36);
    expect(bars[0].map((b) => b.notes[0]?.pitch)).toEqual([52]);
    expect(bars[1][0].notes[0].pitch).toBe(53);
    expect(startTime).toBeCloseTo(0);
    const tex = toAlphaTex(arrange(notes, { ...options, barPhase: 1 }), { title: 't', bpm: 120, key: makeKey(4, 'minor'), instrument: guitar, tuning: standard });
    expect(parseAlphaTex(tex).masterBars[0].isAnacrusis).toBe(true);
  });

  it('keeps the bars on a downbeat given as a time, whichever note comes first', () => {
    // 120 BPM, bars from 0.5 s: with or without the first note, the bar lines stay put.
    const notes = [0, 0.5, 1, 1.5, 2, 2.5].map((t, i) => note(t, 52 + i, 0.45));
    for (const written of [notes, notes.slice(2)]) {
      const { barTimes } = arrange(written, { ...options, downbeat: 0.5 });
      expect(barTimes.some((t) => Math.abs(t - 2.5) < 1e-6)).toBe(true);
    }
  });

  it('maps score time back to the recording', () => {
    const notes = [note(0.75, 52, 0.4), note(1.25, 55, 0.4)];
    const arrangement = arrange(notes, { ...options, offset: 0.25 });
    expect(arrangement.startTime).toBeCloseTo(0.75);
    expect(arrangement.tickSeconds * 12).toBeCloseTo(0.5);
  });
});

describe('detectMeter', () => {
  const rand = random(7);
  const jitter = () => (rand() - 0.5) * 0.02;

  it('recognizes a waltz from its accents', () => {
    // Bass note on 1, softer chords on 2 and 3, at 120 BPM.
    const notes = Array.from({ length: 48 }, (_, beat) =>
      beat % 3 === 0
        ? [note(beat * 0.5 + jitter(), 40, 0.45, 0.9)]
        : [55, 59, 64].map((p) => note(beat * 0.5 + jitter(), p, 0.45, 0.4)),
    ).flat();
    const tempo = estimateTempo(notes);
    expect(tempo.bpm).toBeCloseTo(120, -1);
    expect(detectMeter(notes, tempo)).toMatchObject({ meter: '3/4', barPhase: 0 });
  });

  it('keeps 4/4 for a rock pattern and finds its downbeat', () => {
    // A pickup beat, then bass on 1 and 3 with chords on every beat.
    const notes = Array.from({ length: 49 }, (_, beat) => {
      const time = beat * 0.5 + jitter();
      const chord = [55, 59, 64].map((p) => note(time, p, 0.45, 0.5));
      return (beat - 1) % 4 === 0 ? [...chord, note(time, 40, 0.45, 1)] : chord;
    }).flat();
    expect(detectMeter(notes, estimateTempo(notes))).toMatchObject({ meter: '4/4', barPhase: 1 });
  });

  it('recognizes a shuffle', () => {
    const notes = Array.from({ length: 64 }, (_, i) =>
      note(Math.floor(i / 2) * 0.5 + (i % 2) * (1 / 3) + jitter(), i % 2 ? 47 : 40, 0.2, i % 2 ? 0.6 : 0.9),
    );
    expect(detectMeter(notes, estimateTempo(notes)).meter).toBe('4/4-triplets');
  });

  it('keeps straight 16th notes in 4/4', () => {
    const notes = Array.from({ length: 64 }, (_, i) => note(i * 0.125 + jitter(), 52 + (i % 5), 0.1, i % 4 ? 0.5 : 0.9));
    expect(detectMeter(notes, estimateTempo(notes)).meter).toBe('4/4');
  });
});

describe('detectTuning', () => {
  const bass = INSTRUMENTS.bass;
  const ukulele = INSTRUMENTS.ukulele;
  const options = { frets: guitar.frets, bpm: 120, offset: 0 };
  const riff = (pitches: number[]) => pitches.map((p, i) => note(i * 0.25, p, 0.25));

  it('keeps standard tuning for ordinary parts', () => {
    expect(detectTuning(riff([40, 43, 45, 47, 50, 52, 55, 57]), guitar.tunings, options).id).toBe('standard');
  });

  it('finds drop D from notes below the low E', () => {
    expect(detectTuning(riff([38, 45, 50, 38, 45, 50, 41, 43, 38, 38]), guitar.tunings, options).id).toBe('drop-d');
  });

  it('finds a 5-string bass and a low-G ukulele', () => {
    expect(detectTuning(riff([23, 28, 30, 23, 35, 28]), bass.tunings, { ...options, frets: bass.frets }).id).toBe('five-string');
    expect(detectTuning(riff([55, 57, 60, 64, 55, 59]), ukulele.tunings, { ...options, frets: ukulele.frets }).id).toBe('low-g');
  });

  it('finds half step down from open chord shapes a semitone lower', () => {
    const shapes = [
      [40, 47, 52, 56, 59, 64],
      [45, 52, 57, 60, 64],
      [43, 47, 50, 55, 59, 67],
      [48, 52, 55, 60, 64],
    ];
    const notes = shapes.flatMap((chord, bar) => chord.map((p) => note(bar * 2, p - 1, 1.9)));
    expect(detectTuning(notes, guitar.tunings, options).id).toBe('half-down');
  });

  it("keeps standard tuning under a band's bass: a few notes a half step below the low E", () => {
    // B♭, E♭ and F barre chords in standard tuning, with a bass E♭ heard now and then under them.
    const chords = [
      [46, 53, 58, 62, 65],
      [51, 58, 63, 67],
      [41, 48, 53, 57, 60, 65],
      [46, 53, 58, 62, 65],
    ];
    const notes = Array.from({ length: 8 }, (_, bar) => chords[bar % 4].map((p) => note(bar * 2, p, 1.9))).flat();
    notes.push(note(2, 39, 1), note(10, 39, 1));
    expect(notes.filter((n) => n.pitch < 40).length / notes.length).toBeGreaterThan(0.02);
    expect(detectTuning(notes, guitar.tunings, options).id).toBe('standard');
  });
});

describe('chords', () => {
  it('names common chords', () => {
    expect(chordName([45, 52, 57, 60, 64])).toBe('Am');
    expect(chordName([43, 47, 50, 55, 59, 65])).toBe('G7');
    expect(chordName([43, 48, 52, 55, 60])).toBe('C/G');
    expect(chordName([40, 47, 52])).toBe('E5');
    expect(chordName([50, 57, 62, 64])).toBe('Dsus2');
    // The fifth may be left out.
    expect(chordName([48, 52, 58])).toBe('C7');
    expect(chordName([46, 53, 58, 62, 65], true)).toBe('Bb');
    expect(chordName([46, 53, 58, 62, 65])).toBe('A#');
  });

  it('names the harmony of a passage, ignoring passing notes', () => {
    const weights = (entries: [number, number][]) => {
      const w = new Array<number>(12).fill(0);
      for (const [pc, amount] of entries) w[pc] += amount;
      return w;
    };
    // An E minor arpeggio with a passing F#: Em, not Em(add9) or a sus chord.
    expect(harmonyName(weights([[4, 6], [7, 4], [11, 4], [6, 1]]), 4)).toBe('Em');
    // C with a D in the melody only: C. With the D sounding in the chords: Cadd9.
    const c = weights([[0, 6], [4, 4], [7, 4], [2, 2]]);
    expect(harmonyName(c, 0, false, true, weights([[0, 6], [4, 4], [7, 4]]))).toBe('C');
    expect(harmonyName(c, 0, false, true, c)).toBe('Cadd9');
    // A bass under a different chord root: a slash chord.
    expect(harmonyName(weights([[0, 4], [4, 4], [7, 6]]), 7)).toBe('C/G');
    // A chromatic run: no chord explains it.
    expect(harmonyName(weights([[0, 2], [1, 2], [2, 2], [3, 2], [4, 2]]), 0)).toBeNull();
  });

  it('names arpeggiated chords above the staff', () => {
    // An A minor arpeggio, one note at a time, spanning more than an octave.
    const arpeggio = [45, 52, 57, 60, 64, 60, 57, 52].map((p, i) => note(i * 0.25, p, 0.25));
    const tex = toAlphaTex(arrange(arpeggio, { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 }), {
      title: 't', bpm: 120, key: makeKey(9, 'minor'), instrument: guitar, tuning: standard,
    });
    expect(tex).toContain('ch "Am"');
    // An arpeggio is not a chord shape: the diagram shows the standard one (x02210).
    expect(tex).toContain('\\chord ("Am" 0 1 2 2 0 x)');
  });

  it('names arpeggiated chords in context, as the hand holds them', () => {
    // Babe I'm Gonna Leave You's arpeggio, 8ths at 100 BPM, bass on 1 and 3: the C of the C/G shape
    // and the third of the Am7 are held but not picked once the chords have been heard whole.
    const eighth = 0.3;
    const bar = (index: number, bass: number, upper: number[]) =>
      [0, 4].flatMap((k) => [note((index * 8 + k) * eighth, bass, 4 * eighth), ...upper.map((p, i) => note((index * 8 + k + 1 + i) * eighth, p, eighth))]);
    const notes = [
      ...bar(0, 45, [52, 57, 60]), // Am: A, E, A, C
      ...bar(1, 43, [52, 55, 60]), // C/G: G, E, G, C
      ...bar(2, 45, [52, 57, 67]), // A, E, A, G: Am7 without its third
      ...bar(3, 43, [52, 55, 67]), // G, E, G, G: C/G without its C (not Em/G)
      ...bar(4, 43, [52, 55, 62]), // G, E, G, D: Cadd9/G (not Em7/G)
    ];
    const tex = toAlphaTex(arrange(notes, { tuning: standard, frets: guitar.frets, bpm: 100, offset: 0 }), {
      title: 't', bpm: 100, key: makeKey(9, 'minor'), instrument: guitar, tuning: standard,
    });
    expect([...tex.matchAll(/ch "([^"]+)"/g)].map((m) => m[1])).toEqual(['Am', 'C/G', 'Am7', 'C/G', 'Cadd9/G']);
  });

  it('names ukulele chords by their root (re-entrant tuning has no bass)', () => {
    // G7 on ukulele: G4 D4 F4 B4; the lowest pitch, D4, is not on the lowest string.
    expect(chordName([67, 62, 65, 71])).toBe('G7/D');
    expect(chordName([67, 62, 65, 71], false, false)).toBe('G7');
  });

  it('does not name clusters or single notes', () => {
    expect(chordName([60])).toBeNull();
    expect(chordName([60, 61, 62])).toBeNull();
  });

  it('spells keys with flats or sharps like their key signature', () => {
    expect(makeKey(5, 'major').flats).toBe(true);
    expect(makeKey(7, 'major').flats).toBe(false);
    expect(makeKey(2, 'minor').flats).toBe(true);
    expect(makeKey(4, 'minor').flats).toBe(false);
  });

  it('writes chord names and diagrams that alphaTab understands', () => {
    const Am = [45, 52, 57, 60, 64];
    const G = [43, 47, 50, 55, 59, 67];
    const strums = [Am, Am, G].flatMap((chord, i) => chord.map((p) => note(i * 2, p, 1.9)));
    const tex = toAlphaTex(arrange(strums, { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 }), {
      title: 't', bpm: 120, key: makeKey(9, 'minor'), instrument: guitar, tuning: standard,
    });
    const staff = parseAlphaTex(tex).tracks[0].staves[0];
    const names = staff.bars.flatMap((bar) => bar.voices[0].beats.map((b) => b.chord?.name ?? null)).filter(Boolean);
    // Repeated chords are named once.
    expect(names).toEqual(['Am', 'G']);
    const am = [...staff.chords!.values()].find((c) => c.name === 'Am')!;
    expect(am.strings).toEqual([0, 1, 2, 2, 0, -1]);
  });

  it('names the shapes relative to the capo', () => {
    // G shape with a capo on 2 sounds as A.
    const notes = [43, 47, 50, 55, 59, 67].map((p) => note(0, p + 2, 1.9));
    const tex = toAlphaTex(arrange(notes, { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0, capo: 2 }), {
      title: 't', bpm: 120, key: makeKey(9, 'major'), instrument: guitar, tuning: standard, capo: 2,
    });
    expect(tex).toContain('\\chord ("G" 3 0 0 0 2 3)');
  });

  it('can leave chord names out', () => {
    const notes = [45, 52, 57, 60, 64].map((p) => note(0, p, 1.9));
    const tex = toAlphaTex(arrange(notes, { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 }), {
      title: 't', bpm: 120, key: makeKey(9, 'minor'), instrument: guitar, tuning: standard, chords: false,
    });
    expect(tex).not.toContain('\\chord');
  });
});

describe('edits', () => {
  const options: ArrangeOptions = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };

  it('tracks which detected notes each tab note comes from', () => {
    const notes = [note(0.5, 64), note(0, 60), note(0.01, 64)];
    const placed = arrange(notes, options).bars.flat().flatMap((b) => b.notes.filter((n) => !n.tied));
    expect(placed.map((n) => [n.pitch, n.sources])).toEqual([[60, [1]], [64, [2]], [64, [0]]]);
  });

  it('plays a note on the string the user chose', () => {
    // E4 is normally the open 1st string; the user moved it to the B string.
    const [[beat]] = arrange([{ ...note(0, 64, 1), string: 4 }], options).bars;
    expect(beat.notes[0]).toMatchObject({ string: 4, fret: 5 });
  });
});

describe('applyEdit', () => {
  const options: ArrangeOptions = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };
  const context = { tuning: standard, capo: 0, frets: guitar.frets };
  // A C major arpeggio: C3 (A string, 3rd fret), E3, G3.
  const notes = [note(0, 48, 0.45), note(0.5, 52, 0.45), note(1, 55, 0.45)];
  const at = (beat: number) => {
    const arrangement = arrange(notes, options);
    const location = { bar: 0, beat, string: arrangement.bars[0][beat].notes[0].string };
    return { location, placed: findNote(arrangement, location)! };
  };

  it('deletes the detected notes behind a tab note', () => {
    const { placed, location } = at(1);
    const result = applyEdit(notes, placed, location, { type: 'delete' }, context)!;
    expect(result.notes.map((n) => n.pitch)).toEqual([48, 55]);
    expect(result.location).toBeNull();
  });

  it('changes the fret, keeping the string', () => {
    const { placed, location } = at(0);
    const result = applyEdit(notes, placed, location, { type: 'fret', fret: 5 }, context)!;
    expect(result.notes[0]).toMatchObject({ pitch: 50, string: placed.string });
    expect(findNote(arrange(result.notes, options), result.location!)).toMatchObject({ fret: 5, pitch: 50 });
  });

  it('moves a note to another string at the same pitch', () => {
    const { placed, location } = at(2);
    // G3: open 3rd string by default; move it to the 5th fret of the 4th string (D).
    const result = applyEdit(notes, placed, location, { type: 'string', string: 2, keep: 'pitch' }, context)!;
    expect(findNote(arrange(result.notes, options), result.location!)).toMatchObject({ fret: 5, pitch: 55 });
  });

  it('moves a note to another string at the same fret, as typed in a tab', () => {
    const { placed, location } = at(0);
    // C3 is the 3rd fret of the A string; the 3rd fret of the D string is F3.
    const result = applyEdit(notes, placed, location, { type: 'string', string: 2, keep: 'fret' }, context)!;
    expect(findNote(arrange(result.notes, options), result.location!)).toMatchObject({ fret: 3, pitch: 53, string: 2 });
  });

  it('drags a note up and later, and finds it again', () => {
    const { placed, location } = at(0);
    const result = applyEdit(notes, placed, location, { type: 'move', semitones: 2, seconds: 0.25 }, context)!;
    expect(result.notes[0]).toMatchObject({ pitch: 50, start: 0.25 });
    const moved = arrange(result.notes, options);
    const found = locateSource(moved, (sources) => sources.includes(0))!;
    expect(findNote(moved, found)).toMatchObject({ pitch: 50 });
    expect(found.beat).toBeGreaterThan(0);
  });

  it('drags a note onto another string on the tab, keeping its sound', () => {
    const { placed, location } = at(2);
    // G3, the open 3rd string, dragged onto the 4th string (D): its 5th fret.
    const result = applyEdit(notes, placed, location, { type: 'move', semitones: 0, seconds: 0, string: 2 }, context)!;
    expect(findNote(arrange(result.notes, options), result.location!)).toMatchObject({ string: 2, fret: 5, pitch: 55 });
    // Not on the high E string: G3 is below it.
    expect(applyEdit(notes, placed, location, { type: 'move', semitones: 0, seconds: 0, string: 5 }, context)).toBeNull();
  });

  it('steps along the staff in the key, as a note dragged on it lands', () => {
    const aMinor = makeKey(9, 'minor');
    // A4 one line or space up: B4; two: C5; down one: G4 (natural, in A minor).
    expect(staffStep(69, 1, aMinor)).toBe(71);
    expect(staffStep(69, 2, aMinor)).toBe(72);
    expect(staffStep(69, -1, aMinor)).toBe(67);
    // A whole octave is seven steps.
    expect(staffStep(69, 7, aMinor)).toBe(81);
    expect(staffStep(69, -7, aMinor)).toBe(57);
    // G♯4 sits on the G line: one up is A4, one down F4.
    expect(staffStep(68, 1, aMinor)).toBe(69);
    expect(staffStep(68, -1, aMinor)).toBe(65);
    // In E major, from E4 up two steps: G♯4.
    expect(staffStep(64, 2, makeKey(4, 'major'))).toBe(68);
    expect(staffStep(64, 0, makeKey(4, 'major'))).toBe(64);
  });

  it('lists where else the same note can be played', () => {
    // G3 (55): open G string, 5th fret of D, 10th of A, 15th of low E.
    expect(otherPositions(55, 3, context)).toEqual([{ string: 0, fret: 15 }, { string: 1, fret: 10 }, { string: 2, fret: 5 }]);
  });

  it('moves the pitch by semitones', () => {
    const { placed, location } = at(0);
    const result = applyEdit(notes, placed, location, { type: 'pitch', delta: -1 }, context)!;
    expect(result.notes[0].pitch).toBe(47);
  });

  it('rejects unplayable edits', () => {
    const { placed, location } = at(0);
    expect(applyEdit(notes, placed, location, { type: 'fret', fret: 30 }, context)).toBeNull();
    // C3 cannot be played on the high E string.
    expect(applyEdit(notes, placed, location, { type: 'string', string: 5, keep: 'pitch' }, context)).toBeNull();
    expect(applyEdit(notes, placed, location, { type: 'pitch', delta: -20 }, context)).toBeNull();
  });
});

describe('playing techniques', () => {
  const options: ArrangeOptions = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };
  const header = { title: 't', bpm: 120, key: makeKey(9, 'minor'), instrument: guitar, tuning: standard };
  const played = (start: number, pitch: number, extra: Partial<NoteEvent> = {}, duration = 0.25): NoteEvent => ({
    ...note(start, pitch, duration), attack: 0.9, ...extra,
  });
  const tabNotes = (notes: NoteEvent[], extra: Partial<ArrangeOptions> = {}) => {
    const arrangement = arrange(notes, { ...options, ...extra });
    const staff = parseAlphaTex(toAlphaTex(arrangement, header)).tracks[0].staves[0];
    return staff.bars.flatMap((bar) => bar.voices[0].beats.flatMap((b) => b.notes));
  };

  // Picked notes before the phrase under test, as in real playing.
  const picked = [played(0, 64), played(0.25, 62), played(0.5, 60), played(0.75, 59)];
  const after = (notes: NoteEvent[]) => tabNotes([...picked, ...notes.map((n) => ({ ...n, start: n.start + 1 }))]).slice(picked.length);

  it('writes hammer-ons and pull-offs on one string', () => {
    // A picked, B hammered on, A pulled off.
    const [a, b, c] = after([played(0, 57), played(0.25, 59, { attack: 0.05 }), played(0.5, 57, { attack: 0.1 })]);
    expect(a.isHammerPullOrigin).toBe(true);
    expect(b.isHammerPullDestination).toBe(true);
    expect(b.isHammerPullOrigin).toBe(true);
    expect(c.isHammerPullDestination).toBe(true);
    expect(new Set([a.string, b.string, c.string]).size).toBe(1);
  });

  it('writes a slide when the pitch glides or the distance is too wide to hammer', () => {
    const [glide] = after([played(0, 57, { slideOut: 1.2 }), played(0.25, 60, { attack: 0.1 })]);
    expect(glide.slideOutType).toBe(alphaTab.model.SlideOutType.Legato);
    const [wide, target] = after([played(0, 57, { slideOut: 0.8 }), played(0.25, 64, { attack: 0.1 })]);
    expect(wide.slideOutType).toBe(alphaTab.model.SlideOutType.Legato);
    expect(target.string).toBe(wide.string);
    // Too wide to hammer, and no glide: probably a softly picked note.
    const [jump] = after([played(0, 57), played(0.25, 64, { attack: 0.1 })]);
    expect(jump.slideOutType).toBe(alphaTab.model.SlideOutType.None);
    expect(jump.isHammerPullOrigin).toBe(false);
    // Picked again: the glide is the previous note ringing into it, not a slide.
    const [picked] = after([played(0, 57, { slideOut: 2 }), played(0.25, 60, { slideIn: -1 })]);
    expect(picked.slideOutType).toBe(alphaTab.model.SlideOutType.None);
  });

  it('does not trust attacks when hardly any note sounds picked', () => {
    // Fingerstyle bass or heavy compression: every attack is soft.
    const soft = tabNotes([0, 0.25, 0.5, 0.75, 1].map((t, i) => played(t, [57, 59, 57, 59, 60][i], { attack: 0.1 })));
    expect(soft.some((n) => n.isHammerPullOrigin || n.slideOutType !== alphaTab.model.SlideOutType.None)).toBe(false);
  });

  it('leaves picked notes alone', () => {
    const notes = tabNotes([played(0, 57), played(0.25, 59), played(0.5, 60)]);
    expect(notes.some((n) => n.isHammerPullOrigin || n.slideOutType !== alphaTab.model.SlideOutType.None)).toBe(false);
  });

  it('writes bends, releases, vibrato and slides into or out of nowhere', () => {
    const [bend, release] = tabNotes([played(0, 64, { bend: 2 }, 0.5), played(1, 64, { bend: 1, release: true }, 0.5)]);
    expect(bend.bendType).toBe(alphaTab.model.BendType.Bend);
    expect(bend.bendPoints!.at(-1)!.value).toBe(4);
    expect(release.bendType).toBe(alphaTab.model.BendType.BendRelease);
    const [slideIn, slideOut] = tabNotes([played(0, 64, { slideIn: -2 }), played(1.5, 62, { slideOut: -3 })]);
    expect(slideIn.slideInType).toBe(alphaTab.model.SlideInType.IntoFromBelow);
    expect(slideOut.slideOutType).toBe(alphaTab.model.SlideOutType.OutDown);
    // A long vibrato note tied across the bar line: the vibrato is written where it starts.
    const [, ...vibrato] = tabNotes([played(0, 60), played(1.5, 64, { vibrato: true }, 1)]);
    expect(vibrato.map((n) => n.vibrato)).toEqual([alphaTab.model.VibratoType.Slight, alphaTab.model.VibratoType.None]);
  });

  it('can leave techniques out', () => {
    const [a] = tabNotes([...picked, played(1, 57), played(1.25, 59, { attack: 0.05 }), played(1.5, 64, { bend: 2 })], { techniques: false }).slice(picked.length);
    expect(a.isHammerPullOrigin).toBe(false);
  });
});

describe('tempo changes', () => {
  const rand = random(11);
  const jitter = () => (rand() - 0.5) * 0.02;
  /** Beat times of a piece speeding up from `from` to `to` BPM over `count` beats. */
  const accelerando = (from: number, to: number, count: number) => {
    const beats = [0.5];
    for (let i = 1; i < count; i++) beats.push(beats[i - 1] + 60 / (from + ((to - from) * i) / count));
    return beats;
  };
  // Quarter notes with accented downbeats, a chord on each beat.
  const playOn = (beats: number[]) =>
    beats.flatMap((t, i) => {
      const length = (beats[i + 1] ?? t + 0.5) - t - 0.03;
      return [52, 55, 59].map((p) => note(t + jitter(), p, length, i % 4 === 0 ? 0.9 : 0.6));
    });
  const options: ArrangeOptions = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };

  it('keeps a steady tempo constant', () => {
    const notes = playOn(Array.from({ length: 48 }, (_, i) => 0.5 + i * 0.5));
    expect(detectTempoChanges(notes, estimateTempo(notes).bpm).variable).toBe(false);
  });

  it('follows a piece that speeds up', () => {
    const truth = accelerando(90, 130, 64);
    const notes = playOn(truth);
    const tempo = estimateTempo(notes);
    const changes = detectTempoChanges(notes, tempo.bpm);
    expect(changes.variable).toBe(true);
    expect(changes.range[0]).toBeLessThan(100);
    expect(changes.range[1]).toBeGreaterThan(118);
    // Every tracked beat is close to a real one.
    for (const beat of changes.beats) expect(Math.min(...truth.map((t) => Math.abs(t - beat)))).toBeLessThan(0.04);

    // Following the beats, every chord lands on a beat: four quarter notes per bar.
    const followed = arrange(notes, { ...options, bpm: tempo.bpm, offset: tempo.offset, beats: changes.beats });
    expect(followed.bars.slice(0, -1).every((bar) => bar.length === 4 && bar.every((b) => b.value === 4))).toBe(true);
    // A constant tempo cannot do that.
    const constant = arrange(notes, { ...options, bpm: tempo.bpm, offset: tempo.offset });
    expect(constant.bars.flat().filter((b) => b.value !== 4).length).toBeGreaterThan(5);

    // The written tempo rises, and playback stays in time with the recording.
    const marks = tempoMarks(followed);
    expect(marks.filter((m) => m.visible).length).toBeGreaterThan(2);
    expect(marks.at(-1)!.bpm).toBeGreaterThan(marks[0].bpm * 1.2);
    const staff = parseAlphaTex(toAlphaTex(followed, { title: 't', bpm: tempo.bpm, key: makeKey(4, 'minor'), instrument: guitar, tuning: standard })).tracks[0].staves[0];
    let tempoNow = 0;
    let elapsed = 0;
    staff.bars.forEach((bar, i) => {
      tempoNow = bar.masterBar.tempoAutomations[0]?.value ?? tempoNow;
      elapsed += (4 * 60) / tempoNow;
      // Within the rounding of one shown tempo, and never drifting further.
      expect(Math.abs(elapsed - (followed.barTimes[i + 1] - followed.barTimes[0]))).toBeLessThan(0.02);
    });

    // The MIDI file carries the tempo changes too.
    const midi = new Midi(toMidi(notes, { title: 't', bpm: tempo.bpm, instrument: guitar }, followed));
    expect(midi.header.tempos.length).toBeGreaterThan(2);
  });

  it('hides the rounding of a fractional tempo', () => {
    const notes = playOn(Array.from({ length: 32 }, (_, i) => i * (60 / 99.9)));
    const arrangement = arrange(notes, { ...options, bpm: 99.9, offset: 0 });
    const marks = tempoMarks(arrangement);
    expect(marks[0]).toEqual({ bar: 0, bpm: 100, visible: true });
    expect(marks.slice(1).every((m) => !m.visible)).toBe(true);
    expect(marks.length).toBeLessThanOrEqual(3);
  });
});

describe('voices', () => {
  const options: ArrangeOptions = { tuning: standard, frets: guitar.frets, bpm: 120, offset: 0 };

  it('writes ringing basses under a moving melody in a voice of their own', () => {
    // Fingerstyle: a bass note per bar (whole bar) under quarter-note melody.
    const notes = [0, 1, 2, 3].flatMap((bar) => [
      note(bar * 2, [40, 45, 43, 40][bar], 1.9),
      ...[0, 1, 2, 3].map((beat) => note(bar * 2 + beat * 0.5, [64, 67, 69, 71][beat], 0.45)),
    ]);
    const arrangement = arrange(notes, options);
    expect(arrangement.bass).toBeDefined();
    expect(arrangement.bass!.map((bar) => bar.map((b) => b.value))).toEqual([[1], [1], [1], [1]]);
    expect(arrangement.bars[0].map((b) => b.notes.map((n) => n.pitch))).toEqual([[64], [67], [69], [71]]);

    const staff = parseAlphaTex(toAlphaTex(arrangement, { title: 't', bpm: 120, key: makeKey(4, 'minor'), instrument: guitar, tuning: standard })).tracks[0].staves[0];
    expect(staff.bars[0].voices).toHaveLength(2);
    expect(staff.bars[0].voices[1].beats[0].notes[0].realValue).toBe(40);
  });

  it('keeps strummed chords in one voice', () => {
    const strums = [0, 1, 2, 3].flatMap((beat) => [40, 47, 52, 56, 59, 64].map((p) => note(beat * 0.5, p, 0.45)));
    expect(arrange(strums, options).bass).toBeUndefined();
  });

  it('can be turned off, and is not used on 4-string instruments', () => {
    const notes = [0, 1, 2, 3].flatMap((bar) => [note(bar * 2, 40, 1.9), ...[0, 1, 2, 3].map((beat) => note(bar * 2 + beat * 0.5, 64 + beat, 0.45))]);
    expect(arrange(notes, { ...options, voices: false }).bass).toBeUndefined();
  });

  it('lets the bass voice be edited', () => {
    const notes = [0, 1, 2, 3].flatMap((bar) => [note(bar * 2, 40, 1.9), ...[0, 1, 2, 3].map((beat) => note(bar * 2 + beat * 0.5, 64 + beat * 2, 0.45))]);
    const arrangement = arrange(notes, options);
    const location = { bar: 0, beat: 0, string: 0, voice: 1 };
    expect(findNote(arrangement, location)).toMatchObject({ pitch: 40, fret: 0 });
    const result = applyEdit(notes, findNote(arrangement, location)!, location, { type: 'fret', fret: 3 }, { tuning: standard, capo: 0, frets: guitar.frets })!;
    expect(findNote(arrange(result.notes, options), result.location!)).toMatchObject({ pitch: 43, fret: 3 });
  });
});

describe('a metronome in the recording', () => {
  // Clicks every 0.6 s from 2.0 s, accented every 4 beats from the 3rd (3.2 s); two clicks missed
  // under strums, and one ordinary click taken for an accent.
  const clicks = Array.from({ length: 40 }, (_, k) => 2 + k * 0.6).filter((_, k) => k !== 9 && k !== 17);
  const accents = [...Array.from({ length: 10 }, (_, b) => 3.2 + b * 2.4), 2 + 13 * 0.6];
  const grid = clickGrid({ clicks, accents, period: 0.6 });

  it('gives every beat, the missed ones too', () => {
    expect(grid.beats).toHaveLength(40);
    grid.beats.forEach((b, k) => expect(b).toBeCloseTo(2 + k * 0.6, 6));
    expect(grid.bpm).toBe(100);
  });

  it('gives the bars from its accents', () => {
    expect(grid.beatsPerBar).toBe(4);
    expect(grid.downbeats).toEqual(Array.from({ length: 10 }, (_, b) => 2 + b * 4));
    // The first note on the 4th beat (3.8 s): the next beat after it is the first of a bar.
    expect(clickBarPhase(grid, 3.8)).toBe(3);
    expect(clickBarPhase(grid, 3.2)).toBe(0);
  });
});
