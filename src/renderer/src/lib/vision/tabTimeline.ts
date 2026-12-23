// Follows the tab of a video in time. Each frame tells which bar is highlighted (being played) and
// what is written in it; the bars, one after the other as they light up, give when each bar starts
// and ends, so every column of numbers gets a moment in the recording.
import type { VideoTab, VideoTabBar, VideoTabColumn } from '../../../../shared/ipc';
import type { TabFrame } from './tabReader';

export interface TabSample {
  time: number;
  frame: TabFrame | null;
}

/** Fewer bars than this followed is not a tab worth using. */
const MIN_BARS = 4;

/** The bar a frame highlights: its span on screen and its columns of numbers. */
function highlightedBar(frame: TabFrame): { left: number; right: number; columns: VideoTabColumn[] } | null {
  const { staff, bars, numbers, highlight } = frame;
  if (!highlight) return null;
  const edges = [...bars];
  if (edges.length === 0 || edges[0] - staff.left > staff.spacing) edges.unshift(staff.left);
  if (staff.right - edges[edges.length - 1] > staff.spacing) edges.push(staff.right);
  let best: { left: number; right: number; overlap: number } | null = null;
  for (let i = 0; i + 1 < edges.length; i++) {
    const [left, right] = [edges[i], edges[i + 1]];
    const overlap = Math.min(right, highlight[1]) - Math.max(left, highlight[0]);
    if (overlap > 0 && (!best || overlap > best.overlap)) best = { left, right, overlap };
  }
  // A highlight over most of one bar marks the bar; one much narrower is a cursor inside it.
  if (!best) return null;
  const columns: VideoTabColumn[] = [];
  for (const n of numbers.filter((n) => n.x > best.left && n.x < best.right).sort((a, b) => a.x - b.x)) {
    const at = (n.x - best.left) / (best.right - best.left);
    const last = columns[columns.length - 1];
    const note = { line: n.line, fret: n.fret, tied: n.tied };
    if (last && (n.x - best.left) / (best.right - best.left) - last.at < (0.5 * staff.spacing) / (best.right - best.left)) last.notes.push(note);
    else columns.push({ at: Number(at.toFixed(4)), notes: [note] });
  }
  return { left: best.left, right: best.right, columns };
}

/** What a bar holds, as a set to compare two readings of it (a number can be misread in one). */
function contentOf(columns: VideoTabColumn[]): Set<string> {
  return new Set(columns.flatMap((c) => c.notes.map((n) => `${Math.round(c.at * 20)}:${n.line}:${n.fret ?? 'x'}`)));
}

/** The numbers of a bar wherever they stand in it (a bar scrolling on screen changes its width). */
function notesOf(columns: VideoTabColumn[]): Set<string> {
  const seen = new Map<string, number>();
  const tokens = new Set<string>();
  for (const n of columns.flatMap((c) => c.notes)) {
    const key = `${n.line}:${n.fret ?? 'x'}`;
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    tokens.add(`${key}#${count}`);
  }
  return tokens;
}

/**
 * What a bar holds according to most of its readings: the reading most like the others, keeping
 * the numbers read in at least half of them (a tie or a stem is taken for a number now and then).
 */
function consensus(readings: VideoTabColumn[][]): VideoTabColumn[] {
  if (readings.length <= 2) return readings.reduce((a, b) => (contentOf(b).size > contentOf(a).size ? b : a));
  const contents = readings.map(contentOf);
  let best = 0;
  let bestScore = -1;
  contents.forEach((content, i) => {
    const score = contents.reduce((sum, other, j) => sum + (i === j ? 0 : similarity(content, other)), 0);
    if (score > bestScore) [best, bestScore] = [i, score];
  });
  const support = (at: number, line: number, fret: number | null) =>
    readings.filter((r) => r.some((c) => Math.abs(c.at - at) < 0.03 && c.notes.some((n) => n.line === line && n.fret === fret))).length;
  return readings[best]
    .map((column) => ({ at: column.at, notes: column.notes.filter((n) => 2 * support(column.at, n.line, n.fret) >= readings.length) }))
    .filter((column) => column.notes.length > 0);
}

/** How much of the smaller set the larger one holds (a bar cut at the page's edge shows part of it). */
function containment(a: Set<string>, b: Set<string>): number {
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  if (small.size === 0) return 0;
  let shared = 0;
  for (const token of small) if (large.has(token)) shared++;
  return shared / small.size;
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared++;
  return shared / (a.size + b.size - shared);
}

interface Run {
  left: number;
  right: number;
  content: Set<string>;
  columns: VideoTabColumn[];
  /** Every reading of the bar, one per frame it was lit in. */
  readings: VideoTabColumn[][];
  start: number;
  last: number;
  count: number;
}

/**
 * The bars of the video's tab in the order they were highlighted, with when each starts and ends.
 * Null when the video shows no tab, or none that lights up as it plays.
 */
export function followTab(samples: TabSample[], strings: number): VideoTab | null {
  const runs: Run[] = [];
  for (const { time, frame } of samples) {
    const bar = frame && highlightedBar(frame);
    if (!frame || !bar) continue;
    const content = contentOf(bar.columns);
    const run = runs[runs.length - 1];
    const tolerance = frame.staff.spacing * 0.5;
    // The same bar: still lit at the same place on screen, holding (mostly) the same numbers.
    if (run && Math.abs(run.left - bar.left) <= tolerance && Math.abs(run.right - bar.right) <= tolerance && similarity(run.content, content) >= 0.5) {
      run.last = time;
      run.count++;
      run.readings.push(bar.columns);
      if (content.size > run.content.size) [run.content, run.columns] = [content, bar.columns];
    } else {
      runs.push({ left: bar.left, right: bar.right, content, columns: bar.columns, readings: [bar.columns], start: time, last: time, count: 1 });
    }
  }
  if (runs.length < 2) return null;
  for (const run of runs) {
    run.columns = consensus(run.readings);
    run.content = contentOf(run.columns);
  }
  // A bar ends when the next one lights up; the step between frames says how sure that is.
  const step = samples.length > 1 ? (samples[samples.length - 1].time - samples[0].time) / (samples.length - 1) : 0.5;
  let spans = runs.map((run, i) => {
    const next = runs[i + 1];
    return { run, end: next && next.start - run.last <= 2 * step + 1e-6 ? next.start : run.last + step };
  });
  // How long a bar usually lasts: of the bars lit for a while (a page turning flickers briefly).
  const steady = spans.slice(0, -1).filter(({ run }) => run.count >= 3);
  const lengths = (steady.length >= 3 ? steady : spans.slice(0, -1)).map(({ run, end }) => end - run.start).sort((a, b) => a - b);
  const typical = lengths[lengths.length >> 1] ?? 2;
  // First pass: a page scrolling during a bar moves it on screen, often cut at the page's edge.
  // Join two contiguous spans that hold mostly the same notes (and together fit within a bar)
  // BEFORE absorbing unrelated short flickers, so a split bar merges with its own second half
  // rather than being swallowed by the preceding bar.
  const joined: typeof spans = [];
  for (const span of spans) {
    const before = joined[joined.length - 1];
    const lengthBefore = before ? before.end - before.run.start : 0;
    const lengthAfter = span.end - span.run.start;
    const contiguous = before && Math.abs(before.end - span.run.start) < 1e-6;
    const together = lengthBefore + lengthAfter;
    const sameNotes =
      before !== undefined &&
      (containment(notesOf(before.run.columns), notesOf(span.run.columns)) >= 0.6 ||
        similarity(before.run.content, span.run.content) >= 0.5);
    // A neighbouring measure on the same page can repeat the chord in
    // half the time (e.g. 2/4 after 4/4). A shared rule is a real boundary.
    const adjacent = before && Math.abs(before.run.right - span.run.left) <= 2 && span.run.count >= 2 && before.run.count >= 2;
    if (before && !adjacent && contiguous && together <= 1.45 * typical && sameNotes) {
      const fuller = span.run.content.size > before.run.content.size ? span.run : before.run;
      joined[joined.length - 1] = { run: { ...fuller, start: before.run.start, count: before.run.count + span.run.count }, end: span.end };
    } else {
      joined.push(span);
    }
  }
  // Second pass: absorb genuine brief transition flickers (1–2 frames, shorter than a 2/4 bar)
  // into their neighbour, always keeping the real bar's notes rather than the flicker's.
  const merged: typeof spans = [];
  for (const span of joined) {
    const before = merged[merged.length - 1];
    const lengthBefore = before ? before.end - before.run.start : 0;
    const lengthAfter = span.end - span.run.start;
    const contiguous = before && Math.abs(before.end - span.run.start) < 1e-6;
    const together = lengthBefore + lengthAfter;
    const beforeFlicker = before !== undefined && before.run.count <= 2 && lengthBefore < 0.35 * typical;
    const afterFlicker = span.run.count <= 2 && lengthAfter < 0.35 * typical;
    if (before && contiguous && together <= 1.45 * typical && (beforeFlicker || afterFlicker)) {
      const keeper = beforeFlicker && !afterFlicker ? span.run : !beforeFlicker && afterFlicker ? before.run : span.run.content.size > before.run.content.size ? span.run : before.run;
      merged[merged.length - 1] = { run: { ...keeper, start: before.run.start, count: before.run.count + span.run.count }, end: span.end };
    } else {
      merged.push(span);
    }
  }
  spans = merged;
  const bars: VideoTabBar[] = [];
  for (const { run, end } of spans) {
    const length = end - run.start;
    // A flicker while the page turns is not a bar.
    if (length < Math.min(0.5 * typical, 1.5 * step) && run.count === 1) continue;
    // The same bar played again at the same place on the next page looks like one long bar.
    const times = length >= 1.75 * typical ? Math.round(length / typical) : 1;
    for (let k = 0; k < times; k++) {
      const start = run.start + (k * length) / times;
      bars.push({ start: Number(start.toFixed(3)), end: Number((start + length / times).toFixed(3)), columns: run.columns });
    }
  }
  return bars.length >= MIN_BARS ? { version: 1, strings, bars } : null;
}
