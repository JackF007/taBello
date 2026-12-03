// App-wide preferences (per-project settings live with each project), in the user's data folder.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { TOUR_IDS, type Preferences, type TourId } from '../shared/ipc';

const FILE = 'preferences.json';

export const DEFAULT_PREFERENCES: Preferences = { checkForUpdates: true, music: true, musicVolume: 0.35, toursSeen: [] };
const KEYS = Object.keys(DEFAULT_PREFERENCES) as (keyof Preferences)[];

const isVolume = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const isTours = (value: unknown): value is TourId[] =>
  Array.isArray(value) && value.length <= TOUR_IDS.length && value.every((id) => (TOUR_IDS as readonly unknown[]).includes(id));

/** Reads the preferences, keeping the defaults for anything missing or malformed. */
export async function readPreferences(dir: string): Promise<Preferences> {
  try {
    const stored: unknown = JSON.parse(await readFile(path.join(dir, FILE), 'utf8'));
    const value = stored && typeof stored === 'object' ? (stored as Record<string, unknown>) : {};
    return {
      checkForUpdates: typeof value.checkForUpdates === 'boolean' ? value.checkForUpdates : DEFAULT_PREFERENCES.checkForUpdates,
      music: typeof value.music === 'boolean' ? value.music : DEFAULT_PREFERENCES.music,
      musicVolume: isVolume(value.musicVolume) ? value.musicVolume : DEFAULT_PREFERENCES.musicVolume,
      toursSeen: isTours(value.toursSeen) ? [...new Set(value.toursSeen)] : [],
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export async function writePreferences(dir: string, preferences: Preferences): Promise<void> {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, FILE);
  const temp = `${target}.${randomUUID()}.tmp`;
  const clean: Preferences = {
    checkForUpdates: preferences.checkForUpdates,
    music: preferences.music,
    musicVolume: preferences.musicVolume,
    toursSeen: [...new Set(preferences.toursSeen)],
  };
  try {
    await writeFile(temp, JSON.stringify(clean, null, 2));
    await rename(temp, target);
  } finally {
    await rm(temp, { force: true });
  }
}

/** Untrusted input from the renderer: only known keys with the right types. */
export function isPreferences(value: unknown): value is Preferences {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).length === KEYS.length &&
    typeof record.checkForUpdates === 'boolean' &&
    typeof record.music === 'boolean' &&
    isVolume(record.musicVolume) &&
    isTours(record.toursSeen)
  );
}
