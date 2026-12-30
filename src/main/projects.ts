// Local project library: one folder per project under <userData>/projects,
// holding a small meta.json (listed often) and a larger notes.json (loaded on open).
import { validTone, type ToneProfile } from '../shared/tone';
import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import { access, constants, copyFile, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  MAX_NOTES,
  MAX_TRANSPOSE,
  MAX_VERSIONS,
  PART_IDS,
  SEPARATION_PARTS,
  TEMPO_MODES,
  TRACK_IDS,
  type ClickTrack,
  type HandVision,
  type PartId,
  type NoteEvent,
  type NoteVersion,
  type Project,
  type ProjectSettings,
  type ProjectSummary,
  type SeparationPart,
  type TempoMode,
  type TrackId,
  type TrackInfo,
} from '../shared/ipc';
import { INSTRUMENTS, isInstrumentId, MAX_CAPO, type InstrumentId } from '../shared/instruments';
import { isMeterId } from '../shared/meters';

interface StoredMeta extends ProjectSummary {
  schemaVersion: 1;
  sourcePath: string;
}

const ID_PATTERN = /^[a-f0-9]{32}$/;
/** A metronome heard in the recording (its clicks: the beats). */
const METRONOME = 'metronome.json';
const VISION = 'vision.json';
/** Parts of the recording saved when it was separated (<part>.flac), and the tracks' notes. */
const STEMS = 'stems';
const TRACKS = 'tracks';

const isTrackId = (value: unknown): value is TrackId => TRACK_IDS.includes(value as TrackId);

function isValidTracks(value: unknown): value is TrackInfo[] {
  return (
    Array.isArray(value) &&
    value.every((t: unknown) => {
      if (typeof t !== 'object' || t === null) return false;
      const { id, main, transcribed, audio } = t as Record<string, unknown>;
      return isTrackId(id) && (main === undefined || typeof main === 'boolean') && typeof transcribed === 'boolean' && typeof audio === 'boolean';
    })
  );
}

const MAX_CLICKS = 100_000;
const isTimes = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length <= MAX_CLICKS && value.every((t) => typeof t === 'number' && Number.isFinite(t) && t >= 0);
export function isClickTrack(value: unknown): value is ClickTrack {
  if (typeof value !== 'object' || value === null) return false;
  const { clicks, accents, period } = value as Record<string, unknown>;
  return isTimes(clicks) && isTimes(accents) && typeof period === 'number' && period > 0.15 && period < 3;
}

/** The notes as transcribed, kept once the user edits notes.json. */
const ORIGINAL_NOTES = 'notes.original.json';
/** Versions of the notes saved by the user, and which one notes.json started from. */
const VERSIONS = 'versions.json';

interface StoredVersions {
  current: string | null;
  versions: (NoteVersion & { notes: NoteEvent[] })[];
}

const VERSION_ID = /^[a-f0-9]{12}$/;

async function readVersions(dir: string): Promise<StoredVersions> {
  const value = await readFile(path.join(dir, VERSIONS), 'utf8').then((text) => JSON.parse(text) as unknown, () => null);
  const empty: StoredVersions = { current: null, versions: [] };
  if (typeof value !== 'object' || value === null) return empty;
  const { current, versions } = value as Record<string, unknown>;
  if (!Array.isArray(versions)) return empty;
  const valid = versions.filter((v: unknown): v is StoredVersions['versions'][number] => {
    if (typeof v !== 'object' || v === null) return false;
    const { id, name, createdAt, notes } = v as Record<string, unknown>;
    return typeof id === 'string' && VERSION_ID.test(id) && typeof name === 'string' && typeof createdAt === 'string' && isValidNotes(notes);
  });
  const known = typeof current === 'string' && valid.some((v) => v.id === current);
  return { current: known ? (current as string) : null, versions: valid.map((v) => ({ ...v, noteCount: v.notes.length })) };
}

const summarize = ({ versions }: StoredVersions): NoteVersion[] => versions.map(({ id, name, createdAt, noteCount }) => ({ id, name, createdAt, noteCount }));

/** The notes as transcribed: kept aside once notes.json was edited. */
async function detectedNotes(dir: string): Promise<NoteEvent[]> {
  const original = await readFile(path.join(dir, ORIGINAL_NOTES), 'utf8').catch(() => readFile(path.join(dir, 'notes.json'), 'utf8'));
  const parsed = JSON.parse(original) as unknown;
  return isValidNotes(parsed) ? parsed : [];
}

/** Keeps the transcribed notes before notes.json is first overwritten (atomic, race-free). */
async function keepDetected(dir: string): Promise<void> {
  const original = path.join(dir, ORIGINAL_NOTES);
  try {
    await copyFile(path.join(dir, 'notes.json'), original, constants.COPYFILE_EXCL);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
}

/** Per-project write queue so concurrent IPC saves never collide on disk. */
const locks = new Map<string, Promise<unknown>>();
async function withProjectLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(id) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(fn);
  locks.set(id, next);
  try {
    return await next;
  } finally {
    if (locks.get(id) === next) locks.delete(id);
  }
}

function projectsDir(): string {
  return path.join(app.getPath('userData'), 'projects');
}

/** Returns null for anything that is not one of our generated ids, so ids can never escape the projects folder. */
function projectDir(id: string): string | null {
  return ID_PATTERN.test(id) ? path.join(projectsDir(), id) : null;
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if ((code === 'EPERM' || code === 'EBUSY') && attempt < 2) {
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
        continue;
      }
      throw error;
    }
  }
}

async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(data));
    await renameWithRetry(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

function sanitizeSettings(s: ProjectSettings): ProjectSettings {
  return {
    instrument: s.instrument,
    tuningId: s.tuningId,
    tempo: s.tempo,
    capo: s.capo,
    meter: s.meter,
    chords: s.chords,
    techniques: s.techniques,
    tempoMode: s.tempoMode,
    transpose: s.transpose,
    part: s.part,
    videoHand: s.videoHand,
    ...(s.track ? { track: s.track } : {}),
    ...(s.trackTab?.length ? { trackTab: [...new Set(s.trackTab)] } : {}),
  };
}

function sanitizeNotes(notes: NoteEvent[]): NoteEvent[] {
  return notes.map((n) => ({
    start: n.start,
    duration: n.duration,
    pitch: n.pitch,
    velocity: n.velocity,
    ...(n.suggestedString !== undefined ? { suggestedString: n.suggestedString } : {}),
    ...(n.string !== undefined ? { string: n.string } : {}),
    ...(n.attack !== undefined ? { attack: n.attack } : {}),
    ...(n.onset !== undefined ? { onset: n.onset } : {}),
    ...(n.bend !== undefined ? { bend: n.bend } : {}),
    ...(n.release !== undefined ? { release: n.release } : {}),
    ...(n.slideIn !== undefined ? { slideIn: n.slideIn } : {}),
    ...(n.slideOut !== undefined ? { slideOut: n.slideOut } : {}),
    ...(n.vibrato !== undefined ? { vibrato: n.vibrato } : {}),
    ...(n.exactLength !== undefined ? { exactLength: n.exactLength } : {}),
  }));
}

function sanitizeVision(vision: HandVision): HandVision {
  const { tab } = vision;
  return {
    version: vision.version,
    frames: vision.frames,
    closeUps: vision.closeUps,
    windows: vision.windows.map(({ time, low, high }) => ({ time, low, high })),
    ...(tab
      ? {
          tab: {
            version: tab.version,
            strings: tab.strings,
            bars: tab.bars.map(({ start, end, columns }) => ({
              start,
              end,
              columns: columns.map(({ at, notes }) => ({ at, notes: notes.map(({ line, fret, tied }) => ({ line, fret, tied })) })),
            })),
          },
        }
      : {}),
  };
}

async function readMeta(dir: string): Promise<StoredMeta | null> {
  try {
    const meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8')) as StoredMeta;
    if (meta.schemaVersion !== 1) return null;
    const { tracks, tone, ...rest } = meta;
    return { ...rest, ...(validTone(tone) ? { tone } : {}), settings: normalizeSettings(meta.settings), ...(isValidTracks(tracks) && tracks.length ? { tracks } : {}) };
  } catch {
    return null;
  }
}

/** Brings settings saved by older versions up to date. */
function normalizeSettings(settings: Partial<ProjectSettings> & { tempoChanges?: boolean }): ProjectSettings {
  // Piano, violin and accordion were briefly supported; their projects reopen as guitar.
  const instrument: InstrumentId = isInstrumentId(settings.instrument) ? settings.instrument : 'guitar';
  const sameInstrument = instrument === settings.instrument;
  const { tunings } = INSTRUMENTS[instrument];
  return {
    instrument,
    tuningId: sameInstrument && tunings.some((t) => t.id === settings.tuningId) ? settings.tuningId! : null,
    tempo: settings.tempo ?? null,
    // Settings added later default to automatic detection.
    capo: sameInstrument ? (settings.capo ?? null) : null,
    meter: isMeterId(settings.meter) ? settings.meter : null,
    chords: settings.chords ?? true,
    techniques: settings.techniques ?? true,
    // Earlier versions had a "follow tempo changes" switch: on is now chosen from the recording.
    tempoMode: TEMPO_MODES.includes(settings.tempoMode as TempoMode) ? settings.tempoMode! : settings.tempoChanges === false ? 'steady' : 'auto',
    transpose: Number.isInteger(settings.transpose) && Math.abs(settings.transpose!) <= MAX_TRANSPOSE ? settings.transpose! : 0,
    part: PART_IDS.includes(settings.part as PartId) ? settings.part! : 'all',
    videoHand: settings.videoHand ?? true,
    ...(isTrackId(settings.track) ? { track: settings.track } : {}),
    ...(Array.isArray(settings.trackTab) && settings.trackTab.every(isTrackId) && settings.trackTab.length ? { trackTab: settings.trackTab } : {}),
  };
}

function toSummary({ schemaVersion: _version, sourcePath: _path, ...summary }: StoredMeta): ProjectSummary {
  return summary;
}

export function isValidSettings(value: unknown): value is ProjectSettings {
  if (typeof value !== 'object' || value === null) return false;
  const { instrument, tuningId, tempo, capo, meter, chords, techniques, tempoMode, transpose, part, videoHand, track, trackTab } = value as Record<string, unknown>;
  return (
    isInstrumentId(instrument) &&
    (tuningId === null || INSTRUMENTS[instrument].tunings.some((t) => t.id === tuningId)) &&
    (tempo === null || (typeof tempo === 'number' && Number.isFinite(tempo) && tempo >= 20 && tempo <= 400)) &&
    (capo === null || (Number.isInteger(capo) && (capo as number) >= 0 && (capo as number) <= MAX_CAPO)) &&
    (meter === null || isMeterId(meter)) &&
    typeof chords === 'boolean' &&
    typeof techniques === 'boolean' &&
    TEMPO_MODES.includes(tempoMode as TempoMode) &&
    Number.isInteger(transpose) &&
    Math.abs(transpose as number) <= MAX_TRANSPOSE &&
    PART_IDS.includes(part as PartId) &&
    typeof videoHand === 'boolean' &&
    (track === undefined || track === null || isTrackId(track)) &&
    (trackTab === undefined || (Array.isArray(trackTab) && trackTab.length <= TRACK_IDS.length && trackTab.every(isTrackId)))
  );
}

/** Untrusted input from the renderer: what watching the fretting hand found. */
function isValidVideoTab(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const { version, strings, bars } = value as Record<string, unknown>;
  if (version !== 1 || !Number.isInteger(strings) || (strings as number) < 4 || (strings as number) > 7) return false;
  if (!Array.isArray(bars) || bars.length > 5_000) return false;
  return bars.every((bar: unknown) => {
    if (typeof bar !== 'object' || bar === null) return false;
    const { start, end, columns } = bar as Record<string, unknown>;
    if (!isFiniteNumber(start, 0, 24 * 3600) || !isFiniteNumber(end, start as number, 24 * 3600)) return false;
    return (
      Array.isArray(columns) &&
      columns.length <= 64 &&
      columns.every((column: unknown) => {
        if (typeof column !== 'object' || column === null) return false;
        const { at, notes } = column as Record<string, unknown>;
        return (
          isFiniteNumber(at, 0, 1) &&
          Array.isArray(notes) &&
          notes.length <= 8 &&
          notes.every((n: unknown) => {
            if (typeof n !== 'object' || n === null) return false;
            const { line, fret, tied } = n as Record<string, unknown>;
            return Number.isInteger(line) && (line as number) >= 0 && (line as number) < (strings as number) && (fret === null || (Number.isInteger(fret) && (fret as number) >= 0 && (fret as number) <= 24)) && typeof tied === 'boolean';
          })
        );
      })
    );
  });
}

export function isValidVision(value: unknown): value is HandVision {
  if (typeof value !== 'object' || value === null) return false;
  const { version, windows, frames, closeUps, tab } = value as Record<string, unknown>;
  const count = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 1_000_000;
  return (
    (version === 1 || version === 2 || version === 3 || version === 4 || version === 5) &&
    (tab === undefined || isValidVideoTab(tab)) &&
    count(frames) &&
    count(closeUps) &&
    Array.isArray(windows) &&
    windows.length <= 100_000 &&
    windows.every((w: unknown) => {
      if (typeof w !== 'object' || w === null) return false;
      const { time, low, high } = w as Record<string, unknown>;
      return isFiniteNumber(time, 0, 24 * 3600) && Number.isInteger(low) && Number.isInteger(high) && (low as number) >= 1 && (low as number) <= (high as number) && (high as number) <= 24;
    })
  );
}

const isFiniteNumber = (value: unknown, min: number, max: number) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

export function isValidNotes(value: unknown): value is NoteEvent[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_NOTES &&
    value.every((note: unknown) => {
      if (typeof note !== 'object' || note === null) return false;
      const { start, duration, pitch, velocity, string, suggestedString, attack, onset, bend, release, slideIn, slideOut, vibrato, exactLength } = note as Record<string, unknown>;
      const optional = (value: unknown, valid: (v: unknown) => boolean) => value === undefined || valid(value);
      const isBoolean = (v: unknown) => typeof v === 'boolean';
      return (
        optional(suggestedString, (v) => Number.isInteger(v) && isFiniteNumber(v, 0, 5)) &&
        optional(attack, (v) => isFiniteNumber(v, 0, 1)) &&
        optional(onset, (v) => isFiniteNumber(v, 0, 1)) &&
        optional(bend, (v) => isFiniteNumber(v, 0, 4)) &&
        optional(slideIn, (v) => isFiniteNumber(v, -24, 24)) &&
        optional(slideOut, (v) => isFiniteNumber(v, -24, 24)) &&
        optional(release, isBoolean) &&
        optional(vibrato, isBoolean) &&
        optional(exactLength, isBoolean) &&
        isFiniteNumber(start, 0, 24 * 3600) &&
        isFiniteNumber(duration, 0, 3600) &&
        Number.isInteger(pitch) &&
        isFiniteNumber(pitch, 0, 127) &&
        isFiniteNumber(velocity, 0, 1) &&
        (string === undefined || (Number.isInteger(string) && isFiniteNumber(string, 0, 11)))
      );
    })
  );
}

export async function createProject(input: {
  sourcePath: string;
  instrument: InstrumentId;
  notes: NoteEvent[];
  durationSeconds: number;
  /** Alternate Basic Pitch result for Guitar+ comparisons. */
  basicNotes?: NoteEvent[];
  tone?: ToneProfile;
  /** Defaults to the file name. */
  title?: string;
  isolated?: boolean;
  metronome?: ClickTrack;
  /** Parts saved by the separation (in `dir`, moved into the project), and the one transcribed. */
  stems?: { dir: string; parts: SeparationPart[]; main: SeparationPart };
  /** Bowed notes taken out of the guitar's: a track of their own. */
  bowed?: NoteEvent[];
}): Promise<ProjectSummary> {
  const id = randomUUID().replaceAll('-', '');
  const dir = path.join(projectsDir(), id);
  await mkdir(dir, { recursive: true });

  const now = new Date().toISOString();
  const sourceName = path.basename(input.sourcePath);
  const standardGuitar = input.instrument === 'guitar' && !!input.basicNotes;
  const meta: StoredMeta = {
    schemaVersion: 1,
    id,
    title: input.title ?? (sourceName.replace(/\.[^.]+$/, '') || sourceName),
    createdAt: now,
    updatedAt: now,
    sourceName,
    sourcePath: input.sourcePath,
    durationSeconds: input.durationSeconds,
    noteCount: input.notes.length,
    ...(validTone(input.tone) ? { tone: input.tone } : {}),
    settings: { instrument: input.instrument, tuningId: standardGuitar ? 'standard' : null, tempo: null, capo: standardGuitar ? 0 : null, meter: null, chords: true, techniques: true, tempoMode: 'auto', transpose: 0, part: 'all', videoHand: true },
    ...(input.isolated ? { isolated: true } : {}),
  };
  const tracks: TrackInfo[] = [];
  if (input.stems?.parts.length) {
    await renameWithRetry(input.stems.dir, path.join(dir, STEMS));
    const { main } = input.stems;
    // The project's own part first, then the others in a fixed order.
    const parts = SEPARATION_PARTS.filter((p) => input.stems!.parts.includes(p)).sort((a, b) => Number(b === main) - Number(a === main));
    for (const part of parts) tracks.push({ id: part, ...(part === main ? { main: true } : {}), transcribed: part === main, audio: true });
  }
  if (input.bowed?.length) {
    await mkdir(path.join(dir, TRACKS), { recursive: true });
    await writeJsonAtomic(path.join(dir, TRACKS, 'bowed.notes.json'), sanitizeNotes(input.bowed));
    tracks.push({ id: 'bowed', transcribed: true, audio: false });
  }
  if (tracks.length) meta.tracks = tracks;
  if (input.basicNotes?.length) {
    const notes = sanitizeNotes(input.basicNotes);
    const version = { id: randomUUID().replaceAll('-', '').slice(0, 12), name: 'Basic Pitch', createdAt: now, noteCount: notes.length, notes };
    await writeJsonAtomic(path.join(dir, VERSIONS), { current: null, versions: [version] });
  }
  await writeJsonAtomic(path.join(dir, 'notes.json'), input.notes);
  if (input.metronome) await writeJsonAtomic(path.join(dir, METRONOME), input.metronome);
  await writeJsonAtomic(path.join(dir, 'meta.json'), meta);
  return toSummary(meta);
}

export async function listProjects(): Promise<ProjectSummary[]> {
  let entries: string[];
  try {
    entries = await readdir(projectsDir());
  } catch {
    return [];
  }
  const metas = await Promise.all(entries.filter((e) => ID_PATTERN.test(e)).map((e) => readMeta(path.join(projectsDir(), e))));
  return metas
    .filter((m): m is StoredMeta => m !== null)
    .map(toSummary)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getProject(id: string): Promise<Project | null> {
  const dir = projectDir(id);
  const meta = dir && (await readMeta(dir));
  if (!dir || !meta) return null;
  let notes: NoteEvent[];
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, 'notes.json'), 'utf8')) as unknown;
    if (!isValidNotes(parsed)) return null;
    notes = parsed;
  } catch {
    return null;
  }
  const exists = (file: string) => access(file).then(() => true, () => false);
  const sourceAvailable = await exists(meta.sourcePath);
  const stored = await readVersions(dir);
  const baseNotes = stored.current ? stored.versions.find((v) => v.id === stored.current)!.notes : await detectedNotes(dir).catch(() => notes);
  const metronome = await readFile(path.join(dir, METRONOME), 'utf8').then((text) => JSON.parse(text) as unknown, () => null);
  const vision = await readFile(path.join(dir, VISION), 'utf8').then((text) => JSON.parse(text) as unknown, () => null);
  return {
    ...toSummary(meta),
    sourcePath: meta.sourcePath,
    sourceAvailable,
    notes,
    versions: summarize(stored),
    currentVersion: stored.current,
    baseNotes,
    ...(isClickTrack(metronome) ? { metronome } : {}),
    ...(isValidVision(vision) ? { vision } : {}),
  };
}

export async function saveProjectVision(id: string, vision: HandVision): Promise<boolean> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    if (!dir || !(await readMeta(dir))) return false;
    await writeJsonAtomic(path.join(dir, VISION), sanitizeVision(vision));
    return true;
  });
}

/**
 * Prioritizes the tab extracted from a video as the project's primary transcription: writes its
 * notes, bar beat grid and tuning directly so the project opens cleanly with no switch needed.
 */
export async function applyProjectVideoTab(
  id: string,
  payload: { notes: NoteEvent[]; metronome: ClickTrack; tuningId: string },
): Promise<ProjectSummary | null> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    const meta = dir && (await readMeta(dir));
    if (!dir || !meta) return null;
    const { tunings } = INSTRUMENTS[meta.settings.instrument];
    if (!tunings.some((t) => t.id === payload.tuningId)) return null;
    // A background video scan can finish after the first edit or version save.
    // Never replace a draft, its original transcription or a saved version.
    try {
      await access(path.join(dir, ORIGINAL_NOTES));
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const clean = sanitizeNotes(payload.notes);
    // Keep an audio-only comparison before promoting an on-screen score.
    const stored = await readVersions(dir);
    if (!stored.versions.some((v) => v.name === 'Guitar+' || v.name === 'Audio only')) {
      const notes = await detectedNotes(dir);
      if (notes.length && notes.every((n) => n.string === undefined)) {
        const name = notes.some((n) => n.suggestedString !== undefined) ? 'Guitar+' : 'Audio only';
        const version = { id: randomUUID().replaceAll('-', '').slice(0, 12), name, createdAt: new Date().toISOString(), noteCount: notes.length, notes };
        await writeJsonAtomic(path.join(dir, VERSIONS), { ...stored, versions: [...stored.versions, version].slice(-MAX_VERSIONS) });
      }
    }
    await writeJsonAtomic(path.join(dir, 'notes.json'), clean);
    await writeJsonAtomic(path.join(dir, METRONOME), {
      clicks: [...payload.metronome.clicks],
      accents: [...payload.metronome.accents],
      period: payload.metronome.period,
    });
    const updated: StoredMeta = {
      ...meta,
      noteCount: clean.length,
      updatedAt: new Date().toISOString(),
      settings: sanitizeSettings({
        ...meta.settings,
        tuningId: payload.tuningId,
        capo: 0,
        tempo: null,
        meter: null,
      }),
    };
    await writeJsonAtomic(path.join(dir, 'meta.json'), updated);
    return toSummary(updated);
  });
}

/** A saved part of the project's recording; only parts listed in its tracks. */
export async function getProjectStemPath(id: string, part: unknown): Promise<string | null> {
  const dir = projectDir(id);
  const meta = dir && (await readMeta(dir));
  if (!dir || !meta || !SEPARATION_PARTS.includes(part as SeparationPart)) return null;
  if (!meta.tracks?.some((t) => t.id === part && t.audio)) return null;
  const file = path.join(dir, STEMS, `${part as SeparationPart}.flac`);
  return (await access(file).then(() => true, () => false)) ? file : null;
}

/** A track's notes, once transcribed. */
export async function getTrackNotes(id: string, track: unknown): Promise<NoteEvent[] | null> {
  const dir = projectDir(id);
  const meta = dir && (await readMeta(dir));
  if (!dir || !meta || !isTrackId(track) || !meta.tracks?.some((t) => t.id === track && t.transcribed)) return null;
  // The project's own track: its notes are the project's (edits included).
  if (meta.tracks.find((t) => t.id === track)?.main) return (await getProject(id))?.notes ?? null;
  try {
    const parsed = JSON.parse(await readFile(path.join(dir, TRACKS, `${track}.notes.json`), 'utf8')) as unknown;
    return isValidNotes(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Keeps a track's notes and marks it transcribed; returns the project's tracks. */
export async function saveTrackNotes(id: string, track: TrackId, notes: NoteEvent[]): Promise<TrackInfo[] | null> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    const meta = dir && (await readMeta(dir));
    if (!dir || !meta || !meta.tracks?.some((t) => t.id === track && !t.main)) return null;
    await mkdir(path.join(dir, TRACKS), { recursive: true });
    await writeJsonAtomic(path.join(dir, TRACKS, `${track}.notes.json`), sanitizeNotes(notes));
    const tracks = meta.tracks.map((t) => (t.id === track ? { ...t, transcribed: true } : t));
    await writeJsonAtomic(path.join(dir, 'meta.json'), { ...meta, tracks });
    return tracks;
  });
}

export async function getProjectSourcePath(id: string): Promise<string | null> {
  const dir = projectDir(id);
  const meta = dir && (await readMeta(dir));
  return meta ? meta.sourcePath : null;
}

export async function renameProject(id: string, title: string): Promise<ProjectSummary | null> {
  const clean = title.trim().slice(0, 120);
  if (!clean) return null;
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    const meta = dir && (await readMeta(dir));
    if (!dir || !meta) return null;
    const updated: StoredMeta = { ...meta, title: clean, updatedAt: new Date().toISOString() };
    await writeJsonAtomic(path.join(dir, 'meta.json'), updated);
    return toSummary(updated);
  });
}

export async function updateProjectSettings(id: string, settings: ProjectSettings): Promise<ProjectSummary | null> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    const meta = dir && (await readMeta(dir));
    if (!dir || !meta) return null;
    const updated: StoredMeta = { ...meta, settings: sanitizeSettings(settings), updatedAt: new Date().toISOString() };
    await writeJsonAtomic(path.join(dir, 'meta.json'), updated);
    return toSummary(updated);
  });
}

async function writeProjectNotesUnlocked(dir: string, meta: StoredMeta, notes: NoteEvent[]): Promise<ProjectSummary> {
  const clean = sanitizeNotes(notes);
  await keepDetected(dir);
  await writeJsonAtomic(path.join(dir, 'notes.json'), clean);
  const updated: StoredMeta = { ...meta, noteCount: clean.length, updatedAt: new Date().toISOString() };
  await writeJsonAtomic(path.join(dir, 'meta.json'), updated);
  return toSummary(updated);
}

/** Saves edited notes, keeping the transcribed ones the first time. */
export async function updateProjectNotes(id: string, notes: NoteEvent[]): Promise<ProjectSummary | null> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    const meta = dir && (await readMeta(dir));
    if (!dir || !meta) return null;
    return writeProjectNotesUnlocked(dir, meta, notes);
  });
}

/** Saves the notes as a new version ("Version 1", "Version 2"…), which becomes the current one. */
export async function saveNoteVersion(id: string, notes: NoteEvent[]): Promise<{ versions: NoteVersion[]; currentVersion: string } | null> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    const meta = dir && (await readMeta(dir));
    if (!dir || !meta) return null;
    const clean = sanitizeNotes(notes);
    const stored = await readVersions(dir);
    const number = stored.versions.reduce((n, v) => Math.max(n, Number(/^Version (\d+)$/.exec(v.name)?.[1] ?? 0)), 0) + 1;
    const version = { id: randomUUID().replace(/-/g, '').slice(0, 12), name: `Version ${number}`, createdAt: new Date().toISOString(), noteCount: clean.length, notes: clean };
    // The oldest go first when there are too many.
    const next: StoredVersions = { current: version.id, versions: [...stored.versions, version].slice(-MAX_VERSIONS) };
    await writeProjectNotesUnlocked(dir, meta, clean);
    await writeJsonAtomic(path.join(dir, VERSIONS), next);
    return { versions: summarize(next), currentVersion: version.id };
  });
}

export async function renameNoteVersion(id: string, versionId: string, name: string): Promise<NoteVersion[] | null> {
  const clean = name.trim().slice(0, 80);
  if (!clean) return null;
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    if (!dir || !(await readMeta(dir))) return null;
    const stored = await readVersions(dir);
    if (!stored.versions.some((v) => v.id === versionId)) return null;
    const next: StoredVersions = {
      ...stored,
      versions: stored.versions.map((v) => (v.id === versionId ? { ...v, name: clean } : v)),
    };
    await writeJsonAtomic(path.join(dir, VERSIONS), next);
    return summarize(next);
  });
}

export async function deleteNoteVersion(id: string, versionId: string): Promise<{ versions: NoteVersion[]; currentVersion: string | null } | null> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    if (!dir || !(await readMeta(dir))) return null;
    const stored = await readVersions(dir);
    if (!stored.versions.some((v) => v.id === versionId)) return null;
    const remaining = stored.versions.filter((v) => v.id !== versionId);
    const current = stored.current === versionId ? null : stored.current;
    const next: StoredVersions = { current, versions: remaining };
    await writeJsonAtomic(path.join(dir, VERSIONS), next);
    return { versions: summarize(next), currentVersion: current };
  });
}

/** Makes a version current (null: the notes as transcribed), and returns its notes. */
export async function loadNoteVersion(id: string, versionId: string | null): Promise<NoteEvent[] | null> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    const meta = dir && (await readMeta(dir));
    if (!dir || !meta) return null;
    const stored = await readVersions(dir);
    const version = versionId === null ? null : stored.versions.find((v) => v.id === versionId);
    if (version === undefined) return null;
    const notes = version ? version.notes : await detectedNotes(dir);
    await writeProjectNotesUnlocked(dir, meta, notes);
    await writeJsonAtomic(path.join(dir, VERSIONS), { ...stored, current: version ? version.id : null });
    return notes;
  });
}

export async function deleteProject(id: string): Promise<boolean> {
  return withProjectLock(id, async () => {
    const dir = projectDir(id);
    if (!dir) return false;
    await rm(dir, { recursive: true, force: true });
    return true;
  });
}
