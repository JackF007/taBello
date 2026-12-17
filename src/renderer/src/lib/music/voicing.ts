// Chord diagrams: a standard, playable shape for a chord on any tuning, the way chord charts show
// them — lowest position first, as many strings as sensible, the bass (root or slash note) on the
// lowest sounding string, at most four fingers (a barre counts as one).

export interface VoicingRequest {
  /** Root pitch class and the chord's intervals from it (e.g. [0, 3, 7] for minor). */
  root: number;
  intervals: number[];
  /** Pitch class that must be the lowest sounding note (root or slash bass); -1 for none (ukulele). */
  bass: number;
  /** Open strings in physical order, lowest string first (capo not included). */
  tuning: number[];
  frets: number;
}

const pc = (pitch: number) => ((pitch % 12) + 12) % 12;

/** Frets from the lowest string up, null for a muted string; null when no playable shape exists. */
export function chordVoicing({ root, intervals, bass, tuning, frets }: VoicingRequest): (number | null)[] | null {
  const chordTones = intervals.map((i) => (root + i) % 12);
  // A slash bass outside the chord (the D of Em/D) is played too, under it.
  const tones = bass >= 0 && !chordTones.includes(bass) ? [...chordTones, bass] : chordTones;
  // Every tone must be heard except the perfect fifth, which chord shapes often leave out.
  const fifth = intervals.includes(7) ? (root + 7) % 12 : -1;
  const required = tones.filter((t) => t !== fifth);
  let best: { frets: (number | null)[]; score: number } | null = null;

  for (let position = 0; position <= Math.min(9, frets - 3); position++) {
    // Each string: muted, open, or a fret within the hand's four-fret window.
    const options = tuning.map((open) => {
      const choices: (number | null)[] = [null];
      if (tones.includes(pc(open))) choices.push(0);
      for (let fret = Math.max(1, position); fret <= position + 3 && fret <= frets; fret++) {
        if (tones.includes(pc(open + fret))) choices.push(fret);
      }
      return choices;
    });
    const shape: (number | null)[] = new Array(tuning.length).fill(null);
    const visit = (string: number) => {
      if (string < tuning.length) {
        for (const choice of options[string]) {
          shape[string] = choice;
          visit(string + 1);
        }
        shape[string] = null;
        return;
      }
      const sounding = shape.map((f, s) => (f === null ? null : tuning[s] + f));
      const lowest = sounding.findIndex((p) => p !== null);
      if (lowest < 0) return;
      const lowestPitch = Math.min(...sounding.filter((p): p is number => p !== null));
      if (bass >= 0 && pc(lowestPitch) !== bass) return;
      const heard = new Set(sounding.filter((p): p is number => p !== null).map(pc));
      for (const tone of required) if (!heard.has(tone)) return;
      // Fingers: fretted notes, minus a barre at the lowest fret.
      const fretted = shape.filter((f): f is number => f !== null && f > 0);
      const lowestFret = fretted.length ? Math.min(...fretted) : 0;
      const atLowest = fretted.filter((f) => f === lowestFret).length;
      // Up to four fretted notes take a finger each; more need a barre at the lowest fret (one
      // finger across the strings), under which no string can ring open.
      if (fretted.length > 4) {
        if (atLowest < 2 || fretted.length - (atLowest - 1) > 4) return;
        const first = shape.indexOf(lowestFret);
        const last = shape.lastIndexOf(lowestFret);
        if (shape.slice(first, last + 1).some((f) => f === 0)) return;
      }
      const strings = sounding.filter((p) => p !== null).length;
      // Strings muted above the bass (the hand would have to damp them while strumming).
      const muted = sounding.slice(lowest).filter((p) => p === null).length;
      const opens = shape.filter((f) => f === 0).length;
      // More strings, low on the neck, a compact hand, open strings, and the fifth.
      const highestFret = fretted.length ? Math.max(...fretted) : 0;
      const span = fretted.length ? highestFret - lowestFret : 0;
      // Open strings mixed with notes high on the neck make unfamiliar shapes; charts show barres there.
      const mixed = opens > 0 && highestFret >= 4 ? 1.5 : 0;
      const score = strings * 2 - muted * 2.5 - highestFret * 0.8 - span * 0.5 + opens * 0.3 - mixed + (heard.has(fifth) ? 1 : 0);
      if (!best || score > best.score) best = { frets: [...shape], score };
    };
    visit(0);
  }
  return (best as { frets: (number | null)[] } | null)?.frets ?? null;
}

/** A known chord shape found in notes struck together: its name and where it is played. */
export interface MatchedVoicing {
  /** e.g. "open C", "barre at 5". */
  name: string;
  /** Frets from the lowest string up, null for a string not played. */
  frets: (number | null)[];
}

const STANDARD = [40, 45, 50, 55, 59, 64];

// The shapes of chord charts, in standard tuning: open chords, and the two movable barre shapes
// (on the 6th and on the 5th string), moved along the neck.
const OPEN_SHAPES: Record<string, (number | null)[]> = {
  C: [null, 3, 2, 0, 1, 0],
  A: [null, 0, 2, 2, 2, 0],
  G: [3, 2, 0, 0, 0, 3],
  E: [0, 2, 2, 1, 0, 0],
  D: [null, null, 0, 2, 3, 2],
  Am: [null, 0, 2, 2, 1, 0],
  Em: [0, 2, 2, 0, 0, 0],
  Dm: [null, null, 0, 2, 3, 1],
  A7: [null, 0, 2, 0, 2, 0],
  E7: [0, 2, 0, 1, 0, 0],
  D7: [null, null, 0, 2, 1, 2],
  G7: [3, 2, 0, 0, 0, 1],
  C7: [null, 3, 2, 3, 1, 0],
  B7: [null, 2, 1, 2, 0, 2],
  Am7: [null, 0, 2, 0, 1, 0],
  Em7: [0, 2, 0, 0, 0, 0],
  Dm7: [null, null, 0, 2, 1, 1],
  Cmaj7: [null, 3, 2, 0, 0, 0],
  Fmaj7: [null, null, 3, 2, 1, 0],
  F: [1, 3, 3, 2, 1, 1],
};
const BARRE_SHAPES: (number | null)[][] = [
  [0, 2, 2, 1, 0, 0],
  [0, 2, 2, 0, 0, 0],
  [0, 2, 0, 1, 0, 0],
  [0, 2, 0, 0, 0, 0],
  [null, 0, 2, 2, 2, 0],
  [null, 0, 2, 2, 1, 0],
  [null, 0, 2, 0, 2, 0],
  [null, 0, 2, 0, 1, 0],
];

/**
 * The chart shape that plays these pitches (struck together), if one does: every pitch is a note of
 * the shape, on its string, and they are at least three and most of the shape (a strum can miss a
 * string or two). Open shapes first, then barres low on the neck. Standard tuning only.
 */
export function matchVoicing(pitches: number[], tuning: number[], frets: number): MatchedVoicing | null {
  if (tuning.length !== 6 || tuning.some((p, i) => p !== STANDARD[i])) return null;
  const wanted = [...new Set(pitches)];
  if (wanted.length < 3) return null;
  const fits = (shape: (number | null)[]) => {
    const sounding = shape.map((f, s) => (f === null ? null : tuning[s] + f));
    const played = sounding.filter((p): p is number => p !== null);
    if (shape.some((f) => f !== null && f > frets)) return false;
    // Each pitch once in the shape (so its string is known), and most of the shape heard.
    return wanted.every((p) => played.filter((q) => q === p).length === 1) && wanted.length >= Math.ceil(played.length * 0.6);
  };
  for (const [name, shape] of Object.entries(OPEN_SHAPES)) if (fits(shape)) return { name: `open ${name}`, frets: shape };
  for (let barre = 1; barre <= 12; barre++) {
    for (const shape of BARRE_SHAPES) {
      const moved = shape.map((f) => (f === null ? null : f + barre));
      if (fits(moved)) return { name: `barre at ${barre}`, frets: moved };
    }
  }
  return null;
}
