// Residual note recovery compatible with Basic Pitch 1.0.1 (Spotify AB, Apache-2.0,
// toMidi.ts, Melodia trick). Instead of a fresh maximum search over the entire
// recording for each peak, visit the above-threshold bins once in priority order.
// Energy is only ever removed, so a byte mask is enough to invalidate candidates.
// Adapted from Spotify Basic Pitch, Copyright 2022 Spotify AB, Apache-2.0.
// The two duration passes share a sparse list of peaks. Avoid copying and
// modifying both model outputs, which also allows trying a different range.
interface FrameEvent {
  startFrame: number;
  durationFrames: number;
  pitchMidi: number;
  amplitude: number;
}

export function prepareEvents(
  frames: number[][], onsets: number[][], onset: number, threshold: number,
  maxHz: number, minHz: number,
) {
  const bins = frames[0]?.length ?? 0;
  const bin = (hz: number) => Math.max(0, Math.min(bins, Math.trunc(12 * (Math.log2(hz) - Math.log2(440)) + 48)));
  const low = bin(minHz);
  const high = bin(maxHz);
  const rise = (row: number, p: number) => row < 2 ? 0 :
    Math.max(0, frames[row][p] - Math.max(frames[row - 1][p], frames[row - 2][p]));
  let maxRise = 0;
  let maxAttack = 0;
  for (let r = 0; r < frames.length; r++) {
    for (let p = low; p < high; p++) {
      maxRise = Math.max(maxRise, rise(r, p));
      maxAttack = Math.max(maxAttack, onsets[r][p]);
    }
  }
  const score = (r: number, p: number) =>
    Math.max(onsets[r][p], maxRise ? (maxAttack * rise(r, p)) / maxRise : 0);
  const starts: number[] = [];
  const peaks: number[] = [];
  for (let r = 0; r < frames.length; r++) {
    for (let p = high - 1; p >= low; p--) {
      const index = r * bins + p;
      if (frames[r][p] > threshold) peaks.push(index);
      if (r + 1 >= frames.length) continue;
      const v = score(r, p);
      if (v > onset && (r === 0 || v > score(r - 1, p)) && v > score(r + 1, p)) starts.push(index);
    }
  }
  const value = (i: number) => frames[Math.floor(i / bins)][i % bins];
  peaks.sort((a, b) => value(b) - value(a));
  starts.sort((a, b) => b - a);
  return (minLength: number) => decode(frames, bins, starts, peaks, threshold, minLength);
}

function decode(frames: number[][], bins: number, starts: number[], peaks: number[], threshold: number, minLength: number) {
  const events: FrameEvent[] = [];
  const muted = new Uint8Array(frames.length * bins);
  const mute = (row: number, pitch: number) => {
    const index = row * bins + pitch;
    muted[index] = 1;
    if (pitch > 0) muted[index - 1] = 1;
    if (pitch + 1 < bins) muted[index + 1] = 1;
  };
  // Later onsets claim their frames first. A dip shorter than 11 frames
  // is tolerated inside a sustained note, but the quiet tail is excluded.
  for (const index of starts) {
    const start = Math.floor(index / bins);
    const pitch = index % bins;
    let end = start + 1;
    for (let r = end; r < frames.length - 1 && r - end < 11; r++) {
      if (!muted[r * bins + pitch] && frames[r][pitch] >= threshold) end = r + 1;
    }
    if (end - start <= minLength) continue;
    let sum = 0;
    for (let r = start; r < end; r++) {
      mute(r, pitch);
      sum += frames[r][pitch];
    }
    events.push({ startFrame: start, durationFrames: end - start, pitchMidi: pitch + 21, amplitude: sum / (end - start) });
  }
  // Ties in the SDK select the earliest row, then the highest bin in that row.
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
