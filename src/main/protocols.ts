import { net, protocol } from 'electron';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';
import { MEDIA_SCHEME } from '../shared/ipc';
import { getProjectSourcePath, getProjectStemPath } from './projects';

// In production the renderer is served from a custom `app://` scheme rather than file://,
// so it gets a real origin (needed by alphaTab's workers/worklets) and a CSP header we control.
export const APP_SCHEME = 'app';
export const APP_HOST = 'tabello';
export const APP_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;
const RENDERER_DIR = path.join(import.meta.dirname, '../renderer');
const APP_ORIGINS = [`${APP_SCHEME}://${APP_HOST}`, ...(process.env.ELECTRON_RENDERER_URL ? [new URL(process.env.ELECTRON_RENDERER_URL).origin] : [])];

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `media-src 'self' blob: ${MEDIA_SCHEME}:`,
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const MEDIA_TYPES: Record<string, string> = {
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.oga': 'audio/ogg',
  '.opus': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.aiff': 'audio/aiff', '.aif': 'audio/aiff',
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
};

/** Must run before the app is ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
    // CORS: the app may read video frames (to watch the fretting hand), which needs the media to allow it.
    { scheme: MEDIA_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
  ]);
}

function notFound(): Response {
  return new Response('Not found', { status: 404 });
}

/** A URL path decoded, or null when it is not valid percent-encoding. */
function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

function methodNotAllowed(): Response {
  return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
}

function handleAppRequest(): void {
  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return notFound();
    }
    const { host, pathname } = parsed;
    const decoded = decodePath(pathname === '/' ? '/index.html' : pathname);
    if (decoded === null || decoded.includes('\0')) return notFound();
    const filePath = path.join(RENDERER_DIR, decoded);
    const relative = path.relative(RENDERER_DIR, filePath);
    if (host !== APP_HOST || relative.startsWith('..') || path.isAbsolute(relative)) return notFound();
    const isFile = await stat(filePath).then((s) => s.isFile(), () => false);
    if (!isFile) return notFound();

    const response = await net.fetch(pathToFileURL(filePath).toString());
    const headers = new Headers(response.headers);
    headers.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    headers.set('X-Content-Type-Options', 'nosniff');
    return new Response(request.method === 'HEAD' ? null : response.body, { status: response.status, headers });
  });
}

/**
 * Serves the original audio/video of a saved project (and the parts saved when it was separated),
 * so the renderer can play it back.
 * Only files the user previously chose for transcription are reachable (looked up by project id).
 * Supports HTTP range requests, which <audio>/<video> need for seeking.
 */
function handleMediaRequest(): void {
  protocol.handle(MEDIA_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();
    let parsed: URL;
    try {
      parsed = new URL(request.url);
    } catch {
      return notFound();
    }
    const { host, pathname } = parsed;
    if (host !== 'project') return notFound();
    // /<id>: the original recording; /<id>/stem/<part>: a part saved when it was separated.
    const [id, kind, part, ...rest] = pathname.slice(1).split('/').map(decodePath);
    const valid = id !== null && id !== undefined && !id.includes('\0') && rest.length === 0;
    const sourcePath = !valid
      ? null
      : kind === undefined
        ? await getProjectSourcePath(id)
        : kind === 'stem' && part
          ? await getProjectStemPath(id, part)
          : null;
    if (!sourcePath) return notFound();

    let size: number;
    try {
      const info = await stat(sourcePath);
      if (!info.isFile()) return notFound();
      size = info.size;
    } catch {
      return notFound();
    }
    const headers = new Headers({
      'Content-Type': MEDIA_TYPES[path.extname(sourcePath).toLowerCase()] ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    });
    // Only TaBello's own pages may read the frames (in development, the dev server's).
    const origin = request.headers.get('origin');
    if (origin && APP_ORIGINS.includes(origin)) headers.set('Access-Control-Allow-Origin', origin);

    const rangeHeader = request.headers.get('range');
    if (size === 0) {
      if (rangeHeader) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */0' } });
      headers.set('Content-Length', '0');
      return new Response(null, { status: 200, headers });
    }

    const range = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader ?? '');
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (range && (range[1] || range[2])) {
      if (range[1]) {
        start = Number(range[1]);
        if (range[2]) end = Math.min(Number(range[2]), size - 1);
      } else {
        const suffix = Number(range[2]);
        if (!Number.isSafeInteger(suffix) || suffix <= 0) {
          return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
        }
        start = Math.max(0, size - suffix); // suffix range: last N bytes
      }
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= size) {
        return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
      }
      status = 206;
      headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    headers.set('Content-Length', String(end - start + 1));

    if (request.method === 'HEAD') return new Response(null, { status, headers });
    const body = Readable.toWeb(createReadStream(sourcePath, { start, end })) as ReadableStream<Uint8Array>;
    return new Response(body, { status, headers });
  });
}

/** Must run after the app is ready. */
export function handleProtocols(): void {
  handleAppRequest();
  handleMediaRequest();
}
