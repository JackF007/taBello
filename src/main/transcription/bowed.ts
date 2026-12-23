// Estimate a violin line in a guitar mix. Demucs does not provide a violin stem.
// A delayed attack alone also describes a ringing guitar chord or a volume pedal.
// Use isolated swells as anchors, then follow nearby notes with sustained upper partials.
import type { NoteEvent } from '../../shared/ipc';

interface Bin {
  cos: Float32Array;
  sin: Float32Array;
}

function analyzer(audio: Float32Array, rate: number) {
  const size = Math.round(rate * 0.046);
  const hop = Math.round(rate * 0.01);
  const window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (size - 1)));
  const cache = new Map<number, Bin[]>();
  function bins(pitch: number) {
    const cached = cache.get(pitch);
    if (cached) return cached;
    const omega = 2 * Math.PI * 440 * 2 ** ((pitch - 69) / 12) / rate;
    const basis = [1, 2, 3, 4, 5, 6].map(h => ({
      cos: window.map((w, i) => w * Math.cos(omega * h * i)),
      sin: window.map((w, i) => w * Math.sin(omega * h * i)),
    }));
    cache.set(pitch, basis);
    return basis;
  }

  function power({ cos, sin }: Bin, at: number) {
    let re = 0, im = 0;
    for (let i = 0; i < size; i++) {
      re += audio[at + i] * cos[i];
      im += audio[at + i] * sin[i];
    }
    return re * re + im * im;
  }

  return (note: NoteEvent) => {
    const basis = bins(note.pitch);
    const from = Math.max(0, Math.round((note.start - 0.05) * rate));
    const end = Math.min(audio.length - size, Math.round((note.start + Math.min(note.duration, 1.5)) * rate) - size / 2);
    const levels: number[] = [];
    let early = 0, peak = 0, upper = 0, lower = 0;
    for (let at = from; at <= end; at += hop) {
      const t = (at + size / 2) / rate - note.start;
      const energy = power(basis[0], at) + power(basis[1], at);
      if (t <= 0.02) early = Math.max(early, energy);
      peak = Math.max(peak, energy);
      levels.push(energy);
      // Sample the sustained timbre every 40 ms rather than on every attack frame.
      if (t > Math.min(note.duration, 1.5) / 3 && levels.length % 4 === 0) {
        lower += energy;
        for (let h = 2; h < basis.length; h++) upper += power(basis[h], at);
      }
    }
    const near = levels.findIndex(e => e >= peak * 0.5);
    const swells = peak > 1e-8 && peak >= 4 * early && (from + near * hop + size / 2) / rate - note.start >= 0.08;
    const tail = levels.slice(Math.floor(levels.length / 2));
    const steady = tail.length > 0 && tail.filter(e => e >= 0.5 * peak).length > tail.length * 0.75;
    return { swells, steady, bright: lower > 1e-8 && upper > 0.02 * lower };
  };
}

export function isBowed(audio: Float32Array, sampleRate: number, note: NoteEvent): boolean {
  return analyzer(audio, sampleRate)(note).swells;
}

export function splitBowed(audio: Float32Array, sampleRate: number, notes: NoteEvent[], duet = false): { plucked: NoteEvent[]; bowed: NoteEvent[] } {
  const intact = { plucked: notes, bowed: [] };
  const measure = analyzer(audio, sampleRate);
  const order = [...notes].sort((a, b) => a.start - b.start);
  const candidates = [];
  for (const [i, note] of order.entries()) {
    // Open G3 is the floor. Keep very short attacks and strongly picked notes on guitar.
    if (note.pitch < 55 || note.duration < 0.09 || (note.attack ?? 0) > 0.72) continue;
    const alone = (!i || note.start - order[i - 1].start >= 0.04) && (!order[i + 1] || order[i + 1].start - note.start >= 0.04);
    const { swells, steady, bright } = measure(note);
    const anchor = alone && swells && note.duration >= 0.22 && (steady || (bright && note.pitch >= 64));
    if (anchor || (bright && note.pitch >= (duet ? 55 : 62) && (note.attack ?? 0) <= 0.4 && (alone || swells))) {
      candidates.push({ note, anchor });
    }
  }

  const anchors = candidates.filter(c => c.anchor);
  // A few isolated swells across a long take are weak evidence. Require a recurring line.
  const linked = anchors.filter(({ note }, i) => [anchors[i - 1], anchors[i + 1]].some(other =>
    other && Math.abs(other.note.start - note.start) <= 7 && Math.abs(other.note.pitch - note.pitch) <= 12));
  if (linked.length < (duet ? 3 : Math.max(8, notes.length * 0.02))) return intact;

  const selected: NoteEvent[] = [];
  let cursor = 0;
  for (const { note, anchor } of candidates) {
    while (cursor < linked.length && linked[cursor].note.start < note.start) cursor++;
    const close = [linked[cursor - 1], linked[cursor]].some(c => c &&
      Math.abs(c.note.start - note.start) <= (duet ? 7 : 4) && Math.abs(c.note.pitch - note.pitch) <= (duet ? 12 : 8));
    if (!close || (!anchor && (note.onset ?? 0) > 0.87)) continue;
    // In a sustained duet prefer the upper line over accompaniment sounding underneath it.
    const prev = selected.at(-1);
    if (prev && note.start < prev.start + prev.duration - 0.06) {
      if (note.pitch <= prev.pitch || note.start - prev.start > 0.13) continue;
      selected.pop();
    }
    selected.push(note);
  }
  // No evidence of a separate accompaniment: never empty the main score.
  if (!selected.length || selected.length > notes.length * 0.8) return intact;
  const bowed = new Set(selected);
  return { plucked: notes.filter(n => !bowed.has(n)), bowed: selected };
}
