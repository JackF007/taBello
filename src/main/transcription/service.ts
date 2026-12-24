import { app, utilityProcess, type UtilityProcess } from 'electron';
import ffmpegStatic from 'ffmpeg-static';
import { existsSync } from 'node:fs';
import path from 'node:path';
import type { ClickTrack, IpcResult, NoteEvent, SeparationPart, Sensitivity, TranscriptionProgress } from '../../shared/ipc';
import type { InstrumentId } from '../../shared/instruments';
import { log } from '../log';
import type { MainToWorkerMessage, WorkerMessage, WorkerRequest } from './messages';

export type SeparationJob = NonNullable<WorkerRequest['separation']>;

const WORKER_PATH = path.join(import.meta.dirname, 'transcriptionWorker.js');

export interface TranscriptionOutput {
  notes: NoteEvent[];
  tone?: import('../../shared/tone').ToneProfile;
  basicNotes?: NoteEvent[];
  durationSeconds: number;
  metronome?: ClickTrack;
  /** Parts saved in the separation's stems folder. */
  stems?: SeparationPart[];
  /** Bowed notes (a violin) taken out of `notes`. */
  bowed?: NoteEvent[];
}

/** Detection options beyond the instrument's defaults. */
export interface DetectionOptions {
  range?: { minHz: number; maxHz: number };
  splitBowed?: boolean;
  duet?: boolean;
  tabCNN?: boolean;
}

interface ActiveJob {
  child: UtilityProcess;
  cancelled: boolean;
  killTimer?: ReturnType<typeof setTimeout>;
}

let active: ActiveJob | null = null;

/** In a packaged app the binary is unpacked next to app.asar (see asarUnpack in electron-builder.yml). */
function ffmpegPath(): string | null {
  return ffmpegStatic?.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`) ?? null;
}

export function cancelTranscription(): void {
  if (!active || active.cancelled) return;
  active.cancelled = true;
  const { child } = active;
  try {
    child.postMessage({ type: 'cancel' } satisfies MainToWorkerMessage);
  } catch {
    child.kill();
    return;
  }
  // Give the worker 1 s to terminate its FFmpeg child cleanly before force-killing.
  active.killTimer = setTimeout(() => child.kill(), 1000);
}

/** Runs one transcription job in a dedicated utility process. Only one job runs at a time. */
export function transcribe(
  inputPath: string,
  instrument: InstrumentId,
  sensitivity: Sensitivity,
  onProgress: (progress: TranscriptionProgress) => void,
  separation?: SeparationJob,
  detection: DetectionOptions = {},
): Promise<IpcResult<TranscriptionOutput>> {
  if (active) {
    return Promise.resolve({ ok: false, error: { code: 'busy', message: 'Another transcription is already running.' } });
  }
  const binary = ffmpegPath();
  if (!binary) {
    return Promise.resolve({ ok: false, error: { code: 'failed', message: 'FFmpeg is not available for this platform.' } });
  }
  // The file can be missing when its download failed or an antivirus quarantined it.
  if (!existsSync(binary)) {
    return Promise.resolve({
      ok: false,
      error: {
        code: 'failed',
        message: app.isPackaged
          ? `FFmpeg, which TaBello uses to read audio and video, is missing (${binary}); an antivirus may have quarantined it. Reinstall TaBello, or restore the file from the antivirus quarantine.`
          : `FFmpeg is missing (${binary}). Run "npm rebuild ffmpeg-static" in the TaBello folder (an antivirus may have quarantined the file), then start TaBello again.`,
      },
    });
  }

  const child = utilityProcess.fork(WORKER_PATH, [], { serviceName: 'TaBello transcription', stdio: ['ignore', 'ignore', 'pipe'] });
  const job: ActiveJob = { child, cancelled: false };
  active = job;

  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    const trimmed = chunk.trim();
    if (trimmed) log('error', `Worker: ${trimmed.slice(0, 1000)}`);
  });

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: IpcResult<TranscriptionOutput>, killNow = false) => {
      if (settled) return;
      settled = true;
      if (job.killTimer) clearTimeout(job.killTimer);
      if (active === job) active = null;
      if (killNow) child.kill();
      else setTimeout(() => child.kill(), 500);
      resolve(result);
    };

    child.on('message', (message: WorkerMessage) => {
      if (message.type === 'progress') onProgress(message.progress);
      else if (message.type === 'result')
        finish({
          ok: true,
          value: {
            notes: message.notes,
            ...(message.tone ? { tone: message.tone } : {}),
            ...(message.basicNotes ? { basicNotes: message.basicNotes } : {}),
            durationSeconds: message.durationSeconds,
            ...(message.metronome ? { metronome: message.metronome } : {}),
            ...(message.stems ? { stems: message.stems as SeparationPart[] } : {}),
            ...(message.bowed ? { bowed: message.bowed } : {}),
          },
        });
      else finish({ ok: false, error: { code: message.code, message: message.message } });
    });

    child.on('error', (type, location, report) => {
      log('error', `Transcription worker error (${type} at ${location}): ${report}`);
      finish({ ok: false, error: { code: 'failed', message: 'The transcription worker encountered an unexpected error.' } }, true);
    });

    child.on('exit', (code) => {
      if (job.cancelled) finish({ ok: false, error: { code: 'cancelled', message: 'Transcription cancelled.' } }, true);
      else finish({ ok: false, error: { code: 'failed', message: `The transcription process stopped unexpectedly (code ${code}).` } }, true);
    });

    onProgress({ stage: 'starting', fraction: 0 });
    const request: WorkerRequest = { inputPath, ffmpegPath: binary, instrument, sensitivity, separation, ...detection };
    child.once('spawn', () => child.postMessage({ type: 'start', request } satisfies MainToWorkerMessage));
  });
}
