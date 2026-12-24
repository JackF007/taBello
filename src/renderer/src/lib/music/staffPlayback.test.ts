import { readFileSync } from 'node:fs';
import * as alphaTab from '@coderline/alphatab';
import { expect, it } from 'vitest';
import { INSTRUMENTS } from '../../../../shared/instruments';
import { arrange } from './arrange';
import { toAlphaTex } from './export';
import { STAFF_TUNING, STAFF_FRETS, STAFF_SOUNDS } from './guitarPart';
import { makeKey } from './theory';

const RATE = 44100;
const SOUNDFONT = 'src/renderer/public/soundfont/generaluser-gs-tabello.sf2';

it.each(['bowed', 'piano', 'other', 'vocals'] as const)('plays %s at concert pitch with the bundled soundfont', (part) => {
  const tuning = STAFF_TUNING;
  const arrangement = arrange([{ start: 48, duration: 0.6, velocity: 0.8, pitch: 69 }], {
    tuning, frets: STAFF_FRETS, bpm: 120, offset: 0, voices: false, techniques: false,
  });
  const instrument = { ...INSTRUMENTS.guitar, alphaTexInstrument: STAFF_SOUNDS[part]! };
  const tex = toAlphaTex(arrangement, { title: part, bpm: 120, key: makeKey(0, 'major'), tuning, instrument, staffOnly: true });
  const settings = new alphaTab.Settings();
  const score = alphaTab.importer.ScoreLoader.loadAlphaTex(tex, settings);
  expect(score.tracks[0].playbackInfo.program).toBe({ bowed: 40, piano: 0, other: 48, vocals: 52 }[part]);
  expect(score.tracks[0].staves[0].bars[0].voices[0].beats.flatMap(b => b.notes.map(n => n.realValue))).toContain(69);
  const midi = new alphaTab.midi.MidiFile();
  new alphaTab.midi.MidiFileGenerator(score, settings, new alphaTab.midi.AlphaSynthMidiFileHandler(midi)).generate();

  // Offline rendering only: the synthesizer's output is never started.
  const silent = {
    sampleRate: RATE,
    ready: { on() {} },
    samplesPlayed: { on() {} },
    sampleRequest: { on() {} },
    open() {},
    play() {},
    pause() {},
    destroy() {},
    activate() {},
    addSamples() {},
    resetSamples() {},
    enumerateOutputDevices: async () => [],
    setOutputDevice: async () => {},
    getOutputDevice: async () => null,
  } as unknown as alphaTab.synth.ISynthOutput;
  const options = new alphaTab.synth.AudioExportOptions();
  options.sampleRate = RATE;
  options.soundFonts = [new Uint8Array(readFileSync(SOUNDFONT))];
  const exporter = new alphaTab.synth.AlphaSynth(silent, 500).exportAudio(options, midi, [], new Map());
  let peak = 0;
  for (let chunk = exporter.render(500); chunk; chunk = exporter.render(500)) {
    for (const sample of chunk.samples) peak = Math.max(peak, Math.abs(sample));
  }
  expect(peak).toBeGreaterThan(0.01);
});
