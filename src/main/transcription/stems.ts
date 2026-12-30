// The parts of a separated recording, saved with the project so that any of them can be transcribed
// later without separating again. Each part streams, as Demucs makes it, into its own FFmpeg
// encoder: mono FLAC at Basic Pitch's 22.05 kHz, lossless, so later detection hears the same audio.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

/** A part much quieter than the mix holds no music (bleed and noise only): it is not kept. */
export const QUIET_PART_DB = -45;

export interface StemWriter {
  /** Adds the next stretch of a part (mono, 44.1 kHz). */
  write(part: string, samples: Float32Array): Promise<void>;
  /** Closes the files; deletes the parts quieter than the mix by more than QUIET_PART_DB. Returns the parts kept. */
  finish(mixEnergy: number): Promise<string[]>;
  /** Stops the encoders and deletes every file. */
  abort(): Promise<void>;
}

const SAFE_PART = /^[a-z0-9_-]+$/i;

export function stemFile(dir: string, part: string): string {
  if (!SAFE_PART.test(part)) throw new Error(`Invalid stem part name: ${part}`);
  return path.join(dir, `${part}.flac`);
}

export async function createStemWriter(ffmpegPath: string, dir: string, parts: readonly string[], sampleRate = 44100): Promise<StemWriter> {
  await mkdir(dir, { recursive: true });
  const encoders = new Map<string, { child: ChildProcess; done: Promise<number | null>; energy: number; error: string }>();
  for (const part of parts) {
    const child = spawn(
      ffmpegPath,
      ['-hide_banner', '-loglevel', 'error', '-f', 'f32le', '-ar', String(sampleRate), '-ac', '1', '-i', 'pipe:0', '-ar', '22050', '-sample_fmt', 's16', '-c:a', 'flac', '-y', stemFile(dir, part)],
      { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
    );
    const encoder = { child, energy: 0, error: '', done: new Promise<number | null>((resolve) => child.once('close', resolve)) };
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      encoder.error = (encoder.error + chunk).slice(-2000);
    });
    // A broken pipe surfaces as the exit code below.
    child.stdin?.on('error', () => undefined);
    encoders.set(part, encoder);
  }

  const removeAll = () => Promise.all(parts.map((part) => rm(stemFile(dir, part), { force: true })));

  return {
    async write(part, samples) {
      const encoder = encoders.get(part);
      if (!encoder?.child.stdin) return;
      for (let i = 0; i < samples.length; i++) encoder.energy += samples[i] * samples[i];
      const bytes = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
      if (!encoder.child.stdin.write(Buffer.from(bytes))) {
        await new Promise<void>((resolve) => {
          encoder.child.stdin!.once('drain', resolve);
          encoder.child.once('close', () => resolve());
        });
      }
    },
    async finish(mixEnergy) {
      for (const encoder of encoders.values()) encoder.child.stdin?.end();
      const kept: string[] = [];
      for (const [part, encoder] of encoders) {
        const code = await encoder.done;
        if (code !== 0) {
          await removeAll();
          throw new Error(`Could not save the ${part} part: ${encoder.error.trim() || `FFmpeg exited with code ${code}`}`);
        }
        const db = 10 * Math.log10((encoder.energy + 1e-12) / (mixEnergy + 1e-12));
        if (db < QUIET_PART_DB) await rm(stemFile(dir, part), { force: true });
        else kept.push(part);
      }
      return kept;
    },
    async abort() {
      for (const encoder of encoders.values()) {
        encoder.child.stdin?.destroy();
        encoder.child.kill();
      }
      await Promise.all([...encoders.values()].map((encoder) => encoder.done));
      await removeAll();
    },
  };
}
