// Measures a transcription of a local recording, for recordings that cannot be added to the
// repository (under copyright): the same decoding, separation and detection as the app, and for each
// time range the number of notes written, and of notes at or above a pitch. Prints JSON; writes
// nothing to disk.
//
//   npm run measure -- <audio or video> [--isolate guitar|bass|ukulele] [--model <htdemucs .onnx>]
//                      [--range 0-45 --range 60-150 ...] [--min-pitch 79] [--tabcnn] [--violin auto|off|duet]
//
// --model defaults to TABELLO_DEMUCS_MODEL. With a guitar, the bowed notes told apart
// (bowed.ts) are counted too.
import { createRequire } from 'node:module';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { assessNotes } from '../../src/shared/music-signal';
import type { NoteEvent } from '../../src/shared/ipc';
import { INSTRUMENTS, isInstrumentId, type InstrumentId } from '../../src/shared/instruments';
import { createHalfRateSink, DEMUCS_SAMPLE_RATE, separateParts, type DemucsSource } from '../../src/main/separation/demucs';
import { estimateFrets, combineGuitarNotes } from '../../src/main/transcription/tabcnn';
import { splitBowed } from '../../src/main/transcription/bowed';
import { arrange } from '../../src/renderer/src/lib/music/arrange';
import { estimateTempo } from '../../src/renderer/src/lib/music/theory';
import { checkAudioSignal, hasMusicalNotes } from '../../src/main/transcription/musicCheck';
import { decodeAudio, decodeStereoPlanar, modelActivations, notesFromActivations, SAMPLE_RATE } from '../../src/main/transcription/pipeline';

const require = createRequire(import.meta.url);
const assets = {
  wasmDir: path.dirname(require.resolve('@tensorflow/tfjs-backend-wasm')),
  modelDir: path.join(path.dirname(require.resolve('@spotify/basic-pitch/package.json')), 'model'),
};

function parseArgs(argv: string[]) {
  const options = { input: '', violin: 'auto', instrument: 'guitar' as InstrumentId, isolate: false, tabCNN: false, model: process.env.TABELLO_DEMUCS_MODEL ?? '', ranges: [] as [number, number][], minPitch: 79 };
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
    else if (arg === '--violin') {
      options.violin = next();
      if (!['auto', 'duet', 'off'].includes(options.violin)) throw new Error('Use --violin auto, duet or off.');
    } else if (arg === '--tabcnn') options.tabCNN = true;
    else if (arg === '--min-pitch') options.minPitch = Number(next());
    else if (arg === '--range') {
      const [from, to] = next().split('-').map(Number);
      if (!(to > from)) throw new Error('A range is <from>-<to>, in seconds.');
      options.ranges.push([from, to]);
    } else if (!options.input) options.input = arg;
    else throw new Error(`Unexpected argument: ${arg}`);
  }
  if (!options.input) throw new Error('Usage: npm run measure -- <audio or video> [--isolate guitar] [--range 0-45] [--min-pitch 79] [--tabcnn] [--violin auto|off|duet]');
  if (options.tabCNN && options.instrument !== 'guitar') throw new Error('--tabcnn is only available for standard guitar.');
  if (options.isolate && !options.model) throw new Error('--isolate needs the model: --model <path> or TABELLO_DEMUCS_MODEL.');
  return options;
}

const timingsMs: Record<string, number> = {};
let rawMusical: boolean | undefined;
const started = performance.now();
const cpuStart = process.cpuUsage();
let last = started;
function mark(stage: string) {
  const now = performance.now();
  timingsMs[stage] = Number((now - last).toFixed(2));
  last = now;
}

async function audioOf(options: ReturnType<typeof parseArgs>): Promise<Float32Array> {
  if (!options.isolate) {
    const mono = await decodeAudio(ffmpegPath!, options.input);
    mark('decode');
    return mono;
  }
  const { left, right } = await decodeStereoPlanar(ffmpegPath!, options.input, { sampleRate: DEMUCS_SAMPLE_RATE });
  mark('decode');
  rawMusical = checkAudioSignal(left, DEMUCS_SAMPLE_RATE).musical || checkAudioSignal(right, DEMUCS_SAMPLE_RATE).musical;
  mark('checkMix');
  // The part the app separates for this instrument (a four-part model gives "other" instead).
  const part: DemucsSource = options.instrument === 'bass' ? 'bass' : 'guitar';
  const isolated = createHalfRateSink(left.length);
  await separateParts(
    left,
    right,
    [part],
    { modelPath: options.model, wasmDir: path.dirname(require.resolve('onnxruntime-web')), threads: Math.min(8, availableParallelism()) },
    (_part, samples) => {
      isolated.write(samples);
    },
  );
  const mono = isolated.finish();
  mark('demucs');
  return mono;
}

const options = parseArgs(process.argv.slice(2));
const audio = await audioOf(options);
const { minHz, maxHz } = INSTRUMENTS[options.instrument];
// Measure all stages even if a guard would reject the input in the desktop app.
const signal = checkAudioSignal(audio, SAMPLE_RATE);
mark('checkMono');
const activations = await modelActivations(audio, { assets });
mark('basicPitch');
let detected = notesFromActivations(activations, { minHz, maxHz, sensitivity: 'normal' });
if (options.tabCNN && detected.length >= 3) {
  mark('pitchDecode');
  const scores = await estimateFrets(activations.audio, {
    modelPath: path.join(import.meta.dirname, '../../resources/tabcnn/tabcnn-gpfx.onnx'),
    wasmDir: path.dirname(require.resolve('onnxruntime-web')),
    threads: Math.min(2, availableParallelism()),
  });
  mark('tabCNN');
  detected = combineGuitarNotes(activations, detected, scores);
  mark('combine');
}
const violin = options.instrument === 'guitar' ? options.violin : 'off';
mark('noteDetection');
const { plucked, bowed } = violin !== 'off'
  ? splitBowed(audio, SAMPLE_RATE, detected, violin === 'duet')
  : { plucked: detected, bowed: [] as NoteEvent[] };
mark('violin');
const duration = audio.length / SAMPLE_RATE;
const passesMusicCheck = rawMusical !== false && signal.musical && assessNotes(detected, duration) !== 'none' && hasMusicalNotes(detected, duration, signal.windows);
mark('post');
const { tunings, frets } = INSTRUMENTS[options.instrument];
const { bpm, offset } = estimateTempo(plucked);
const arrangement = arrange(plucked, { tuning: tunings[0].strings, frets, bpm, offset });
mark('arrange');
const cpu = process.cpuUsage(cpuStart);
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
      ...(options.tabCNN ? { tabCNN: true, suggestedStrings: detected.filter((n) => n.suggestedString !== undefined).length } : {}),
      isolated: options.isolate,
      violin,
      firstViolinSeconds: bowed[0]?.start ?? null,
      seconds: Math.round(duration * 10) / 10,
      minPitch: options.minPitch,
      ranges: ranges.map((range) => ({
        range,
        // As written: the bowed notes go to a track of their own.
        written: count(plucked, range),
        detected: count(detected, range),
        bowed: count(bowed, range),
      })),
      passesMusicCheck,
      droppedNotes: arrangement.droppedNotes,
      timingsMs,
      cpuMs: Math.round((cpu.user + cpu.system) / 1000),
      peakRssMiB: Math.round(process.resourceUsage().maxRSS / 1024),
      elapsedSeconds: Number(((last - started) / 1000).toFixed(3)),
    },
    null,
    2,
  ),
);
