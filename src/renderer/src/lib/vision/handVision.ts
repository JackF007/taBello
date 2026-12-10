// Watches the fretting hand in a video, on the user's computer: a frame every half second, the neck
// found in it (fretboard.ts, in a worker) and the hand by MediaPipe's hand landmarker (Google,
// Apache-2.0, bundled with the app). The result says, moment by moment, which frets the fingertips
// were on; it guides where the notes are written (arrange.ts), it does not change which notes.
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import type { HandVision, HandWindow } from '../../../../shared/ipc';
import { fretAt, toStraight, type Neck } from './fretboard';
import type { NeckRequest, NeckResponse } from './neck.worker';
import type { TabRequest, TabResponse } from './tab.worker';
import { followTab, type TabSample } from './tabTimeline';

/** Seconds between the frames looked at. */
const STEP = 0.5;
/** A close-up is trusted when the neck is also seen in another frame this close. */
const SHOT_SECONDS = 1.2;
/** Width the frames are analysed at. */
const WIDTH = 640;
/** Widest frame read for a tab: 720p resolves every digit cleanly while keeping scanning fast on 1080p/4K videos. */
const TAB_WIDTH = 1280;
/** After this many consecutive frames without a tab from the start, probe every 4th frame instead of every frame (still catches tabs after long spoken intros). */
const TAB_GIVE_UP = 60;
/** MediaPipe's fingertips: index, middle, ring, little finger. */
const TIPS = [8, 12, 16, 20];

let landmarker: Promise<HandLandmarker> | null = null;

function handLandmarker(): Promise<HandLandmarker> {
  landmarker ??= FilesetResolver.forVisionTasks('./vision/wasm')
    .then((files) =>
      HandLandmarker.createFromOptions(files, {
        baseOptions: { modelAssetPath: './vision/hand_landmarker.task', delegate: 'CPU' },
        runningMode: 'IMAGE',
        numHands: 2,
        // Lesson videos are often dim and the hand is seen from above: accept weak detections, the
        // neck check below filters what is not a hand on the frets.
        minHandDetectionConfidence: 0.1,
        minHandPresenceConfidence: 0.1,
      }),
    )
    .catch((error: unknown) => {
      // Not kept: the next video tries to load the model again.
      landmarker = null;
      throw error;
    });
  return landmarker;
}

function loadVideo(url: string, signal?: AbortSignal): Promise<HTMLVideoElement> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Stopped', 'AbortError'));
      return;
    }
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    // The frames are read back from a canvas: the media must allow it (see protocols.ts).
    video.crossOrigin = 'anonymous';
    video.onloadeddata = () => resolve(video);
    video.onerror = () => reject(new Error('The video could not be read.'));
    signal?.addEventListener('abort', () => {
      video.removeAttribute('src');
      video.load();
      reject(new DOMException('Stopped', 'AbortError'));
    });
    video.src = url;
  });
}

/** Speed the video is run through when visible: faster than seeking frame by frame. */
const PLAYBACK_RATE = 8;
/** If requestVideoFrameCallback stalls this long (e.g. window occluded), switch to direct seeking. */
const FRAME_STALL_MS = 1400;

/**
 * Calls `look` on a frame every STEP seconds of the video, in order.
 * Uses fast muted playback + requestVideoFrameCallback while the window is visible, and seamlessly
 * falls back to direct `currentTime` seeking whenever the window is hidden, minimized or occluded
 * so tab reading and hand tracking keep running in the background without pausing.
 */
function everyStep(video: HTMLVideoElement, look: (time: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Stopped', 'AbortError'));
      return;
    }
    let next = 0;
    let lastProcessed = -1;
    let done = false;
    let looking = false;
    let seeking = false;
    let stalled = false;
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    let seekTimer: ReturnType<typeof setTimeout> | null = null;
    let pendingSeekHandler: (() => void) | null = null;
    let vfcHandle: number | null = null;

    const clearTimers = () => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      if (seekTimer !== null) {
        clearTimeout(seekTimer);
        seekTimer = null;
      }
      if (pendingSeekHandler) {
        video.removeEventListener('seeked', pendingSeekHandler);
        pendingSeekHandler = null;
      }
      if (vfcHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
        video.cancelVideoFrameCallback(vfcHandle);
        vfcHandle = null;
      }
    };

    const finish = (error?: unknown) => {
      if (done) return;
      done = true;
      clearTimers();
      document.removeEventListener('visibilitychange', onVisibility);
      video.pause();
      if (error) reject(error);
      else resolve();
    };

    const processFrame = (time: number) => {
      if (done) return;
      if (lastProcessed >= 0 && time <= lastProcessed + 0.01) {
        finish();
        return;
      }
      lastProcessed = time;
      looking = true;
      next = time + STEP;
      look(time).then(() => {
        looking = false;
        if (done) return;
        if (next >= video.duration - 0.05) {
          finish();
          return;
        }
        scheduleNext();
      }, finish);
    };

    const seekStep = () => {
      if (done || looking || seeking) return;
      clearTimers();
      video.pause();
      if (!Number.isFinite(video.duration) || next >= video.duration - 0.05) {
        finish();
        return;
      }
      seeking = true;
      const target = Math.min(next, Math.max(0, video.duration - 0.02));
      const handleReady = () => {
        if (pendingSeekHandler) {
          video.removeEventListener('seeked', pendingSeekHandler);
          pendingSeekHandler = null;
        }
        seeking = false;
        if (done) return;
        processFrame(video.currentTime);
      };
      if (Math.abs(video.currentTime - target) < 1e-3) {
        seekTimer = setTimeout(handleReady, 0);
        return;
      }
      pendingSeekHandler = handleReady;
      video.addEventListener('seeked', handleReady);
      try {
        video.currentTime = target;
      } catch (err) {
        seeking = false;
        finish(err);
      }
    };

    const onFrame = (_now: number, frame: VideoFrameCallbackMetadata) => {
      vfcHandle = null;
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      if (done || seeking) return;
      stalled = false;
      if (frame.mediaTime + 1e-3 < next) {
        armPlayback();
        return;
      }
      video.pause();
      processFrame(frame.mediaTime);
    };

    const armPlayback = () => {
      if (done || looking || seeking) return;
      if (typeof video.requestVideoFrameCallback !== 'function') {
        seekStep();
        return;
      }
      vfcHandle = video.requestVideoFrameCallback(onFrame);
      stallTimer = setTimeout(() => {
        stallTimer = null;
        if (done || looking || seeking) return;
        // Compositor throttled or window occluded: fall back seamlessly to direct seeking.
        stalled = true;
        seekStep();
      }, FRAME_STALL_MS);
      if (video.paused) void video.play().catch(() => seekStep());
    };

    const scheduleNext = () => {
      if (done || looking || seeking) return;
      if (document.hidden || stalled) {
        // Yield a tick so IPC/UI stay responsive while seeking in background.
        seekTimer = setTimeout(seekStep, 0);
      } else {
        armPlayback();
      }
    };

    const onVisibility = () => {
      if (done) return;
      if (document.hidden) {
        // Window just hid/minimized: cancel stalled playback and switch immediately to seeking.
        if (!looking && !seeking) seekStep();
      } else {
        stalled = false;
        if (!looking && !seeking) scheduleNext();
      }
    };

    signal?.addEventListener('abort', () => finish(new DOMException('Stopped', 'AbortError')));
    document.addEventListener('visibilitychange', onVisibility);
    video.onended = () => finish();
    video.onerror = () => finish(new Error('The video could not be read.'));
    video.playbackRate = PLAYBACK_RATE;
    scheduleNext();
  });
}

interface HandObservation {
  time: number;
  handedness: string | null;
  frets: number[];
}

/** Which frets the fretting hand's fingertips are on, plus its MediaPipe handedness label. */
function fingertipFrets(
  neck: Neck,
  result: { landmarks: { x: number; y: number }[][]; handedness?: { categoryName?: string }[][] },
  width: number,
  height: number,
  cropTop: number,
  cropHeight: number,
  maxFret: number,
): { frets: number[]; handedness: string | null } {
  const { landmarks, handedness } = result;
  if (landmarks.length === 0) return { frets: [], handedness: null };
  // The fretting hand is the one nearer the nut; the other one plucks over the body.
  const towardsNut = (hand: { x: number; y: number }[]) => {
    const along = hand.reduce((sum, p) => sum + toStraight({ x: p.x * width, y: p.y * height - cropTop }, neck.angle, width, cropHeight).x, 0) / hand.length;
    return neck.mirrored ? -along : along;
  };
  const indices = landmarks.map((_, i) => i).sort((a, b) => towardsNut(landmarks[b]) - towardsNut(landmarks[a]));
  const bestIdx = indices[0];
  const fretting = landmarks[bestIdx];
  const label = handedness?.[bestIdx]?.[0]?.categoryName ?? null;
  const frets = TIPS.map((i) => fretAt(neck, { x: fretting[i].x * width, y: fretting[i].y * height - cropTop }, width, cropHeight, maxFret)).filter(
    (f): f is number => f !== null,
  );
  return { frets, handedness: label };
}

export type VideoInsight =
  | { kind: 'tab-detected' }
  | { kind: 'neck-detected' }
  | { kind: 'scan-progress'; fraction: number; time: number; duration: number; frames: number; tabFrames: number; handFrames: number };

export interface WatchOptions {
  onProgress?: (fraction: number) => void;
  /** Called once when the video reveals an on-screen tab or a clear view of the neck/hand. */
  onInsight?: (insight: VideoInsight) => void;
  signal?: AbortSignal;
  /** Number of strings on the instrument (4 for bass/ukulele, 5 for 5-string bass, 6 for guitar). */
  stringCount?: number;
  /** Highest fret to consider on this instrument. */
  maxFret?: number;
}

/**
 * Watches the fretting hand in the video at `url` (an audio file has nothing to watch), and reads
 * the tab the video shows, if any.
 */
export async function watchHand(url: string, { onProgress, onInsight, signal, stringCount = 6, maxFret = 19 }: WatchOptions = {}): Promise<HandVision> {
  const [video, hands] = await Promise.all([
    loadVideo(url, signal),
    handLandmarker().catch((error: unknown) => {
      // If MediaPipe cannot load, still read any on-screen tab in the video.
      console.warn('Hand landmarker unavailable; continuing with tab reader only', error);
      return null;
    }),
  ]);
  const observations: HandObservation[] = [];
  const closeUpTimes: number[] = [];
  const tabSamples: TabSample[] = [];
  let tabSeen = false;
  let frames = 0;
  let closeUps = 0;
  let worker: Worker | null = null;
  let tabWorker: Worker | null = null;

  try {
    if (!video.videoWidth || !Number.isFinite(video.duration)) return { version: 4, windows: [], frames, closeUps };

    // Cap the largest dimension (handles portrait 9:16 videos without 3× pixel overhead).
    const scale = Math.min(1, WIDTH / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    worker = new Worker(new URL('./neck.worker.ts', import.meta.url), { type: 'module' });
    const necks = new Map<number, (neck: Neck | null) => void>();
    let workerFailed = false;
    worker.onmessage = (event: MessageEvent<NeckResponse>) => {
      necks.get(event.data.id)?.(event.data.neck);
      necks.delete(event.data.id);
    };
    // A worker that cannot run answers nothing: count its frames as showing no neck instead of waiting.
    worker.onerror = (event) => {
      console.warn('The neck finder could not run', event.message);
      workerFailed = true;
      for (const resolve of necks.values()) resolve(null);
      necks.clear();
    };
    const findNeck = (id: number, rgba: Uint8ClampedArray, neckHeight: number) =>
      new Promise<Neck | null>((resolve) => {
        if (workerFailed || !worker) return resolve(null);
        necks.set(id, resolve);
        const request: NeckRequest = { id, width, height: neckHeight, stringCount, rgba };
        worker.postMessage(request, [rgba.buffer]);
      });

    // The tab, at the video's own size (its numbers are small).
    const tabScale = Math.min(1, TAB_WIDTH / video.videoWidth);
    const tabWidth = Math.round(video.videoWidth * tabScale);
    const tabHeight = Math.round(video.videoHeight * tabScale);
    const tabCanvas = document.createElement('canvas');
    tabCanvas.width = tabWidth;
    tabCanvas.height = tabHeight;
    const tabContext = tabCanvas.getContext('2d', { willReadFrequently: true })!;
    tabWorker = new Worker(new URL('./tab.worker.ts', import.meta.url), { type: 'module' });
    const tabReplies = new Map<number, (response: TabResponse['frame']) => void>();
    let tabFailed = false;
    let withoutTab = 0;
    tabWorker.onmessage = (event: MessageEvent<TabResponse>) => {
      tabReplies.get(event.data.id)?.(event.data.frame);
      tabReplies.delete(event.data.id);
    };
    tabWorker.onerror = (event) => {
      console.warn('The tab reader could not run', event.message);
      tabFailed = true;
      for (const resolve of tabReplies.values()) resolve(null);
      tabReplies.clear();
    };
    const readTab = (id: number) =>
      new Promise<TabResponse['frame']>((resolve) => {
        if (tabFailed || !tabWorker) return resolve(null);
        tabContext.drawImage(video, 0, 0, tabWidth, tabHeight);
        const rgba = tabContext.getImageData(0, 0, tabWidth, tabHeight).data;
        tabReplies.set(id, resolve);
        const request: TabRequest = { id, width: tabWidth, height: tabHeight, strings: stringCount, rgba };
        tabWorker.postMessage(request, [rgba.buffer]);
      });

    let lastTabCrop: { top: number; height: number } | null = null;
    let neckAnnounced = false;
    let tabFrames = 0;
    try {
      await everyStep(video, async (time) => {
        try {
          context.drawImage(video, 0, 0, width, height);
          frames++;
          // Read every frame while a tab is active or during the first 30s; afterwards keep probing
          // every 4th frame (2s) so videos with long spoken intros still find their tab.
          if (tabSeen || withoutTab < TAB_GIVE_UP || frames % 4 === 0) {
            const frame = await readTab(frames);
            tabSamples.push({ time: Number(time.toFixed(2)), frame });
            if (frame) {
              if (!tabSeen) onInsight?.({ kind: 'tab-detected' });
              tabSeen = true;
              tabFrames++;
              // Crop out the tab strip when searching for the guitar neck so the tab's crisp
              // horizontal lines do not hide the strings of the real instrument.
              const scaleY = height / tabHeight;
              const staffTop = Math.floor((frame.staff.lines[0] - frame.staff.spacing * 3.5) * scaleY);
              const staffBottom = Math.ceil((frame.staff.lines[frame.staff.lines.length - 1] + frame.staff.spacing * 2.5) * scaleY);
              if (staffTop > height * 0.4) lastTabCrop = { top: 0, height: Math.max(40, staffTop) };
              else if (height - staffBottom > height * 0.4) lastTabCrop = { top: staffBottom, height: Math.max(40, height - staffBottom) };
            } else {
              withoutTab++;
            }
          }
          if (hands) {
            const cropTop = lastTabCrop?.top ?? 0;
            const cropHeight = lastTabCrop?.height ?? height;
            const pixels = context.getImageData(0, cropTop, width, cropHeight);
            // Hands are looked for only in shots where the neck is clearly visible, the slower step.
            const neck = await findNeck(frames, pixels.data, cropHeight);
            if (neck) {
              closeUps++;
              closeUpTimes.push(Number(time.toFixed(2)));
              const detected = fingertipFrets(neck, hands.detect(canvas), width, height, cropTop, cropHeight, maxFret);
              // Two fingertips on the frets at least: one alone may be the thumb or a stray point.
              if (detected.frets.length >= 2) {
                if (!neckAnnounced) {
                  neckAnnounced = true;
                  onInsight?.({ kind: 'neck-detected' });
                }
                observations.push({ time: Number(time.toFixed(2)), handedness: detected.handedness, frets: detected.frets });
              }
            }
          }
        } catch (error) {
          // One frame that cannot be read is skipped: the others still tell where the hand is.
          console.warn('A video frame could not be watched', error);
        }
        const fraction = Math.min(1, (time + STEP) / video.duration);
        onProgress?.(fraction);
        onInsight?.({
          kind: 'scan-progress',
          fraction,
          time,
          duration: video.duration,
          frames,
          tabFrames,
          handFrames: observations.length,
        });
      }, signal);
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error;
      // The video stopped being readable part of the way: what was seen up to there still helps.
      if (frames === 0) throw error;
      console.warn('The video could be watched only in part', error);
    }
  } finally {
    worker?.terminate();
    tabWorker?.terminate();
    video.removeAttribute('src');
    video.load();
  }

  // Keep only observations matching the dominant fretting handedness (filters frames where only the picking hand was visible).
  const handCounts = new Map<string, number>();
  for (const obs of observations) if (obs.handedness) handCounts.set(obs.handedness, (handCounts.get(obs.handedness) ?? 0) + 1);
  let dominantHand: string | null = null;
  let dominantCount = 0;
  for (const [label, count] of handCounts) {
    if (count > dominantCount) [dominantHand, dominantCount] = [label, count];
  }
  const filtered =
    dominantHand && dominantCount >= 3
      ? observations.filter((obs) => !obs.handedness || obs.handedness === dominantHand)
      : observations;
  const windows: HandWindow[] = filtered.map((obs) => ({
    time: obs.time,
    low: Math.min(...obs.frets),
    high: Math.max(...obs.frets),
  }));
  // A close-up lasts: a neck seen in one frame alone is more likely something else (a wide shot).
  const lasting = windows.filter((w) => closeUpTimes.some((t) => t !== w.time && Math.abs(t - w.time) <= SHOT_SECONDS));
  const tab = tabSeen ? followTab(tabSamples, stringCount) : null;
  return { version: 4, windows: lasting, frames, closeUps, ...(tab ? { tab } : {}) };
}
