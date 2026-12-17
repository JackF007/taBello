import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import { IpcChannels, type ActivityStatus, type SeparationModelStatus, type TabelloApi, type TranscriptionProgress } from '../shared/ipc';

// Only these typed wrappers cross the bridge: the renderer never gets ipcRenderer or any Node.js API.
const api: TabelloApi = {
  getAppInfo: () => ipcRenderer.invoke(IpcChannels.getAppInfo),
  getUpdate: () => ipcRenderer.invoke(IpcChannels.getUpdate),
  getPreferences: () => ipcRenderer.invoke(IpcChannels.getPreferences),
  setPreferences: (preferences) => ipcRenderer.invoke(IpcChannels.setPreferences, preferences),
  openLogFolder: () => ipcRenderer.invoke(IpcChannels.openLogFolder),

  // The path is resolved here from a real File object, so the renderer cannot ask main to read arbitrary paths.
  transcribe: (file, request) =>
    ipcRenderer.invoke(IpcChannels.transcribe, { ...request, path: webUtils.getPathForFile(file) }),
  transcribeSample: (sampleId, request) => ipcRenderer.invoke(IpcChannels.transcribeSample, sampleId, request),
  transcribeProjectAgain: (projectId, instrument, isolate) => ipcRenderer.invoke(IpcChannels.transcribeProjectAgain, projectId, instrument, isolate),
  cancelTranscription: () => ipcRenderer.invoke(IpcChannels.cancelTranscription),
  onTranscriptionProgress: (listener) => {
    const handler = (_event: IpcRendererEvent, progress: TranscriptionProgress) => listener(progress);
    ipcRenderer.on(IpcChannels.transcriptionProgress, handler);
    return () => ipcRenderer.removeListener(IpcChannels.transcriptionProgress, handler);
  },

  listProjects: () => ipcRenderer.invoke(IpcChannels.listProjects),
  getProject: (id) => ipcRenderer.invoke(IpcChannels.getProject, id),
  renameProject: (id, title) => ipcRenderer.invoke(IpcChannels.renameProject, id, title),
  updateProjectSettings: (id, settings) => ipcRenderer.invoke(IpcChannels.updateProjectSettings, id, settings),
  updateProjectNotes: (id, notes) => ipcRenderer.invoke(IpcChannels.updateProjectNotes, id, notes),
  saveProjectVision: (id, vision) => ipcRenderer.invoke(IpcChannels.saveProjectVision, id, vision),
  applyProjectVideoTab: (id, payload) => ipcRenderer.invoke(IpcChannels.applyProjectVideoTab, id, payload),
  saveNoteVersion: (id, notes) => ipcRenderer.invoke(IpcChannels.saveNoteVersion, id, notes),
  renameNoteVersion: (id, versionId, name) => ipcRenderer.invoke(IpcChannels.renameNoteVersion, id, versionId, name),
  deleteNoteVersion: (id, versionId) => ipcRenderer.invoke(IpcChannels.deleteNoteVersion, id, versionId),
  loadNoteVersion: (id, versionId) => ipcRenderer.invoke(IpcChannels.loadNoteVersion, id, versionId),
  deleteProject: (id) => ipcRenderer.invoke(IpcChannels.deleteProject, id),
  exportFile: (request) => ipcRenderer.invoke(IpcChannels.exportFile, request),
  printScorePdf: () => ipcRenderer.invoke(IpcChannels.printScorePdf),

  transcribeTrack: (projectId, track) => ipcRenderer.invoke(IpcChannels.transcribeTrack, projectId, track),
  getTrackNotes: (projectId, track) => ipcRenderer.invoke(IpcChannels.getTrackNotes, projectId, track),
  getSeparationModel: () => ipcRenderer.invoke(IpcChannels.separationModelStatus),
  downloadSeparationModel: () => ipcRenderer.invoke(IpcChannels.downloadSeparationModel),
  cancelSeparationModelDownload: () => ipcRenderer.invoke(IpcChannels.cancelSeparationModelDownload),
  importSeparationModel: () => ipcRenderer.invoke(IpcChannels.importSeparationModel),
  deleteSeparationModel: () => ipcRenderer.invoke(IpcChannels.deleteSeparationModel),
  onSeparationModelChange: (listener) => {
    const handler = (_event: IpcRendererEvent, status: SeparationModelStatus) => listener(status);
    ipcRenderer.on(IpcChannels.separationModelChanged, handler);
    return () => ipcRenderer.removeListener(IpcChannels.separationModelChanged, handler);
  },

  setActivityStatus: (status) => ipcRenderer.invoke(IpcChannels.activityUpdate, status),
  getActivityStatus: () => ipcRenderer.invoke(IpcChannels.activityGet),
  onActivityStatus: (listener) => {
    const handler = (_event: IpcRendererEvent, status: ActivityStatus) => listener(status);
    ipcRenderer.on(IpcChannels.activityChanged, handler);
    return () => ipcRenderer.removeListener(IpcChannels.activityChanged, handler);
  },
  focusMainWindow: () => ipcRenderer.invoke(IpcChannels.activityFocusMain),
  dismissWidget: () => ipcRenderer.invoke(IpcChannels.activityDismissWidget),
};

contextBridge.exposeInMainWorld('tabello', api);
