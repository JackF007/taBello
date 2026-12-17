// Reads GuitarSet annotations (JAMS files): one "note_midi" annotation per string.
// https://guitarset.weebly.com/ — data_source "0" is the low E string.
import type { NoteEvent } from '../../src/shared/ipc';

export interface ReferenceNote extends NoteEvent {
  /** String index, 0 = lowest (as in TaBello's tunings). */
  string: number;
}

interface Observation<T = number> {
  time: number;
  duration: number;
  value: T;
}

interface JamsAnnotation {
  namespace: string;
  annotation_metadata?: { data_source?: string };
  /** A list of observations, or (older JAMS) parallel arrays. Values are numbers, or labels (chords). */
  data: Observation<unknown>[] | { time: number[]; duration: number[]; value: unknown[] };
}

function observations<T = number>(data: JamsAnnotation['data']): Observation<T>[] {
  if (Array.isArray(data)) return data as Observation<T>[];
  return data.time.map((time, i) => ({ time, duration: data.duration[i], value: data.value[i] as T }));
}

/** A chord played, as GuitarSet labels it (`A:min`, `G:7`, `N` for none). */
export interface ReferenceChord {
  start: number;
  end: number;
  label: string;
}

export function parseJams(json: unknown): { notes: ReferenceNote[]; tempo: number | null; chords: ReferenceChord[] } {
  const annotations = (json as { annotations?: JamsAnnotation[] }).annotations ?? [];
  const notes: ReferenceNote[] = [];
  for (const annotation of annotations.filter((a) => a.namespace === 'note_midi')) {
    const string = Number(annotation.annotation_metadata?.data_source);
    if (!Number.isInteger(string)) continue;
    for (const { time, duration, value } of observations(annotation.data)) {
      // Pitches are annotated in fractional MIDI (bends, intonation).
      notes.push({ start: time, duration, pitch: Math.round(value), velocity: 1, string });
    }
  }
  const tempo = annotations.find((a) => a.namespace === 'tempo');
  const tempoValue = tempo ? observations(tempo.data)[0]?.value : undefined;
  // Two chord annotations: the lead sheet's chords (D#:maj), and a transcription of the voicings
  // played (D#:sus2(7)/1, its data source says how it was made). The lead sheet names chords the
  // way a chart does, as TaBello does, so it is the one compared with.
  const leadSheet = annotations.find((a) => a.namespace === 'chord' && !a.annotation_metadata?.data_source);
  const chords = leadSheet
    ? observations<string>(leadSheet.data).map(({ time, duration, value }) => ({
        start: time,
        end: time + duration,
        label: String(value),
      }))
    : [];
  return { notes: notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch), tempo: tempoValue ?? null, chords };
}
