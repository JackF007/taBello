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
      // The fullest reading of the bar wins (a number can be missed in one frame).
      if (content.size > run.content.size) [run.content, run.columns] = [content, bar.columns];
    } else {
      runs.push({ left: bar.left, right: bar.right, content, columns: bar.columns, start: time, last: time, count: 1 });
    }
  }
  if (runs.length < 2) return null;
  // A bar ends when the next one lights up; the step between frames says how sure that is.
  const step = samples.length > 1 ? (samples[samples.length - 1].time - samples[0].time) / (samples.length - 1) : 0.5;
  let spans = runs.map((run, i) => {
    const next = runs[i + 1];
    return { run, end: next && next.start - run.last <= 2 * step + 1e-6 ? next.start : run.last + step };
  });
  const lengths = spans.slice(0, -1).map(({ run, end }) => end - run.start).sort((a, b) => a - b);
  const typical = lengths[lengths.length >> 1] ?? 2;
  // A page scrolling during a bar moves it on screen: the two pieces, together a bar long and
  // holding much the same numbers, are one bar.
  const merged: typeof spans = [];
  for (const span of spans) {
    const before = merged[merged.length - 1];
    if (
      before &&
      Math.abs(before.end - span.run.start) < 1e-6 &&
      span.end - before.run.start <= 1.3 * typical &&
      before.end - before.run.start < 0.8 * typical &&
      similarity(notesOf(before.run.columns), notesOf(span.run.columns)) >= 0.5
    ) {
      const fuller = span.run.content.size > before.run.content.size ? span.run : before.run;
      merged[merged.length - 1] = { run: { ...fuller, start: before.run.start, count: before.run.count + span.run.count }, end: span.end };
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
    const times = Math.max(1, Math.round(length / typical));
    for (let k = 0; k < times; k++) {
      const start = run.start + (k * length) / times;
      bars.push({ start: Number(start.toFixed(3)), end: Number((start + length / times).toFixed(3)), columns: run.columns });
    }
  }
  return bars.length >= MIN_BARS ? { version: 1, strings, bars } : null;
}
