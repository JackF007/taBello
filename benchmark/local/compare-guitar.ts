// npm run measure:guitar — independent, deterministic clips with a known score.
// The reference is the plucked notes, before expressive pitch changes.
import { createRequire } from 'node:module';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { matchNotes, noteScores } from '../guitarset/metrics';
import { assets, samplePath } from '../../scripts/samples/engine';
import { PIECES } from '../../scripts/samples/scores';
import { INSTRUMENTS } from '../../src/shared/instruments';
import type { NoteEvent } from '../../src/shared/ipc';
import { getSample } from '../../src/shared/samples';
import { decodeAudio, modelActivations, notesFromActivations } from '../../src/main/transcription/pipeline';
import { combineGuitarNotes, estimateFrets } from '../../src/main/transcription/tabcnn';

const wasmDir = path.dirname(createRequire(import.meta.url).resolve('onnxruntime-web'));
const modelPath = path.join(import.meta.dirname, '../../resources/tabcnn/tabcnn-gpfx.onnx');
const comparison = [];
for (const id of ['greensleeves', 'romance', 'minuet', 'blues-lick']) {
  const piece = PIECES.find((p) => p.file === getSample(id)!.file)!;
  const reference = piece.parts.flatMap((p) => p.notes.map(({ pitch, duration, start }) => ({ pitch, duration, start, velocity: 1 })));
  const score = (notes: NoteEvent[]) => noteScores(reference.length, notes.length, matchNotes(reference, notes).length);
  const audio = await decodeAudio(ffmpegPath!, samplePath(id));
  const activation = await modelActivations(audio, { assets });
  const base = notesFromActivations(activation, INSTRUMENTS.guitar);
  const frets = await estimateFrets(activation.audio, { wasmDir, modelPath, threads: 2 });
  const hybrid = combineGuitarNotes(activation, base, frets);
  comparison.push({ id, reference: reference.length, base: score(base), hybrid: score(hybrid), suggested: hybrid.filter((n) => n.suggestedString !== undefined).length });
}
console.log(JSON.stringify(comparison, null, 2));
