import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let dataDir = '';

vi.mock('electron', () => ({
  app: {
    getPath: () => dataDir,
  },
}));

const projects = await import('./projects');

beforeAll(async () => {
  dataDir = await mkdtemp(path.join(tmpdir(), 'tabello-projects-'));
});

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

describe('projects persistence and validation', () => {
  it('rejects malformed ids (path traversal protection)', async () => {
    expect(await projects.getProject('../etc/passwd')).toBeNull();
    expect(await projects.getProject('not-a-32-hex-id')).toBeNull();
    expect(await projects.deleteProject('../escape')).toBe(false);
  });

  it('validates settings, notes, and vision payloads strictly', () => {
    expect(
      projects.isValidSettings({
        instrument: 'guitar',
        tuningId: 'standard',
        tempo: 120,
        capo: 2,
        meter: '6/8',
        chords: true,
        techniques: true,
        tempoMode: 'auto',
        transpose: 0,
        part: 'all',
        videoHand: true,
      }),
    ).toBe(true);
    expect(projects.isValidSettings({ instrument: 'piano' })).toBe(false);
    const valid = { instrument: 'guitar', tuningId: null, tempo: null, capo: null, meter: null, chords: true, techniques: true, tempoMode: 'player', transpose: 0, part: 'all', videoHand: true };
    expect(projects.isValidSettings(valid)).toBe(true);
    expect(projects.isValidSettings({ ...valid, tempoMode: 'rubato' })).toBe(false);
    expect(projects.isValidSettings({ ...valid, track: 'piano', trackTab: ['piano', 'bowed'] })).toBe(true);
    expect(projects.isValidSettings({ ...valid, track: 'drums' })).toBe(false);
    expect(projects.isValidSettings({ ...valid, trackTab: ['../x'] })).toBe(false);
    expect(projects.isValidNotes([{ start: 0, duration: 0.5, pitch: 64, velocity: 0.8 }])).toBe(true);
    expect(projects.isValidNotes([{ start: 0, duration: 0.5, pitch: 64, velocity: 0.8, suggestedString: 5 }])).toBe(true);
    expect(projects.isValidNotes([{ start: 0, duration: 0.5, pitch: 64, velocity: 0.8, suggestedString: 6 }])).toBe(false);
    expect(projects.isValidNotes([{ start: -1, duration: 0.5, pitch: 64, velocity: 0.8 }])).toBe(false);
    expect(projects.isValidVision({ version: 1, frames: 10, closeUps: 4, windows: [{ time: 1.5, low: 5, high: 8 }] })).toBe(true);
    expect(projects.isValidVision({ version: 4, frames: 10, closeUps: 4, windows: [] })).toBe(true);
    expect(projects.isValidVision({ version: 5, frames: 10, closeUps: 4, windows: [] })).toBe(true);
    expect(projects.isValidVision({ version: 6, frames: 10, closeUps: 4, windows: [] })).toBe(false);
    // With the tab read in the video.
    const tab = { version: 1, strings: 6, bars: [{ start: 2, end: 4, columns: [{ at: 0.1, notes: [{ line: 0, fret: 1, tied: false }, { line: 4, fret: null, tied: false }] }] }] };
    expect(projects.isValidVision({ version: 2, frames: 10, closeUps: 0, windows: [], tab })).toBe(true);
    const badNote = (note: unknown) => ({ ...tab, bars: [{ start: 2, end: 4, columns: [{ at: 0.1, notes: [note] }] }] });
    expect(projects.isValidVision({ version: 2, frames: 1, closeUps: 0, windows: [], tab: badNote({ line: 6, fret: 1, tied: false }) })).toBe(false);
    expect(projects.isValidVision({ version: 2, frames: 1, closeUps: 0, windows: [], tab: badNote({ line: 0, fret: 25, tied: false }) })).toBe(false);
    expect(projects.isValidVision({ version: 2, frames: 1, closeUps: 0, windows: [], tab: { ...tab, bars: [{ start: 4, end: 2, columns: [] }] } })).toBe(false);
    expect(projects.isClickTrack({ clicks: [0, 0.5], accents: [0], period: 0.5 })).toBe(true);
    expect(projects.isClickTrack({ clicks: Array(100_001).fill(0), accents: [], period: 0.5 })).toBe(false);
  });

  it('creates, renames, versions, and handles concurrent writes atomically without corruption', async () => {
    const audioFile = path.join(dataDir, 'riff.wav');
    await writeFile(audioFile, Buffer.alloc(16));
    const initialNotes = [{ start: 0, duration: 0.5, pitch: 64, velocity: 0.8 }];
    const summary = await projects.createProject({
      sourcePath: audioFile,
      instrument: 'guitar',
      notes: initialNotes,
      durationSeconds: 10,
    });
    expect(summary.title).toBe('riff');

    // What the video showed (the hand, a tab) is kept as it was read.
    const tab = { version: 1 as const, strings: 6, bars: [{ start: 2, end: 4, columns: [{ at: 0.1, notes: [{ line: 0, fret: 1, tied: false }] }] }] };
    expect(await projects.saveProjectVision(summary.id, { version: 2, frames: 8, closeUps: 0, windows: [], tab })).toBe(true);
    expect((await projects.getProject(summary.id))?.vision).toEqual({ version: 2, frames: 8, closeUps: 0, windows: [], tab });

    // Rename project
    const renamed = await projects.renameProject(summary.id, 'My Blues Riff');
    expect(renamed?.title).toBe('My Blues Riff');

    // Fire concurrent note and settings writes on the same project
    const editedNotes = [
      { start: 0, duration: 0.5, pitch: 64, velocity: 0.8 },
      { start: 0.5, duration: 0.5, pitch: 67, velocity: 0.75 },
    ];
    await Promise.all([
      projects.updateProjectNotes(summary.id, editedNotes),
      projects.updateProjectSettings(summary.id, { ...summary.settings, capo: 3 }),
      projects.updateProjectNotes(summary.id, editedNotes),
    ]);

    const loaded = await projects.getProject(summary.id);
    expect(loaded).not.toBeNull();
    expect(loaded?.title).toBe('My Blues Riff');
    expect(loaded?.settings.capo).toBe(3);
    expect(loaded?.notes).toHaveLength(2);
    expect(loaded?.baseNotes).toEqual(initialNotes);

    // Save, rename, load, and delete versions
    const saved = await projects.saveNoteVersion(summary.id, editedNotes);
    expect(saved?.versions).toHaveLength(1);
    const versionId = saved!.currentVersion;
    const renamedVersions = await projects.renameNoteVersion(summary.id, versionId, 'Clean chorus');
    expect(renamedVersions?.[0].name).toBe('Clean chorus');

    const detected = await projects.loadNoteVersion(summary.id, null);
    expect(detected).toEqual(initialNotes);

    const afterDelete = await projects.deleteNoteVersion(summary.id, versionId);
    expect(afterDelete?.versions).toHaveLength(0);
  });

  it('applies a prioritized video tab cleanly as the primary transcription', async () => {
    const videoFile = path.join(dataDir, 'lesson.mp4');
    await writeFile(videoFile, Buffer.alloc(16));
    const summary = await projects.createProject({
      sourcePath: videoFile,
      instrument: 'guitar',
      notes: [{ start: 0, duration: 0.5, pitch: 64, velocity: 0.7 }],
      durationSeconds: 20,
    });
    const tabNotes = [
      { start: 2, duration: 1, pitch: 50, velocity: 0.8, string: 2 },
      { start: 2, duration: 1, pitch: 58, velocity: 0.8, string: 3 },
    ];
    const metronome = { clicks: [2, 3, 4, 5], accents: [2], period: 1 };
    const updated = await projects.applyProjectVideoTab(summary.id, { notes: tabNotes, metronome, tuningId: 'standard' });
    expect(updated?.noteCount).toBe(2);
    const loaded = await projects.getProject(summary.id);
    expect(loaded?.notes).toEqual(tabNotes);
    expect(loaded?.baseNotes).toEqual(tabNotes);
    expect(loaded?.currentVersion).toBeNull();
    expect(loaded?.versions).toMatchObject([{ name: 'Audio only', noteCount: 1 }]);
    expect(loaded?.metronome).toEqual(metronome);
    expect(loaded?.settings.tuningId).toBe('standard');
    expect(loaded?.settings.capo).toBe(0);
    const edited = [{ ...tabNotes[0], pitch: 51 }];
    await projects.updateProjectNotes(summary.id, edited);
    expect(await projects.applyProjectVideoTab(summary.id, { notes: tabNotes, metronome, tuningId: 'standard' })).toBeNull();
    expect((await projects.getProject(summary.id))?.notes).toEqual(edited);
    expect((await projects.getProject(summary.id))?.baseNotes).toEqual(tabNotes);
  });

  it('reads the tempo switch of earlier versions as a tempo mode', async () => {
    const file = path.join(dataDir, 'old.wav');
    await writeFile(file, Buffer.alloc(16));
    for (const [tempoChanges, mode] of [[true, 'auto'], [false, 'steady']] as const) {
      const summary = await projects.createProject({ sourcePath: file, instrument: 'guitar', notes: [], durationSeconds: 5 });
      const metaFile = path.join(dataDir, 'projects', summary.id, 'meta.json');
      const meta = JSON.parse(await readFile(metaFile, 'utf8')) as { settings: Record<string, unknown> };
      delete meta.settings.tempoMode;
      meta.settings.tempoChanges = tempoChanges;
      await writeFile(metaFile, JSON.stringify(meta));
      expect((await projects.getProject(summary.id))?.settings.tempoMode).toBe(mode);
    }
  });

  it('keeps the separated parts as tracks, transcribed when asked', async () => {
    const file = path.join(dataDir, 'band.wav');
    await writeFile(file, Buffer.alloc(16));
    const stems = path.join(dataDir, 'stems-tmp', 'job');
    await mkdir(stems, { recursive: true });
    for (const part of ['guitar', 'piano', 'bass']) await writeFile(path.join(stems, `${part}.flac`), Buffer.alloc(8));
    const notes = [{ start: 0, duration: 0.5, pitch: 64, velocity: 0.8 }];
    const bowed = [{ start: 1, duration: 1, pitch: 79, velocity: 0.6 }];
    const summary = await projects.createProject({
      sourcePath: file,
      instrument: 'guitar',
      notes,
      durationSeconds: 5,
      isolated: true,
      stems: { dir: stems, parts: ['piano', 'guitar', 'bass'], main: 'guitar' },
      bowed,
    });
    expect(summary.tracks).toEqual([
      { id: 'guitar', main: true, transcribed: true, audio: true },
      { id: 'bass', transcribed: false, audio: true },
      { id: 'piano', transcribed: false, audio: true },
      { id: 'bowed', transcribed: true, audio: false },
    ]);
    expect(await projects.getProjectStemPath(summary.id, 'piano')).toBe(path.join(dataDir, 'projects', summary.id, 'stems', 'piano.flac'));
    // Only parts the project has, never a path.
    expect(await projects.getProjectStemPath(summary.id, 'vocals')).toBeNull();
    expect(await projects.getProjectStemPath(summary.id, '../meta')).toBeNull();
    expect(await projects.getTrackNotes(summary.id, 'guitar')).toEqual(notes);
    expect(await projects.getTrackNotes(summary.id, 'bowed')).toEqual(bowed);
    expect(await projects.getTrackNotes(summary.id, 'piano')).toBeNull();

    const pianoNotes = [{ start: 2, duration: 0.5, pitch: 72, velocity: 0.7 }];
    const tracks = await projects.saveTrackNotes(summary.id, 'piano', pianoNotes);
    expect(tracks?.find((t) => t.id === 'piano')?.transcribed).toBe(true);
    expect(await projects.getTrackNotes(summary.id, 'piano')).toEqual(pianoNotes);
    expect((await projects.getProject(summary.id))?.tracks).toEqual(tracks);
    // The project's own track keeps the project's notes.
    expect(await projects.saveTrackNotes(summary.id, 'guitar', pianoNotes)).toBeNull();
    expect(await projects.saveTrackNotes(summary.id, 'vocals', pianoNotes)).toBeNull();
  });
});
