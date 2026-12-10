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

  // How many beats each bar holds. A clipped first or last bar (when the video starts or ends
  // mid-bar) keeps the full bar length so it never invents a 2x–4x tempo jump; interior short bars
  // (e.g. a 2/4 bar inside 4/4 sampled at 2 fps) snap to at least 2 beats when long enough.
  const beatsIn = tab.bars.map((b, i) => {
    const dur = b.end - b.start;
    if (tab.bars.length > 1 && i === 0 && follows(0) && dur < 0.75 * coarseBarSeconds) return beatsPerBar;
    if (tab.bars.length > 1 && i === tab.bars.length - 1 && !follows(i) && dur < 0.85 * coarseBarSeconds) return beatsPerBar;
    const minBeats = beatsPerBar >= 4 && dur >= 0.25 * coarseBarSeconds ? 2 : 1;
    return Math.min(2 * beatsPerBar, Math.max(minBeats, Math.round(dur / coarseBeat)));
  });

  // Where each bar starts in the audio. The highlight switches to a bar on its downbeat (near
  // `bar.start`, not shifted by the visual left margin `first.at`), so search around `bar.start`.
  // On a rolled/arpeggiated downbeat chord, step back to the earliest matching chord tone in the roll.
  const downbeatWindow = Math.min(0.5, Math.max(0.35, 0.45 * coarseBeat));
  const downbeats = tab.bars.map((bar) => {
    const [first] = playedColumns(bar);
    if (!first || first.at > DOWNBEAT_AT) return null;
    const pitches = pitchesOf(first);
    const candidates = near(bar.start - downbeatWindow, bar.start + downbeatWindow).filter((n) =>
      pitches.some((p) => n.pitch === p || Math.abs(n.pitch - p) === 12),
    );
    const hit = closestTo(candidates, bar.start);
    if (!hit) return null;
    let start = hit.start;
    if (pitches.length > 1) {
      let moved = true;
      while (moved) {
        moved = false;
        const earlier = candidates.find((n) => n.start < start - 0.005 && start - n.start <= 0.16 && n.pitch !== hit.pitch);
        if (earlier) {
          start = earlier.start;
          moved = true;
        }
      }
    }
    return start;
  });

  // Contiguous chains of bars and each bar's beat offset from the start of its chain.
  const chain: number[] = [];
  const buildPositions = () => {
    const pos: number[] = [];
    tab.bars.forEach((_, i) => {
      const linked = i > 0 && follows(i - 1);
      if (chain.length <= i) chain.push(linked ? chain[i - 1] : i);
      pos.push(linked ? pos[i - 1] + beatsIn[i - 1] : 0);
    });
    return pos;
  };
  let position = buildPositions();

  // Verify interior short/unusual bars against surrounding audio-confirmed downbeats so a 2/4 bar
  // sampled at 1.5 s never loses a beat (or steals one from its neighbours).
  for (let i = 1; i < tab.bars.length - 1; i++) {
    if (beatsIn[i] === beatsPerBar) continue;
    let prev = i - 1;
    while (prev >= 0 && chain[prev] === chain[i] && downbeats[prev] === null) prev--;
    let next = i + 1;
    while (next < tab.bars.length && chain[next] === chain[i] && downbeats[next] === null) next++;
    if (prev < 0 || next >= tab.bars.length || chain[prev] !== chain[i] || chain[next] !== chain[i]) continue;
    // Only adjust when bar `i` is the sole unusual bar in (prev, next).
    let otherUnusual = false;
    let otherBeats = 0;
    for (let k = prev; k < next; k++) {
      if (k === i) continue;
      if (beatsIn[k] !== beatsPerBar) otherUnusual = true;
      otherBeats += beatsIn[k];
    }
    if (otherUnusual) continue;
    const totalBeats = Math.round((downbeats[next]! - downbeats[prev]!) / coarseBeat);
    const inferred = totalBeats - otherBeats;
    if (inferred >= 1 && inferred <= 2 * beatsPerBar && inferred !== beatsIn[i]) {
      beatsIn[i] = inferred;
      position = buildPositions();
    }
  }

  // Refine beat length from audio-confirmed downbeats (linear fit across the longest chain with
  // enough confirmed downbeats), eliminating the ±0.5 s frame-step error in video bar boundaries.
  const fitChain = (chainId: number, beatEst: number) => {
    const pts: { p: number; t: number }[] = [];
    for (let i = 0; i < tab.bars.length; i++) {
      if (chain[i] === chainId && downbeats[i] !== null) pts.push({ p: position[i], t: downbeats[i]! });
    }
    if (pts.length < 3 || pts[pts.length - 1].p - pts[0].p < 2 * beatsPerBar) return null;
    const offsets = pts.map((pt) => pt.t - pt.p * beatEst).sort((a, b) => a - b);
    const medOffset = offsets[offsets.length >> 1];
    const ols = (list: { p: number; t: number }[]) => {
      const n = list.length;
      const mp = list.reduce((s, x) => s + x.p, 0) / n;
      const mt = list.reduce((s, x) => s + x.t, 0) / n;
      const num = list.reduce((s, x) => s + (x.p - mp) * (x.t - mt), 0);
      const den = list.reduce((s, x) => s + (x.p - mp) ** 2, 0);
      if (den <= 0) return null;
      const slope = num / den;
      return { slope, intercept: mt - slope * mp };
    };
    const coarseTol = Math.max(0.35, 0.5 * beatEst);
    let inliers = pts.filter((pt) => Math.abs(pt.t - (medOffset + pt.p * beatEst)) <= coarseTol);
    if (inliers.length < 3) return null;
    let line = ols(inliers);
    if (!line) return null;
    // Second pass excluding single-bar downbeat outliers (> 0.20 s off the line).
    const tight = pts.filter((pt) => Math.abs(pt.t - (line!.intercept + line!.slope * pt.p)) <= 0.2);
    if (tight.length >= 3 && tight[tight.length - 1].p - tight[0].p >= 2 * beatsPerBar) {
      const refined = ols(tight);
      if (refined) {
        line = refined;
        inliers = tight;
      }
    }
    if (Math.abs(line.slope / beatEst - 1) > 0.12) return null;
    const residuals = inliers.map((pt) => Math.abs(pt.t - (line!.intercept + line!.slope * pt.p))).sort((a, b) => a - b);
    const p75 = residuals[Math.floor(residuals.length * 0.75)];
    const p90 = residuals[Math.floor(residuals.length * 0.9)];
    const steady = p75 <= 0.12 && p90 <= 0.18;
    return { ...line, inliers, steady, span: inliers[inliers.length - 1].p - inliers[0].p };
  };

  const uniqueChains = [...new Set(chain)];
  const chainFits = new Map<number, ReturnType<typeof fitChain>>();
  for (const cid of uniqueChains) chainFits.set(cid, fitChain(cid, coarseBeat));
  const bestFit = [...chainFits.values()].filter((f): f is NonNullable<typeof f> => f !== null).sort((a, b) => b.span - a.span)[0] ?? null;
  const beat = bestFit ? bestFit.slope : coarseBeat;
  const barSeconds = beat * beatsPerBar;

  // Bar starts: when a chain's audio downbeats lock to a steady tempo, follow that linear beat line
  // directly (zero bar-to-bar tempo jitter); otherwise follow smoothed local downbeat estimates.
  const anchors = tab.bars.map((b, i) => downbeats[i] ?? b.start);
  const starts = tab.bars.map((_, i) => {
    const fit = chainFits.get(chain[i]);
    if (fit?.steady) return fit.intercept + fit.slope * position[i];
    const estimates: number[] = [];
    for (let j = Math.max(0, i - 4); j <= Math.min(tab.bars.length - 1, i + 4); j++) {
      if (chain[j] === chain[i]) estimates.push(anchors[j] + (position[i] - position[j]) * beat);
    }
    estimates.sort((a, b) => a - b);
    const estimate = estimates[estimates.length >> 1];
    const heardStart = downbeats[i];
    if (heardStart === null || Math.abs(heardStart - estimate) > 0.15) return estimate;
    // With a long chain of bars, blend gently instead of hard-snapping single bars (avoids ±4% BPM wobble).
    return fit ? estimate + (heardStart - estimate) * 0.35 : heardStart;
  });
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

    // Monotonic DP alignment between the bar's tab columns and the heard audio onset clusters.
    // Engraved tabs compress long notes horizontally relative to short notes, so searching over the
    // whole bar in monotonic order aligns both half-note holds and dense 16th-note runs cleanly.
    const M = columns.length;
    const K = clusters.length;
    const visTimes = columns.map((c) => starts[b] + timeIn(c.at) * length);
    const colPitches = columns.map((c) => pitchesOf(c));
    const maxDist = Math.max(0.35, 0.35 * length);
    const downbeatTol = Math.min(0.15, 0.25 * beat);
    const minGap = Math.max(0.03, 0.015 * length);

    // Match score for pairing column i with audio cluster j (-Infinity when incompatible).
    const matchScore: number[][] = Array.from({ length: M }, (_, i) => {
      const pitches = colPitches[i];
      const isDownbeat = i === 0 && columns[0].at <= DOWNBEAT_AT;
      return clusters.map((cluster) => {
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
    let bestTotal = 0;
    let bestPair: [number, number] | null = null;
    for (let i = 0; i < M; i++) {
      for (let j = 0; j < K; j++) {
        const s = matchScore[i][j];
        if (!Number.isFinite(s)) continue;
        // Do not let a non-downbeat column grab an onset way closer to barStart than its visual position.
        if (i > 0 || columns[0].at > DOWNBEAT_AT) {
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
          for (let pj = 0; pj < j; pj++) {
            if (!Number.isFinite(bestEnd[pi][pj])) continue;
            const actualDt = clusters[j].time - clusters[pj].time;
            if (actualDt < needGap || actualDt > maxGap) continue;
            const ratioPenalty = visDt > 0.15 ? 0.25 * Math.abs(Math.log(actualDt / visDt)) : 0;
            const cand = bestEnd[pi][pj] + s - ratioPenalty;
            if (cand > bestVal) {
              bestVal = cand;
              bp = pi;
              bj = pj;
            }
          }
        }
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
    // A downbeat column (at <= DOWNBEAT_AT) belongs on beat 1 of its bar: keep it within ±0.35 of
    // a 16th slot of `starts[b]` so slight human rubato never pushes beat 1 onto slot 1 or -1.
    const downbeatCap = (length / (beatsPerBar * 4)) * 0.35;
    const clampDownbeat = (t: number) => Math.max(starts[b] - downbeatCap, Math.min(starts[b] + downbeatCap, t));
    if (matchedCluster[0] >= 0 && columns[0].at <= DOWNBEAT_AT) {
      barAnchors.push({ at: columns[0].at, time: clampDownbeat(clusters[matchedCluster[0]].time) });
    } else {
      barAnchors.push({ at: margin, time: starts[b] });
    }
    columns.forEach((column, i) => {
      const cj = matchedCluster[i];
      if (cj < 0) return;
      if (i === 0 && columns[0].at <= DOWNBEAT_AT) return;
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
      const rawStart = cluster ? cluster.time : timeOf(column.at);
      const start = Math.max(0, i === 0 && columns[0].at <= DOWNBEAT_AT ? clampDownbeat(rawStart) : rawStart);
      const pitches = colPitches[i];
      const matchedNote = cluster
        ? (cluster.notes.find((n) => pitches.includes(n.pitch)) ??
          cluster.notes.find((n) => pitches.some((p) => Math.abs(n.pitch - p) === 12)) ??
          cluster.notes[0])
        : null;
      for (const n of column.notes) {
        if (n.fret === null) continue;
        const string = tuning.length - 1 - n.line;
        placed.push({ start, pitch: tuning[string] + n.fret, string, velocity: matchedNote?.velocity ?? 0.7, tied: n.tied });
      }
    });
  });
  placed.sort((a, b) => a.start - b.start || a.string - b.string);
  const first = Math.max(0, starts[0]);
  const last = Math.max(first + 0.05, ends[ends.length - 1]);

  // Each note rings until the next one on its string (at least one full bar so slow whole notes are
  // never cut short into rests); a tied number only holds the note before.
  const maxRing = Math.max(MAX_RING, barSeconds);
  const notes: NoteEvent[] = [];
  const ringing = new Map<number, NoteEvent>();
  for (const p of placed) {
    const before = ringing.get(p.string);
    if (before) before.duration = Math.max(0.05, Math.min(maxRing, p.start - before.start));
    if (p.tied && before && before.pitch === p.pitch) continue;
    const note: NoteEvent = { start: Math.max(0, Number(p.start.toFixed(3))), duration: 0, pitch: p.pitch, velocity: p.velocity, string: p.string };
    notes.push(note);
    ringing.set(p.string, note);
  }
  for (const note of ringing.values()) note.duration = Math.max(0.05, Math.min(maxRing, last - note.start));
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
    const safeFrom = Math.max(0, from);
    const safeTo = Math.max(safeFrom + 0.05, to);
    const count = safeTo - safeFrom >= 1.5 * barSeconds ? Math.round((safeTo - safeFrom) / barSeconds) : 1;
    const step = (safeTo - safeFrom) / (count * beatsPerBar);
    for (let k = 0; k < count * beatsPerBar; k++) {
      const time = Math.max(0, Number((safeFrom + k * step).toFixed(3)));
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
