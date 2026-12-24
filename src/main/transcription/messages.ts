import type { ClickTrack, ErrorCode, NoteEvent, Sensitivity, TranscriptionProgress } from '../../shared/ipc';
import type { InstrumentId } from '../../shared/instruments';
import type { DemucsSource } from '../separation/demucs';

/** Main → transcription worker. */
export interface WorkerRequest {
  inputPath: string;
  ffmpegPath: string;
  instrument: InstrumentId;
  sensitivity: Sensitivity;
  /**
   * Isolate one source with Demucs before detecting notes. With `stemsDir`, the `keep` parts are
   * also saved there (as FLAC), to be transcribed later without separating again.
   */
  separation?: { modelPath: string; source: DemucsSource; stemsDir?: string; keep?: DemucsSource[] };
  /** Detect notes in this range instead of the instrument's (a saved part: piano, vocals, other). */
  range?: { minHz: number; maxHz: number };
  /** Tell bowed notes (a violin) from the plucked ones and return them apart (guitar). */
  splitBowed?: boolean;
  duet?: boolean;
  tabCNN?: boolean;
}

/** Main → transcription worker. */
export type MainToWorkerMessage =
  | { type: 'start'; request: WorkerRequest }
  | { type: 'cancel' };

/** Transcription worker → main. */
export type WorkerMessage =
  | { type: 'progress'; progress: TranscriptionProgress }
  | {
      type: 'result';
      notes: NoteEvent[];
      tone?: import('../../shared/tone').ToneProfile;
      basicNotes?: NoteEvent[];
      durationSeconds: number;
      metronome?: ClickTrack;
      /** Parts saved in `separation.stemsDir` (those with music in them). */
      stems?: DemucsSource[];
      /** Bowed notes taken out of `notes` (see bowed.ts). */
      bowed?: NoteEvent[];
    }
  | { type: 'error'; code: ErrorCode; message: string };
