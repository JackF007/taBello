import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeArticulation, FRAMES_PER_SECOND, followRidge, hammersFromBends, mergeBends, measureVibrato, pluckStrength, transientEnvelope } from './articulation';
import { detectNotes } from './pipeline';
import { renderStrings, type SynthNote } from './testing/strings';

const require = createRequire(import.meta.url);
const assets = {
  wasmDir: path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm')),
  modelDir: path.join(path.dirname(require.resolve('@spotify/basic-pitch/package.json')), 'model'),
};

/** Contour frames with one ridge following `pitchOf(frame)` (fractional MIDI pitch). */
function contours(frames: number, pitchOf: (frame: number) => number | null): Uint8Array[] {
  return Array.from({ length: frames }, (_, f) => {
    const row = new Uint8Array(264);
    const pitch = pitchOf(f);
    if (pitch !== null) row[Math.round(3 * (pitch - 21))] = 230;
    return row;
  });
}
const noOnsets = Array.from({ length: 200 }, () => new Array(88).fill(0));
const silence = new Float32Array(200 * 128);

describe('articulation from contours', () => {
  const note = { startFrame: 10, durationFrames: 80, pitchMidi: 64 };

  it('measures a bend and its release', () => {
    // Up a whole step from frame 30 to 40, back down from 70 to 80.
    const bend = (f: number) => 64 + 2 * Math.min(1, Math.max(0, (f - 30) / 10)) - 2 * Math.min(1, Math.max(0, (f - 70) / 10));
    const result = analyzeArticulation(note, 0, { onsets: noOnsets, contours: contours(200, bend), transients: silence });
    expect(result).toMatchObject({ bend: 2, release: true });
  });

  it('tells a slide into the note from a bend', () => {
    // Two semitones below for the first 3 frames only.
    const scoop = (f: number) => (f < 13 ? 62 + (f - 10) * 0.7 : 64);
    const result = analyzeArticulation(note, 0, { onsets: noOnsets, contours: contours(200, scoop), transients: silence });
    expect(result.bend).toBeUndefined();
    expect(result.slideIn).toBeLessThan(-1);
  });

  it('detects vibrato', () => {
    const wobble = (f: number) => 64 + 0.4 * Math.sin((2 * Math.PI * 5.5 * f) / 86.13);
    const result = analyzeArticulation(note, 0, { onsets: noOnsets, contours: contours(200, wobble), transients: silence });
    expect(result.vibrato).toBe(true);
    expect(result.bend).toBeUndefined();
  });

  it('follows a glide past the end of the note, but not a jump', () => {
    const glide = contours(200, (f) => (f < 90 ? 64 : f < 105 ? 64 + (f - 90) / 3 : 69));
    expect(followRidge(glide, note, 1)).toEqual({ to: expect.closeTo(5, 0), stepped: false });
    const jump = contours(200, (f) => (f < 90 ? 64 : 69));
    expect(followRidge(jump, note, 1).to).toBe(0);
  });

  it('tells a step to the next fret from a glide to it', () => {
    // A hammer-on a semitone up: the pitch is there from one frame to the next.
    const step = contours(200, (f) => (f < 92 ? 64 : 65));
    expect(followRidge(step, note, 1)).toEqual({ to: 0, stepped: true });
    // A bend of a semitone over about 70 ms.
    const bend = contours(200, (f) => (f < 90 ? 64 : f < 96 ? 64 + (f - 90) / 6 : 65));
    expect(followRidge(bend, note, 1)).toEqual({ to: expect.closeTo(1, 0), stepped: false });
  });

  it('recognizes a pluck in the audio', () => {
    const audio = new Float32Array(22050);
    for (let i = 11025; i < 11200; i++) audio[i] = Math.sin(i * 1.3) * 0.5;
    const envelope = transientEnvelope(audio);
    expect(pluckStrength(envelope, 0.5)).toBe(1);
    expect(pluckStrength(envelope, 0.2)).toBe(0);
  });
});

describe('mergeBends', () => {
  const note = (start: number, duration: number, pitch: number, extra = {}) => ({ start, duration, pitch, velocity: 0.8, ...extra });

  it('joins a picked note and its bent pitch, with the release', () => {
    const merged = mergeBends([
      note(0, 0.3, 64, { attack: 0.9, slideOut: 1.7 }),
      note(0.4, 0.5, 66, { attack: 0.1, slideOut: -1.8 }),
      note(0.95, 0.4, 64, { attack: 0.05 }),
    ]);
    expect(merged).toEqual([note(0, 1.35, 64, { attack: 0.9, bend: 2, bendAt: 0.4, release: true })]);
  });

  it('keeps picked notes and jumps without a glide', () => {
    const picked = [note(0, 0.3, 64, { attack: 0.9, slideOut: 2 }), note(0.3, 0.3, 66, { attack: 0.9 })];
    expect(mergeBends(picked)).toHaveLength(2);
    const hammer = [note(0, 0.3, 64, { attack: 0.9 }), note(0.3, 0.3, 66, { attack: 0 })];
    expect(mergeBends(hammer)).toHaveLength(2);
  });

  it('keeps the notes of a run played legato, however one seems to bend into the next', () => {
    // G A B C D in sixteenths (as heard in a classical piece): B to C sounds like a quick bend.
    const pair = [note(0.49, 0.08, 71, { attack: 0.18, slideOut: 1.3 }), note(0.62, 0.1, 72, { attack: 0, slideIn: -1 })];
    const run = [note(0, 0.3, 67, { attack: 0.7 }), note(0.3, 0.19, 69, { attack: 0.6 }), ...pair, note(0.75, 0.16, 74, { attack: 0.5 })];
    expect(mergeBends(run)).toEqual(run);
    // The same two notes alone, or held as a bend is: a bend.
    expect(mergeBends(pair)).toMatchObject([{ pitch: 71, bend: 1 }]);
    const held = [note(0.3, 0.19, 69, { attack: 0.6 }), pair[0], { ...pair[1], duration: 0.5 }];
    expect(mergeBends(held)).toMatchObject([{ pitch: 69 }, { pitch: 71, bend: 1 }]);
    // A glide up at the end of a short note of a run: no bend either.
    const glide = [note(0, 0.16, 65, { attack: 0.6 }), note(0.16, 0.26, 66, { attack: 0, slideOut: 1 })];
    expect(mergeBends(glide)[1].bend).toBeUndefined();
    expect(mergeBends([glide[1]])[0].bend).toBe(1);
  });

  it('keeps a slur a semitone up, left by a step, however the next note seems glided into', () => {
    const slur = [note(0, 0.3, 64, { attack: 0.9, stepOut: true }), note(0.3, 0.5, 65, { attack: 0, slideIn: -0.7 })];
    expect(mergeBends(slur)).toEqual(slur);
    const glideUp = [note(0, 0.3, 64, { attack: 0.9, slideOut: 1, stepOut: true })];
    expect(mergeBends(glideUp)[0].bend).toBeUndefined();
    // Seen only from the next note, a glide from two thirds of the way is a blurred slur; from the
    // note itself, a bend.
    const blurred = [note(0, 0.3, 64, { attack: 0.9 }), note(0.3, 0.5, 65, { attack: 0, slideIn: -0.7 })];
    expect(mergeBends(blurred)).toEqual(blurred);
    const bent = [note(0, 0.3, 64, { attack: 0.9 }), note(0.3, 0.5, 65, { attack: 0, slideIn: -1 })];
    expect(mergeBends(bent)).toMatchObject([{ pitch: 64, bend: 1 }]);
  });

  it('bends a note that glides up at its end, if it is long enough to hold a bend', () => {
    expect(mergeBends([note(0, 0.4, 64, { attack: 0.9, slideOut: 1 })])).toMatchObject([{ bend: 1 }]);
    expect(mergeBends([note(0, 0.12, 64, { attack: 0.9, slideOut: 1 })])[0].bend).toBeUndefined();
  });
});

describe('hammersFromBends', () => {
  const bass = { start: 0, duration: 2, pitch: 50, velocity: 0.6, attack: 0.9 };
  const bent = { start: 0.5, duration: 0.6, pitch: 57, velocity: 0.6, attack: 0.9, bend: 2, bendAt: 0.15 };

  it('reads a whole-tone rise over a ringing bass as a hammer-on', () => {
    const notes = hammersFromBends([bass, bent]);
    expect(notes).toHaveLength(3);
    expect(notes[1]).toMatchObject({ start: 0.5, duration: 0.15, pitch: 57 });
    expect(notes[1].bend).toBeUndefined();
    expect(notes[2]).toMatchObject({ start: 0.65, pitch: 59, attack: 0 });
    expect(notes.every((n) => n.bendAt === undefined)).toBe(true);
  });

  it('keeps bends in a single line, small bends, and bends released', () => {
    expect(hammersFromBends([bent])[0]).toMatchObject({ bend: 2 });
    expect(hammersFromBends([bass, { ...bent, bend: 1 }])[1]).toMatchObject({ bend: 1 });
    expect(hammersFromBends([bass, { ...bent, release: true }])[1]).toMatchObject({ bend: 2 });
  });
});

describe('measureVibrato', () => {
  /** A pitch course, frame by frame, from a function of the time in seconds. */
  const course = (seconds: number, at: (t: number) => number) =>
    Array.from({ length: Math.round(seconds * FRAMES_PER_SECOND) }, (_, k) => at(k / FRAMES_PER_SECOND));
  const wobble = (depth: number, rate: number, from = 0) => (t: number) => (t < from ? 0 : depth * Math.sin(2 * Math.PI * rate * (t - from)));
  let seed = 7;
  const noise = () => ((seed = (seed * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32 - 0.5) * 0.06;

  it('measures a vibrato where it is, after a still attack too', () => {
    expect(measureVibrato(course(1.5, wobble(0.25, 5.5)))).toMatchObject({ rate: expect.closeTo(5.5, 0) });
    expect(measureVibrato(course(1.5, wobble(0.3, 4, 0.5)))).toMatchObject({ rate: expect.closeTo(4, 0) });
    expect(measureVibrato(course(1.5, wobble(0.2, 7)))!.depth).toBeGreaterThan(0.15);
  });

  it('finds the vibrato on a bent note held at its height', () => {
    const bentThenShaken = (t: number) => Math.min(2, t * 8) + wobble(0.25, 5.5, 0.3)(t);
    expect(measureVibrato(course(1.6, bentThenShaken))).not.toBeNull();
  });

  it('finds none in a still note, a slow drift, jitter, or a wobble too small or too short', () => {
    expect(measureVibrato(course(1.5, () => 0))).toBeNull();
    expect(measureVibrato(course(1.5, (t) => 0.3 * Math.sin(2 * Math.PI * 1.2 * t)))).toBeNull();
    expect(measureVibrato(course(1.5, noise))).toBeNull();
    expect(measureVibrato(course(1.5, wobble(0.05, 5.5)))).toBeNull();
    expect(measureVibrato(course(0.25, wobble(0.3, 5.5)))).toBeNull();
    // Too fast for a hand: a beating or a trill between notes is not a vibrato.
    expect(measureVibrato(course(1.5, wobble(0.3, 14)))).toBeNull();
  });
});

describe('techniques in synthesized recordings', () => {
  const detect = async (notes: SynthNote[], seconds = 3) =>
    detectNotes(renderStrings(notes, seconds), { assets, minHz: 70, maxHz: 1400 });

  it('marks picked notes with a strong attack and legato notes with none', async () => {
    const picked = await detect([{ start: 0.3, duration: 0.5, pitch: 60 }, { start: 0.8, duration: 0.6, pitch: 62 }]);
    expect(picked.map((n) => n.pitch)).toEqual([60, 62]);
    expect(Math.min(...picked.map((n) => n.attack!))).toBeGreaterThan(0.6);

    const hammer = await detect([{ start: 0.3, duration: 1, pitch: 60, changes: [{ at: 0.4, pitch: 62 }] }]);
    expect(hammer.map((n) => n.pitch)).toEqual([60, 62]);
    expect(hammer[1].attack).toBeLessThan(0.3);
  });

  it('hears a hammer-on a semitone up as two notes, not a bend', async () => {
    for (const pitch of [47, 59]) {
      const slur = await detect([{ start: 0.3, duration: 1.2, pitch, changes: [{ at: 0.4, pitch: pitch + 1 }] }]);
      expect(slur.map((n) => [n.pitch, n.bend])).toEqual([
        [pitch, undefined],
        [pitch + 1, undefined],
      ]);
      expect(slur.every((n) => n.stepOut === undefined)).toBe(true);
    }
    // A bend of a semitone still is one.
    const [bend] = await detect([{ start: 0.3, duration: 1.2, pitch: 59, changes: [{ at: 0.3, pitch: 60, glide: 0.1 }] }]);
    expect(bend).toMatchObject({ pitch: 59, bend: 1 });
  });

  it('detects bends, releases and vibrato', async () => {
    const [bend] = await detect([{ start: 0.3, duration: 1.5, pitch: 64, changes: [{ at: 0.25, pitch: 66, glide: 0.2 }] }]);
    expect(bend).toMatchObject({ pitch: 64, bend: 2 });
    const [release] = await detect([
      { start: 0.3, duration: 1.6, pitch: 64, changes: [{ at: 0.2, pitch: 66, glide: 0.2 }, { at: 0.9, pitch: 64, glide: 0.2 }] },
    ]);
    expect(release).toMatchObject({ pitch: 64, bend: 2, release: true });
    const vibrato = await detect([{ start: 0.3, duration: 1.5, pitch: 64, vibrato: 0.35 }]);
    expect(vibrato).toHaveLength(1);
    expect(vibrato[0].vibrato).toBe(true);
  });

  it('finds a gentle vibrato, and a bent note shaken at its height, but none on a still note', async () => {
    const [gentle] = await detect([{ start: 0.3, duration: 1.5, pitch: 64, vibrato: 0.2 }]);
    expect(gentle.vibrato).toBe(true);
    const [still] = await detect([{ start: 0.3, duration: 1.5, pitch: 64 }]);
    expect(still.vibrato).toBeFalsy();
    const [bentShaken] = await detect([{ start: 0.3, duration: 1.8, pitch: 64, vibrato: 0.25, changes: [{ at: 0.25, pitch: 66, glide: 0.2 }] }]);
    expect(bentShaken).toMatchObject({ pitch: 64, bend: 2, vibrato: true });
  });
});

describe('techniques from audio to tab', () => {
  it('writes a hammer-on and a bend in a synthesized lick', async () => {
    const { arrange } = await import('../../renderer/src/lib/music/arrange');
    const { INSTRUMENTS } = await import('../../shared/instruments');
    const guitar = INSTRUMENTS.guitar;
    // At 120 BPM: picked D4, E4, G4; A4 hammered from G4; picked B4 bent a whole step.
    const notes = await detectNotes(
      renderStrings(
        [
          { start: 0.5, duration: 0.5, pitch: 62 },
          { start: 1, duration: 0.5, pitch: 64 },
          { start: 1.5, duration: 1, pitch: 67, changes: [{ at: 0.5, pitch: 69 }] },
          { start: 2.5, duration: 1.5, pitch: 71, changes: [{ at: 0.25, pitch: 73, glide: 0.2 }] },
        ],
        4.5,
      ),
      { assets, minHz: guitar.minHz, maxHz: guitar.maxHz },
    );
    const arrangement = arrange(notes, { tuning: guitar.tunings[0].strings, frets: guitar.frets, bpm: 120, offset: 0.5 });
    const placed = arrangement.bars.flat().flatMap((b) => b.notes.filter((n) => !n.tied));
    expect(placed.map((n) => n.pitch)).toEqual([62, 64, 67, 69, 71]);
    expect(placed[2].techniques?.hammer).toBe(true);
    expect(placed[2].string).toBe(placed[3].string);
    expect(placed[4].techniques?.bend).toBe(2);
    expect(placed.slice(0, 2).every((n) => !n.techniques)).toBe(true);
  });
});
