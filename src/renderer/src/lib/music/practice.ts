/** Fret wires bounding the view. Move in four-fret steps so the neck stays
 * still through a scale. Include the whole chord and ignore open strings. */
export function fretWindow(frets: number, capo: number, notes: { fret: number }[]) {
  const pressed = notes.map((n) => n.fret).filter((f) => f > capo && f <= frets);
  const low = pressed.length ? Math.min(...pressed) : capo + 1;
  const high = pressed.length ? Math.max(...pressed) : low;
  const width = Math.min(frets, Math.max(8, high - low + 3));
  const anchor = Math.floor((low - 1) / 4) * 4;
  const start = Math.max(0, Math.min(frets - width, Math.max(high - width, anchor)));
  return { start, end: start + width };
}

export interface LoopPoint {
  tick: number;
  /** Fraction of elapsed time in the full score, including tempo changes. */
  ratio: number;
}

export function loopRange(a: LoopPoint, b: LoopPoint) {
  // At least a sixteenth note at alphaTab's 960 ticks per quarter.
  if (!Number.isFinite(a.tick) || !Number.isFinite(b.tick) || a.tick < 0 || b.tick - a.tick < 240) return null;
  return { startTick: a.tick, endTick: b.tick };
}

/** One step per completed loop. Work in integer percentages to avoid drift. */
export function trainingRate(rate: number, starting = false) {
  const percent = Math.round(rate * 100);
  if (starting) return percent >= 100 ? 0.6 : rate;
  return Math.min(100, percent + 5) / 100;
}

export interface Attack {
  tick: number;
  notes: { string: number; fret: number }[];
}

/** Step to a chord as a unit, skipping ties and wrapping only inside a loop. */
export function adjacentAttack(
  attacks: Attack[], tick: number, direction: 1 | -1,
  range?: { startTick: number; endTick: number } | null,
) {
  function lowerBound(target: number) {
    let lo = 0;
    let hi = attacks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (attacks[mid].tick < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  const first = range ? lowerBound(range.startTick) : 0;
  const end = range ? lowerBound(range.endTick) : attacks.length;
  if (first >= end) return null;
  const at = direction > 0 ? lowerBound(Math.round(tick) + 1) : lowerBound(Math.round(tick)) - 1;
  if (at >= first && at < end) return attacks[at];
  if (!range) return null;
  return attacks[direction > 0 ? first : end - 1];
}
