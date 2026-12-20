// Residual note recovery compatible with Basic Pitch 1.0.1 (Spotify AB, Apache-2.0,
// toMidi.ts, Melodia trick). Instead of a fresh maximum search over the entire
// recording for each peak, visit the above-threshold bins once in priority order.
// Energy is only ever removed, so a byte mask is enough to invalidate candidates.
import { outputToNotesPoly } from '@spotify/basic-pitch';

export function extractEvents(
  frames: number[][], onsets: number[][], onset: number, threshold: number,
  minLength: number, maxHz: number, minHz: number,
) {
  if (!frames.length) return [];
  const events = outputToNotesPoly(frames, onsets, onset, threshold, minLength, true, maxHz, minHz, false);
  const bins = frames[0].length;
  const muted = new Uint8Array(frames.length * bins);
  const mute = (row: number, pitch: number) => {
    const index = row * bins + pitch;
    muted[index] = 1;
    if (pitch > 0) muted[index - 1] = 1;
    if (pitch + 1 < bins) muted[index + 1] = 1;
  };
  for (const e of events) {
    for (let row = e.startFrame; row < e.startFrame + e.durationFrames; row++) mute(row, e.pitchMidi - 21);
  }
  // Ties in the SDK select the earliest row, then the highest bin in that row.
  const peaks: number[] = [];
  for (let row = 0; row < frames.length; row++) {
    for (let pitch = bins - 1; pitch >= 0; pitch--) {
      const index = row * bins + pitch;
      if (!muted[index] && frames[row][pitch] > threshold) peaks.push(index);
    }
  }
  const value = (i: number) => frames[Math.floor(i / bins)][i % bins];
  peaks.sort((a, b) => value(b) - value(a));
  for (const index of peaks) {
    if (muted[index]) continue;
    const mid = Math.floor(index / bins);
    const pitch = index % bins;
    muted[index] = 1;
    // Stop at 11 consecutive quiet frames. Match the SDK's asymmetric end
    // convention: the last sounding frame itself is the exclusive endpoint.
    const edge = (step: number) => {
      let last = mid;
      for (let i = mid + step; i > 0 && i < frames.length - 1 && Math.abs(i - last) <= 11; i += step) {
        if (!muted[i * bins + pitch] && frames[i][pitch] >= threshold) last = i;
        mute(i, pitch);
      }
      return last;
    };
    const end = edge(1);
    const start = edge(-1);
    if (end - start <= minLength) continue;
    let sum = 0;
    for (let i = start; i < end; i++) sum += frames[i][pitch];
    events.push({ startFrame: start, durationFrames: end - start, pitchMidi: pitch + 21, amplitude: sum / (end - start) });
  }
  return events;
}
