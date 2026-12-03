// Entry point of the transcription utility process: one process per job,
// so the heavy decoding and inference never block the main process, and cancelling is a kill.
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { MAX_SEPARATION_SECONDS, type ClickTrack } from '../../shared/ipc';
import { INSTRUMENTS } from '../../shared/instruments';
import { DEMUCS_SAMPLE_RATE, halveSampleRate, separateSource } from '../separation/demucs';
import type { MainToWorkerMessage, WorkerMessage, WorkerRequest } from './messages';
import { assessNotes } from '../../shared/music-signal';
import { decodeAudio, decodeStereoPlanar, detectNotes, PipelineError, SAMPLE_RATE } from './pipeline';

const post = (message: WorkerMessage) => process.parentPort.postMessage(message);

// Copied next to the bundled worker at build time (see electron.vite.config.ts).
const ASSETS_DIR = path.join(import.meta.dirname, 'transcription-assets');
// ONNX Runtime starts its threads from these files, which cannot run from inside app.asar.
const ORT_DIR = path.join(ASSETS_DIR, 'ort').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);

const progress = (stage: 'extracting' | 'separating' | 'transcribing') => (fraction: number) =>
  post({ type: 'progress', progress: { stage, fraction } });

/** Decodes the recording for Basic Pitch, isolating one instrument first when asked. */
async function loadAudio(data: WorkerRequest, signal: AbortSignal): Promise<Float32Array> {
  if (!data.separation) return decodeAudio(data.ffmpegPath, data.inputPath, { onProgress: progress('extracting'), signal });

  // Demucs works on stereo 44.1 kHz audio; de-interleave directly to minimize peak RAM.
  const { left, right } = await decodeStereoPlanar(data.ffmpegPath, data.inputPath, {
    sampleRate: DEMUCS_SAMPLE_RATE,
    maxSeconds: MAX_SEPARATION_SECONDS,
    onProgress: progress('extracting'),
    signal,
  });
  progress('separating')(0);
  const isolated = await separateSource(left, right, data.separation.source, {
    modelPath: data.separation.modelPath,
    wasmDir: ORT_DIR,
    threads: Math.min(8, availableParallelism()),
    onProgress: progress('separating'),
    signal,
  });
  return halveSampleRate(isolated);
}

const controller = new AbortController();

process.parentPort.on('message', async ({ data: message }: { data: MainToWorkerMessage }) => {
  if (message.type === 'cancel') {
    controller.abort();
    return;
  }
  const data = message.request;
  try {
    const audio = await loadAudio(data, controller.signal);
    if (controller.signal.aborted) throw new PipelineError('cancelled', 'Transcription cancelled.');

    const { minHz, maxHz } = INSTRUMENTS[data.instrument];
    progress('transcribing')(0);
    let metronome: ClickTrack | undefined;
    const notes = await detectNotes(audio, {
      assets: { wasmDir: path.join(ASSETS_DIR, 'wasm'), modelDir: path.join(ASSETS_DIR, 'model') },
      minHz,
      maxHz,
      sensitivity: data.sensitivity,
      onProgress: progress('transcribing'),
      onMetronome: (found) => (metronome = found),
    });

    const durationSeconds = audio.length / SAMPLE_RATE;
    // Nothing musical in the file (speech, noise, silence, or something that is not a recording at
    // all): there is no transcription to show.
    if (assessNotes(notes, durationSeconds) === 'none') {
      throw new PipelineError(
        'no-music',
        'TaBello could not find any instrument in this recording. Make sure it is music — not speech, noise or silence — and that the right instrument is selected.',
      );
    }
    post({ type: 'result', notes, durationSeconds, ...(metronome ? { metronome } : {}) });
    process.exit(0);
  } catch (error) {
    if (controller.signal.aborted) {
      post({ type: 'error', code: 'cancelled', message: 'Transcription cancelled.' });
    } else if (error instanceof PipelineError) {
      post({ type: 'error', code: error.code, message: error.message });
    } else {
      post({ type: 'error', code: 'failed', message: error instanceof Error ? error.message : String(error) });
    }
    process.exit(0);
  }
});
