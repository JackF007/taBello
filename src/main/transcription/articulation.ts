// How each note was played, from Basic Pitch's onset activations and pitch contours:
// attack strength (picked or legato), bends, slides into/out of the note, and vibrato.
import type { NoteEvent } from '../../shared/ipc';

/** Basic Pitch frame rate (22050 Hz / 256-sample hop). */
export const FRAMES_PER_SECOND = 22050 / 256;
/** Contour bins per semitone; bin 0 is A0 (MIDI 21). */
const BINS_PER_SEMITONE = 3;
/** How far from the note's pitch the contour is followed (3 semitones). */
const TOLERANCE_BINS = 9;
/** Contours are stored as bytes (activation × 255); frames below this have no clear pitch. */
const MIN_CONTOUR = 0.3 * 255;
/**
 * Smallest glide recorded, in semitones. Fast slides fade from the contours after half a
 * semitone or so; whether a glide is a slide is decided with the neighbouring notes (see arrange).
 */
const MIN_GLIDE = 0.5;
/** Shortest note that can carry a bend. */
const MIN_BEND_SECONDS = 0.15;
/**
 * A run (a scale, a chromatic line): its notes are short and follow each other by steps. A "bend"
 * this short among them is two notes of the run played legato, not a bend: a bend is held.
 */
const RUN_NOTE_SECONDS = 0.4;

export interface FrameNote {
  startFrame: number;
  durationFrames: number;
  pitchMidi: number;
}

export type Articulation = Pick<NoteEvent, 'attack' | 'onset' | 'bend' | 'bendAt' | 'release' | 'slideIn' | 'slideOut' | 'stepOut' | 'vibrato'>;

export interface ArticulationContext {
  /** Basic Pitch onset activations, per frame and key. */
  onsets: number[][];
  /** Basic Pitch pitch contours, per frame (see packContour). */
  contours: Uint8Array[];
  /** High-frequency energy of the audio (see transientEnvelope). */
  transients: Float32Array;
}

/** Hop of the transient envelope, in samples at 22.05 kHz (≈ 5.8 ms). */
const TRANSIENT_HOP = 128;

/**
 * Energy of the audio's first difference (a gentle high-pass) per hop. Picking a string makes a
 * broadband click; hammer-ons, pull-offs, slides and bends change the pitch without one.
 */
export function transientEnvelope(audio: Float32Array): Float32Array {
  const out = new Float32Array(Math.ceil(audio.length / TRANSIENT_HOP));
  for (let i = 1; i < audio.length; i++) {
    const d = audio[i] - audio[i - 1];
    out[(i / TRANSIENT_HOP) | 0] += d * d;
  }
  return out;
}

/** How strongly the high-frequency energy jumps at this time, 0 (none) to 1 (a clear pluck). */
export function pluckStrength(transients: Float32Array, seconds: number): number {
  const hop = Math.round((seconds * 22050) / TRANSIENT_HOP);
  // Basic Pitch can place onsets a few tens of milliseconds late, so the click is searched for
  // from 60 ms before the onset, against the background before that.
  const before = Array.from(transients.subarray(Math.max(0, hop - 26), Math.max(0, hop - 10)));
  const after = Math.max(...Array.from(transients.subarray(Math.max(0, hop - 10), hop + 5)), 0);
  const floor = before.length > 0 ? median(before) : 0;
  const ratio = after / (floor + 1e-7);
  // Twice the background energy is nothing special; sixteen times is a pick attack.
  return Math.min(1, Math.max(0, (Math.log2(ratio) - 1) / 3));
}

/** Quantizes a contour row (activations 0..1) to bytes, which is plenty and saves memory. */
export function packContour(row: number[]): Uint8Array {
  return Uint8Array.from(row, (v) => Math.round(Math.min(1, Math.max(0, v)) * 255));
}

/**
 * Pitch deviation of a note from its nominal pitch, in semitones, frame by frame (null where the
 * contour is too weak). The pitch is followed continuously from the note's own bin, at most 2 bins
 * (⅔ semitone) per frame, so it cannot jump to another note of a chord; bends are slower than that.
 */
export function pitchDeviation(contours: Uint8Array[], note: FrameNote, fine = false): (number | null)[] {
  const center = BINS_PER_SEMITONE * (note.pitchMidi - 21);
  const out: (number | null)[] = [];
  let bin: number | null = null;
  for (let f = note.startFrame; f < note.startFrame + note.durationFrames; f++) {
    const row = contours[f];
    if (!row) {
      out.push(null);
      continue;
    }
    let best = -1;
    let bestBin: number = bin ?? center;
    if (bin === null) {
      // Until the pitch is found: the strongest bin near the note, favouring its nominal pitch (a note
      // can start a little off, e.g. slid into).
      for (let b = Math.max(0, center - TOLERANCE_BINS); b <= Math.min(row.length - 1, center + TOLERANCE_BINS); b++) {
        const weighted = row[b] * Math.exp(-((b - center) ** 2) / (2 * 6 ** 2));
        if (weighted > best) [best, bestBin] = [weighted, b];
      }
      best = row[bestBin];
    } else {
      for (let b = Math.max(center - TOLERANCE_BINS, bin - 2); b <= Math.min(row.length - 1, center + TOLERANCE_BINS, bin + 2); b++) {
        if (row[b] > best) [best, bestBin] = [row[b], b];
      }
    }
    if (best >= MIN_CONTOUR) {
      bin = bestBin;
      // Between bins: the peak of a parabola through the strongest bin and its neighbours. The bins
      // are a third of a semitone apart, coarser than a gentle vibrato.
      const [left, right] = [row[bin - 1] ?? 0, row[bin + 1] ?? 0];
      const curve = left - 2 * row[bin] + right;
      const offset = fine && curve < 0 ? Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curve))) : 0;
      out.push((bin + offset - center) / BINS_PER_SEMITONE);
    } else {
      out.push(null);
    }
  }
  return out;
}

/**
 * Follows the note's pitch ridge in the contours past its end (or before its start), where Basic
 * Pitch no longer counts it as the same note: a slide or bend moves it continuously to another
 * pitch. Returns where the ridge ends up, in semitones from the note's pitch (`to`), and whether it
 * stepped off the note instead (`stepped`): still on it, then at once (from one frame to the next,
 * 12 ms) at another pitch, which it holds. That is a finger on another fret, hammered or pulled; a
 * bend or a slide moves through the pitches between. (`to` is then where it was before the step.)
 */
export function followRidge(contours: Uint8Array[], note: FrameNote, direction: 1 | -1, fromDeviation = 0): { to: number; stepped: boolean } {
  const center = BINS_PER_SEMITONE * (note.pitchMidi - 21);
  const from = center + Math.round(fromDeviation * BINS_PER_SEMITONE);
  let bin = from;
  let frame = direction === 1 ? note.startFrame + note.durationFrames - 1 : note.startFrame;
  const trail: number[] = [];
  // Only a continuous ridge counts: a jump to another pitch is a new note, not a glide. (A fast
  // slide fades the contour after its first steps, which is still enough to tell it apart.)
  for (let step = 0; step < 16; step++) {
    frame += direction;
    const row = contours[frame];
    if (!row) break;
    let best = -1;
    let bestBin = bin;
    for (let b = Math.max(0, bin - 3); b <= Math.min(row.length - 1, bin + 3); b++) {
      if (row[b] > best) [best, bestBin] = [row[b], b];
    }
    if (best < MIN_CONTOUR * 0.6) break;
    bin = bestBin;
    trail.push(bin);
  }
  const farthest = trail.reduce((far, b) => (Math.abs(b - center) > Math.abs(far - center) ? b : far), from);
  // A step: from where the note was (to a bin), by two bins (⅔ semitone) at least in one frame (three
  // from where the note was measured to end, which may lag behind a glide already under way), to a
  // pitch held for the next frames or where the ridge ends up (to a bin).
  const at = trail.findIndex((b, k) => {
    const before = k === 0 ? from : trail[k - 1];
    const held = trail.slice(k, k + 3);
    const stays = Math.abs(b - farthest) <= 1 || (held.length === 3 && held.every((h) => Math.abs(h - b) <= 1));
    return Math.abs(before - from) <= 1 && Math.abs(b - before) >= (k === 0 ? 3 : 2) && stays;
  });
  if (at >= 0) return { to: ((at === 0 ? from : trail[at - 1]) - center) / BINS_PER_SEMITONE, stepped: true };
  return { to: (farthest - center) / BINS_PER_SEMITONE, stepped: false };
}

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const round = (value: number, step: number) => Math.round(value / step) * step;

/** Slowest and fastest vibrato, in cycles per second (a slow, wide blues vibrato to a fast, nervous one). */
const VIBRATO_RATE = [3.5, 9] as const;
/** Smallest vibrato, in semitones either side of the note (peak). */
const VIBRATO_DEPTH = 0.1;
/** A vibrato lasts this many cycles at least. */
const VIBRATO_CYCLES = 2;
/** How even the half-cycles must be (standard deviation over mean): a vibrato is regular. */
const VIBRATO_EVENNESS = 0.45;

/**
 * Finds a vibrato in a note's pitch (semitones from the note, frame by frame): the pitch around its
 * slow course (a bend, a drift) wobbling regularly, fast enough and wide enough, for a few cycles.
 * Measured only where it wobbles, so an attack held still first does not hide it.
 */
export function measureVibrato(deviation: number[]): { rate: number; depth: number; cycles: number; evenness: number } | null {
  if (deviation.length < 12) return null;
  // The slow course: a running median over about a quarter of a second.
  const half = Math.round(FRAMES_PER_SECOND * 0.12);
  const wobble = deviation.map((v, k) => v - median(deviation.slice(Math.max(0, k - half), k + half + 1)));
  // Where it crosses the course, ignoring the jitter close to it.
  const crossings: number[] = [];
  let side = 0;
  wobble.forEach((v, k) => {
    if (Math.abs(v) < 0.02) return;
    const s = Math.sign(v);
    if (side !== 0 && s !== side) crossings.push(k);
    side = s;
  });
  if (crossings.length < 2) return null;
  const halves = crossings.slice(1).map((k, i) => k - crossings[i]);
  const mean = halves.reduce((a, b) => a + b, 0) / Math.max(halves.length, 1);
  const spread = Math.sqrt(halves.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(halves.length, 1));
  const span = wobble.slice(crossings[0], crossings[crossings.length - 1] + 1);
  const depth = Math.SQRT2 * Math.sqrt(span.reduce((a, v) => a + v * v, 0) / span.length);
  const measured = {
    rate: FRAMES_PER_SECOND / (2 * mean),
    depth,
    cycles: halves.length / 2,
    evenness: spread / mean,
  };
  const vibrato =
    measured.cycles >= VIBRATO_CYCLES &&
    measured.rate >= VIBRATO_RATE[0] &&
    measured.rate <= VIBRATO_RATE[1] &&
    measured.depth >= VIBRATO_DEPTH &&
    measured.evenness <= VIBRATO_EVENNESS;
  return vibrato ? measured : null;
}

export function analyzeArticulation(note: FrameNote, startSeconds: number, context: ArticulationContext): Articulation {
  const { onsets, contours, transients } = context;
  // Attack: the pick click in the audio. (Basic Pitch's onset activation is no help here: it fires on
  // any sudden pitch change, hammer-ons included, and stays low for a picked note that an overtone of
  // another string was already sounding.)
  const attack = pluckStrength(transients, startSeconds);
  // Basic Pitch's onset activation for this key: strong when the string starts sounding anew,
  // weak when Basic Pitch only inferred the note from its sustained energy.
  const key = note.pitchMidi - 21;
  let onset = 0;
  for (let f = Math.max(0, note.startFrame - 2); f <= note.startFrame + 2; f++) onset = Math.max(onset, onsets[f]?.[key] ?? 0);
  const result: Articulation = { attack: Number(attack.toFixed(3)), onset: Number(onset.toFixed(3)) };

  // Smoothed pitch deviation (median of 3) over the frames with a clear pitch.
  const raw = pitchDeviation(contours, note);
  const valid = raw.flatMap((v, i) => (v === null ? [] : [{ i, v }]));
  if (valid.length < 6) {
    const into = followRidge(contours, note, -1).to;
    const out = followRidge(contours, note, 1);
    if (Math.abs(into) >= MIN_GLIDE) result.slideIn = Number(into.toFixed(1));
    if (Math.abs(out.to) >= MIN_GLIDE) result.slideOut = Number(out.to.toFixed(1));
    if (out.stepped) result.stepOut = true;
    return result;
  }
  const dev = valid.map((_, k) => median(valid.slice(Math.max(0, k - 1), k + 2).map((p) => p.v)));
  const head = median(dev.slice(0, 3));
  const tail = median(dev.slice(-3));
  const body = median(dev.slice(Math.floor(dev.length / 4), Math.ceil((dev.length * 3) / 4)));

  // A quick glide at the start is a slide into the note; a slower rise is a bend.
  const peak = Math.max(...dev);
  const baseline = Math.max(0, head);
  const rise = peak - baseline;
  const reached = dev.findIndex((v) => v >= baseline + rise * 0.75);
  const sustained = dev.filter((v) => v >= peak - 0.25).length >= 3;
  // A bend takes time: a note too short to hold one is a glide of the pitch track.
  if (rise >= 0.75 && sustained && valid[reached].i > 5 && raw.length / FRAMES_PER_SECOND >= MIN_BEND_SECONDS) {
    result.bend = Math.min(3, round(rise, 0.5));
    result.bendAt = Number((valid[reached].i / FRAMES_PER_SECOND).toFixed(3));
    if (tail <= baseline + rise * 0.4 && reached < dev.length - 3) result.release = true;
  } else {
    // A glide into the note, inside it or just before it.
    const into = Math.abs(head - body) >= 0.75 ? head - body : followRidge(contours, note, -1, head).to - body;
    if (Math.abs(into) >= MIN_GLIDE) result.slideIn = Number(into.toFixed(1));
  }
  if (!result.release) {
    const ridge = Math.abs(tail - body) >= 0.75 ? null : followRidge(contours, note, 1, tail);
    const out = ridge ? ridge.to - body : tail - body;
    if (Math.abs(out) >= MIN_GLIDE) result.slideOut = Number(out.toFixed(1));
    if (ridge?.stepped) result.stepOut = true;
  }

  // Vibrato, also on a bent note held at its height: measured on the finer pitch.
  const fine = pitchDeviation(contours, note, true).filter((v): v is number => v !== null);
  const vibrato = measureVibrato(fine);
  if (vibrato) result.vibrato = true;
  return result;
}

/**
 * A bend that goes past the next semitone shows up as two notes: the picked note, then the bent
 * pitch starting right where it ends, without a new attack. Merges those back into one bent note,
 * along with a release back to the original pitch.
 */
export function mergeBends(notes: NoteEvent[]): NoteEvent[] {
  const sorted = notes.map((n) => ({ ...n })).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  const removed = new Set<NoteEvent>();
  const end = (n: NoteEvent) => n.start + n.duration;
  const weakAfter = (next: NoteEvent, previous: NoteEvent) =>
    next.attack !== undefined && previous.attack !== undefined && next.attack < 0.5 && next.attack < previous.attack * 0.7;
  // The glide between the two can fall outside both notes (up to ~150 ms for a slow bend).
  // Seen from the bent pitch, it comes from (nearly) the picked note: a slur blurred by the contours
  // seems to come from only two thirds of the way.
  const glidedFrom = (next: NoteEvent, previous: NoteEvent) => (next.slideIn ?? 0) <= -(next.pitch - previous.pitch) + 0.25;
  const follows = (next: NoteEvent, previous: NoteEvent) => next.start >= end(previous) - 0.05 && next.start <= end(previous) + 0.15;
  /** A short note a step away from `pitch`, played right before `at` (or right after it). */
  const runStep = (pitch: number, at: number, before: boolean, own: NoteEvent[]) =>
    sorted.some((o) => {
      const step = Math.abs(o.pitch - pitch);
      if (removed.has(o) || own.includes(o) || step < 1 || step > 3 || o.duration > RUN_NOTE_SECONDS) return false;
      return before ? Math.abs(end(o) - at) <= 0.08 && o.start < at - 0.03 : Math.abs(o.start - at) <= 0.08;
    });
  /** From `first` to the end of `last`: short, with a step of a run just before or just after it. */
  const inRun = (first: NoteEvent, last: NoteEvent) =>
    end(last) - first.start <= RUN_NOTE_SECONDS && (runStep(first.pitch, first.start, true, [first, last]) || runStep(last.pitch, end(last), false, [first, last]));

  for (const note of sorted) {
    // A note left by a step to the next one is a slur (hammer-on, pull-off), however it then sounds.
    if (removed.has(note) || note.attack === undefined || note.stepOut) continue;
    const bent = sorted.find(
      (n) =>
        !removed.has(n) &&
        n !== note &&
        follows(n, note) &&
        n.pitch - note.pitch >= 1 &&
        n.pitch - note.pitch <= 2 &&
        weakAfter(n, note) &&
        ((note.slideOut ?? 0) >= n.pitch - note.pitch - 0.5 || glidedFrom(n, note)),
    );
    if (!bent || inRun(note, bent)) continue;
    removed.add(bent);
    note.bend = bent.pitch - note.pitch;
    note.bendAt = Number((bent.start - note.start).toFixed(3));
    note.duration = Number((end(bent) - note.start).toFixed(4));
    delete note.slideOut;
    if (bent.vibrato) note.vibrato = true;
    const back = sorted.find(
      (n) => !removed.has(n) && n.pitch === note.pitch && follows(n, bent) && weakAfter(n, note) && ((bent.slideOut ?? 0) <= -0.5 || (n.slideIn ?? 0) >= 0.5),
    );
    if (back) {
      removed.add(back);
      note.release = true;
      note.duration = Number((end(back) - note.start).toFixed(4));
    }
  }
  // A glide up of a semitone or a tone at the end of a note is a bend (a slide off a note goes down,
  // and further). The bent pitch, when heard as a note of its own arriving from below, is part of it.
  // (Not when the higher note is then picked: the glide was only the way into it.)
  const picked = (n: NoteEvent) => (n.attack ?? 0) >= 0.5 || (n.onset ?? 0) >= 0.6;
  for (const note of sorted) {
    // (A note too short to hold a bend: a glide of the pitch track, as in analyzeArticulation.)
    if (removed.has(note) || note.bend || note.stepOut || note.slideOut === undefined || note.duration < MIN_BEND_SECONDS) continue;
    const up = Math.round(note.slideOut);
    if (note.slideOut < 0.8 || up > 2) continue;
    const next = sorted.find((n) => !removed.has(n) && n.pitch === note.pitch + up && n.start >= end(note) - 0.05 && n.start <= end(note) + 0.6);
    if ((next && picked(next)) || inRun(note, note)) continue;
    note.bend = up;
    note.bendAt = note.duration;
    delete note.slideOut;
    const arrival = next && next.slideIn !== undefined && next.slideIn <= -0.8 ? next : undefined;
    if (arrival) {
      removed.add(arrival);
      note.duration = Number((end(arrival) - note.start).toFixed(4));
      if (arrival.vibrato) note.vibrato = true;
    }
  }
  return sorted.filter((n) => !removed.has(n));
}

/** Seconds of another note that must ring under a "bend" for it to be a hammer-on in fingerstyle. */
const UNDER_SECONDS = 0.1;

/**
 * In fingerstyle, with other strings ringing under it, a rise of a whole tone without a new pluck is a
 * finger hammering the next note on (2nd fret, then 4th), not a bend: bends there are small, to give a
 * note some life. Such a note becomes the note, then the hammered one. Single-line bends stay bends.
 */
export function hammersFromBends(notes: NoteEvent[]): NoteEvent[] {
  const result: NoteEvent[] = [];
  for (const note of notes) {
    // Exclude a stationary string at the bend's target pitch (classic blues/rock unison bend)
    // while still splitting fingerstyle and ukulele chordal rises into hammer-ons.
    const targetPitch = note.bend ? note.pitch + Math.round(note.bend) : null;
    const accompanied = notes.some(
      (o) => o !== note && o.pitch !== note.pitch && o.pitch !== targetPitch && o.start <= note.start + 0.05 && o.start + o.duration >= note.start + UNDER_SECONDS,
    );
    if (!note.bend || note.bend < 1.5 || note.release || !accompanied || note.duration < 0.12) {
      result.push(note);
      continue;
    }
    const at = Math.min(Math.max(note.bendAt ?? note.duration / 3, 0.05), note.duration - 0.05);
    const { bend, bendAt: _at, vibrato, slideOut, ...first } = note;
    result.push({ ...first, duration: Number(at.toFixed(4)) });
    result.push({
      start: Number((note.start + at).toFixed(4)),
      duration: Number((note.duration - at).toFixed(4)),
      pitch: note.pitch + Math.round(bend),
      velocity: note.velocity,
      attack: 0,
      onset: 0,
      ...(vibrato ? { vibrato } : {}),
      ...(slideOut !== undefined ? { slideOut } : {}),
    });
  }
  return result.map(({ bendAt: _at, stepOut: _step, ...note }) => note);
}
