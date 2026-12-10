import { BrowserWindow, powerSaveBlocker, screen } from 'electron';
import { IpcChannels, type ActivityStatus } from '../shared/ipc';

const WIDGET_WIDTH = 360;
const WIDGET_HEIGHT = 114;
const WIDGET_MARGIN = 16;
const DONE_AUTO_HIDE_MS = 12_000;

export const IDLE_ACTIVITY: ActivityStatus = {
  state: 'idle',
  title: '',
  stage: '',
  detail: '',
  percent: 0,
};

export interface ActivityWidgetOptions {
  preloadPath: string;
  widgetUrl: string;
  isTrustedUrl: (url: string) => boolean;
}

/**
 * Keeps transcription and video scanning running smoothly while TaBello is minimized or in the
 * background, and displays a compact always-on-top mini-widget in the corner of the screen when
 * the user switches to another application during an active analysis.
 */
export class ActivityWidgetController {
  private mainWindow: BrowserWindow | null = null;
  private widgetWindow: BrowserWindow | null = null;
  private widgetReady = false;
  private status: ActivityStatus = { ...IDLE_ACTIVITY };
  private dismissedWhileAway = false;
  private blockerId: number | null = null;
  private doneTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly options: ActivityWidgetOptions;

  constructor(options: ActivityWidgetOptions) {
    this.options = options;
  }

  attachMainWindow(win: BrowserWindow): void {
    this.mainWindow = win;
    const onBackground = () => this.syncVisibility();
    const onForeground = () => {
      this.dismissedWhileAway = false;
      this.clearDoneTimer();
      if (this.status.state === 'done') this.status = { ...IDLE_ACTIVITY };
      this.hideWidget();
    };
    win.on('blur', onBackground);
    win.on('minimize', onBackground);
    win.on('hide', onBackground);
    win.on('focus', onForeground);
    win.on('restore', onForeground);
    win.on('closed', () => {
      if (this.mainWindow === win) this.mainWindow = null;
      this.dispose();
    });
  }

  getStatus(): ActivityStatus {
    return this.status;
  }

  setStatus(next: ActivityStatus): void {
    const prevState = this.status.state;
    this.status = next;

    // A new active job resets any previous dismiss flag.
    if (prevState !== 'active' && next.state === 'active') {
      this.dismissedWhileAway = false;
      this.clearDoneTimer();
    }

    // Prevent OS app suspension (App Nap / EcoQoS) while an analysis is running.
    if (next.state === 'active') {
      if (this.blockerId === null) {
        this.blockerId = powerSaveBlocker.start('prevent-app-suspension');
      }
    } else {
      this.stopBlocker();
    }

    if (next.state === 'idle') {
      this.clearDoneTimer();
      this.dismissedWhileAway = false;
      this.destroyWidget();
      return;
    }

    if (next.state === 'done') {
      this.clearDoneTimer();
      if (!this.isMainInBackground()) {
        this.status = { ...IDLE_ACTIVITY };
        this.destroyWidget();
        return;
      }
      this.doneTimer = setTimeout(() => {
        this.doneTimer = null;
        if (this.status.state === 'done') {
          this.status = { ...IDLE_ACTIVITY };
          this.destroyWidget();
        }
      }, DONE_AUTO_HIDE_MS);
    }

    this.pushStatusToWidget();
    this.syncVisibility();
  }

  focusMainWindow(): void {
    const win = this.mainWindow;
    this.dismissedWhileAway = false;
    this.clearDoneTimer();
    if (this.status.state === 'done') this.status = { ...IDLE_ACTIVITY };
    this.hideWidget();
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    if (!win.isVisible()) win.show();
    win.focus();
  }

  dismissWidget(): void {
    this.dismissedWhileAway = true;
    this.clearDoneTimer();
    if (this.status.state === 'done') this.status = { ...IDLE_ACTIVITY };
    this.hideWidget();
  }

  dispose(): void {
    this.clearDoneTimer();
    this.stopBlocker();
    this.destroyWidget();
  }

  private isMainInBackground(): boolean {
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return false;
    return win.isMinimized() || !win.isVisible() || !win.isFocused();
  }

  private syncVisibility(): void {
    if (process.env.TABELLO_NO_WIDGET) return;
    const shouldShow =
      !this.dismissedWhileAway &&
      this.isMainInBackground() &&
      (this.status.state === 'active' || this.status.state === 'done');

    if (!shouldShow) {
      this.hideWidget();
      return;
    }

    const widget = this.ensureWidget();
    if (!widget || widget.isDestroyed() || !this.widgetReady) return;
    this.pushStatusToWidget();
    if (!widget.isVisible()) {
      // showInactive never steals keyboard focus from the other app the user switched to.
      widget.showInactive();
    }
  }

  private ensureWidget(): BrowserWindow | null {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) return this.widgetWindow;
    const widget = new BrowserWindow({
      width: WIDGET_WIDTH,
      height: WIDGET_HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        backgroundThrottling: false,
      },
    });

    widget.setAlwaysOnTop(true, 'floating');
    widget.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

    widget.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    widget.webContents.on('will-navigate', (event, url) => {
      if (!this.options.isTrustedUrl(url)) event.preventDefault();
    });
    widget.webContents.once('did-finish-load', () => {
      this.widgetReady = true;
      this.pushStatusToWidget();
      this.syncVisibility();
    });
    widget.on('closed', () => {
      if (this.widgetWindow === widget) {
        this.widgetWindow = null;
        this.widgetReady = false;
      }
    });

    this.widgetWindow = widget;
    this.widgetReady = false;
    this.positionWidget(widget);
    void widget.loadURL(this.options.widgetUrl);
    return widget;
  }

  private positionWidget(widget: BrowserWindow): void {
    const display =
      this.mainWindow && !this.mainWindow.isDestroyed()
        ? screen.getDisplayMatching(this.mainWindow.getBounds())
        : screen.getPrimaryDisplay();
    const { x, y, width, height } = display.workArea;
    widget.setPosition(x + width - WIDGET_WIDTH - WIDGET_MARGIN, y + height - WIDGET_HEIGHT - WIDGET_MARGIN, false);
  }

  private pushStatusToWidget(): void {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed() && !this.widgetWindow.webContents.isDestroyed()) {
      this.widgetWindow.webContents.send(IpcChannels.activityChanged, this.status);
    }
  }

  private hideWidget(): void {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed() && this.widgetWindow.isVisible()) {
      this.widgetWindow.hide();
    }
  }

  private destroyWidget(): void {
    if (this.widgetWindow && !this.widgetWindow.isDestroyed()) {
      this.widgetWindow.destroy();
    }
    this.widgetWindow = null;
    this.widgetReady = false;
  }

  private stopBlocker(): void {
    if (this.blockerId !== null) {
      if (powerSaveBlocker.isStarted(this.blockerId)) powerSaveBlocker.stop(this.blockerId);
      this.blockerId = null;
    }
  }

  private clearDoneTimer(): void {
    if (this.doneTimer !== null) {
      clearTimeout(this.doneTimer);
      this.doneTimer = null;
    }
  }
}
