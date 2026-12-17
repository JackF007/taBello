// The source-separation model is not shipped with TaBello: Meta provides the weights for personal
// and research use only, which a GPL program cannot pass on. Users download it once, on demand, or
// import the file; either way its SHA-256 is checked before use.
// The model is htdemucs_6s (six parts: drums, bass, other, vocals, guitar, piano), as exported to
// ONNX by the unblend package (pinned revision on Hugging Face). Earlier versions used the
// four-part htdemucs from the demucs-js npm package (no guitar or piano part): a copy already
// installed keeps working.
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

export const MODEL_SOURCE = {
  url: 'https://huggingface.co/Ryan5453/unblend/resolve/30b749fd691312b1e4b3f8fe79df0b51cde836cd/htdemucs_6s_fp32.onnx',
  sha256: '4d22f22858ee831f9165ecc8ee63439666e4d0a99ff9088770508b94896437e9',
  bytes: 110_395_774,
  downloadBytes: 110_395_774,
};

/** The four-part model of earlier versions, still used when it is the one installed. */
export const LEGACY_MODEL = {
  url: 'https://registry.npmjs.org/demucs/-/demucs-1.0.0.tgz',
  entry: 'package/htdemucs.onnx',
  sha256: 'da9e5101ee0804d04933974b59d8aae9c862e80e14f2f24e7c74cae76bdbe748',
  bytes: 174_263_526,
  downloadBytes: 98_176_342,
  file: 'htdemucs.onnx',
};

const MAX_TAR_OVERHEAD = 64 * 1024 * 1024;
const MAX_DOWNLOAD_OVERHEAD = 8 * 1024 * 1024;

export const MODEL_FILE = 'htdemucs_6s.onnx';

const WRONG_MODEL = 'This is not the expected Demucs model file (htdemucs_6s_fp32.onnx, or htdemucs.onnx from demucs-js 1.0.0).';

export class ModelError extends Error {
  constructor(
    readonly code: 'cancelled' | 'failed' | 'invalid',
    message: string,
  ) {
    super(message);
  }
}

export async function isModelInstalled(dir: string, bytes = MODEL_SOURCE.bytes, file = MODEL_FILE): Promise<boolean> {
  try {
    return (await stat(path.join(dir, file))).size === bytes;
  } catch {
    return false;
  }
}

/** The model to separate with: the six-part one when installed, else the four-part one, else none. */
export async function installedModel(dir: string): Promise<{ path: string; sixPart: boolean } | null> {
  if (await isModelInstalled(dir)) return { path: path.join(dir, MODEL_FILE), sixPart: true };
  if (await isModelInstalled(dir, LEGACY_MODEL.bytes, LEGACY_MODEL.file)) return { path: path.join(dir, LEGACY_MODEL.file), sixPart: false };
  return null;
}

/** Removes any stale temporary `.part` files left behind after a crash or abrupt quit. */
export async function cleanStalePartFiles(dir: string): Promise<void> {
  try {
    const entries = await readdir(dir);
    await Promise.all(entries.filter((e) => e.endsWith('.part')).map((e) => rm(path.join(dir, e), { force: true })));
  } catch {
    // Folder may not exist yet.
  }
}

/** Streams the one file named `entry` out of a tar stream (ustar; npm tarballs use short names). */
async function* extractTarEntry(tar: AsyncIterable<Buffer>, entry: string, maxTarBytes: number): AsyncGenerator<Buffer> {
  let buffer = Buffer.alloc(0);
  let remaining = 0; // bytes of the current entry still to read
  let padding = 0; // zero bytes after it, up to the next 512-byte block
  let wanted = false;
  let seen = 0;
  for await (const chunk of tar) {
    seen += chunk.length;
    if (seen > maxTarBytes) {
      throw new ModelError('invalid', 'The downloaded archive is larger than expected.');
    }
    buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
    for (;;) {
      if (remaining > 0) {
        if (buffer.length === 0) break;
        const take = Math.min(remaining, buffer.length);
        if (wanted) yield buffer.subarray(0, take);
        buffer = buffer.subarray(take);
        remaining -= take;
        if (remaining === 0 && wanted) return;
        continue;
      }
      if (padding > 0) {
        const skip = Math.min(padding, buffer.length);
        buffer = buffer.subarray(skip);
        padding -= skip;
        if (padding > 0) break;
        continue;
      }
      if (buffer.length < 512) break;
      const header = buffer.subarray(0, 512);
      buffer = buffer.subarray(512);
      if (header.every((b) => b === 0)) continue; // end-of-archive blocks
      const field = (start: number, length: number) => header.subarray(start, start + length).toString('utf8').replace(/\0.*$/s, '');
      const prefix = field(345, 155);
      const name = (prefix ? `${prefix}/` : '') + field(0, 100);
      const rawSize = field(124, 12).trim() || '0';
      if (!/^[0-7]+$/.test(rawSize)) throw new ModelError('invalid', 'The downloaded archive is corrupt.');
      const size = parseInt(rawSize, 8);
      if (!Number.isSafeInteger(size) || size < 0 || size > maxTarBytes) {
        throw new ModelError('invalid', 'The downloaded archive has an invalid entry size.');
      }
      remaining = size;
      padding = (512 - (size % 512)) % 512;
      wanted = name === entry && (field(156, 1) === '0' || field(156, 1) === '');
      if (wanted && size === 0) return;
    }
  }
  throw new ModelError('invalid', `The download does not contain ${entry}.`);
}

export interface ExpectedFile {
  sha256: string;
  bytes: number;
}

/** Writes chunks to `file` while hashing them; checks the size and SHA-256, then renames into place. */
async function writeVerified(chunks: AsyncIterable<Buffer>, file: string, expected: ExpectedFile): Promise<void> {
  const temp = `${file}.${randomUUID()}.part`;
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    await pipeline(
      async function* () {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > expected.bytes) {
            throw new ModelError('invalid', WRONG_MODEL);
          }
          hash.update(chunk);
          yield chunk;
        }
      },
      createWriteStream(temp),
    );
    if (bytes !== expected.bytes || hash.digest('hex') !== expected.sha256) {
      throw new ModelError('invalid', WRONG_MODEL);
    }
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

export interface DownloadOptions {
  dir: string;
  /** Electron's net.fetch in the app (system proxy settings), plain fetch in tests. */
  fetch?: typeof fetch;
  url?: string;
  /** Defaults to the real model (MODEL_SOURCE), a plain file; with `entry`, a file inside a .tgz. Tests use small files. */
  expected?: ExpectedFile & { entry?: string };
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

export async function downloadModel(options: DownloadOptions): Promise<void> {
  await mkdir(options.dir, { recursive: true });
  const targetUrl = options.url ?? MODEL_SOURCE.url;
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(targetUrl, { signal: options.signal });
  } catch (error) {
    if (options.signal?.aborted) throw new ModelError('cancelled', 'Download cancelled.');
    throw new ModelError('failed', `Could not download the model: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok || !response.body) throw new ModelError('failed', `Could not download the model (HTTP ${response.status}).`);
  if (targetUrl.startsWith('https://') && response.url && !response.url.startsWith('https://')) {
    throw new ModelError('failed', 'Refused insecure redirect while downloading the model.');
  }
  const expected = options.expected ?? MODEL_SOURCE;
  const entry = 'entry' in expected ? expected.entry : undefined;
  const maxCompressedBytes = (entry ? Math.max(LEGACY_MODEL.downloadBytes, expected.bytes) : expected.bytes) + MAX_DOWNLOAD_OVERHEAD;
  const maxTarBytes = expected.bytes + MAX_TAR_OVERHEAD;
  const total = Number(response.headers.get('content-length')) || (entry ? LEGACY_MODEL.downloadBytes : expected.bytes);
  let received = 0;
  const body = Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>);
  const gunzip = createGunzip();
  body.on('data', (chunk: Buffer) => {
    received += chunk.length;
    if (received > maxCompressedBytes) {
      const err = new ModelError('invalid', 'The model download is larger than expected.');
      body.destroy(err);
      gunzip.destroy(err);
      return;
    }
    options.onProgress?.(Math.min(1, received / total));
  });
  try {
    if (entry) {
      const tar = body.pipe(gunzip);
      // pipe() does not forward errors (such as an abort) downstream.
      body.on('error', (error) => gunzip.destroy(error));
      // Prevent unhandled stream errors when extractTarEntry returns early after reading the wanted entry.
      gunzip.on('error', () => undefined);
      await writeVerified(extractTarEntry(tar, entry, maxTarBytes), path.join(options.dir, MODEL_FILE), expected);
    } else {
      await writeVerified(body, path.join(options.dir, MODEL_FILE), expected);
    }
  } catch (error) {
    if (options.signal?.aborted) throw new ModelError('cancelled', 'Download cancelled.');
    if (error instanceof ModelError) throw error;
    throw new ModelError('failed', `The download failed: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    body.destroy();
    gunzip.destroy();
  }
  options.onProgress?.(1);
}

/**
 * Installs a model file the user already has (e.g. downloaded on another computer): the six-part
 * model, or the four-part one of earlier versions (told apart by size).
 */
export async function importModel(dir: string, source: string, expected?: ExpectedFile): Promise<void> {
  const info = await stat(source);
  const legacy = !expected && info.size === LEGACY_MODEL.bytes;
  const wanted = expected ?? (legacy ? LEGACY_MODEL : MODEL_SOURCE);
  if (!info.isFile() || info.size !== wanted.bytes) throw new ModelError('invalid', WRONG_MODEL);
  await mkdir(dir, { recursive: true });
  await writeVerified(createReadStream(source), path.join(dir, legacy ? LEGACY_MODEL.file : MODEL_FILE), wanted);
}

export async function deleteModel(dir: string): Promise<void> {
  await rm(path.join(dir, MODEL_FILE), { force: true });
  await rm(path.join(dir, LEGACY_MODEL.file), { force: true });
}
