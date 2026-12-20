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

/** Seconds between frames while reading an on-screen tab (or probing for one). */
const STEP = 0.5;
/** Seconds between frames on pure hand-only videos once no on-screen tab is found. */
const HAND_ONLY_STEP = 0.75;
/** A close-up is trusted when the neck is also seen in another frame this close. */
const SHOT_SECONDS = 1.6;
/** Width the frames are analysed at for neck/hand detection (44% fewer pixels than 640p, same fret accuracy). */
const WIDTH = 480;
/** Widest frame read for a tab: 720p resolves every digit cleanly while keeping scanning fast on 1080p/4K videos. */
const TAB_WIDTH = 1280;
/** After this many consecutive frames without a tab from the start (8s), probe every 8th frame instead of every frame. */
const TAB_GIVE_UP = 16;
/** Stationary camera threshold (mean absolute pixel diff on a 32×18 luma thumbnail, 0..255). */
const STATIONARY_MAD = 10;
/** Re-verify a cached stationary neck every N frames. */
const NECK_REVERIFY_EVERY = 3;
/** Keep a verified stationary neck alive this long if the guitarist's fingers momentarily occlude the strings. */
const NECK_HOLD_SECONDS = 4.0;
/** MediaPipe's fingertips: index, middle, ring, little finger. */
const TIPS = [8, 12, 16, 20];

const THUMB_W = 32;
const THUMB_H = 18;

/** Tiny 32×18 luma thumbnail for O(1) stationary-shot / camera-cut detection (<0.05 ms). */
function frameThumb(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const out = new Uint8Array(THUMB_W * THUMB_H);
  for (let ty = 0; ty < THUMB_H; ty++) {
    const y = Math.min(height - 1, Math.floor(((ty + 0.5) * height) / THUMB_H));
    for (let tx = 0; tx < THUMB_W; tx++) {
      const x = Math.min(width - 1, Math.floor(((tx + 0.5) * width) / THUMB_W));
      const idx = (y * width + x) * 4;
      out[ty * THUMB_W + tx] = (0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2]) | 0;
    }
  }
  return out;
}

function thumbMad(a: Uint8Array, b: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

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
function everyStep(
  video: HTMLVideoElement,
  look: (time: number) => Promise<void>,
  getStep: () => number,
  signal?: AbortSignal,
): Promise<void> {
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
      look(time).then(() => {
        // Chromium can present a frame late at high playback rates. Keep the
        // sampling grid instead of accumulating that delay across short bars.
        const step = getStep();
        next = Math.max(next + step, time + step * 0.65);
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
    if (!video.videoWidth || !Number.isFinite(video.duration)) return { version: 5, windows: [], frames, closeUps };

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
    const findNeck = (id: number, rgba: Uint8ClampedArray, neckHeight: number, hintAngle?: number) =>
      new Promise<Neck | null>((resolve) => {
        if (workerFailed || !worker) return resolve(null);
        necks.set(id, resolve);
        const request: NeckRequest = { id, width, height: neckHeight, stringCount, rgba, ...(hintAngle !== undefined ? { hintAngle } : {}) };
        worker.postMessage(request, [rgba.buffer]);
      });

    // The tab, at the video's own size (its numbers are small).
    // Bound portrait and landscape buffers alike, including very tall phone footage.
    const tabScale = Math.min(1, TAB_WIDTH / Math.max(video.videoWidth, video.videoHeight));
    const tabWidth = Math.max(1, Math.round(video.videoWidth * tabScale));
    const tabHeight = Math.max(1, Math.round(video.videoHeight * tabScale));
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
    let cachedNeck: Neck | null = null;
    let cachedThumb: Uint8Array | null = null;
    let cachedNeckTime = -Infinity;
    let cachedCropKey = '';
    let framesSinceNeckVerify = 0;
    const getStep = () => (withoutTab < TAB_GIVE_UP ? STEP : HAND_ONLY_STEP);
    try {
      await everyStep(
        video,
        async (time) => {
          try {
            context.drawImage(video, 0, 0, width, height);
            frames++;

            // Decide whether to probe for an on-screen tab and whether to run neck detection or
            // reuse the stabilized stationary-camera neck. Both Web Workers run in parallel when needed.
            const wantTab = withoutTab < TAB_GIVE_UP || frames % 8 === 0;
            const tabPromise = wantTab ? readTab(frames) : Promise.resolve(null);

            const cropTop = lastTabCrop?.top ?? 0;
            const cropHeight = lastTabCrop?.height ?? height;
            const cropKey = `${cropTop}:${cropHeight}`;
            let neckPromise: Promise<Neck | null> | null = null;
            let currentThumb: Uint8Array | null = null;
            let stationary = false;
            if (hands) {
              const pixels = context.getImageData(0, cropTop, width, cropHeight);
              currentThumb = frameThumb(pixels.data, width, cropHeight);
              // Only a new detection refreshes the deadline, never a cache hit.
              stationary = cachedNeck !== null && cachedThumb !== null && cachedCropKey === cropKey &&
                time - cachedNeckTime <= NECK_HOLD_SECONDS && thumbMad(currentThumb, cachedThumb) < STATIONARY_MAD;
              if (stationary && framesSinceNeckVerify < NECK_REVERIFY_EVERY - 1) {
                framesSinceNeckVerify++;
                neckPromise = Promise.resolve(cachedNeck);
              } else {
                framesSinceNeckVerify = 0;
                neckPromise = findNeck(frames, pixels.data, cropHeight, stationary ? cachedNeck!.angle : undefined);
              }
            }

            const [tabFrame, detectedNeck] = await Promise.all([tabPromise, neckPromise ?? Promise.resolve(null)]);

            if (wantTab) {
              tabSamples.push({ time: Number(time.toFixed(2)), frame: tabFrame });
              if (tabFrame) {
                if (!tabSeen) onInsight?.({ kind: 'tab-detected' });
                tabSeen = true;
                tabFrames++;
                withoutTab = 0;
                lastTabCrop = null;
                // Crop out the tab strip when searching for the guitar neck so the tab's crisp
                // horizontal lines do not hide the strings of the real instrument.
                const scaleY = height / tabHeight;
                const staffTop = Math.floor((tabFrame.staff.lines[0] - tabFrame.staff.spacing * 3.5) * scaleY);
                const staffBottom = Math.ceil((tabFrame.staff.lines[tabFrame.staff.lines.length - 1] + tabFrame.staff.spacing * 2.5) * scaleY);
                if (staffTop > height * 0.4) lastTabCrop = { top: 0, height: Math.max(40, staffTop) };
                else if (height - staffBottom > height * 0.4) lastTabCrop = { top: staffBottom, height: Math.max(40, height - staffBottom) };
              } else {
                withoutTab++;
                if (withoutTab >= 2) lastTabCrop = null;
              }
            }

            if (hands) {
              let activeNeck: Neck | null = detectedNeck;
              if (detectedNeck && detectedNeck !== cachedNeck) {
                cachedNeck = detectedNeck;
                cachedThumb = currentThumb;
                cachedNeckTime = time;
                cachedCropKey = cropKey;
              } else if (stationary && cachedNeck) {
                // Stationary camera where fingers briefly occluded strings/nut: hold stabilized neck.
                activeNeck = cachedNeck;
              } else if (!stationary) {
                cachedNeck = null;
                cachedThumb = null;
              }
              if (activeNeck) {
                closeUps++;
                closeUpTimes.push(Number(time.toFixed(2)));
                const detected = fingertipFrets(activeNeck, hands.detect(canvas), width, height, cropTop, cropHeight, maxFret);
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
          const fraction = Math.min(1, (time + getStep()) / video.duration);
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
        },
        getStep,
        signal,
      );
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
  // Both lists are chronological. Only the neighbours of this close-up can be nearest.
  let shot = 0;
  const lasting = windows.filter(({ time }) => {
    while (shot < closeUpTimes.length && closeUpTimes[shot] < time) shot++;
    return time - closeUpTimes[shot - 1] <= SHOT_SECONDS || closeUpTimes[shot + 1] - time <= SHOT_SECONDS;
  });
  const tab = tabSeen ? followTab(tabSamples, stringCount) : null;
  return { version: 5, windows: lasting, frames, closeUps, ...(tab ? { tab } : {}) };
}
