import { app, BrowserWindow, dialog, ipcMain, net, shell, type IpcMainInvokeEvent } from 'electron';
import { randomUUID } from 'node:crypto';
import { rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  IpcChannels,
  SENSITIVITIES,
  type ActivityStatus,
  type AppInfo,
  type ExportFormat,
  type IpcResult,
  type NoteEvent,
  type NoteVersion,
  type Project,
  type ProjectSummary,
  type Preferences,
  type SeparationModelStatus,
  type SeparationPart,
  type Sensitivity,
  type TrackInfo,
  type ViolinMode,
  type UpdateInfo,
} from '../shared/ipc';
import { isInstrumentId, PART_RANGES, type InstrumentId } from '../shared/instruments';
import { getSample } from '../shared/samples';
import { log, logFile } from './log';
import { isPreferences, readPreferences, writePreferences } from './preferences';
import { SeparationModelManager } from './separation/manager';
import { checkForUpdate } from './updates';
import * as separationModel from './separation/model';
import * as projects from './projects';
import * as transcription from './transcription/service';
import { IDLE_ACTIVITY, type ActivityWidgetController } from './widget';

const EXPORT_FILTERS: Record<ExportFormat, Electron.FileFilter> = {
  pdf: { name: 'PDF document', extensions: ['pdf'] },
  midi: { name: 'MIDI file', extensions: ['mid'] },
  gp: { name: 'Guitar Pro 7', extensions: ['gp'] },
  alphatex: { name: 'alphaTex', extensions: ['alphatex', 'txt'] },
};
const MAX_EXPORT_BYTES = 50 * 1024 * 1024;

const fail = (code: 'invalid' | 'not-found' | 'failed' | 'cancelled', message: string) => ({ ok: false, error: { code, message } }) as const;

/** Where the separation model is kept (see separation/model.ts). */
const modelDir = () => path.join(app.getPath('userData'), 'models');

/** Bundled sample recordings: next to the app when packaged, in resources/ when run from source. */
/** Parts of a separation saved while the project is not created yet (moved into it). */
const stemsTempDir = () => path.join(app.getPath('userData'), 'stems-tmp', randomUUID());

/** Pitched parts each model gives, saved as tracks (drums are never kept). */
const SIX_PART_TRACKS: SeparationPart[] = ['guitar', 'bass', 'piano', 'vocals', 'other'];
const FOUR_PART_TRACKS: SeparationPart[] = ['bass', 'vocals', 'other'];

const samplesDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'samples') : path.join(app.getAppPath(), 'resources', 'samples'));

let updateCheck: Promise<UpdateInfo | null> = Promise.resolve(null);

/**
 * Looks once for a newer release on GitHub, unless the user turned it off (TABELLO_NO_UPDATE_CHECK
 * turns it off too, e.g. for tests).
 */
export function startUpdateCheck(): void {
  if (process.env.TABELLO_NO_UPDATE_CHECK) return;
  updateCheck = readPreferences(app.getPath('userData')).then(async ({ checkForUpdates }) => {
    if (!checkForUpdates) return null;
    const update = await checkForUpdate(app.getVersion(), (url, init) => net.fetch(url as string, init));
    if (update) log('info', `TaBello ${update.version} is available`);
    return update;
  });
}

let modelManager: SeparationModelManager | null = null;

/** The separation model's keeper, which tells every window when its status changes. */
function modelKeeper(): SeparationModelManager {
  modelManager ??= new SeparationModelManager({
    dir: modelDir(),
    // Chromium's network stack: honours the system proxy settings.
    fetch: (url, init) => net.fetch(url as string, init),
    onChange: (status) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.webContents.isDestroyed()) window.webContents.send(IpcChannels.separationModelChanged, status);
      }
    },
  });
  return modelManager;
}

/** Cleans up any partial model downloads left on disk from an abrupt exit. */
export function cleanStaleModelFiles(): Promise<void> {
  return modelKeeper().cleanStale();
}

/** Aborts an in-flight model download during app shutdown without marking it declined. */
export function shutdownSeparationModel(): void {
  modelManager?.shutdown();
}

/** Rejects IPC calls from anything other than our own main renderer frame (e.g. an injected iframe). */
function assertTrustedSender(event: IpcMainInvokeEvent, isTrustedUrl: (url: string) => boolean): void {
  const frame = event.senderFrame;
  const url = frame?.url;
  if (!frame || frame !== event.sender.mainFrame || !url || !isTrustedUrl(url)) {
    throw new Error(`Blocked IPC call from untrusted sender: ${url ?? 'unknown'}`);
  }
}

function parseActivityStatus(raw: unknown): ActivityStatus | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (r.state !== 'idle' && r.state !== 'active' && r.state !== 'done') return null;
  if (typeof r.title !== 'string' || typeof r.stage !== 'string' || typeof r.detail !== 'string') return null;
  if (typeof r.percent !== 'number' || !Number.isFinite(r.percent)) return null;
  const stagePercent =
    typeof r.stagePercent === 'number' && Number.isFinite(r.stagePercent)
      ? Math.max(0, Math.min(100, Math.round(r.stagePercent)))
      : undefined;
  const meta = typeof r.meta === 'string' ? r.meta.slice(0, 140) : undefined;
  return {
    state: r.state,
    title: r.title.slice(0, 160),
    stage: r.stage.slice(0, 80),
    detail: r.detail.slice(0, 240),
    percent: Math.max(0, Math.min(100, Math.round(r.percent))),
    ...(stagePercent !== undefined ? { stagePercent } : {}),
    ...(meta !== undefined ? { meta } : {}),
  };
}

export function registerIpcHandlers(isTrustedUrl: (url: string) => boolean, activityWidget?: ActivityWidgetController): void {
  // Every handler validates the sender first, then treats its arguments as untrusted input.
  const handle = <Args extends unknown[], R>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: Args) => R) =>
    ipcMain.handle(channel, (event, ...args) => {
      assertTrustedSender(event, isTrustedUrl);
      return handler(event, ...(args as Args));
    });

  handle(IpcChannels.getUpdate, () => updateCheck);

  handle(IpcChannels.getPreferences, () => readPreferences(app.getPath('userData')));

  handle(IpcChannels.setPreferences, async (_event, preferences: unknown): Promise<Preferences> => {
    if (!isPreferences(preferences)) throw new Error('Invalid preferences.');
    const previous = await readPreferences(app.getPath('userData'));
    await writePreferences(app.getPath('userData'), preferences);
    if (!preferences.checkForUpdates) updateCheck = Promise.resolve(null);
    else if (!previous.checkForUpdates) startUpdateCheck();
    return preferences;
  });

  handle(IpcChannels.openLogFolder, () => {
    const file = logFile();
    if (file) shell.showItemInFolder(file);
  });

  handle(IpcChannels.getAppInfo, (): AppInfo => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    versions: {
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    },
  }));

  /** Transcribes a file and saves the result as a project; progress goes to the calling window. */
  const runTranscription = async (
    event: IpcMainInvokeEvent,
    job: { inputPath: string; instrument: InstrumentId; sensitivity: Sensitivity; isolate: boolean; tabCNN?: boolean; violin?: ViolinMode; title?: string },
  ): Promise<IpcResult<ProjectSummary>> => {
    const sendProgress = (progress: unknown) => {
      if (!event.sender.isDestroyed()) event.sender.send(IpcChannels.transcriptionProgress, progress);
    };
    let separation: transcription.SeparationJob | undefined;
    if (job.isolate) {
      const status = await modelKeeper().status();
      const model = status.installed ? await separationModel.installedModel(modelDir()) : null;
      if (!model) {
        return fail(
          'invalid',
          status.downloading
            ? `The separation model is still downloading (${Math.round((status.progress ?? 0) * 100)}%): try again when it is ready, or turn off "Isolate".`
            : 'The separation model is not installed: download it, or turn off "Isolate".',
        );
      }
      // The six-part model has a guitar part (ukuleles go there too); the four-part one of earlier
      // versions puts them in "other". Every pitched part is saved, to open later as a track.
      const source: SeparationPart = job.instrument === 'bass' ? 'bass' : model.sixPart ? 'guitar' : 'other';
      separation = { modelPath: model.path, source, stemsDir: stemsTempDir(), keep: model.sixPart ? SIX_PART_TRACKS : FOUR_PART_TRACKS };
    }
    // A violin playing with a guitar ends up in its part: its bowed notes are told apart.
    const splitBowed = job.instrument === 'guitar' && job.violin !== 'off';
    const result = await transcription.transcribe(job.inputPath, job.instrument, job.sensitivity, sendProgress, separation, { splitBowed, duet: job.violin === 'duet', tabCNN: job.tabCNN });
    if (!result.ok) {
      if (separation?.stemsDir) await rm(separation.stemsDir, { recursive: true, force: true });
      if (result.error.code !== 'cancelled') log('error', `Transcription failed (${job.instrument}${job.isolate ? ', isolated' : ''}): ${result.error.message}`);
      return result;
    }

    sendProgress({ stage: 'saving', fraction: 0 });
    const { stems, bowed, ...output } = result.value;
    const summary = await projects.createProject({
      sourcePath: job.inputPath,
      instrument: job.instrument,
      title: job.title,
      isolated: job.isolate,
      ...output,
      ...(separation?.stemsDir && stems ? { stems: { dir: separation.stemsDir, parts: stems, main: separation.source as SeparationPart } } : {}),
      ...(bowed ? { bowed } : {}),
    });
    if (separation?.stemsDir) await rm(separation.stemsDir, { recursive: true, force: true });
    return { ok: true, value: summary };
  };

  const validRequest = (instrument: unknown, sensitivity: unknown, isolate: unknown) =>
    isInstrumentId(instrument) && SENSITIVITIES.includes(sensitivity as never) && (isolate === undefined || typeof isolate === 'boolean');

  handle(IpcChannels.transcribe, async (event, payload: unknown): Promise<IpcResult<ProjectSummary>> => {
    const { path: inputPath, instrument, sensitivity, isolate, tabCNN, violin } = (payload ?? {}) as Record<string, unknown>;
    const isUnc = typeof inputPath === 'string' && (inputPath.startsWith('\\\\') || inputPath.startsWith('//'));
    if (typeof inputPath !== 'string' || !path.isAbsolute(inputPath) || isUnc || !validRequest(instrument, sensitivity, isolate)) {
      return fail('invalid', 'Please choose a local audio or video file from your computer.');
    }
    const isFile = await stat(inputPath).then((s) => s.isFile(), () => false);
    if (!isFile) return fail('not-found', 'The selected file could not be found.');
    return runTranscription(event, {
      inputPath,
      instrument: instrument as InstrumentId,
      sensitivity: sensitivity as Sensitivity,
      isolate: isolate === true,
      violin: violin === 'off' || violin === 'duet' ? violin : 'auto',
      tabCNN: instrument === 'guitar' && tabCNN === true,
    });
  });

  handle(IpcChannels.transcribeSample, async (event, sampleId: unknown, payload: unknown): Promise<IpcResult<ProjectSummary>> => {
    const sample = getSample(sampleId);
    const { instrument, sensitivity, isolate, tabCNN, violin } = (payload ?? {}) as Record<string, unknown>;
    if (!sample || !validRequest(instrument, sensitivity, isolate)) return fail('invalid', 'Unknown sample.');
    const inputPath = path.join(samplesDir(), sample.file);
    const isFile = await stat(inputPath).then((s) => s.isFile(), () => false);
    if (!isFile) return fail('not-found', 'This sample is missing from the installation.');
    return runTranscription(event, {
      inputPath,
      instrument: instrument as InstrumentId,
      sensitivity: sensitivity as Sensitivity,
      isolate: isolate === true,
      violin: violin === 'off' || violin === 'duet' ? violin : 'auto',
      tabCNN: instrument === 'guitar' && tabCNN === true,
      title: sample.title,
    });
  });

  handle(IpcChannels.transcribeProjectAgain, async (event, projectId: unknown, instrument: unknown, isolateAsked: unknown): Promise<IpcResult<ProjectSummary>> => {
    const project = typeof projectId === 'string' ? await projects.getProject(projectId) : null;
    if (!project || !isInstrumentId(instrument) || (isolateAsked !== undefined && typeof isolateAsked !== 'boolean')) return fail('invalid', 'Unknown project.');
    if (!project.sourceAvailable) return fail('not-found', 'The recording of this tab was moved or deleted, so TaBello cannot listen to it again.');
    const installed = (await modelKeeper().status()).installed;
    if (isolateAsked === true && !installed) {
      return fail('failed', 'The model that isolates an instrument is not on this computer yet. Download it from Isolate on the Transcribe page, then try again.');
    }
    // As asked, or isolated like the first time if the model is still there.
    const isolate = (isolateAsked ?? project.isolated === true) && installed;
    return runTranscription(event, { inputPath: project.sourcePath, instrument, sensitivity: 'normal', isolate, title: project.title });
  });

  handle(IpcChannels.transcribeTrack, async (event, projectId: unknown, trackId: unknown): Promise<IpcResult<TrackInfo[]>> => {
    const project = typeof projectId === 'string' ? await projects.getProject(projectId) : null;
    const track = project?.tracks?.find((t) => t.id === trackId);
    if (!project || !track) return fail('invalid', 'Unknown track.');
    if (track.transcribed) return { ok: true, value: project.tracks! };
    const stemPath = track.id !== 'bowed' ? await projects.getProjectStemPath(project.id, track.id) : null;
    if (!stemPath) return fail('not-found', 'The audio of this track is missing.');
    const sendProgress = (progress: unknown) => {
      if (!event.sender.isDestroyed()) event.sender.send(IpcChannels.transcriptionProgress, progress);
    };
    // The track is already separated: only its notes are detected, in its part's range.
    const instrument: InstrumentId = track.id === 'bass' ? 'bass' : 'guitar';
    const result = await transcription.transcribe(stemPath, instrument, 'normal', sendProgress, undefined, { range: PART_RANGES[track.id] });
    if (!result.ok) {
      if (result.error.code !== 'cancelled') log('error', `Track transcription failed (${track.id}): ${result.error.message}`);
      return result;
    }
    sendProgress({ stage: 'saving', fraction: 0 });
    const tracks = await projects.saveTrackNotes(project.id, track.id, result.value.notes);
    return tracks ? { ok: true, value: tracks } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.getTrackNotes, async (_event, projectId: unknown, trackId: unknown): Promise<IpcResult<NoteEvent[]>> => {
    const notes = typeof projectId === 'string' ? await projects.getTrackNotes(projectId, trackId) : null;
    return notes ? { ok: true, value: notes } : fail('not-found', 'This track has no notes yet.');
  });

  handle(IpcChannels.separationModelStatus, () => modelKeeper().status());

  handle(IpcChannels.downloadSeparationModel, async (): Promise<IpcResult<SeparationModelStatus>> => {
    try {
      await modelKeeper().download();
      return { ok: true, value: await modelKeeper().status() };
    } catch (error) {
      if (error instanceof separationModel.ModelError) {
        return fail(error.code === 'cancelled' ? 'cancelled' : error.code === 'invalid' ? 'invalid' : 'failed', error.message);
      }
      return fail('failed', error instanceof Error ? error.message : String(error));
    }
  });

  handle(IpcChannels.cancelSeparationModelDownload, () => modelKeeper().cancel());

  handle(IpcChannels.importSeparationModel, async (event): Promise<IpcResult<SeparationModelStatus | null>> => {
    const window = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: 'Import the Demucs model',
      properties: ['openFile'],
      filters: [{ name: 'Demucs model (htdemucs_6s or htdemucs .onnx)', extensions: ['onnx'] }],
    };
    const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    if (canceled || filePaths.length === 0) return { ok: true, value: null };
    try {
      return { ok: true, value: await modelKeeper().import(filePaths[0]) };
    } catch (error) {
      return fail('invalid', error instanceof Error ? error.message : String(error));
    }
  });

  handle(IpcChannels.deleteSeparationModel, () => modelKeeper().remove());

  handle(IpcChannels.cancelTranscription, () => transcription.cancelTranscription());

  handle(IpcChannels.listProjects, () => projects.listProjects());

  handle(IpcChannels.getProject, async (_event, id: unknown): Promise<IpcResult<Project>> => {
    const project = typeof id === 'string' ? await projects.getProject(id) : null;
    return project ? { ok: true, value: project } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.renameProject, async (_event, id: unknown, title: unknown): Promise<IpcResult<ProjectSummary>> => {
    if (typeof id !== 'string' || typeof title !== 'string' || !title.trim()) return fail('invalid', 'Please enter a valid title.');
    const summary = await projects.renameProject(id, title);
    return summary ? { ok: true, value: summary } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.updateProjectSettings, async (_event, id: unknown, settings: unknown): Promise<IpcResult<ProjectSummary>> => {
    if (typeof id !== 'string' || !projects.isValidSettings(settings)) return fail('invalid', 'Invalid project settings.');
    const summary = await projects.updateProjectSettings(id, settings);
    return summary ? { ok: true, value: summary } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.updateProjectNotes, async (_event, id: unknown, notes: unknown): Promise<IpcResult<ProjectSummary>> => {
    if (typeof id !== 'string' || !projects.isValidNotes(notes)) return fail('invalid', 'Invalid notes.');
    const summary = await projects.updateProjectNotes(id, notes);
    return summary ? { ok: true, value: summary } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.saveProjectVision, async (_event, id: unknown, vision: unknown): Promise<IpcResult<null>> => {
    if (typeof id !== 'string' || !projects.isValidVision(vision)) return fail('invalid', 'Invalid hand positions.');
    return (await projects.saveProjectVision(id, vision)) ? { ok: true, value: null } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.applyProjectVideoTab, async (_event, id: unknown, payload: unknown): Promise<IpcResult<ProjectSummary>> => {
    const { notes, metronome, tuningId } = (payload ?? {}) as Record<string, unknown>;
    if (typeof id !== 'string' || !projects.isValidNotes(notes) || !projects.isClickTrack(metronome) || typeof tuningId !== 'string') {
      return fail('invalid', 'Invalid video tab payload.');
    }
    const summary = await projects.applyProjectVideoTab(id, { notes, metronome, tuningId });
    return summary ? { ok: true, value: summary } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.saveNoteVersion, async (_event, id: unknown, notes: unknown): Promise<IpcResult<{ versions: NoteVersion[]; currentVersion: string }>> => {
    if (typeof id !== 'string' || !projects.isValidNotes(notes)) return fail('invalid', 'Invalid notes.');
    const saved = await projects.saveNoteVersion(id, notes);
    return saved ? { ok: true, value: saved } : fail('not-found', 'This project no longer exists.');
  });

  handle(IpcChannels.renameNoteVersion, async (_event, id: unknown, versionId: unknown, name: unknown): Promise<IpcResult<NoteVersion[]>> => {
    if (typeof id !== 'string' || typeof versionId !== 'string' || typeof name !== 'string' || !name.trim()) return fail('invalid', 'Invalid version name.');
    const updated = await projects.renameNoteVersion(id, versionId, name);
    return updated ? { ok: true, value: updated } : fail('not-found', 'This version no longer exists.');
  });

  handle(IpcChannels.deleteNoteVersion, async (_event, id: unknown, versionId: unknown): Promise<IpcResult<{ versions: NoteVersion[]; currentVersion: string | null }>> => {
    if (typeof id !== 'string' || typeof versionId !== 'string') return fail('invalid', 'Invalid version.');
    const result = await projects.deleteNoteVersion(id, versionId);
    return result ? { ok: true, value: result } : fail('not-found', 'This version no longer exists.');
  });

  handle(IpcChannels.loadNoteVersion, async (_event, id: unknown, versionId: unknown): Promise<IpcResult<NoteEvent[]>> => {
    if (typeof id !== 'string' || (versionId !== null && typeof versionId !== 'string')) return fail('invalid', 'Invalid version.');
    const notes = await projects.loadNoteVersion(id, versionId);
    return notes ? { ok: true, value: notes } : fail('not-found', 'This version no longer exists.');
  });

  handle(IpcChannels.deleteProject, async (_event, id: unknown): Promise<IpcResult<void>> => {
    const deleted = typeof id === 'string' && (await projects.deleteProject(id));
    return deleted ? { ok: true, value: undefined } : fail('not-found', 'This project no longer exists.');
  });

  // The page lays the score out for paper first (#score-print, shown only in print). Printing to PDF
  // needs no dialog and no other window: the sender's own page, in A4, as its print styles set it.
  handle(IpcChannels.printScorePdf, async (event): Promise<IpcResult<Uint8Array>> => {
    try {
      const pdf = await event.sender.printToPDF({ printBackground: false, preferCSSPageSize: true });
      return { ok: true, value: new Uint8Array(pdf) };
    } catch (error) {
      return fail('failed', `Could not make the PDF: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  handle(IpcChannels.exportFile, async (event, payload: unknown): Promise<IpcResult<string | null>> => {
    const { format, suggestedName, data } = (payload ?? {}) as Record<string, unknown>;
    if (
      typeof format !== 'string' || !(format in EXPORT_FILTERS) ||
      typeof suggestedName !== 'string' ||
      !(data instanceof Uint8Array) || data.byteLength > MAX_EXPORT_BYTES
    ) {
      return fail('invalid', 'Invalid export request.');
    }
    const filter = EXPORT_FILTERS[format as ExportFormat];
    // Strip characters invalid in file names on Windows/macOS/Linux, trailing dots/spaces, and Windows device names.
    // eslint-disable-next-line no-control-regex
    let safeName = suggestedName.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[. ]+$/g, '').trim().slice(0, 120);
    if (!safeName || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(safeName)) safeName = 'tabello';
    let defaultDir: string;
    try {
      defaultDir = app.getPath('documents');
    } catch {
      defaultDir = app.getPath('home');
    }
    const options: Electron.SaveDialogOptions = {
      title: 'Export',
      defaultPath: path.join(defaultDir, `${safeName}.${filter.extensions[0]}`),
      filters: [filter],
    };
    const window = BrowserWindow.fromWebContents(event.sender);
    const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return { ok: true, value: null };
    try {
      await writeFile(filePath, data);
      return { ok: true, value: filePath };
    } catch (error) {
      return fail('failed', `Could not save the file: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  handle(IpcChannels.activityUpdate, (_event, payload: unknown): void => {
    const status = parseActivityStatus(payload);
    if (!status) return;
    activityWidget?.setStatus(status);
  });

  handle(IpcChannels.activityGet, (): ActivityStatus => activityWidget?.getStatus() ?? IDLE_ACTIVITY);

  handle(IpcChannels.activityFocusMain, (): void => {
    activityWidget?.focusMainWindow();
  });

  handle(IpcChannels.activityDismissWidget, (): void => {
    activityWidget?.dismissWidget();
  });
}
