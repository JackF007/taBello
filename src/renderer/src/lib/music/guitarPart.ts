// Another instrument's part written for guitar (a violin line, a piano part): its notes moved by
// octaves onto the neck, and its chords thinned to what six strings and one hand can play.
import type { NoteEvent, TrackId } from '../../../../shared/ipc';

/** Notes starting within this time of each other are played together. */
const TOGETHER = 0.04;
/** Widest span of one chord a hand covers, in semitones (about a 4-fret stretch across 6 strings). */
const MAX_SPAN = 24;

/** Moves a pitch by octaves between the lowest open string and the highest fret. */
function onNeck(pitch: number, lowest: number, highest: number): number {
  while (pitch < lowest) pitch += 12;
  while (pitch > highest) pitch -= 12;
  return pitch;
}

/**
 * The notes of another part, playable on the given neck: each moved by octaves into its range, and
 * where more notes are struck together than there are strings (or they spread wider than a hand),
 * the top and the bottom are kept, and the inner notes dropped until it fits.
 */
export function asGuitarPart(notes: NoteEvent[], tuning: number[], frets: number): NoteEvent[] {
  const lowest = Math.min(...tuning);
  const highest = Math.max(...tuning) + frets;
  const moved = notes.map((n) => ({ ...n, pitch: onNeck(n.pitch, lowest, highest) })).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const out: NoteEvent[] = [];
  for (let i = 0; i < moved.length; ) {
    let j = i + 1;
    while (j < moved.length && moved[j].start - moved[i].start < TOGETHER) j++;
    // One note per pitch (octaves folded together are the same note).
    const group = [...new Map(moved.slice(i, j).map((n) => [n.pitch, n])).values()].sort((a, b) => a.pitch - b.pitch);
    // The bottom moves up an octave while the chord spreads wider than a hand.
    while (group.length > 1 && group.at(-1)!.pitch - group[0].pitch > MAX_SPAN) {
      const bottom = group.shift()!;
      const up = { ...bottom, pitch: bottom.pitch + 12 };
      if (up.pitch <= highest && !group.some((n) => n.pitch === up.pitch)) {
        group.push(up);
        group.sort((a, b) => a.pitch - b.pitch);
      }
    }
    // Top and bottom kept; the quietest inner notes go first.
    while (group.length > tuning.length) {
      const inner = group.slice(1, -1).reduce((q, n) => (n.velocity < q.velocity ? n : q));
      group.splice(group.indexOf(inner), 1);
    }
    out.push(...group);
    i = j;
  }
  return out;
}

/**
 * A part written on a staff alone (piano, voice, a violin): the arrangement still places its notes
 * on "strings", here six an octave apart with two octaves each, so any pitch has a place; only the
 * staff is shown.
 */
export const STAFF_TUNING = [24, 36, 48, 60, 72, 84];
export const STAFF_FRETS = 24;

/** General MIDI sounds for parts written on a staff (alphaTex names). */
export const STAFF_SOUNDS: Partial<Record<TrackId, string>> = { piano: 'acousticgrandpiano', bowed: 'violin', vocals: 'choiraahs', other: 'stringensemble1' };

/** Restore missing attacks in an existing draft. Repeating the operation keeps duration and fingering edits. */
export function rejoinPart(main: NoteEvent[], part: NoteEvent[]) {
  const keys = new Set(main.map(n => n.pitch + '/' + n.start));
  const missing = part.filter(n => !keys.has(n.pitch + '/' + n.start));
  return missing.length ? [...main, ...missing].sort((a,b) => a.start - b.start || a.pitch - b.pitch) : main;
}
