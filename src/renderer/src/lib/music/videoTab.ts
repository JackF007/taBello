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

/** How far (seconds, one standard deviation) the moment a bar is seen lit may be from where it should. */
const SEEN_SD = 0.25;
/** What a bar that is not `beatsPerBar` beats long costs, against bars seen off where they should be. */
const ODD_BAR_COST = 2.5;
/** What it costs to leave a bar's downbeat unheard when its first notes are there to be heard. */
const UNHEARD_COST = 6;
/** How far (seconds) either way of the usual delay a bar may light up from its downbeat heard: frames come every half second. */
const SEEN_SPREAD = 0.3;

/** A time a bar's downbeat may have been heard at (null: not heard), and what choosing it costs. */
interface Downbeat {
  t: number | null;
  cost: number;
}

/**
 * The first beat of each bar of a chain (the first bar at 0) and the time its downbeat was heard,
 * from where the bars were seen (`seenAt`, in seconds, at the usual delay to what is heard; each
 * bar's beat in `beatLen` seconds) and the notes that may be their downbeats (`heard`, each bar's
 * own). Each bar is `beatsPerBar` beats long unless that leaves the bars after it clearly off; a
 * downbeat heard is as far from the one heard before it as the beats between them; and a bar's
 * downbeat is heard where its first notes are, when they are there. A bar not heard is placed by
 * where it was seen, from the last downbeat heard (before any, from the first bar, itself perhaps
 * seen early or late, which moves all the others: each such shift is tried).
 */
function countBeats(seenAt: number[], beatLen: number[], beatsPerBar: number, heard: Downbeat[][]): { beats: number[]; downbeats: (number | null)[] } {
  const seen = [0];
  for (let k = 1; k < seenAt.length; k++) seen.push(seen[k - 1] + (seenAt[k] - seenAt[k - 1]) / beatLen[k - 1]);
  let best: { cost: number; beats: number[]; downbeats: (number | null)[] } | null = null;
  for (let shift = -0.6; shift <= 0.6 + 1e-9; shift += 0.1) {
    // A state is a count for the bar and one of its downbeats.
    const states = seen.map((s, k) => {
      const counts: number[] = [];
      if (k === 0) counts.push(0);
      else for (let p = Math.max(1, Math.round(s + shift) - 3); p <= Math.round(s + shift) + 3; p++) counts.push(p);
      return counts.flatMap((p) =>
        heard[k].map((d) => ({
          p,
          t: d.t,
          own: d.cost,
          total: Infinity,
          from: -1,
          // The last downbeat heard up to this bar, on the best way to it.
          anchor: null as { p: number; t: number } | null,
        })),
      );
    });
    // How far a bar not heard is from where it was seen.
    const unseen = (k: number, p: number, anchor: { p: number; t: number } | null) =>
      (((anchor ? p - anchor.p - (seenAt[k] - anchor.t) / beatLen[k] : p - seen[k] - shift) * beatLen[k]) / SEEN_SD) ** 2;
    states[0].forEach((st) => {
      st.total = st.own + (st.t === null ? unseen(0, st.p, null) : 0);
      st.anchor = st.t === null ? null : { p: st.p, t: st.t };
    });
    for (let k = 1; k < seen.length; k++) {
      const previous = states[k - 1];
      const ceiling = best?.cost ?? Infinity;
      for (const st of states[k]) {
        for (let i = 0; i < previous.length; i++) {
          const prev = previous[i];
          const length = st.p - prev.p;
          // Counts are ascending and every remaining penalty is non-negative.
          if (length < 1) break;
          if (length > 2 * beatsPerBar) continue;
          let cost = prev.total + st.own + (length === beatsPerBar ? 0 : ODD_BAR_COST);
          if (cost >= st.total || cost >= ceiling) continue;
          const anchor = prev.anchor && st.p - prev.anchor.p <= 3 * beatsPerBar ? prev.anchor : null;
          if (st.t === null) cost += unseen(k, st.p, anchor);
          else if (anchor) {
            const expected = (st.p - anchor.p) * beatLen[k - 1];
            cost += ((st.t - anchor.t - expected) / (0.05 + 0.04 * expected)) ** 2;
          }
          if (cost < st.total) {
            st.total = cost;
            st.from = i;
            st.anchor = st.t === null ? prev.anchor : { p: st.p, t: st.t };
          }
        }
      }
    }
    const last = states[seen.length - 1];
    let j = last.reduce((b, st, idx) => (st.total < last[b].total ? idx : b), 0);
    if (!Number.isFinite(last[j].total) || (best && best.cost <= last[j].total)) continue;
    const beats: number[] = new Array(seen.length);
    const downbeats: (number | null)[] = new Array(seen.length);
    const cost = last[j].total;
    for (let k = seen.length - 1; k >= 0; k--) {
      beats[k] = states[k][j].p;
      downbeats[k] = states[k][j].t;
      j = states[k][j].from;
    }
    best = { cost, beats, downbeats };
  }
  return best ?? { beats: seen.map((_, k) => k * beatsPerBar), downbeats: seen.map(() => null) };
}

/**
 * A line through points (beat position `p`, time `t`) that ignores the stray ones: the median of
 * the slopes between them, then a least-squares fit of those within `tolerance` seconds of it.
 */
function robustLine(points: { p: number; t: number }[], tolerance: number, minPoints = 3): { intercept: number; slope: number } | null {
  if (points.length < minPoints) return null;
  const pairSlopes: number[] = [];
  for (let a = 0; a < points.length; a++) {
    for (let b = a + 1; b < points.length; b++) {
      if (points[b].p !== points[a].p) pairSlopes.push((points[b].t - points[a].t) / (points[b].p - points[a].p));
    }
  }
  if (pairSlopes.length === 0) return null;
  pairSlopes.sort((x, y) => x - y);
  const slope0 = pairSlopes[pairSlopes.length >> 1];
  const intercepts = points.map((pt) => pt.t - slope0 * pt.p).sort((x, y) => x - y);
  const intercept0 = intercepts[intercepts.length >> 1];
  const kept = points.filter((pt) => Math.abs(pt.t - (intercept0 + slope0 * pt.p)) <= tolerance);
  if (kept.length < minPoints) return null;
  const mp = kept.reduce((s, x) => s + x.p, 0) / kept.length;
  const mt = kept.reduce((s, x) => s + x.t, 0) / kept.length;
  const den = kept.reduce((s, x) => s + (x.p - mp) ** 2, 0);
  if (den <= 0) return null;
  const slope = kept.reduce((s, x) => s + (x.p - mp) * (x.t - mt), 0) / den;
  return { slope, intercept: mt - slope * mp };
}

/** The middle of the stretch `2 * width` long that holds the most of `values`, or null when there are none. */
function mostCommon(values: number[], width: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  let best = { count: 0, at: sorted[0] };
  for (let lo = 0, hi = 0; lo < sorted.length; lo++) {
    while (hi < sorted.length && sorted[hi] - sorted[lo] <= 2 * width) hi++;
    if (hi - lo > best.count) best = { count: hi - lo, at: (sorted[lo] + sorted[hi - 1]) / 2 };
  }
  return best.at;
}

/**
 * Dense chord charts often space a note of length d by sqrt(d), splitting
 * syncopations tied across the beat. Try that engraving only when it accounts
 * for the whole bar AND several different attacks confirm the proposed grid.
 * Free timing, sparse melodies and incompatible layouts keep the audio DP.
 */
function strumGrid(columns: VideoTabBar['columns'], pitches: number[][], beats: number, start: number, length: number, heard: NoteEvent[]) {
  const count = columns.length;
  const slots = beats * 4;
  if (count < 6 || count > slots || slots > 32 || pitches.filter((p) => p.length > 1).length < count / 2) return null;
  const gaps = columns.map((c, i) => (columns[i + 1]?.at ?? 1) - c.at);
  const unit = [...gaps].sort((a, b) => a - b)[Math.floor(count * 0.25)];
  if (unit <= 0 || Math.max(...gaps) < 1.6 * unit) return null;
  const times: number[] = [];
  let slot = 0;
  let confirmed = 0;
  const tolerance = Math.min(0.09, 0.38 * length / slots);
  for (let i = 0; i < count; i++) {
    const time = start + length * slot / slots;
    times.push(time);
    if (i > 0 && heard.some((n) => Math.abs(n.start - time) <= tolerance && pitches[i].includes(n.pitch))) confirmed++;
    const remaining = 4 - slot % 4;
    let best = 0;
    let error = Infinity;
    for (let d = 1; d <= slots - slot - (count - i - 1); d++) {
      const width = remaining < 4 && d > remaining ? Math.sqrt(remaining) + Math.sqrt(d - remaining) : Math.sqrt(d);
      const cost = Math.abs(gaps[i] / unit - width);
      if (cost < error) {
        best = d;
        error = cost;
      }
    }
    if (!best || error > 0.28) return null;
    slot += best;
  }
  return slot === slots && confirmed >= Math.ceil(count * 0.4) ? { times, tolerance } : null;
}

/**
 * The notes of `tab` for an instrument tuned to `tuning` (low string first), timed by the notes
 * heard in the recording. Null when the tab is for another number of strings.
 */
export function notesFromVideoTab(tab: VideoTab, heard: NoteEvent[], tuning: number[], beatsPerBar = 4, duration = Infinity): TabNotes | null {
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

  const pitchesOf = (column: VideoTabBar['columns'][number]) =>
    column.notes.filter((n) => n.fret !== null).map((n) => tuning[tuning.length - 1 - n.line] + n.fret!);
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
  const coarseBarSeconds = best[1] > best[0] ? (tab.bars[best[1]].start - tab.bars[best[0]].start) / (best[1] - best[0]) : median;
  const coarseBeat = coarseBarSeconds / beatsPerBar;

  // Bars that follow one another make a chain; each bar's position is its first beat, counted from
  // the first bar of its chain.
  const chain: number[] = [];
  tab.bars.forEach((_, i) => chain.push(i > 0 && follows(i - 1) ? chain[i - 1] : i));
  const chains = [...new Set(chain)].map((id) => tab.bars.flatMap((_, i) => (chain[i] === id ? [i] : [])));
  // The beat around each bar, from the bars near it following one another at the usual length,
  // `beatsPerBar` beats each: the median of the time per bar between any two of their starts (a
  // bar seen late looks long and the next one short; two bars or more together are right).
  const localBeat = tab.bars.map((_, i) => {
    const last = Math.min(tab.bars.length - 1, i + 8);
    const perBar: number[] = [];
    for (let j = Math.max(0, i - 8); j <= last; ) {
      // A run of usual bars: their starts and the last one's end.
      const points: { at: number; k: number }[] = [];
      let k = j;
      while (k <= last && usual(tab.bars[k])) {
        points.push({ at: tab.bars[k].start, k });
        if (k === last || !follows(k)) break;
        k++;
      }
      if (points.length > 0) {
        const end = points[points.length - 1].k;
        points.push({ at: tab.bars[end].end, k: end + 1 });
      }
      for (let x = 0; x < points.length; x++) {
        for (let y = x + 1; y < points.length; y++) perBar.push((points[y].at - points[x].at) / (points[y].k - points[x].k));
      }
      j = Math.max(k, j) + 1;
    }
    perBar.sort((x, y) => x - y);
    return perBar.length >= 3 ? perBar[perBar.length >> 1] / beatsPerBar : coarseBeat;
  });
  // A first bar cut by the start of the video: only its end is known, so it counts as a full bar.
  const clippedFirst = tab.bars.length > 1 && follows(0) && tab.bars[0].end - tab.bars[0].start < 0.75 * coarseBarSeconds;

  const matches = (pitches: number[], n: NoteEvent) => pitches.some((p) => n.pitch === p || Math.abs(n.pitch - p) === 12);
  // The first notes of a bar, when it starts with them (not with a rest).
  const firstPitches = (i: number) => {
    const [first] = playedColumns(tab.bars[i]);
    if (!first || first.at > DOWNBEAT_AT) return null;
    // A note tied over from the bar before is not played again.
    const pitches = pitchesOf({ ...first, notes: first.notes.filter((n) => !n.tied) });
    return pitches.length > 0 ? pitches : null;
  };
  // A bar lights up a little after (or before) its downbeat is heard, by about the same amount each
  // time, give or take the time between two frames: the delay most notes that may be downbeats are
  // at, from the bars seen.
  const offsets: number[] = [];
  tab.bars.forEach((bar, i) => {
    const pitches = firstPitches(i);
    if (!pitches || (i === 0 && clippedFirst)) return;
    for (const n of near(bar.start - 0.9, bar.start + 0.5)) if (matches(pitches, n)) offsets.push(n.start - bar.start);
  });
  const delay = mostCommon(offsets, 0.3) ?? 0;
  // The times a bar's downbeat may have been heard at: its first notes near where it was seen (on
  // a rolled chord, the earliest of them), or none.
  const downbeatsOf = (i: number): Downbeat[] => {
    const pitches = firstPitches(i);
    if (!pitches) return [{ t: null, cost: 0 }];
    const at = tab.bars[i].start + delay;
    const candidates = near(at - 0.8, at + 0.8).filter((n) => matches(pitches, n));
    const times: number[] = [];
    for (const hit of candidates) {
      let start = hit.start;
      if (pitches.length > 1) {
        for (let earlier = candidates.find((n) => n.start < start - 0.005 && start - n.start <= 0.16 && n.pitch !== hit.pitch); earlier; ) {
          start = earlier.start;
          earlier = candidates.find((n) => n.start < start - 0.005 && start - n.start <= 0.16 && n.pitch !== hit.pitch);
        }
      }
      if (!times.some((t) => Math.abs(t - start) < 0.03)) times.push(start);
    }
    return [
      { t: null, cost: UNHEARD_COST },
      ...times.map((t) => {
        const off = Math.max(0, Math.abs(t - at) - SEEN_SPREAD);
        return { t, cost: (off / 0.2) ** 2 };
      }),
    ];
  };

  // How many beats each bar holds, and when its downbeat was heard. A bar is seen when the first
  // frame after its downbeat shows it lit (a frame every half second), so a start is known to about
  // a quarter of a second and a length, the difference of two starts, only to half a second: 4.5
  // beats then 3.3 are two bars of 4, one seen late. Rounding each length on its own would make
  // them 5 + 3 and put every later bar a beat off. So the beats are counted over the whole chain at
  // once, against where each bar was seen: every bar `beatsPerBar` beats long unless the starts
  // seen, together, ask for another length (a 2/4 bar moves every later bar two beats). And with
  // what was heard: a figure repeated every beat offers a bar's first notes a beat early or late as
  // well, but only the right ones are as far from the downbeats around them as the beats between.
  const position = new Array<number>(tab.bars.length).fill(0);
  const downbeats = new Array<number | null>(tab.bars.length).fill(null);
  for (const members of chains) {
    const from = members[0] === 0 && clippedFirst ? 1 : 0;
    const counted = members.slice(from);
    if (counted.length === 0) continue;
    const result = countBeats(
      counted.map((i) => tab.bars[i].start + delay),
      counted.map((i) => localBeat[i]),
      beatsPerBar,
      counted.map((i) => downbeatsOf(i)),
    );
    counted.forEach((i, k) => {
      position[i] = result.beats[k] + from * beatsPerBar;
      downbeats[i] = result.downbeats[k];
    });
  }

  // Where each bar starts in the recording: on a line through the downbeats heard around it (the
  // tempo may drift over a song), and on its own downbeat when that is heard on the line (a little
  // push or pull of the player). With none heard around it, where it was seen.
  const starts = new Array<number>(tab.bars.length).fill(0);
  const slopes: { slope: number; weight: number }[] = [];
  for (const members of chains) {
    const counted = members.filter((i) => !(i === 0 && clippedFirst));
    const seenLine = robustLine(
      counted.map((i) => ({ p: position[i], t: tab.bars[i].start + delay })),
      0.45,
      2,
    ) ?? {
      intercept: tab.bars[members[0]].start + delay - position[members[0]] * coarseBeat,
      slope: coarseBeat,
    };
    const beat = seenLine.slope;
    const heardPoints = members.flatMap((i) => (downbeats[i] === null ? [] : [{ p: position[i], t: downbeats[i]!, i }]));
    const chainLine = robustLine(heardPoints, 0.2);
    if (chainLine && Math.abs(chainLine.slope / beat - 1) <= 0.12) slopes.push({ slope: chainLine.slope, weight: heardPoints.length });
    for (const i of members) {
      const nearest = heardPoints.filter((pt) => Math.abs(pt.i - i) <= 8);
      const local = robustLine(nearest, 0.12);
      const line =
        local && Math.abs(local.slope / beat - 1) <= 0.15 ? local : chainLine && Math.abs(chainLine.slope / beat - 1) <= 0.12 ? chainLine : null;
      // No line heard: the tempo seen, through the downbeats heard nearest.
      const anchors = (nearest.length > 0 ? nearest : heardPoints).map((pt) => pt.t - beat * pt.p).sort((a, b) => a - b);
      const intercept = anchors.length > 0 ? anchors[anchors.length >> 1] : seenLine.intercept;
      const estimate = line ? line.intercept + line.slope * position[i] : intercept + beat * position[i];
      const own = downbeats[i];
      if (own === null || Math.abs(own - estimate) > Math.max(0.06, 0.12 * beat)) starts[i] = estimate;
      else starts[i] = line ? (own + estimate) / 2 : own;
    }
  }
  const beatsIn = tab.bars.map((b, i) => {
    if (follows(i)) return position[i + 1] - position[i];
    // The last bar of a chain: a bar cut by the end of the video counts as a full bar.
    const dur = b.end - b.start;
    if (tab.bars.length > 1 && i === tab.bars.length - 1 && dur < 0.85 * coarseBarSeconds) return beatsPerBar;
    const minBeats = beatsPerBar >= 4 && dur >= 0.25 * coarseBarSeconds ? 2 : 1;
    return Math.min(2 * beatsPerBar, Math.max(minBeats, Math.round(dur / localBeat[i])));
  });
  slopes.sort((a, b) => a.slope - b.slope);
  const totalWeight = slopes.reduce((s, x) => s + x.weight, 0);
  let beat = coarseBeat;
  for (let k = 0, acc = 0; k < slopes.length; k++) {
    acc += slopes[k].weight;
    if (acc >= totalWeight / 2) {
      beat = slopes[k].slope;
      break;
    }
  }
  const barSeconds = beat * beatsPerBar;
  const ends = tab.bars.map((_, i) => (follows(i) ? starts[i + 1] : starts[i] + beatsIn[i] * beat));

  // Where a column sits in its bar, as a share of the bar's time: tabs leave room before the first
  // note (the same in every bar), so a column at that margin is on the downbeat.
  const margins = tab.bars
    .map((bar) => playedColumns(bar)[0]?.at)
    .filter((at): at is number => at !== undefined && at <= DOWNBEAT_AT)
    .sort((a, b) => a - b);
  const margin = margins[margins.length >> 1] ?? 0;
  const timeIn = (at: number) => Math.max(0, Math.min(1, (at - margin) / Math.max(0.1, 1 - margin)));

  interface Placed {
    start: number;
    pitch: number;
    string: number;
    velocity: number;
    tied: boolean;
    expression?: Pick<NoteEvent, 'attack' | 'onset' | 'bend' | 'release' | 'slideIn' | 'slideOut' | 'vibrato'>;
  }
  const placed: Placed[] = [];
  tab.bars.forEach((bar, b) => {
    const length = ends[b] - starts[b];
    const columns = playedColumns(bar);
    if (columns.length === 0) return;

    // Group audio notes heard during this bar into onset clusters (simultaneous / strummed notes).
    const barHeard = near(starts[b] - 0.1, ends[b] - 0.02);
    const clusters: { time: number; notes: NoteEvent[] }[] = [];
    for (const n of barHeard) {
      const last = clusters[clusters.length - 1];
      if (last && n.start - last.time <= 0.05) last.notes.push(n);
      else clusters.push({ time: n.start, notes: [n] });
    }

    // A printed time signature can push an opening chord far to the
    // right, especially in a short measure. Confirm it against the attack
    // near beat one before treating that whitespace as a leading rest.
    const firstPitches = pitchesOf(columns[0]);
    const openingChord = columns[0].at <= 0.35 && firstPitches.length >= 3 &&
      clusters.some((c) => Math.abs(c.time - starts[b]) <= 0.15 && c.notes.some((n) => firstPitches.includes(n.pitch)));
    const onBeat = columns[0].at <= DOWNBEAT_AT || openingChord;
    const leftMargin = onBeat ? columns[0].at : margin;

    // Monotonic DP alignment between the bar's tab columns and the heard audio onset clusters.
    // Engraved tabs compress long notes horizontally relative to short notes, so searching over the
    // whole bar in monotonic order aligns both half-note holds and dense 16th-note runs cleanly.
    const M = columns.length;
    const K = clusters.length;
    const colPitches = columns.map((c) => pitchesOf(c));
    const grid = onBeat ? strumGrid(columns, colPitches, beatsIn[b], starts[b], length, barHeard) : null;
    const visTimes = grid?.times ?? columns.map((c) => starts[b] + timeIn(c.at) * length);
    const maxDist = Math.max(0.35, 0.35 * length);
    const downbeatTol = Math.min(0.15, 0.25 * beat);
    const minGap = Math.max(0.03, 0.015 * length);

    // Match score for pairing column i with audio cluster j (-Infinity when incompatible).
    const matchScore: number[][] = Array.from({ length: M }, (_, i) => {
      const pitches = colPitches[i];
      const isDownbeat = i === 0 && onBeat;
      return clusters.map((cluster) => {
        if (grid && Math.abs(cluster.time - visTimes[i]) > grid.tolerance) return -Infinity;
        if (isDownbeat && Math.abs(cluster.time - starts[b]) > downbeatTol) return -Infinity;
        if (!isDownbeat && Math.abs(cluster.time - visTimes[i]) > maxDist) return -Infinity;
        let exact = 0;
        let octave = 0;
        for (const p of pitches) {
          if (cluster.notes.some((n) => n.pitch === p)) exact++;
          else if (cluster.notes.some((n) => Math.abs(n.pitch - p) === 12)) octave++;
        }
        if (exact === 0 && octave === 0) return -Infinity;
        const coverage = (exact + 0.5 * octave) / pitches.length;
        const ref = isDownbeat ? starts[b] : visTimes[i];
        const dist = Math.abs(cluster.time - ref) / Math.max(0.25, length);
        const base = exact > 0 ? 1 : 0.45;
        const score = base + 0.6 * coverage - 0.8 * dist;
        return score > 0.35 ? score : -Infinity;
      });
    });

    // bestEnd[i][j]: best monotonic score ending with (column i -> cluster j).
    const bestEnd: number[][] = Array.from({ length: M }, () => new Array<number>(K).fill(-Infinity));
    const prevCol: number[][] = Array.from({ length: M }, () => new Array<number>(K).fill(-1));
    const prevClu: number[][] = Array.from({ length: M }, () => new Array<number>(K).fill(-1));
    // Retain the chronological order of viable predecessors, skipping impossible
    // pairs entirely (especially sparse after confirming a strumming grid).
    const viable: number[][] = Array.from({ length: M }, () => []);
    let bestTotal = 0;
    let bestPair: [number, number] | null = null;
    for (let i = 0; i < M; i++) {
      for (let j = 0; j < K; j++) {
        const s = matchScore[i][j];
        if (!Number.isFinite(s)) continue;
        // Do not let a non-downbeat column grab an onset way closer to barStart than its visual position.
        if (i > 0 || !onBeat) {
          const visFromStart = visTimes[i] - starts[b];
          if (visFromStart > 0.25 && clusters[j].time - starts[b] < 0.45 * visFromStart) continue;
        }
        let bestVal = s;
        let bp = -1;
        let bj = -1;
        for (let pi = 0; pi < i; pi++) {
          const visAtGap = columns[i].at - columns[pi].at;
          const visDt = visTimes[i] - visTimes[pi];
          // Engraved tabs compress long notes (actual > visual), but never collapse a wide gap
          // into a tiny duration or stretch a narrow 16th-note gap into a full beat.
          const needGap = Math.max(minGap * (i - pi), 0.45 * visDt);
          const maxStretch = visAtGap < 0.22 ? 1.85 : 2.6;
          const maxGap = Math.max(0.35, maxStretch * visDt);
          for (const pj of viable[pi]) {
            const actualDt = clusters[j].time - clusters[pj].time;
            if (actualDt < needGap) break;
            if (actualDt > maxGap) continue;
            const ratioPenalty = visDt > 0.15 ? 0.25 * Math.abs(Math.log(actualDt / visDt)) : 0;
            const cand = bestEnd[pi][pj] + s - ratioPenalty;
            if (cand > bestVal) {
              bestVal = cand;
              bp = pi;
              bj = pj;
            }
          }
        }
        viable[i].push(j);
        bestEnd[i][j] = bestVal;
        prevCol[i][j] = bp;
        prevClu[i][j] = bj;
        if (bestVal > bestTotal) {
          bestTotal = bestVal;
          bestPair = [i, j];
        }
      }
    }

    const matchedCluster = new Array<number>(M).fill(-1);
    while (bestPair) {
      const [ci, cj] = bestPair;
      matchedCluster[ci] = cj;
      const pi = prevCol[ci][cj];
      const pj = prevClu[ci][cj];
      bestPair = pi >= 0 && pj >= 0 ? [pi, pj] : null;
    }

    const barAnchors: { at: number; time: number }[] = [];
    // A downbeat column belongs on beat 1 of its bar: keep it within ±0.35 of
    // a 16th slot of `starts[b]` so slight human rubato never pushes beat 1 onto slot 1 or -1.
    const downbeatCap = (length / (beatsPerBar * 4)) * 0.35;
    const clampDownbeat = (t: number) => Math.max(starts[b] - downbeatCap, Math.min(starts[b] + downbeatCap, t));
    if (matchedCluster[0] >= 0 && onBeat) {
      barAnchors.push({ at: columns[0].at, time: clampDownbeat(clusters[matchedCluster[0]].time) });
    } else {
      barAnchors.push({ at: leftMargin, time: starts[b] });
    }
    columns.forEach((column, i) => {
      const cj = matchedCluster[i];
      if (cj < 0) return;
      if (i === 0 && onBeat) return;
      const t = clusters[cj].time;
      if (t > barAnchors[barAnchors.length - 1].time + 0.02 && t < ends[b] - 0.02) {
        barAnchors.push({ at: column.at, time: t });
      }
    });
    barAnchors.push({ at: 1, time: ends[b] });

    const timeOf = (at: number) => {
      const k = barAnchors.findIndex((a) => a.at >= at);
      if (k <= 0) return barAnchors[0].time;
      const [lo, hi] = [barAnchors[k - 1], barAnchors[k]];
      return lo.time + ((at - lo.at) / Math.max(1e-6, hi.at - lo.at)) * (hi.time - lo.time);
    };
    columns.forEach((column, i) => {
      const cj = matchedCluster[i];
      const cluster = cj >= 0 ? clusters[cj] : null;
      const rawStart = cluster?.time ?? grid?.times[i] ?? timeOf(column.at);
      const start = Math.max(0, i === 0 && onBeat ? clampDownbeat(rawStart) : rawStart);
      const pitches = colPitches[i];
      const available = cluster?.notes.filter((n) => Math.abs(n.start - start) <= 0.08) ?? [];
      const velocity = available.find((n) => pitches.includes(n.pitch))?.velocity ?? 0.7;
      for (const n of column.notes) {
        if (n.fret === null) continue;
        const string = tuning.length - 1 - n.line;
        const pitch = tuning[string] + n.fret;
        // An octave match can time a column but cannot identify which string bent.
        // Leave unisons ambiguous, and never import the audio model's fingering.
        const match = pitches.indexOf(pitch) === pitches.lastIndexOf(pitch) ? available.find((a) => a.pitch === pitch) : undefined;
        const placedNote: Placed = { start, pitch, string, velocity: match?.velocity ?? velocity, tied: n.tied };
        if (match) {
          const { attack, onset, bend, release, slideIn, slideOut, vibrato } = match;
          placedNote.expression = n.fret === 0 ? { attack, onset } : { attack, onset, bend, release, slideIn, slideOut, vibrato };
        }
        placed.push(placedNote);
      }
    });
  });
  placed.sort((a, b) => a.start - b.start || a.string - b.string);
  const first = Math.max(0, starts[0]);
  // The final on-screen bar can be a partial bar at a cut. Keep the tempo
  // inferred from complete bars, but never project the score past the file.
  const last = Math.min(duration, Math.max(first + 0.05, ends[ends.length - 1]));
  if (last <= first) return null;

  // Each note rings until the next one on its string (at least one full bar so slow whole notes are
  // never cut short into rests); a tied number only holds the note before.
  const maxRing = Math.max(MAX_RING, barSeconds);
  const notes: NoteEvent[] = [];
  const ringing = new Map<number, NoteEvent>();
  for (const p of placed) {
    if (p.start >= last - 0.001) continue;
    const before = ringing.get(p.string);
    if (before) before.duration = Math.max(0.05, Math.min(maxRing, p.start - before.start));
    if (p.tied && before && before.pitch === p.pitch) continue;
    const note: NoteEvent = { start: Math.max(0, Number(p.start.toFixed(3))), duration: 0, pitch: p.pitch, velocity: p.velocity, string: p.string, ...p.expression };
    notes.push(note);
    ringing.set(p.string, note);
  }
  for (const note of ringing.values()) note.duration = Math.max(0.05, Math.min(maxRing, last - note.start));
  for (const note of notes) note.duration = Math.min(last - note.start, Number(note.duration.toFixed(3)));
  const outside = heard.filter((n) => n.start < first - 0.35 || n.start > last + 0.35);

  // The beats, as a metronome would give them: `beatsPerBar` to each bar of the tab, the first one
  // accented, with no gap, so that the bars TaBello writes are the video's, one for one. TaBello
  // writes a whole piece in one time signature: a shorter bar (2/4 among bars of 4/4) is written as
  // a bar at twice the tempo; a pause between bars belongs to the bar before it, or makes empty bars
  // when it is long; a bar lit for two bars' time counts as two.
  const clicks: number[] = [];
  const accents: number[] = [];
  const addBars = (from: number, to: number) => {
    const safeFrom = Math.max(0, from);
    const safeTo = Math.max(safeFrom + 0.05, to);
    const count = safeTo - safeFrom >= 1.5 * barSeconds ? Math.round((safeTo - safeFrom) / barSeconds) : 1;
    const step = (safeTo - safeFrom) / (count * beatsPerBar);
    for (let k = 0; k < count * beatsPerBar; k++) {
      const time = Math.max(0, Number((safeFrom + k * step).toFixed(3)));
      if (time >= duration) break;
      clicks.push(time);
      if (k % beatsPerBar === 0) accents.push(time);
    }
  };
  tab.bars.forEach((_, i) => {
    // If bar 0 was clipped deep before t = 0 and has no played notes before bar 1, skip emitting
    // a compressed partial click bar before the real music begins.
    if (i === 0 && tab.bars.length > 1 && starts[0] < -0.25 && !notes.some((n) => n.start < starts[1] - 0.05)) return;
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
    clicks: { clicks, accents, period: Math.max(0.16, Math.min(2.99, beat)) },
    count: notes.length,
  };
}

/** Index attacks by pitch once. A sustained note may confirm just one written
 * attack, even in a fast succession of identical notes. Exact pitches get first
 * choice, followed by octave errors only in the final cross-check. */
function indexAttacks(heard: NoteEvent[]) {
  const index = new Map<number, number[]>();
  for (const note of heard) {
    const times = index.get(note.pitch) ?? [];
    times.push(note.start);
    index.set(note.pitch, times);
  }
  for (const times of index.values()) times.sort((a, b) => a - b);
  return index;
}

function compareAttacks(tab: VideoTab, strings: number[], index: Map<number, number[]>, tolerance: number, octaves = false) {
  const candidates: { distance: number; attack: number; pitch: number; written: number; exact: boolean }[] = [];
  let total = 0;
  for (const bar of tab.bars) {
    for (const column of bar.columns) {
      const time = bar.start + column.at * (bar.end - bar.start);
      for (const n of column.notes) {
        if (n.fret === null || n.tied) continue;
        const expected = strings[strings.length - 1 - n.line] + n.fret;
        for (const pitch of octaves ? [expected, expected - 12, expected + 12] : [expected]) {
          const times = index.get(pitch);
          if (!times) continue;
          let lo = 0;
          let hi = times.length;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (times[mid] < time - tolerance) lo = mid + 1;
            else hi = mid;
          }
          for (let k = lo; k < times.length && times[k] <= time + tolerance; k++) {
            candidates.push({ distance: Math.abs(times[k] - time), attack: k, pitch, written: total, exact: pitch === expected });
          }
        }
        total++;
      }
    }
  }
  candidates.sort((a, b) => Number(b.exact) - Number(a.exact) || a.distance - b.distance);
  const used = new Set<string>();
  const confirmed = new Set<number>();
  for (const c of candidates) {
    const key = c.pitch + ':' + c.attack;
    if (used.has(key) || confirmed.has(c.written)) continue;
    used.add(key);
    confirmed.add(c.written);
  }
  return { matched: confirmed.size, total };
}

/** The tuning whose pitches match the most distinct attacks near the written notes. */
export function tabTuning<T extends { strings: number[] }>(tab: VideoTab, heard: NoteEvent[], tunings: T[]): T | null {
  const index = indexAttacks(heard);
  let best: { tuning: T; matches: number } | null = null;
  for (const tuning of tunings) {
    if (tuning.strings.length !== tab.strings) continue;
    const { matched } = compareAttacks(tab, tuning.strings, index, 0.35);
    if (!best || matched > best.matches) best = { tuning, matches: matched };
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
  duration = Infinity,
): VideoTabEvaluation<T> | null {
  const tuning = tabTuning(tab, heard, tunings);
  if (!tuning) return null;
  const reading = notesFromVideoTab(tab, heard, tuning.strings, beatsPerBar, duration);
  if (!reading) return null;

  const { matched, total } = compareAttacks(tab, tuning.strings, indexAttacks(heard), 0.4, true);
  const audioMatchRatio = total > 0 ? matched / total : 0;
  const preferVideoTab = reading.count >= MIN_VIDEO_TAB_NOTES && audioMatchRatio >= MIN_AUDIO_MATCH_RATIO;
  return { preferVideoTab, audioMatchRatio, tuning, reading };
}
