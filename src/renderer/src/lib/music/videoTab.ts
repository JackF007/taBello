// The notes of the tab shown in a video. Its numbers say which string and fret, its bars when (each
// lit up as it was played); each column is then moved onto the note heard at that moment, so it
// starts exactly when it sounds. Outside the stretch the tab covers, the notes heard are kept.
import type { ClickTrack, NoteEvent, VideoTab, VideoTabBar } from '../../../../shared/ipc';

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

  const closestTo = (list: NoteEvent[], time: number) =>
    list.reduce<NoteEvent | null>((best, n) => (!best || Math.abs(n.start - time) < Math.abs(best.start - time) ? n : best), null);
  const pitchesOf = (column: VideoTabBar['columns'][number]) =>
    column.notes.filter((n) => n.fret !== null).map((n) => tuning[tuning.length - 1 - n.line] + n.fret!);
  /** The note heard for a column around `time`: one of its pitches (or an octave off), else any. */
  const heardFor = (column: VideoTabBar['columns'][number], time: number, window: number) => {
    const pitches = pitchesOf(column);
    const candidates = near(time - window, time + window);
    return closestTo(candidates.filter((n) => pitches.some((p) => n.pitch === p || Math.abs(n.pitch - p) === 12)), time) ?? closestTo(candidates, time);
  };
  const playedColumns = (bar: VideoTabBar) => bar.columns.filter((c) => c.notes.some((n) => n.fret !== null));
  const follows = (i: number) => i + 1 < tab.bars.length && Math.abs(tab.bars[i + 1].start - tab.bars[i].end) < 1e-3;

  // A bar's length: over the longest run of bars following one another at the usual length, from
  // the first start to the last (each start is known only to a frame step either way).
  const lengths = tab.bars.map((b) => b.end - b.start).sort((a, b) => a - b);
  const median = lengths[lengths.length >> 1];
  const usual = (b: { start: number; end: number }) => b.end - b.start >= 0.75 * median && b.end - b.start <= 1.35 * median;
  let best: [number, number] = [0, 0];
  for (let i = 0; i < tab.bars.length; ) {
    let j = i;
    while (j + 1 < tab.bars.length && usual(tab.bars[j]) && follows(j)) j++;
    if (j - i > best[1] - best[0]) best = [i, j];
    i = j + 1;
  }
  const barSeconds = best[1] > best[0] ? (tab.bars[best[1]].start - tab.bars[best[0]].start) / (best[1] - best[0]) : median;
  const beat = barSeconds / beatsPerBar;

  // Where each bar starts. When it lit up is known to a frame step only, so each start is
  // estimated from its neighbours (the bars around it at their beats), and the bar's first note,
  // when it is on the downbeat and heard close to that, gives it exactly.
  const beatsIn = tab.bars.map((b) => Math.min(2 * beatsPerBar, Math.max(1, Math.round((b.end - b.start) / beat))));
  const downbeats = tab.bars.map((bar) => {
    const [first] = playedColumns(bar);
    if (!first || first.at > DOWNBEAT_AT) return null;
    return heardFor(first, bar.start + first.at * (bar.end - bar.start), 0.35)?.start ?? null;
  });
  const anchors = tab.bars.map((b, i) => downbeats[i] ?? b.start);
  const position: number[] = [];
  const chain: number[] = [];
  tab.bars.forEach((_, i) => {
    const linked = i > 0 && follows(i - 1);
    chain.push(linked ? chain[i - 1] : i);
    position.push(linked ? position[i - 1] + beatsIn[i - 1] : 0);
  });
  const starts = tab.bars.map((_, i) => {
    const estimates: number[] = [];
    for (let j = Math.max(0, i - 4); j <= Math.min(tab.bars.length - 1, i + 4); j++) {
      if (chain[j] === chain[i]) estimates.push(anchors[j] + (position[i] - position[j]) * beat);
    }
    estimates.sort((a, b) => a - b);
    const estimate = estimates[estimates.length >> 1];
    const heard = downbeats[i];
    return heard !== null && Math.abs(heard - estimate) <= 0.15 ? heard : estimate;
  });
  const ends = tab.bars.map((_, i) => (follows(i) ? starts[i + 1] : starts[i] + beatsIn[i] * beat));

  // Where a column sits in its bar, as a share of the bar's time: tabs leave room before the first
  // note (the same in every bar), so a column at that margin is on the downbeat.
  const margins = tab.bars
    .map((bar) => playedColumns(bar)[0]?.at)
    .filter((at): at is number => at !== undefined && at <= DOWNBEAT_AT)
    .sort((a, b) => a - b);
  const margin = margins[margins.length >> 1] ?? 0;
  const timeIn = (at: number) => Math.max(0, (at - margin) / (1 - margin));

  interface Placed {
    start: number;
    pitch: number;
    string: number;
    velocity: number;
    tied: boolean;
  }
  const placed: Placed[] = [];
  tab.bars.forEach((bar, b) => {
    const length = ends[b] - starts[b];
    const columns = playedColumns(bar);
    // First the columns heard (one of their pitches, close to where the tab puts them): they are
    // timed exactly. Tabs space notes by their length only roughly, so the others are placed between
    // the nearest columns heard (and the bar's start and end), in proportion to where they stand.
    const heardAt = columns.map((column, i) => {
      const predicted = starts[b] + timeIn(column.at) * length;
      const gaps = [i > 0 ? column.at - columns[i - 1].at : 1, i + 1 < columns.length ? columns[i + 1].at - column.at : 1].map((g) => g * length);
      const pitches = pitchesOf(column);
      const window = Math.max(0.08, Math.min(0.3, 0.5 * Math.min(...gaps)));
      return closestTo(near(predicted - window, predicted + window).filter((n) => pitches.some((p) => n.pitch === p || Math.abs(n.pitch - p) === 12)), predicted);
    });
    const anchors: { at: number; time: number }[] = [{ at: margin, time: starts[b] }];
    columns.forEach((column, i) => {
      const match = heardAt[i];
      // In order only: a note heard out of order is another one.
      if (match && match.start > anchors[anchors.length - 1].time + 0.02 && match.start < ends[b] - 0.02) anchors.push({ at: column.at, time: match.start });
    });
    anchors.push({ at: 1, time: ends[b] });
    const timeOf = (at: number) => {
      const k = anchors.findIndex((a) => a.at >= at);
      if (k <= 0) return anchors[0].time;
      const [lo, hi] = [anchors[k - 1], anchors[k]];
      return lo.time + ((at - lo.at) / Math.max(1e-6, hi.at - lo.at)) * (hi.time - lo.time);
    };
    columns.forEach((column, i) => {
      const match = heardAt[i];
      const start = match && anchors.some((a) => a.time === match.start) ? match.start : timeOf(column.at);
      for (const n of column.notes) {
        if (n.fret === null) continue;
        const string = tuning.length - 1 - n.line;
        placed.push({ start, pitch: tuning[string] + n.fret, string, velocity: match?.velocity ?? 0.7, tied: n.tied });
      }
    });
  });
  placed.sort((a, b) => a.start - b.start || a.string - b.string);
  const first = starts[0];
  const last = ends[ends.length - 1];

  // Each note rings until the next one on its string; a tied number only holds the note before.
  const notes: NoteEvent[] = [];
  const ringing = new Map<number, NoteEvent>();
  for (const p of placed) {
    const before = ringing.get(p.string);
    if (before) before.duration = Math.max(0.05, Math.min(MAX_RING, p.start - before.start));
    if (p.tied && before && before.pitch === p.pitch) continue;
    const note: NoteEvent = { start: Number(p.start.toFixed(3)), duration: 0, pitch: p.pitch, velocity: p.velocity, string: p.string };
    notes.push(note);
    ringing.set(p.string, note);
  }
  for (const note of ringing.values()) note.duration = Math.max(0.05, Math.min(MAX_RING, last - note.start));
  for (const note of notes) note.duration = Number(note.duration.toFixed(3));
  const outside = heard.filter((n) => n.start < first - 0.35 || n.start > last + 0.35);

  // The beats, as a metronome would give them: `beatsPerBar` to each bar of the tab, the first one
  // accented, with no gap, so that the bars TaBello writes are the video's, one for one. TaBello
  // writes a whole piece in one time signature: a shorter bar (2/4 among bars of 4/4) is written as
  // a bar at twice the tempo; a pause between bars belongs to the bar before it, or makes empty bars
  // when it is long; a bar lit for two bars' time counts as two.
  const clicks: number[] = [];
  const accents: number[] = [];
  const addBars = (from: number, to: number) => {
    const count = to - from >= 1.5 * barSeconds ? Math.round((to - from) / barSeconds) : 1;
    const step = (to - from) / (count * beatsPerBar);
    for (let k = 0; k < count * beatsPerBar; k++) {
      const time = Number((from + k * step).toFixed(3));
      clicks.push(time);
      if (k % beatsPerBar === 0) accents.push(time);
    }
  };
  tab.bars.forEach((_, i) => {
    const next = i + 1 < tab.bars.length ? starts[i + 1] : null;
    if (next === null || follows(i) || next - ends[i] < 0.5 * barSeconds) {
      addBars(starts[i], next ?? ends[i]);
    } else {
      addBars(starts[i], ends[i]);
      addBars(ends[i], next);
    }
  });
  return {
    notes: [...outside, ...notes].sort((a, b) => a.start - b.start || a.pitch - b.pitch),
    start: first,
    end: last,
    barSeconds,
    clicks: { clicks, accents, period: beat },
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

export interface VideoTabEvaluation<T extends { strings: number[] }> {
  /** True when the on-screen tab is confirmed by the audio and should be prioritized over audio alone. */
  preferVideoTab: boolean;
  /** Fraction of on-screen tab notes confirmed by an audio detection near the same moment (0..1). */
  audioMatchRatio: number;
  /** Best matching tuning for the on-screen tab. */
  tuning: T;
  /** Synchronized notes and beat grid derived from the on-screen tab. */
  reading: TabNotes;
}

/** Minimum notes required from an on-screen tab before prioritizing it over audio detection. */
const MIN_VIDEO_TAB_NOTES = 16;
/** Minimum share of on-screen tab notes confirmed by the audio (same pitch or octave within 0.4s). */
const MIN_AUDIO_MATCH_RATIO = 0.25;

/**
 * Compares the tab read from a video against the notes detected in the audio. When the on-screen
 * tab has enough notes and matches what is played in the recording, it is prioritized over the
 * audio-only transcription (with its timing synchronized to the recording).
 */
export function evaluateVideoTab<T extends { strings: number[] }>(
  tab: VideoTab,
  heard: NoteEvent[],
  tunings: T[],
  beatsPerBar = 4,
): VideoTabEvaluation<T> | null {
  const tuning = tabTuning(tab, heard, tunings);
  if (!tuning) return null;
  const reading = notesFromVideoTab(tab, heard, tuning.strings, beatsPerBar);
  if (!reading) return null;

  let total = 0;
  let matched = 0;
  for (const bar of tab.bars) {
    for (const column of bar.columns) {
      const time = bar.start + column.at * (bar.end - bar.start);
      for (const n of column.notes) {
        if (n.fret === null || n.tied) continue;
        total++;
        const pitch = tuning.strings[tuning.strings.length - 1 - n.line] + n.fret;
        if (heard.some((h) => (h.pitch === pitch || Math.abs(h.pitch - pitch) === 12) && Math.abs(h.start - time) <= 0.4)) {
          matched++;
        }
      }
    }
  }
  const audioMatchRatio = total > 0 ? matched / total : 0;
  const preferVideoTab = reading.count >= MIN_VIDEO_TAB_NOTES && (heard.length === 0 || audioMatchRatio >= MIN_AUDIO_MATCH_RATIO);
  return { preferVideoTab, audioMatchRatio, tuning, reading };
}
