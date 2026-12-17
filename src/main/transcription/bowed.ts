// Bowed or plucked: a guitar string, once plucked, is loudest at once and then dies away; a bowed
// string (a violin, a cello) swells into its note. No separation model has a part for the violin
// (htdemucs_6s puts it in its guitar part), so the notes of a duet are told apart one by one.
//
// For each note, the energy at its fundamental and second harmonic is followed in 46 ms windows
// every 10 ms. A note is bowed when it takes 80 ms or more to come within 3 dB of its peak, and
// rises 6 dB or more after its first 20 ms, and is not struck with other notes (a chord). Measured
// on real recordings (before the chord rule): 1.8% of GuitarSet's plucked notes pass (false alarms),
// 57% of NSynth's acoustic string notes, and on a violin and guitar duet 2.4% of the guitar-only
// introduction against 12.5% of a passage with the violin. This catches few of a violin's notes:
// fast passages, with no swell, stay with the guitar.
import type { NoteEvent } from '../../shared/ipc';

const WINDOW_SECONDS = 0.046;
const HOP_SECONDS = 0.01;
/** Time to come within 3 dB of the peak, and rise after the first 20 ms, for a bowed note. */
const BOWED_ATTACK_SECONDS = 0.08;
const BOWED_RISE_DB = 6;
/**
 * Below this share of the notes (and count), the bowed ones are taken for false alarms of a guitar
 * recording and stay in it: there is no second instrument to write.
 */
const MIN_BOWED_SHARE = 0.05;
const MIN_BOWED_NOTES = 20;
/**
 * Notes starting within this time of another are struck together: a chord. A violin plays one note
 * at a time, whereas a strummed guitar's chord can bloom like a bowed note (on GuitarSet's strummed
 * rock accompaniments, most notes taken for bowed were in chords).
 */
const TOGETHER_SECONDS = 0.04;

/** The note's energy (dB) at its fundamental and octave, from 50 ms before it to its end. */
function envelope(audio: Float32Array, sampleRate: number, note: NoteEvent): { times: number[]; levels: number[] } {
  const f0 = 440 * 2 ** ((note.pitch - 69) / 12);
  const win = Math.round(sampleRate * WINDOW_SECONDS);
  const hop = Math.round(sampleRate * HOP_SECONDS);
  const from = Math.max(0, Math.round((note.start - 0.05) * sampleRate));
  const to = Math.min(audio.length, Math.round((note.start + note.duration) * sampleRate) + win);
  // Hann-windowed complex sinusoids at the two harmonics (a two-bin DFT).
  const basis = [1, 2].map((h) => {
    const cos = new Float32Array(win);
    const sin = new Float32Array(win);
    for (let i = 0; i < win; i++) {
      const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (win - 1));
      const phase = (2 * Math.PI * f0 * h * i) / sampleRate;
      cos[i] = w * Math.cos(phase);
      sin[i] = w * Math.sin(phase);
    }
    return { cos, sin };
  });
  const times: number[] = [];
  const levels: number[] = [];
  for (let at = from; at + win <= to; at += hop) {
    let energy = 0;
    for (const { cos, sin } of basis) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < win; i++) {
        re += audio[at + i] * cos[i];
        im += audio[at + i] * sin[i];
      }
      energy += re * re + im * im;
    }
    times.push((at + win / 2) / sampleRate - note.start);
    levels.push(10 * Math.log10(energy + 1e-12));
  }
  return { times, levels };
}

/** Whether a note swells in as a bowed string does (see the top of this file). */
export function isBowed(audio: Float32Array, sampleRate: number, note: NoteEvent): boolean {
  const { times, levels } = envelope(audio, sampleRate, note);
  const inside = times.map((t, i) => ({ t, level: levels[i] })).filter(({ t }) => t >= -0.03 && t <= note.duration);
  if (inside.length < 4) return false;
  const peak = Math.max(...inside.map((p) => p.level));
  const first = inside[0].t;
  const near = inside.find((p) => p.level >= peak - 3)!;
  const attack = near.t - Math.max(0, first);
  const early = inside.filter((p) => p.t <= 0.02).map((p) => p.level);
  const rise = peak - (early.length ? Math.max(...early) : inside[0].level);
  return attack >= BOWED_ATTACK_SECONDS && rise >= BOWED_RISE_DB;
}

/**
 * Splits a guitar transcription into its plucked notes and the bowed ones (a violin playing with
 * it). When too few notes are bowed to be a second instrument, every note stays plucked.
 */
export function splitBowed(audio: Float32Array, sampleRate: number, notes: NoteEvent[]): { plucked: NoteEvent[]; bowed: NoteEvent[] } {
  const order = [...notes].sort((a, b) => a.start - b.start);
  const alone = new Set(
    order.filter((note, i) => (i === 0 || note.start - order[i - 1].start >= TOGETHER_SECONDS) && (i === order.length - 1 || order[i + 1].start - note.start >= TOGETHER_SECONDS)),
  );
  const bowed = new Set(notes.filter((note) => alone.has(note) && isBowed(audio, sampleRate, note)));
  if (bowed.size < MIN_BOWED_NOTES || bowed.size < notes.length * MIN_BOWED_SHARE) return { plucked: notes, bowed: [] };
  return { plucked: notes.filter((n) => !bowed.has(n)), bowed: notes.filter((n) => bowed.has(n)) };
}
