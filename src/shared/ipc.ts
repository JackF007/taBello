// Contract between the main process and the renderer.
// Main registers a handler for each channel, preload exposes them as `window.tabello`.
import type { InstrumentId } from './instruments';
import type { MeterId } from './meters';

export const IpcChannels = {
  getAppInfo: 'app:get-info',
  getUpdate: 'app:get-update',
  getPreferences: 'app:get-preferences',
  setPreferences: 'app:set-preferences',
  openLogFolder: 'app:open-log-folder',
  transcribe: 'transcription:start',
  transcribeSample: 'transcription:start-sample',
  transcribeProjectAgain: 'transcription:start-project',
  cancelTranscription: 'transcription:cancel',
  transcriptionProgress: 'transcription:progress',
  listProjects: 'projects:list',
  getProject: 'projects:get',
  renameProject: 'projects:rename',
  updateProjectSettings: 'projects:update-settings',
  updateProjectNotes: 'projects:update-notes',
  saveProjectVision: 'projects:save-vision',
  applyProjectVideoTab: 'projects:apply-video-tab',
  saveNoteVersion: 'projects:save-version',
  renameNoteVersion: 'projects:rename-version',
  deleteNoteVersion: 'projects:delete-version',
  loadNoteVersion: 'projects:load-version',
  deleteProject: 'projects:delete',
  exportFile: 'export:save-file',
  printScorePdf: 'export:print-pdf',
  separationModelStatus: 'separation:status',
  downloadSeparationModel: 'separation:download',
  cancelSeparationModelDownload: 'separation:cancel-download',
  importSeparationModel: 'separation:import',
  deleteSeparationModel: 'separation:delete',
  separationModelChanged: 'separation:changed',
  transcribeTrack: 'tracks:transcribe',
  getTrackNotes: 'tracks:get-notes',
  activityUpdate: 'activity:update',
  activityGet: 'activity:get',
  activityChanged: 'activity:changed',
  activityFocusMain: 'activity:focus-main',
  activityDismissWidget: 'activity:dismiss-widget',
} as const;

/** Live status of an in-progress analysis, shared with the floating background mini-widget. */
export interface ActivityStatus {
  state: 'idle' | 'active' | 'done';
  title: string;
  stage: string;
  detail: string;
  /** Overall completion percentage (0..100). */
  percent: number;
  /** Stage-level sub-progress percentage (0..100). */
  stagePercent?: number;
  /** Compact telemetry line (e.g. "0:42 / 2:37 · 68 tab · 12 hand"). */
  meta?: string;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  versions: {
    electron: string;
    chrome: string;
    node: string;
  };
}

/** A newer TaBello release, and the page to download it from. */
export interface UpdateInfo {
  version: string;
  url: string;
}

/** App-wide preferences. */
export interface Preferences {
  /** Look for a newer release on GitHub at startup. */
  checkForUpdates: boolean;
  /** Play the music in the menus (pages without a song). */
  music: boolean;
  /** Volume of the menu music (0..1). */
  musicVolume: number;
  /** The guided tours already shown (each once, until asked for again). */
  toursSeen: TourId[];
}

/** The guided tours: of the start page, and of a project. */
export const TOUR_IDS = ['home', 'project'] as const;
export type TourId = (typeof TOUR_IDS)[number];

/** Where to report a problem (GitHub's issue forms: bug, wrong transcription). */
export const REPORT_URL = 'https://github.com/JackF007/taBello/issues/new/choose';

/** How TaBello works, for the technically curious (docs/ in the repository). */
export const DOCS_URL = 'https://github.com/JackF007/taBello/blob/main/docs/how-it-works.md';

/** Extensions offered in the file picker. FFmpeg can decode far more, this list only drives the picker. */
export const MEDIA_EXTENSIONS = [
  'mp3', 'wav', 'flac', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'aiff', 'aif', 'wma',
  'mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v',
] as const;

/** Longer inputs are rejected: inference memory grows linearly with duration. */
export const MAX_DURATION_SECONDS = 15 * 60;
/** Source separation is slower (about real time) and needs more memory, so it is limited further. */
export const MAX_SEPARATION_SECONDS = 10 * 60;

/** A note detected by the model, in real time (not yet quantized to a beat grid). */
export interface NoteEvent {
  /** Onset in seconds. */
  start: number;
  /** Length in seconds. */
  duration: number;
  /** MIDI pitch (60 = middle C). */
  pitch: number;
  /** Model confidence / loudness, 0..1. */
  velocity: number;
  /** String chosen by the user while editing (index in the tuning's physical order); a hint for fingering. */
  string?: number;
  /** Soft TabCNN evidence for six-string standard tuning without a capo. */
  suggestedString?: number;
  // How the note was played, from the pitch contours and the audio (absent in older projects).
  /** Onset strength, 0..1: low for notes that were not picked (hammer-ons, pull-offs, slides). */
  attack?: number;
  /** Basic Pitch's onset strength, 0..1: low for a note it only inferred from sustained energy. */
  onset?: number;
  /** Bend, in semitones (0.5 steps). */
  bend?: number;
  /** While transcribing only (not saved): seconds from the start to where a bend reaches its pitch. */
  bendAt?: number;
  /** While transcribing only (not saved): the pitch leaves the note by a step, as to another fret, not a glide. */
  stepOut?: boolean;
  /** The bend goes back down to the original pitch. */
  release?: boolean;
  /** Pitch glide at the start of the note, in semitones relative to it (negative: from below). */
  slideIn?: number;
  /** Pitch glide at the end of the note, in semitones (positive: upwards). */
  slideOut?: number;
  vibrato?: boolean;
  /**
   * Length chosen by hand while editing (a note value): written as is, and not held on to the next
   * note as detected lengths are.
   */
  exactLength?: boolean;
}

export type TranscriptionStage = 'starting' | 'extracting' | 'separating' | 'transcribing' | 'watching' | 'saving';

export interface TranscriptionProgress {
  stage: TranscriptionStage;
  /** Progress within the current stage, 0..1. */
  fraction: number;
}

/** Trade-off between missing quiet notes ('low') and picking up spurious ones ('high'). */
export type Sensitivity = 'low' | 'normal' | 'high';

export const SENSITIVITIES: Sensitivity[] = ['low', 'normal', 'high'];

export type ViolinMode = 'auto' | 'off' | 'duet';

export interface TranscriptionRequest {
  violin?: ViolinMode;
  instrument: InstrumentId;
  sensitivity: Sensitivity;
  tabCNN?: boolean;
  /** Isolate the instrument from the mix first (needs the separation model). */
  isolate?: boolean;
}

export interface SeparationModelStatus {
  /** A model that can isolate is installed: the six-part one, or the four-part one of earlier versions. */
  installed: boolean;
  /** The six-part model (with a guitar and a piano part) is installed. */
  sixPart: boolean;
  /** Downloading now (TaBello does it by itself at the first start), and how far (0..1). */
  downloading: boolean;
  progress: number | null;
  /** Why the last download failed (e.g. no connection); it is tried again at the next start. */
  error: string | null;
  /** Size of the download and of the installed model, in bytes. */
  downloadBytes: number;
  sizeBytes: number;
}

/** Pitched parts a separation model gives (drums are never kept). */
export type SeparationPart = 'bass' | 'vocals' | 'guitar' | 'piano' | 'other';
export const SEPARATION_PARTS: readonly SeparationPart[] = ['guitar', 'bass', 'piano', 'vocals', 'other'];

/**
 * A track of a project: a part of the recording saved when it was separated (its audio), or the
 * bowed notes (a violin) taken out of the guitar's.
 */
export type TrackId = SeparationPart | 'bowed';
export const TRACK_IDS: readonly TrackId[] = [...SEPARATION_PARTS, 'bowed'];

export interface TrackInfo {
  id: TrackId;
  /** The project's own notes come from this track (the instrument that was isolated). */
  main?: boolean;
  /** Its notes are there to read (the others are transcribed when opened). */
  transcribed: boolean;
  /** Its audio was saved (stems/<id>.flac), to listen to it alone. */
  audio: boolean;
}

/** How the tempo follows the recording. */
export type TempoMode = 'auto' | 'steady' | 'sections' | 'player';
export const TEMPO_MODES: readonly TempoMode[] = ['auto', 'steady', 'sections', 'player'];

export const MAX_TRANSPOSE = 12;

export type PartId = 'all' | 'melody' | 'accompaniment';
export const PART_IDS: readonly PartId[] = ['all', 'melody', 'accompaniment'];

export interface ProjectSettings {
  instrument: InstrumentId;
  /** One of the instrument's tunings; null means "use the detected tuning". */
  tuningId: string | null;
  /** User-chosen tempo in BPM; null means "use the detected tempo". */
  tempo: number | null;
  /** Capo fret for guitar/bass (0 = none); null means "use the detected capo". */
  capo: number | null;
  /** Time signature / feel; null means "use the detected meter". */
  meter: MeterId | null;
  /** Show chord names and diagrams above the staff. */
  chords: boolean;
  /** Write playing techniques (bends, slides, hammer-ons, vibrato). */
  techniques: boolean;
  /**
   * How the tempo follows the recording: one tempo (steady), a tempo per section, beat by beat
   * (a piece played freely), or chosen from the recording (auto).
   */
  tempoMode: TempoMode;
  /** Semitones to move the whole part up or down (to suit a voice, or with a capo: same shapes, higher). */
  transpose: number;
  /** Which part to write: everything, the melody on top (a lead guitar) or the accompaniment under it. */
  part: PartId;
  /** Place the notes where the fretting hand is seen in the video (when there is one). */
  videoHand: boolean;
  /** The track on screen (absent or null: the project's own notes). */
  track?: TrackId | null;
  /** Tracks of other instruments written as guitar tab (otherwise on a staff). */
  trackTab?: TrackId[];
}

/** Where the fretting hand was seen on the neck at one moment of a video: its fingertips' frets. */
export interface HandWindow {
  /** Seconds into the recording. */
  time: number;
  /** Lowest and highest fret under a fingertip (counted from the nut, capo not included). */
  low: number;
  high: number;
}

/** What watching a video's fretting hand found (close-ups of the neck only). */
export interface HandVision {
  /** 5: dark tab support and expiring neck cache; 4: resolution-independent tab reader; 3: improved tab/neck; 2: initial tab; 1: hand only. */
  version: 1 | 2 | 3 | 4 | 5;
  windows: HandWindow[];
  /** Frames looked at, and those showing the neck close enough to read. */
  frames: number;
  closeUps: number;
  /** The tab shown in the video, if one lit up as it played. */
  tab?: VideoTab;
}

/** A column of a tab: the numbers written one above the other, and where in its bar (0–1). */
export interface VideoTabColumn {
  at: number;
  /** line 0 is the tab's top line (the highest string); fret null for a muted note (X). */
  notes: { line: number; fret: number | null; tied: boolean }[];
}

/** A bar of the video's tab, from when it lit up to when the next one did (seconds). */
export interface VideoTabBar {
  start: number;
  end: number;
  columns: VideoTabColumn[];
}

/** The tab shown in a video, bar by bar as it was played. */
export interface VideoTab {
  version: 1;
  /** Lines of the tab (strings of the instrument it is written for). */
  strings: number;
  bars: VideoTabBar[];
}

export interface ProjectSummary {
  tone?: import('./tone').ToneProfile;
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  sourceName: string;
  durationSeconds: number;
  noteCount: number;
  settings: ProjectSettings;
  /** The instrument was isolated from the mix before transcribing. */
  isolated?: boolean;
  /** The parts of the recording saved when it was separated (projects isolated with this version). */
  tracks?: TrackInfo[];
}

/** A metronome heard in the recording: its clicks give the beats, its accents the bars. */
export interface ClickTrack {
  /** Times of the clicks (seconds). */
  clicks: number[];
  /** The accented clicks (first beats of bars), if the metronome has an accent. */
  accents: number[];
  /** Beat period (seconds). */
  period: number;
}

export interface Project extends ProjectSummary {
  sourcePath: string;
  /** False when the original audio/video file was moved or deleted. */
  sourceAvailable: boolean;
  /** The notes on screen, edits included (saved as a draft until a version is saved). */
  notes: NoteEvent[];
  /** Versions of the notes saved by the user, oldest first. */
  versions: NoteVersion[];
  /** The version the notes started from: null for the notes as transcribed. */
  currentVersion: string | null;
  /** That version's notes: when `notes` differ from them, there are unsaved changes. */
  baseNotes: NoteEvent[];
  /** A metronome found in the recording. */
  metronome?: ClickTrack;
  /** The fretting hand seen in the video, once watched. */
  vision?: HandVision;
}

/** A version of a project's notes, saved by the user. */
export interface NoteVersion {
  id: string;
  name: string;
  createdAt: string;
  noteCount: number;
}

/** Most versions kept for one project. */
export const MAX_VERSIONS = 200;

/** Upper bound on the notes a project can hold (a 15-minute recording yields a few thousand). */
export const MAX_NOTES = 50_000;

export type ExportFormat = 'pdf' | 'midi' | 'gp' | 'alphatex';

export interface ExportRequest {
  format: ExportFormat;
  suggestedName: string;
  data: Uint8Array;
}

export type ErrorCode = 'cancelled' | 'busy' | 'no-audio' | 'no-music' | 'too-long' | 'not-found' | 'invalid' | 'failed';

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: { code: ErrorCode; message: string } };

/** Scheme serving a project's original audio/video to the renderer, with HTTP range support. */
export const MEDIA_SCHEME = 'tabello-media';

export function projectMediaUrl(projectId: string): string {
  return `${MEDIA_SCHEME}://project/${encodeURIComponent(projectId)}`;
}

/** A saved part of a project's recording (see TrackInfo.audio). */
export function projectStemUrl(projectId: string, part: SeparationPart): string {
  return `${MEDIA_SCHEME}://project/${encodeURIComponent(projectId)}/stem/${part}`;
}

export interface TabelloApi {
  getAppInfo(): Promise<AppInfo>;
  /** A newer release found at startup, or null (none, offline, or the check is turned off). */
  getUpdate(): Promise<UpdateInfo | null>;
  getPreferences(): Promise<Preferences>;
  setPreferences(preferences: Preferences): Promise<Preferences>;
  /** Shows the log file (to attach to a bug report) in the file manager. */
  openLogFolder(): Promise<void>;
  /**
   * Transcribes a file picked by the user (file input or drag & drop) and saves it as a project.
   * Files not coming from the user's file system are rejected.
   */
  transcribe(file: File, request: TranscriptionRequest): Promise<IpcResult<ProjectSummary>>;
  /** Transcribes one of the bundled sample recordings (see shared/samples.ts). */
  transcribeSample(sampleId: string, request: TranscriptionRequest): Promise<IpcResult<ProjectSummary>>;
  /**
   * Listens to a project's recording again for another part (the bass of a guitar tab), or with the
   * instrument isolated from the band (`isolate`; by default, isolated if the project was); saves it
   * as a new project, the first one is kept.
   */
  transcribeProjectAgain(projectId: string, instrument: InstrumentId, isolate?: boolean): Promise<IpcResult<ProjectSummary>>;
  cancelTranscription(): Promise<void>;
  /** Returns an unsubscribe function. */
  onTranscriptionProgress(listener: (progress: TranscriptionProgress) => void): () => void;
  listProjects(): Promise<ProjectSummary[]>;
  getProject(id: string): Promise<IpcResult<Project>>;
  renameProject(id: string, title: string): Promise<IpcResult<ProjectSummary>>;
  updateProjectSettings(id: string, settings: ProjectSettings): Promise<IpcResult<ProjectSummary>>;
  /** Saves hand-edited notes as a draft; the notes detected by the transcription are kept. */
  updateProjectNotes(id: string, notes: NoteEvent[]): Promise<IpcResult<ProjectSummary>>;
  /** Keeps what watching the video's fretting hand found, so it is not watched again. */
  saveProjectVision(id: string, vision: HandVision): Promise<IpcResult<null>>;
  /** Replaces a project's primary notes, beat grid and tuning with the prioritized video tab. */
  applyProjectVideoTab(id: string, payload: { notes: NoteEvent[]; metronome: ClickTrack; tuningId: string }): Promise<IpcResult<ProjectSummary>>;
  /** Saves the notes as a new version, which becomes the current one. */
  saveNoteVersion(id: string, notes: NoteEvent[]): Promise<IpcResult<{ versions: NoteVersion[]; currentVersion: string }>>;
  renameNoteVersion(id: string, versionId: string, name: string): Promise<IpcResult<NoteVersion[]>>;
  deleteNoteVersion(id: string, versionId: string): Promise<IpcResult<{ versions: NoteVersion[]; currentVersion: string | null }>>;
  /** Makes a version current (null: the notes as transcribed) and returns its notes. */
  loadNoteVersion(id: string, versionId: string | null): Promise<IpcResult<NoteEvent[]>>;
  deleteProject(id: string): Promise<IpcResult<void>>;
  /** Shows a save dialog and writes the data. Resolves to the saved path, or null if cancelled. */
  exportFile(request: ExportRequest): Promise<IpcResult<string | null>>;
  /** Prints the score laid out for printing in the page (#score-print) to a PDF document. */
  printScorePdf(): Promise<IpcResult<Uint8Array>>;
  getSeparationModel(): Promise<SeparationModelStatus>;
  /**
   * Transcribes a saved track of the project (its notes are kept apart from the project's own) and
   * returns the project's tracks.
   */
  transcribeTrack(projectId: string, track: TrackId): Promise<IpcResult<TrackInfo[]>>;
  /** A transcribed track's notes. */
  getTrackNotes(projectId: string, track: TrackId): Promise<IpcResult<NoteEvent[]>>;
  /** Downloads the six-part separation model (about 110 MB), or waits for the download already running. */
  downloadSeparationModel(): Promise<IpcResult<SeparationModelStatus>>;
  cancelSeparationModelDownload(): Promise<void>;
  /** Lets the user pick a model file (htdemucs_6s or htdemucs .onnx). Resolves to null if the dialog is cancelled. */
  importSeparationModel(): Promise<IpcResult<SeparationModelStatus | null>>;
  deleteSeparationModel(): Promise<SeparationModelStatus>;
  /** The model's status whenever it changes (download progress included). Returns an unsubscribe function. */
  onSeparationModelChange(listener: (status: SeparationModelStatus) => void): () => void;
  /** Publishes live analysis progress so the floating mini-widget stays up to date in background. */
  setActivityStatus(status: ActivityStatus): Promise<void>;
  /** Current analysis status (used by the floating mini-widget on mount). */
  getActivityStatus(): Promise<ActivityStatus>;
  /** Subscribes to live activity updates in the floating mini-widget. */
  onActivityStatus(listener: (status: ActivityStatus) => void): () => void;
  /** Restores and focuses the main TaBello window (called when clicking the mini-widget). */
  focusMainWindow(): Promise<void>;
  /** Hides the mini-widget for the current background session without cancelling the job. */
  dismissWidget(): Promise<void>;
}
