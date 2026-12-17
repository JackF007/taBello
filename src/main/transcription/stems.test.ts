import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ffmpegPath from 'ffmpeg-static';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStemWriter, stemFile } from './stems';

let dir = '';
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'tabello-stems-'));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const tone = (seconds: number, hz: number, gain: number) => Float32Array.from({ length: Math.round(seconds * 44100) }, (_, i) => gain * Math.sin((2 * Math.PI * hz * i) / 44100));

/** The saved file's samples (mono, 22.05 kHz floats). */
function readBack(file: string): Float32Array {
  const out = execFileSync(ffmpegPath!, ['-loglevel', 'error', '-i', file, '-f', 'f32le', '-ac', '1', '-ar', '22050', 'pipe:1'], { maxBuffer: 64 << 20 });
  return new Float32Array(out.buffer, out.byteOffset, out.byteLength / 4);
}

describe('saved parts', () => {
  it('keeps a part with music, in pieces, at 22.05 kHz, and drops a silent one', async () => {
    const writer = await createStemWriter(ffmpegPath!, dir, ['guitar', 'piano']);
    const guitar = tone(1, 440, 0.5);
    // Streamed in stretches, as the separation gives them.
    await writer.write('guitar', guitar.subarray(0, 20000));
    await writer.write('guitar', guitar.subarray(20000));
    await writer.write('piano', new Float32Array(44100));
    let mixEnergy = 0;
    for (const s of guitar) mixEnergy += s * s;
    expect(await writer.finish(mixEnergy)).toEqual(['guitar']);
    expect(existsSync(stemFile(dir, 'piano'))).toBe(false);

    const back = readBack(stemFile(dir, 'guitar'));
    expect(Math.abs(back.length - 22050)).toBeLessThan(200);
    // Still a 440 Hz tone: about 2 × 440 zero crossings in a second.
    let crossings = 0;
    for (let i = 1; i < back.length; i++) if (back[i - 1] < 0 !== back[i] < 0) crossings++;
    expect(Math.abs(crossings - 880)).toBeLessThan(20);
  });

  it('leaves no file behind when stopped', async () => {
    const sub = path.join(dir, 'aborted');
    const writer = await createStemWriter(ffmpegPath!, sub, ['bass']);
    await writer.write('bass', tone(0.5, 110, 0.5));
    await writer.abort();
    expect(existsSync(stemFile(sub, 'bass'))).toBe(false);
  });
});
