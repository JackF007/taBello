// Measures a transcription of a local recording, for recordings that cannot be added to the
// repository (under copyright): the same decoding, separation and detection as the app, and for each
// time range the number of notes written, and of notes at or above a pitch. Prints JSON; writes
// nothing to disk.
//
//   npm run measure -- <audio or video> [--isolate guitar|bass|ukulele] [--model <htdemucs .onnx>]
//                      [--range 0-45 --range 60-150 ...] [--min-pitch 79]
//
// --model defaults to TABELLO_DEMUCS_MODEL. With a guitar or ukulele, the bowed notes told apart
// (bowed.ts) are counted too.
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import type { NoteEvent } from '../../src/shared/ipc';
import { INSTRUMENTS, isInstrumentId, type InstrumentId } from '../../src/shared/instruments';
import { DEMUCS_SAMPLE_RATE, halveSampleRate, separateParts, type DemucsSource } from '../../src/main/separation/demucs';
import { splitBowed } from '../../src/main/transcription/bowed';
import { decodeAudio, decodeStereoPlanar, detectNotes, SAMPLE_RATE } from '../../src/main/transcription/pipeline';

const require = createRequire(import.meta.url);
const assets = {
  wasmDir: path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm')),
  modelDir: path.join(path.dirname(require.resolve('@spotify/basic-pitch/package.json')), 'model'),
};

function parseArgs(argv: string[]) {
  const options = { input: '', instrument: 'guitar' as InstrumentId, isolate: false, model: process.env.TABELLO_DEMUCS_MODEL ?? '', ranges: [] as [number, number][], minPitch: 79 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i] ?? '';
    if (arg === '--') continue;
    if (arg === '--isolate') {
      const id = next();
      if (!isInstrumentId(id)) throw new Error(`Unknown instrument: ${id}`);
      options.instrument = id;
      options.isolate = true;
    } else if (arg === '--instrument') {
      const id = next();
      if (!isInstrumentId(id)) throw new Error(`Unknown instrument: ${id}`);
      options.instrument = id;
    } else if (arg === '--model') options.model = next();
    else if (arg === '--min-pitch') options.minPitch = Number(next());
    else if (arg === '--range') {
      const [from, to] = next().split('-').map(Number);
      if (!(to > from)) throw new Error('A range is <from>-<to>, in seconds.');
      options.ranges.push([from, to]);
    } else if (!options.input) options.input = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  if (!options.input) throw new Error('Usage: npm run measure -- <audio or video> [--isolate guitar] [--range 0-45] [--min-pitch 79]');
  if (options.isolate && !options.model) throw new Error('--isolate needs the model: --model <path> or TABELLO_DEMUCS_MODEL.');
  return options;
}

async function audioOf(options: ReturnType<typeof parseArgs>): Promise<Float32Array> {
  if (!options.isolate) return decodeAudio(ffmpegPath!, options.input);
  const { left, right } = await decodeStereoPlanar(ffmpegPath!, options.input, { sampleRate: DEMUCS_SAMPLE_RATE });
  // The part the app separates for this instrument (a four-part model gives "other" instead).
  const part: DemucsSource = options.instrument === 'bass' ? 'bass' : 'guitar';
  const isolated = new Float32Array(left.length);
  let at = 0;
  await separateParts(
    left,
    right,
    [part],
    { modelPath: options.model, wasmDir: path.dirname(require.resolve('onnxruntime-web')), threads: Math.min(8, availableParallelism()) },
    (_part, samples) => {
      isolated.set(samples, at);
      at += samples.length;
    },
  );
  return halveSampleRate(isolated);
}

const options = parseArgs(process.argv.slice(2));
const started = Date.now();
const audio = await audioOf(options);
const { minHz, maxHz } = INSTRUMENTS[options.instrument];
const detected = await detectNotes(audio, { assets, minHz, maxHz, sensitivity: 'normal' });
const fretted = options.instrument !== 'bass';
const { plucked, bowed } = fretted ? splitBowed(audio, SAMPLE_RATE, detected) : { plucked: detected, bowed: [] as NoteEvent[] };
const duration = audio.length / SAMPLE_RATE;
const ranges = options.ranges.length ? options.ranges : [[0, duration] as [number, number]];
const count = (notes: NoteEvent[], [from, to]: [number, number]) => {
  const inside = notes.filter((n) => n.start >= from && n.start < to);
  return { notes: inside.length, high: inside.filter((n) => n.pitch >= options.minPitch).length };
};
console.log(
  JSON.stringify(
    {
      input: path.basename(options.input),
      instrument: options.instrument,
      isolated: options.isolate,
      seconds: Math.round(duration * 10) / 10,
      minPitch: options.minPitch,
      ranges: ranges.map((range) => ({
        range,
        // As written: the bowed notes go to a track of their own.
        written: count(plucked, range),
        detected: count(detected, range),
        bowed: count(bowed, range),
      })),
      elapsedSeconds: Math.round((Date.now() - started) / 1000),
    },
    null,
    2,
  ),
);
