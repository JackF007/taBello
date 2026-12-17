// Accompaniment patterns: a bar of an arpeggio or a strum, played again over the same chord. A
// player keeps the same hand shape and picking each time, so the tab should too.

/** One group of notes struck together, in a bar. */
export interface PatternEvent {
  bar: number;
  /** Position in the bar, on the grid (slots). */
  position: number;
  pitches: number[];
}

/** Share of a bar's events a repeat of it must match (position and pitches). */
const MATCH_SHARE = 0.8;
/** Fewer events than this in a bar make no pattern (a held chord, a rest). */
const MIN_EVENTS = 3;

const key = (e: PatternEvent) => `${e.position}:${[...e.pitches].sort((a, b) => a - b).join(',')}`;

/**
 * Groups the bars that repeat a pattern: bars whose events (position and pitches) match those of an
 * earlier bar on at least 80% of both. Returns, for each bar, the first bar of its group, or null
 * for a bar that repeats none and is repeated by none.
 */
export function patternGroups(events: PatternEvent[]): Map<number, number> {
  const byBar = new Map<number, Set<string>>();
  for (const e of events) {
    const set = byBar.get(e.bar) ?? new Set<string>();
    set.add(key(e));
    byBar.set(e.bar, set);
  }
  const bars = [...byBar.keys()].sort((a, b) => a - b).filter((b) => byBar.get(b)!.size >= MIN_EVENTS);
  const leaders: number[] = [];
  const group = new Map<number, number>();
  for (const bar of bars) {
    const mine = byBar.get(bar)!;
    const leader = leaders.find((l) => {
      const theirs = byBar.get(l)!;
      let shared = 0;
      for (const k of mine) if (theirs.has(k)) shared++;
      return shared >= MATCH_SHARE * mine.size && shared >= MATCH_SHARE * theirs.size;
    });
    if (leader === undefined) leaders.push(bar);
    else {
      group.set(leader, leader);
      group.set(bar, leader);
    }
  }
  return group;
}
