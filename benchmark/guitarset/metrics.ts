// Note-level transcription metrics (as mir_eval's onset-only note F-measure) and tab metrics.
import type { NoteEvent } from '../../src/shared/ipc';
import { meterTicks, type Arrangement, type PlacedNote, type TabBeat } from '../../src/renderer/src/lib/music/arrange';
import type { ReferenceChord, ReferenceNote } from './jams';

/** Pairs (reference index, estimate index) of notes with the same pitch and onsets within the tolerance. */
export function matchNotes(reference: NoteEvent[], estimate: NoteEvent[], tolerance = 0.05): [number, number][] {
  const candidates: { r: number; e: number; distance: number }[] = [];
  reference.forEach((ref, r) => {
    estimate.forEach((est, e) => {
      const distance = Math.abs(ref.start - est.start);
      if (ref.pitch === est.pitch && distance <= tolerance) candidates.push({ r, e, distance });
    });
  });
  // Greedy by distance: close to the optimal one-to-one matching for well-separated notes.
  candidates.sort((a, b) => a.distance - b.distance);
  const usedR = new Set<number>();
  const usedE = new Set<number>();
  const matches: [number, number][] = [];
  for (const { r, e } of candidates) {
    if (usedR.has(r) || usedE.has(e)) continue;
    usedR.add(r);
    usedE.add(e);
    matches.push([r, e]);
  }
  return matches;
}

export interface Scores {
  precision: number;
  recall: number;
  f1: number;
}

export function noteScores(referenceCount: number, estimateCount: number, matchCount: number): Scores {
  const precision = estimateCount === 0 ? 0 : matchCount / estimateCount;
  const recall = referenceCount === 0 ? 0 : matchCount / referenceCount;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1 };
}

/**
 * Of the correctly detected notes, the share placed on the string the guitarist used.
 * `matches` pairs reference notes with the notes the arrangement was made from.
 */
export function stringAccuracy(reference: ReferenceNote[], arrangement: Arrangement, matches: [number, number][]): number {
  const placedBySource = new Map<number, PlacedNote>();
  const voices = arrangement.bass ? [arrangement.bars, arrangement.bass] : [arrangement.bars];
  for (const bars of voices) {
    for (const beat of bars.flat()) {
      for (const note of beat.notes) {
        if (!note.tied) for (const source of note.sources) placedBySource.set(source, note);
      }
    }
  }
  const placed = matches.filter(([, e]) => placedBySource.has(e));
  if (placed.length === 0) return 0;
  return placed.filter(([r, e]) => placedBySource.get(e)!.string === reference[r].string).length / placed.length;
}

/**
 * How many detected notes each labelled note became: detected notes of the same pitch overlapping
 * it, averaged over the labelled notes that were detected at all. 1 is one note for one note; a
 * held note heard as three gives 3.
 */
export function fragmentation(reference: NoteEvent[], estimate: NoteEvent[]): number {
  let detected = 0;
  let pieces = 0;
  for (const ref of reference) {
    const end = ref.start + ref.duration;
    const overlapping = estimate.filter((est) => est.pitch === ref.pitch && est.start < end && est.start + est.duration > ref.start).length;
    if (overlapping === 0) continue;
    detected++;
    pieces += overlapping;
  }
  return detected === 0 ? 0 : pieces / detected;
}

/**
 * Note scores where a note must also end in time (as mir_eval's note F-measure with offsets): the
 * onset within 50 ms and the end within 20% of the labelled length, or 50 ms if that is more.
 */
export function offsetScores(reference: NoteEvent[], estimate: NoteEvent[]): Scores {
  const candidates: { r: number; e: number; distance: number }[] = [];
  reference.forEach((ref, r) => {
    const tolerance = Math.max(0.05, 0.2 * ref.duration);
    estimate.forEach((est, e) => {
      const distance = Math.abs(ref.start - est.start);
      const endDistance = Math.abs(ref.start + ref.duration - (est.start + est.duration));
      if (ref.pitch === est.pitch && distance <= 0.05 && endDistance <= tolerance) candidates.push({ r, e, distance });
    });
  });
  candidates.sort((a, b) => a.distance - b.distance);
  const usedR = new Set<number>();
  const usedE = new Set<number>();
  for (const { r, e } of candidates) {
    if (usedR.has(r) || usedE.has(e)) continue;
    usedR.add(r);
    usedE.add(e);
  }
  return noteScores(reference.length, estimate.length, usedR.size);
}

export type UnmatchedKind = 'restart' | 'neighbour' | 'overtone' | 'noise';

/**
 * Why a detected note matches no labelled note, judged from the labelled notes sounding when it
 * starts: the same pitch still ringing (a held note heard again), a pitch 1–2 semitones from one
 * (woken by it), an overtone of one (octave, twelfth, two octaves), or none of these.
 */
export function unmatchedKinds(reference: NoteEvent[], estimate: NoteEvent[], matches: [number, number][]): Record<UnmatchedKind, number> {
  const matched = new Set(matches.map(([, e]) => e));
  const counts: Record<UnmatchedKind, number> = { restart: 0, neighbour: 0, overtone: 0, noise: 0 };
  estimate.forEach((est, e) => {
    if (matched.has(e)) return;
    const sounding = reference.filter((ref) => ref.start <= est.start + 0.05 && est.start < ref.start + ref.duration);
    const gaps = sounding.map((ref) => est.pitch - ref.pitch);
    if (sounding.some((ref) => ref.pitch === est.pitch && ref.start < est.start - 0.05)) counts.restart++;
    else if (gaps.some((gap) => Math.abs(gap) === 1 || Math.abs(gap) === 2)) counts.neighbour++;
    else if (gaps.some((gap) => gap === 12 || gap === 19 || gap === 24)) counts.overtone++;
    else counts.noise++;
  });
  return counts;
}

/** Where each written note starts, in seconds, by the index of the detected note it came from. */
export function writtenTimes(arrangement: Arrangement): Map<number, number> {
  const ticks = meterTicks(arrangement.meter);
  const beatTicks = (beat: TabBeat) => (48 / beat.value) * (beat.dotted ? 1.5 : 1) * (beat.tuplet ? 2 / 3 : 1);
  const times = new Map<number, number>();
  const voices = arrangement.bass ? [arrangement.bars, arrangement.bass] : [arrangement.bars];
  for (const bars of voices) {
    bars.forEach((beats, bar) => {
      const from = arrangement.barTimes[bar];
      const to = arrangement.barTimes[bar + 1] ?? from;
      // A pickup bar is shorter: its beats end where bar 2 starts.
      const barTicks = bar === 0 ? ticks.bar - arrangement.pickup : ticks.bar;
      let tick = 0;
      for (const beat of beats) {
        const time = from + ((to - from) * tick) / barTicks;
        for (const note of beat.notes) if (!note.tied) for (const source of note.sources) if (!times.has(source)) times.set(source, time);
        tick += beatTicks(beat);
      }
    });
  }
  return times;
}

/** The median gap, in seconds, between where matched notes are written and where they were played. */
export function rhythmError(reference: NoteEvent[], arrangement: Arrangement, matches: [number, number][]): number {
  const times = writtenTimes(arrangement);
  const gaps = matches.filter(([, e]) => times.has(e)).map(([r, e]) => Math.abs(times.get(e)! - reference[r].start));
  if (gaps.length === 0) return 0;
  gaps.sort((a, b) => a - b);
  const mid = gaps.length >> 1;
  return gaps.length % 2 ? gaps[mid] : (gaps[mid - 1] + gaps[mid]) / 2;
}

const NOTE_CLASSES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** Root pitch class and family (major, minor, diminished, other) of a chord name, or null for none. */
export function chordFamily(name: string): { root: number; family: 'maj' | 'min' | 'dim' | 'other' } | null {
  const match = /^([A-G])([#♯b♭]?)(.*)$/.exec(name.trim());
  if (!match) return null;
  const root = (NOTE_CLASSES[match[1]] + (/[#♯]/.test(match[2]) ? 1 : /[b♭]/.test(match[2]) ? -1 : 0) + 12) % 12;
  // GuitarSet writes A:min7, G:7, B:hdim7; TaBello writes Am7, G7, Bm7♭5 (slash bass ignored).
  const quality = match[3].replace(/^:/, '').split('/')[0];
  if (/^(hdim|dim|°|m7♭5|m7b5)/.test(quality)) return { root, family: 'dim' };
  if (/^(min|m(?!aj))/.test(quality)) return { root, family: 'min' };
  if (/^(sus|aug|\+)/.test(quality)) return { root, family: 'other' };
  // (A lead sheet's maj, 7, maj7, 6 and TaBello's plain, 7, maj7, 6, add9 are all major-family.)
  return { root, family: 'maj' };
}

/**
 * On each written beat, whether the chord named there (the last name written at or before it) has
 * the root and family of the chord labelled at that time. Beats labelled "no chord" are skipped.
 */
export function chordAccuracy(chords: ReferenceChord[], arrangement: Arrangement, labels: ({ name: string } | null)[][]): number {
  const ticks = meterTicks(arrangement.meter);
  const beatTicks = (beat: TabBeat) => (48 / beat.value) * (beat.dotted ? 1.5 : 1) * (beat.tuplet ? 2 / 3 : 1);
  let current: string | null = null;
  let checked = 0;
  let right = 0;
  arrangement.bars.forEach((beats, bar) => {
    const from = arrangement.barTimes[bar];
    const to = arrangement.barTimes[bar + 1] ?? from;
    const barTicks = bar === 0 ? ticks.bar - arrangement.pickup : ticks.bar;
    let tick = 0;
    beats.forEach((beat, i) => {
      current = labels[bar]?.[i]?.name ?? current;
      const time = from + ((to - from) * tick) / barTicks;
      tick += beatTicks(beat);
      const labelled = chords.find((chord) => chord.start <= time && time < chord.end);
      const truth = labelled ? chordFamily(labelled.label) : null;
      if (!truth) return;
      checked++;
      const written = current ? chordFamily(current) : null;
      if (written && written.root === truth.root && written.family === truth.family) right++;
    });
  });
  return checked === 0 ? 0 : right / checked;
}
