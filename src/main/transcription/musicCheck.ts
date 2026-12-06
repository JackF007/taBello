// Rejects non-musical recordings (silence, ambient/broadband noise, pure speech/vlogs, sparse
// sound effects) before or right after pitch detection so they are not turned into bogus tabs.
// Evaluates sliding windows so a guitar lesson that mixes talking with playing is always accepted.
import type { NoteEvent } from '../../shared/ipc';

export interface AudioCheck {
  /** True when at least one window of the audio contains tonal/harmonic energy. */
  musical: boolean;
  /** Why it was rejected when `musical` is false. */
  reason?: 'silence' | 'noise';
  /** Per-window acoustic stats (reused after pitch detection to distinguish speech from music). */
  windows: AudioWindowStats[];
}

export interface AudioWindowStats {
  start: number;
  end: number;
  /** Fraction of active frames with high zero-crossing rate (unvoiced fricatives / hiss). */
  highZcr: number;
  /** Standard deviation of zero-crossing rate (high when voiced vowels alternate with fricatives). */
  zcrStd: number;
  /** 90th-percentile autocorrelation harmonicity in the musical pitch range (0..1). */
  p90Harmonicity: number;
}

const WINDOW_SECONDS = 8;
const WINDOW_HOP_SECONDS = 4;
const FRAME_SIZE = 1024;
const FRAME_HOP = 512;
const SILENCE_RMS = 0.002;
const ACTIVE_FRAME_RMS = 0.006;
/** Below this 90th-percentile harmonicity in every window, the audio has no tonal instrument. */
const MIN_HARMONICITY = 0.42;

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

function analyzeWindow(pcm: Float32Array, sampleRate: number, startSec: number, endSec: number): AudioWindowStats & { activeRatio: number } {
  const startSample = Math.max(0, Math.floor(startSec * sampleRate));
  const endSample = Math.min(pcm.length, Math.floor(endSec * sampleRate));
  const totalFrames = Math.floor((endSample - startSample - FRAME_SIZE) / FRAME_HOP);
  if (totalFrames <= 0) return { start: startSec, end: endSec, highZcr: 0, zcrStd: 0, p90Harmonicity: 0, activeRatio: 0 };

  // Sample up to ~80 frames per 8-second window (fast: < 2ms per window).
  const stride = Math.max(1, Math.floor(totalFrames / 80));
  const minLag = Math.max(8, Math.floor(sampleRate / 1200));
  const maxLag = Math.min(FRAME_SIZE >> 1, Math.floor(sampleRate / 45));
  const corrLen = FRAME_SIZE >> 1;

  const zcrs: number[] = [];
  const harmonicities: number[] = [];
  let active = 0;
  let highZcrCount = 0;
  let checked = 0;

  for (let f = 0; f < totalFrames; f += stride) {
    checked++;
    const off = startSample + f * FRAME_HOP;
    let energy = 0;
    let zc = 0;
    for (let i = 0; i < FRAME_SIZE; i++) {
      const s = pcm[off + i];
      energy += s * s;
      if (i > 0 && (s >= 0) !== (pcm[off + i - 1] >= 0)) zc++;
    }
    const rms = Math.sqrt(energy / FRAME_SIZE);
    const zcr = zc / FRAME_SIZE;
    zcrs.push(zcr);
    if (rms < ACTIVE_FRAME_RMS) continue;
    active++;
    if (zcr > 0.16) highZcrCount++;

    let r0 = 0;
    for (let i = 0; i < corrLen; i += 2) r0 += pcm[off + i] * pcm[off + i];
    if (r0 < 1e-8) continue;
    let best = 0;
    for (let lag = minLag; lag <= maxLag; lag += 2) {
      let dot = 0;
      let rLag = 0;
      for (let i = 0; i < corrLen; i += 2) {
        const a = pcm[off + i];
        const b = pcm[off + i + lag];
        dot += a * b;
        rLag += b * b;
      }
      const norm = dot / Math.sqrt(r0 * rLag + 1e-12);
      if (norm > best) best = norm;
    }
    harmonicities.push(best);
  }

  const meanZcr = zcrs.reduce((a, b) => a + b, 0) / Math.max(1, zcrs.length);
  const zcrStd = Math.sqrt(zcrs.reduce((a, b) => a + (b - meanZcr) ** 2, 0) / Math.max(1, zcrs.length));
  return {
    start: startSec,
    end: endSec,
    highZcr: active > 0 ? highZcrCount / active : 0,
    zcrStd,
    p90Harmonicity: percentile(harmonicities, 90),
    activeRatio: checked > 0 ? active / checked : 0,
  };
}

/**
 * Fast pre-check on decoded mono audio (runs before Demucs and Basic Pitch).
 * Rejects silence and non-tonal broadband noise (wind, rain, static, applause, room tone) while
 * accepting any recording that has tonal harmonic content in at least one window.
 */
export function checkAudioSignal(pcm: Float32Array, sampleRate: number): AudioCheck {
  if (pcm.length === 0) return { musical: false, reason: 'silence', windows: [] };
  let sumSq = 0;
  let peak = 0;
  const step = Math.max(1, Math.floor(pcm.length / 200_000));
  let count = 0;
  for (let i = 0; i < pcm.length; i += step) {
    const s = pcm[i];
    const abs = Math.abs(s);
    if (abs > peak) peak = abs;
    sumSq += s * s;
    count++;
  }
  const rms = Math.sqrt(sumSq / Math.max(1, count));
  if (peak < 0.005 || rms < SILENCE_RMS) return { musical: false, reason: 'silence', windows: [] };

  const duration = pcm.length / sampleRate;
  const windows: (AudioWindowStats & { activeRatio: number })[] = [];
  if (duration <= WINDOW_SECONDS + 2) {
    windows.push(analyzeWindow(pcm, sampleRate, 0, duration));
  } else {
    for (let t = 0; t + WINDOW_HOP_SECONDS <= duration; t += WINDOW_HOP_SECONDS) {
      windows.push(analyzeWindow(pcm, sampleRate, t, Math.min(duration, t + WINDOW_SECONDS)));
    }
  }

  const hasTonalWindow = windows.some((w) => w.activeRatio >= 0.05 && w.p90Harmonicity >= MIN_HARMONICITY);
  if (!hasTonalWindow) return { musical: false, reason: 'noise', windows };
  return { musical: true, windows };
}

const isGlidy = (n: NoteEvent) => Math.abs(n.slideIn ?? 0) >= 0.5 || Math.abs(n.slideOut ?? 0) >= 0.5 || (n.bend ?? 0) >= 0.5;
const isSustainedSteady = (n: NoteEvent) => n.duration >= 0.28 && Math.abs(n.slideIn ?? 0) < 0.8 && Math.abs(n.slideOut ?? 0) < 0.8;

/**
 * Post-detection check that distinguishes real music (including guitar lessons with talking,
 * bend-heavy blues solos, and fast 16th-note runs) from non-musical videos (speech/vlogs/podcasts
 * or long clips with only a few stray sound effects).
 */
export function hasMusicalNotes(notes: readonly NoteEvent[], durationSeconds: number, audioWindows: readonly AudioWindowStats[]): boolean {
  if (notes.length < 2) return false;

  // Short recordings (e.g. a 2-second test arpeggio or single chord): evaluate as one window.
  const windows: AudioWindowStats[] =
    audioWindows.length > 0
      ? [...audioWindows]
      : [{ start: 0, end: Math.max(durationSeconds, 1), highZcr: 0, zcrStd: 0, p90Harmonicity: 1 }];

  // Long recordings with only a few scattered stray blips (never even 4 notes in any 8s window).
  if (durationSeconds >= 20 && notes.length / durationSeconds < 0.08) {
    const anyActiveMusicalCluster = windows.some((w) => notes.filter((n) => n.start >= w.start && n.start < w.end).length >= 4);
    if (!anyActiveMusicalCluster) return false;
  }

  // Evaluate each window with enough detected notes: a recording is musical if AT LEAST ONE window
  // shows musical note behaviour (so a guitar lesson with 70% talking and 30% playing passes).
  const minWindowNotes = durationSeconds <= 10 ? Math.min(2, notes.length) : 3;
  let evaluatedWindows = 0;
  for (const w of windows) {
    const inWin = notes.filter((n) => n.start >= w.start && n.start < w.end);
    if (inWin.length < minWindowNotes) continue;
    evaluatedWindows++;

    const durs = inWin.map((n) => n.duration).sort((a, b) => a - b);
    const medDur = durs[durs.length >> 1];
    const glideRatio = inWin.filter(isGlidy).length / inWin.length;
    const steadyCount = inWin.filter(isSustainedSteady).length;
    const steadyRatio = steadyCount / inWin.length;
    const speechAudio = w.highZcr >= 0.08 && w.zcrStd >= 0.06;

    // Speech produces short, continuously gliding vocal pitch fragments rather than steady fretted notes.
    const pureSpeechNotes = medDur < 0.22 && glideRatio >= 0.5 && steadyCount < 3;
    const speechWithFricatives = speechAudio && medDur < 0.26 && glideRatio >= 0.35 && steadyRatio < 0.25;
    if (!pureSpeechNotes && !speechWithFricatives) return true;
  }

  // If no window reached `minWindowNotes` (e.g. very sparse notes across a short clip), keep the
  // existing assessNotes behaviour rather than rejecting a slow 3-note melody.
  return evaluatedWindows === 0;
}
