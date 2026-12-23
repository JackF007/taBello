// Benchmarks TaBello on GuitarSet tracks: transcription accuracy and string (fingering) accuracy.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { NoteEvent, Sensitivity } from '../../src/shared/ipc';
import { INSTRUMENTS } from '../../src/shared/instruments';
import { decodeAudio, detectNotes, type ModelAssets } from '../../src/main/transcription/pipeline';
import { detectGuitarNotes, type TabAssets } from '../../src/main/transcription/tabcnn';
import { arrange } from '../../src/renderer/src/lib/music/arrange';
import { chordLabels } from '../../src/renderer/src/lib/music/export';
import { estimateTempo } from '../../src/renderer/src/lib/music/theory';
import { parseJams } from './jams';
import {
  chordAccuracy,
  fragmentation,
  matchNotes,
  noteScores,
  offsetScores,
  rhythmError,
  stringAccuracy,
  unmatchedKinds,
  type Scores,
  type UnmatchedKind,
} from './metrics';

export interface TrackResult extends Scores {
  track: string;
  referenceNotes: number;
  detectedNotes: number;
  /** String accuracy of the full pipeline, on correctly detected notes. */
  stringAccuracy: number;
  /** String accuracy of the fingering alone, arranging the reference notes. */
  fingeringAccuracy: number;
  /** Detected notes per labelled note (1 is best). */
  fragmentation: number;
  /** Note F1 counting a note only if it also ends in time. */
  offsetF1: number;
  /** Median seconds between where a note is written and where it was played. */
  rhythmError: number;
  /** Share of beats whose chord name matches the label; null on solo tracks (no chords to name). */
  chordAccuracy: number | null;
  /** Detected notes matching no labelled note, by likely cause. */
  unmatched: Record<UnmatchedKind, number>;
}

const guitar = INSTRUMENTS.guitar;
// GuitarSet is recorded in standard tuning, without capo.
const standard = guitar.tunings[0].strings;

function arrangeNotes(notes: NoteEvent[]) {
  const tempo = estimateTempo(notes);
  return arrange(notes, { tuning: standard, frets: guitar.frets, bpm: tempo.bpm, offset: tempo.offset });
}

export async function benchmarkTrack(options: {
  jamsPath: string;
  audioPath: string;
  ffmpegPath: string;
  assets: ModelAssets;
  sensitivity?: Sensitivity;
  tabCNN?: TabAssets;
}): Promise<TrackResult> {
  const { notes: reference, chords } = parseJams(JSON.parse(await readFile(options.jamsPath, 'utf8')));
  const audio = await decodeAudio(options.ffmpegPath, options.audioPath);
  const detection = {
    assets: options.assets,
    minHz: guitar.minHz,
    maxHz: guitar.maxHz,
    sensitivity: options.sensitivity,
  };
  const detected = options.tabCNN ? (await detectGuitarNotes(audio, detection, options.tabCNN)).notes : await detectNotes(audio, detection);
  return scoreTrack(path.basename(options.jamsPath, '.jams'), reference, chords, detected);
}

/** Scores the notes detected in one track against its labels. */
export function scoreTrack(track: string, reference: ReturnType<typeof parseJams>['notes'], chords: ReturnType<typeof parseJams>['chords'], detected: NoteEvent[]): TrackResult {
  const matches = matchNotes(reference, detected);
  // The fingering alone: arrange the true notes (without their strings) and compare.
  const unlabeled = reference.map(({ string: _string, ...note }) => note);
  const oracle = reference.map((_, i) => [i, i] as [number, number]);
  const arrangement = arrangeNotes(detected);
  // Chords are named only on accompaniment ("comp") recordings: a solo line has no chord to name.
  const comp = track.includes('_comp') && chords.length > 0;

  return {
    track,
    referenceNotes: reference.length,
    detectedNotes: detected.length,
    ...noteScores(reference.length, detected.length, matches.length),
    stringAccuracy: stringAccuracy(reference, arrangement, matches),
    fingeringAccuracy: stringAccuracy(reference, arrangeNotes(unlabeled), oracle),
    fragmentation: fragmentation(reference, detected),
    offsetF1: offsetScores(reference, detected).f1,
    rhythmError: rhythmError(reference, arrangement, matches),
    chordAccuracy: comp ? chordAccuracy(chords, arrangement, chordLabels(arrangement, standard, guitar.frets, 0, false)) : null,
    unmatched: unmatchedKinds(reference, detected, matches),
  };
}

type Summary = Omit<TrackResult, 'track' | 'chordAccuracy'> & { tracks: number; chordAccuracy: number | null };

export function summarize(results: TrackResult[]): Summary {
  type Numeric = 'referenceNotes' | 'detectedNotes' | 'precision' | 'recall' | 'f1' | 'stringAccuracy' | 'fingeringAccuracy' | 'fragmentation' | 'offsetF1' | 'rhythmError';
  const mean = (key: Numeric) => results.reduce((sum, r) => sum + r[key], 0) / Math.max(1, results.length);
  const comp = results.filter((r) => r.chordAccuracy !== null);
  const unmatched = { restart: 0, neighbour: 0, overtone: 0, noise: 0 };
  for (const r of results) for (const kind of Object.keys(unmatched) as UnmatchedKind[]) unmatched[kind] += r.unmatched[kind];
  return {
    tracks: results.length,
    referenceNotes: mean('referenceNotes'),
    detectedNotes: mean('detectedNotes'),
    precision: mean('precision'),
    recall: mean('recall'),
    f1: mean('f1'),
    stringAccuracy: mean('stringAccuracy'),
    fingeringAccuracy: mean('fingeringAccuracy'),
    fragmentation: mean('fragmentation'),
    offsetF1: mean('offsetF1'),
    rhythmError: mean('rhythmError'),
    chordAccuracy: comp.length ? comp.reduce((sum, r) => sum + r.chordAccuracy!, 0) / comp.length : null,
    unmatched,
  };
}
