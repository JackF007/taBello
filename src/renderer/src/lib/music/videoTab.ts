// The notes of the tab shown in a video. Its numbers say which string and fret, its bars when (each
// lit up as it was played); each column is then moved onto the note heard at that moment, so it
// starts exactly when it sounds. Outside the stretch the tab covers, the notes heard are kept.
import type { ClickTrack, NoteEvent, VideoTab } from '../../../../shared/ipc';

export interface TabNotes {
  /** The heard notes, with those of the tab in its stretch. */
  notes: NoteEvent[];
  /** The stretch of the recording the tab covers (seconds). */
  start: number;
  end: number;
  /** How long a bar of the tab lasts (the median, in seconds). */
  barSeconds: number;
  /** Notes taken from the tab. */
  count: number;
  /** The tab's beats, as a metronome would give them: its bars as they were played. */
  clicks: ClickTrack;
}

/** Up to here (of its width) the first column of a bar is on its downbeat, not after a rest. */
const DOWNBEAT_AT = 0.2;

/** A note rings on at most this long when nothing follows it on its string. */
const MAX_RING = 3;

/**
 * The notes of `tab` for an instrument tuned to `tuning` (low string first), timed by the notes
 * heard in the recording. Null when the tab is for another number of strings.
 */
export function notesFromVideoTab(tab: VideoTab, heard: NoteEvent[], tuning: number[], beatsPerBar = 4): TabNotes | null {
  if (tab.strings !== tuning.length || tab.bars.length === 0) return null;
  const byStart = [...heard].sort((a, b) => a.start - b.start);
  const near = (from: number, to: number) => {
    let lo = 0;
    let hi = byStart.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (byStart[mid].start < from) lo = mid + 1;
      else hi = mid;
    }
    const out: NoteEvent[] = [];
    for (let k = lo; k < byStart.length && byStart[k].start <= to; k++) out.push(byStart[k]);
    return out;
  };

  interface Placed {
    start: number;
    pitch: number;
    string: number;
    velocity: number;
    tied: boolean;
  }
  const placed: Placed[] = [];
  // Where each bar starts: its first note when that is on the downbeat (timed by the recording),
  // else when the bar lit up.
  const barStarts: number[] = [];
  for (const bar of tab.bars) {
    const length = bar.end - bar.start;
    const columns = bar.columns.filter((c) => c.notes.some((n) => n.fret !== null));
    barStarts.push(bar.start);
    columns.forEach((column, i) => {
      const predicted = bar.start + column.at * length;
      // Look around the column, but not as far as its neighbours.
      const gaps = [i > 0 ? column.at - columns[i - 1].at : 1, i + 1 < columns.length ? columns[i + 1].at - column.at : 1].map((g) => g * length);
      const window = Math.max(0.08, Math.min(0.35, 0.5 * Math.min(...gaps)));
      const pitches = column.notes.filter((n) => n.fret !== null).map((n) => tuning[tuning.length - 1 - n.line] + n.fret!);
      const candidates = near(predicted - window, predicted + window);
      const closest = (list: NoteEvent[]) => list.reduce<NoteEvent | null>((best, n) => (!best || Math.abs(n.start - predicted) < Math.abs(best.start - predicted) ? n : best), null);
      // The note heard with one of the column's pitches (or an octave off, as detection can be),
      // else any note starting there, else where the tab puts it.
      const match =
        closest(candidates.filter((n) => pitches.some((p) => n.pitch === p || Math.abs(n.pitch - p) === 12))) ?? closest(candidates);
      const start = match ? match.start : predicted;
      if (i === 0 && column.at <= DOWNBEAT_AT) barStarts[barStarts.length - 1] = start;
      for (const n of column.notes) {
        if (n.fret === null) continue;
        const string = tuning.length - 1 - n.line;
        placed.push({ start, pitch: tuning[string] + n.fret, string, velocity: match?.velocity ?? 0.7, tied: n.tied });
      }
    });
  }
  placed.sort((a, b) => a.start - b.start || a.string - b.string);
  const first = tab.bars[0].start;
  const last = tab.bars[tab.bars.length - 1].end;

  // Each note rings until the next one on its string; a tied number only holds the note before.
  const notes: NoteEvent[] = [];
  const ringing = new Map<number, NoteEvent>();
  for (const p of placed) {
    const before = ringing.get(p.string);
    if (before) before.duration = Math.max(0.05, Math.min(MAX_RING, p.start - before.start));
    if (p.tied && before && before.pitch === p.pitch) {
      continue;
    }
    const note: NoteEvent = { start: Number(p.start.toFixed(3)), duration: 0, pitch: p.pitch, velocity: p.velocity, string: p.string };
    notes.push(note);
    ringing.set(p.string, note);
  }
  for (const note of ringing.values()) note.duration = Math.max(0.05, Math.min(MAX_RING, last - note.start));
  for (const note of notes) note.duration = Number(note.duration.toFixed(3));

  const outside = heard.filter((n) => n.start < first - 0.05 || n.start > last + 0.05);
  // A bar's length: over the longest run of bars following one another at the usual length, from
  // the first start to the last (each start is known only to a frame step either way).
  const lengths = tab.bars.map((b) => b.end - b.start).sort((a, b) => a - b);
  const median = lengths[lengths.length >> 1];
  const usual = (b: { start: number; end: number }) => b.end - b.start >= 0.75 * median && b.end - b.start <= 1.35 * median;
  let best: [number, number] = [0, 0];
  for (let i = 0; i < tab.bars.length; ) {
    let j = i;
    while (j + 1 < tab.bars.length && usual(tab.bars[j]) && Math.abs(tab.bars[j + 1].start - tab.bars[j].end) < 1e-3) j++;
    if (j - i > best[1] - best[0]) best = [i, j];
    i = j + 1;
  }
  const barSeconds = best[1] > best[0] ? (tab.bars[best[1]].start - tab.bars[best[0]].start) / (best[1] - best[0]) : median;
  // The beats: each bar divided evenly, up to the next bar when it follows on.
  const clicks: number[] = [];
  tab.bars.forEach((bar, i) => {
    const from = barStarts[i];
    const follows = i + 1 < tab.bars.length && Math.abs(tab.bars[i + 1].start - bar.end) < 1e-3;
    const to = follows ? barStarts[i + 1] : from + barSeconds;
    if (to - from < 0.5 * barSeconds || to - from > 1.6 * barSeconds) return;
    for (let k = 0; k < beatsPerBar; k++) clicks.push(Number((from + (k * (to - from)) / beatsPerBar).toFixed(3)));
  });
  return {
    notes: [...outside, ...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch),
    start: first,
    end: last,
    barSeconds,
    clicks: { clicks, accents: clicks.filter((_, k) => k % beatsPerBar === 0), period: barSeconds / beatsPerBar },
    count: notes.length,
  };
}

/**
 * The tuning the tab is written for, among the instrument's (low string first): the one whose
 * pitches match the notes heard most often around where the tab puts them.
 */
export function tabTuning<T extends { strings: number[] }>(tab: VideoTab, heard: NoteEvent[], tunings: T[]): T | null {
  let best: { tuning: T; matches: number } | null = null;
  for (const tuning of tunings) {
    if (tuning.strings.length !== tab.strings) continue;
    let matches = 0;
    for (const bar of tab.bars) {
      for (const column of bar.columns) {
        const time = bar.start + column.at * (bar.end - bar.start);
        for (const n of column.notes) {
          if (n.fret === null || n.tied) continue;
          const pitch = tuning.strings[tuning.strings.length - 1 - n.line] + n.fret;
          if (heard.some((h) => h.pitch === pitch && Math.abs(h.start - time) < 0.35)) matches++;
        }
      }
    }
    if (!best || matches > best.matches) best = { tuning, matches };
  }
  return best?.tuning ?? null;
}
