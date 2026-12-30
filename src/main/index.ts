import { app, BrowserWindow, dialog, session, shell } from 'electron';
import path from 'node:path';
import { cleanStaleModelFiles, registerIpcHandlers, shutdownSeparationModel, startUpdateCheck } from './ipc';
import { isExternalLink } from './links';
import { log, logError, logFile, startLog } from './log';
import { APP_HOST, APP_SCHEME, APP_URL, handleProtocols, registerSchemes } from './protocols';
import { cancelTranscription } from './transcription/service';
import { ActivityWidgetController } from './widget';

const PRELOAD_PATH = path.join(import.meta.dirname, '../preload/index.cjs');
const DEV_SERVER_URL = process.env.ELECTRON_RENDERER_URL;
const DEV_SERVER_ORIGIN = DEV_SERVER_URL ? new URL(DEV_SERVER_URL).origin : null;

// Watching the fretting hand (MediaPipe) needs WebGL. Machines with a working GPU have it; those
// without one (virtual machines, remote desktops, blocklisted drivers) do not, and Electron — unlike
// Chrome — will not fall back to software rendering unless this switch is set. It only adds that
// fallback: a real GPU is still used when present. Safe here because the renderer loads TaBello's own
// bundle over a custom scheme and never navigates to outside web content (see isTrustedUrl).
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
// Keep video tab & hand scanning running at full speed even when TaBello is minimized or covered by
// another application.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');

registerSchemes();

let mainWindow: BrowserWindow | null = null;
let activityWidget: ActivityWidgetController | null = null;

function isTrustedUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (DEV_SERVER_ORIGIN) return parsed.origin === DEV_SERVER_ORIGIN;
    // Not `URL.origin`: Node reports "null" as the origin of custom schemes.
    return parsed.protocol === `${APP_SCHEME}:` && parsed.host === APP_HOST;
  } catch {
    return false;
  }
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'TaBello',
    autoHideMenuBar: true,
    webPreferences: {
      preload: PRELOAD_PATH,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  mainWindow = window;
  activityWidget?.attachMainWindow(window);
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

  window.once('ready-to-show', () => window.show());

  // Links to the outside world open in the user's browser, never inside the app. TaBello only links
  // to its GitHub pages (reports, releases): nothing else is opened, whatever a page asks for.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalLink(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // Also blocks the default "navigate to the dropped file" behaviour of drag & drop.
  window.webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });

  // Errors in the page go to the log too (rendering the score, playback…).
  window.webContents.on('console-message', ({ level, message, lineNumber }) => {
    if (level === 'error') log('error', `Page: ${message} (line ${lineNumber})`);
  });
  window.webContents.on('render-process-gone', (_event, details) => {
    log('error', `The window's process stopped: ${details.reason}`);
    if (details.reason === 'clean-exit') return;
    void dialog
      .showMessageBox(window, {
        type: 'error',
        title: 'TaBello stopped unexpectedly',
        message: 'The display process stopped unexpectedly.',
        detail: `Reason: ${details.reason}. Your saved projects are safe on disk.`,
        buttons: ['Reload TaBello', 'Show log', 'Close'],
        defaultId: 0,
      })
      .then(({ response }) => {
        if (response === 0 && !window.isDestroyed()) void window.loadURL(DEV_SERVER_URL ?? APP_URL);
        else if (response === 1) {
          const file = logFile();
          if (file) shell.showItemInFolder(file);
        }
      });
  });

  void window.loadURL(DEV_SERVER_URL ?? APP_URL);
  return window;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('web-contents-created', (_event, contents) => {
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedUrl(url)) event.preventDefault();
    });
    contents.on('will-redirect', (event, url) => {
      if (!isTrustedUrl(url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  });

  app.on('second-instance', () => {
    const window = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getAllWindows()[0];
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.whenReady().then(() => {
    startLog(app.getPath('logs'), `TaBello ${app.getVersion()} on ${process.platform} ${process.arch} (Electron ${process.versions.electron})`);
    // The monitor only watches: Electron still handles the exception as usual.
    process.on('uncaughtExceptionMonitor', (error) => logError('Uncaught exception', error));
    process.on('unhandledRejection', (reason) => logError('Unhandled rejection', reason));
    app.on('child-process-gone', (_event, details) => {
      if (details.reason !== 'clean-exit' && details.reason !== 'killed') log('error', `${details.name ?? details.type} stopped: ${details.reason} (exit code ${details.exitCode})`);
    });

    // TaBello never needs camera, microphone, USB/HID, notifications, etc.; only the video's full-screen button.
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => callback(permission === 'fullscreen'));
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) => permission === 'fullscreen');
    session.defaultSession.setDevicePermissionHandler(() => false);

    const baseUrl = DEV_SERVER_URL ?? APP_URL;
    activityWidget = new ActivityWidgetController({
      preloadPath: PRELOAD_PATH,
      widgetUrl: `${baseUrl.replace(/#.*$/, '')}#/widget`,
      isTrustedUrl,
    });

    handleProtocols();
    registerIpcHandlers(isTrustedUrl, activityWidget);
    createWindow();
    // Clean up any partial model downloads left by an abrupt exit; model download itself is opt-in.
    void cleanStaleModelFiles();
    startUpdateCheck();

    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', () => {
    activityWidget?.dispose();
    cancelTranscription();
    shutdownSeparationModel();
  });
}
