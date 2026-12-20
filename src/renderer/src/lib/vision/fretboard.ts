// Where the fretting hand is on the neck, from one video frame. The neck is found with plain image
// processing: the strings are the long parallel lines, the frets the thin wires across all of them,
// the nut the wide bright bar at one end; the frets are fitted to the physical rule that each fret
// is 2^(-1/12) closer to the next. The hand comes from MediaPipe (see handVision.ts): each fingertip
// on the neck then gets a fret.

/** A grayscale picture, values 0–255, row by row. */
export interface Gray {
  width: number;
  height: number;
  data: Float32Array;
}

export interface Point {
  x: number;
  y: number;
}

export interface Neck {
  /** Angle of the strings in the picture, in radians (y grows downwards). */
  angle: number;
  /** Rows of the six strings in the straightened picture, top first. */
  strings: number[];
  /** Nut position and fret scale in the straightened picture, along the strings. */
  nut: number;
  scale: number;
  /** The headstock is on the left: frets are counted from the left instead. */
  mirrored: boolean;
  /** Fret wires found where the model expects them. */
  inliers: number;
}

const STRINGS = 6;
const MODEL_FRETS = 20;
const FRET_FACTORS = Array.from({ length: MODEL_FRETS - 1 }, (_, i) => 1 - 2 ** (-(i + 1) / 12));
const FIRST_FRET_FACTOR = FRET_FACTORS[0];
/**
 * The neck must be large enough to resolve its frets and strings: close-ups (first fret ≥ 8% of
 * width, strings ≥ 18% of height) need 5 matching fret wires; full-neck lesson shots (first fret
 * ≥ 3.5% of width, strings ≥ 10% of height) are also accepted when 7+ fret wires obey the 2^(-n/12)
 * scale rule.
 */
const MIN_FIRST_FRET_CLOSE = 0.08;
const MIN_FIRST_FRET = 0.035;
const MIN_STRING_SPREAD_CLOSE = 0.18;
const MIN_STRING_SPREAD = 0.1;
const MAX_STRING_SPREAD = 0.6;
/** Fret wires that must be found where the fret rule puts them. */
const MIN_INLIERS_CLOSE = 5;
const MIN_INLIERS_MEDIUM = 7;

export function grayFromRgba(rgba: Uint8ClampedArray, width: number, height: number): Gray {
  const data = new Float32Array(width * height);
  for (let i = 0; i < data.length; i++) data[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2];
  return { width, height, data };
}

const at = (g: Gray, x: number, y: number) => g.data[Math.min(g.height - 1, Math.max(0, y)) * g.width + Math.min(g.width - 1, Math.max(0, x))];

/** A 5×5 box blur: pixel steps along a slanted line would otherwise look like horizontal edges. */
function blur(g: Gray): Gray {
  const pass = (src: Float32Array, dx: number, dy: number) => {
    const out = new Float32Array(src.length);
    for (let y = 0; y < g.height; y++) {
      for (let x = 0; x < g.width; x++) {
        let sum = 0;
        let n = 0;
        for (let k = -2; k <= 2; k++) {
          const xx = x + k * dx;
          const yy = y + k * dy;
          if (xx >= 0 && xx < g.width && yy >= 0 && yy < g.height) {
            sum += src[yy * g.width + xx];
            n++;
          }
        }
        out[y * g.width + x] = sum / n;
      }
    }
    return out;
  };
  return { width: g.width, height: g.height, data: pass(pass(g.data, 1, 0), 0, 1) };
}

function sobel(g: Gray): { gx: Float32Array; gy: Float32Array } {
  const gx = new Float32Array(g.data.length);
  const gy = new Float32Array(g.data.length);
  for (let y = 1; y < g.height - 1; y++) {
    for (let x = 1; x < g.width - 1; x++) {
      const tl = at(g, x - 1, y - 1), t = at(g, x, y - 1), tr = at(g, x + 1, y - 1);
      const l = at(g, x - 1, y), r = at(g, x + 1, y);
      const bl = at(g, x - 1, y + 1), b = at(g, x, y + 1), br = at(g, x + 1, y + 1);
      gx[y * g.width + x] = tr + 2 * r + br - tl - 2 * l - bl;
      gy[y * g.width + x] = bl + 2 * b + br - tl - 2 * t - tr;
    }
  }
  return { gx, gy };
}

const percentile = (values: ArrayLike<number>, p: number) => {
  const n = values.length;
  if (n === 0) return 0;
  // Fast O(n) 256-bin histogram for large arrays (avoids sorting 200k+ floats per frame).
  if (n >= 256) {
    let min = values[0];
    let max = values[0];
    for (let i = 1; i < n; i++) {
      const v = values[i];
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (max <= min) return min;
    const BINS = 256;
    const hist = new Uint32Array(BINS);
    const inv = (BINS - 1) / (max - min);
    for (let i = 0; i < n; i++) hist[((values[i] - min) * inv) | 0]++;
    const target = Math.min(n - 1, Math.floor((p / 100) * n));
    let acc = 0;
    for (let b = 0; b < BINS; b++) {
      acc += hist[b];
      if (acc > target) return min + (b + 0.5) / inv;
    }
    return max;
  }
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(n - 1, Math.floor((p / 100) * n))];
};

const smooth = (values: Float32Array, width: number) => {
  const out = new Float32Array(values.length);
  const half = Math.floor(width / 2);
  for (let i = 0; i < values.length; i++) {
    let sum = 0;
    let n = 0;
    for (let k = i - half; k <= i + half; k++) {
      if (k < 0 || k >= values.length) continue;
      sum += values[k];
      n++;
    }
    out[i] = sum / n;
  }
  return out;
};

const peaks = (profile: Float32Array, radius: number, threshold: number) => {
  const found: number[] = [];
  for (let i = radius; i < profile.length - radius; i++) {
    if (profile[i] <= threshold) continue;
    let top = true;
    // The first of equal values on a plateau is the peak.
    for (let k = i - radius; k <= i + radius && top; k++) if (profile[k] > profile[i] || (k < i && profile[k] === profile[i])) top = false;
    if (top) found.push(i);
  }
  return found;
};

/**
 * Directions the strings may run in: the strongest orientations of nearly horizontal edges, best
 * first (a shelf or a window frame can be as strong as the strings: each one is tried).
 */
function stringAngles(g: Gray, count = 3): number[] {
  const { gx, gy } = sobel(blur(g));
  const magnitude = new Float32Array(gx.length);
  for (let i = 0; i < gx.length; i++) magnitude[i] = Math.hypot(gx[i], gy[i]);
  const strong = percentile(magnitude, 90);
  const bins = new Float32Array(241); // -60°..60° in half degrees
  for (let i = 0; i < gx.length; i++) {
    if (magnitude[i] < strong || magnitude[i] === 0) continue;
    // An edge runs across its gradient.
    let degrees = (Math.atan2(-gx[i], gy[i]) * 180) / Math.PI;
    if (degrees > 90) degrees -= 180;
    if (degrees <= -90) degrees += 180;
    if (Math.abs(degrees) > 60) continue;
    bins[Math.round((degrees + 60) * 2)] += magnitude[i];
  }
  const smoothed = smooth(bins, 3);
  const found: number[] = [];
  const order = Array.from(smoothed.keys()).sort((a, b) => smoothed[b] - smoothed[a]);
  for (const i of order) {
    if (found.length === count || smoothed[i] <= 0) break;
    // At least 3° from a direction already kept.
    if (found.every((j) => Math.abs(i - j) >= 6)) found.push(i);
  }
  return found.map((i) => ((i / 2 - 60) * Math.PI) / 180);
}

/** How sharp the strings are once straightened at `angle`: straight, each one falls on a single row. */
function rowSharpness(g: Gray, angle: number): number {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const rows = new Float32Array(g.height);
  const counts = new Float32Array(g.height);
  const cx = g.width / 2;
  const cy = g.height / 2;
  // Vertical intensity changes, summed along the would-be rows (every other pixel is enough).
  for (let y = 1; y < g.height - 1; y += 2) {
    for (let x = 0; x < g.width; x += 2) {
      const d = Math.abs(g.data[(y + 1) * g.width + x] - g.data[(y - 1) * g.width + x]);
      const v = Math.round(cy - sin * (x - cx) + cos * (y - cy));
      if (v < 0 || v >= g.height) continue;
      rows[v] += d;
      counts[v] += 1;
    }
  }
  let sum = 0;
  for (let v = 0; v < g.height; v++) if (counts[v] > 0) sum += (rows[v] / counts[v]) ** 2;
  return sum;
}

/** The strings' angle refined within `range` degrees of a first estimate, to a quarter of a degree. */
function refineAngle(g: Gray, angle: number, rangeDegrees = 2): number {
  let best = angle;
  let bestScore = -1;
  const steps = Math.max(1, Math.round(rangeDegrees * 4));
  for (let step = -steps; step <= steps; step++) {
    const candidate = angle + (step * 0.25 * Math.PI) / 180;
    const score = rowSharpness(g, candidate);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

/** The picture turned so that the strings are horizontal (same size, nearest pixel). */
function straighten(g: Gray, angle: number): Gray {
  const out = new Float32Array(g.data.length);
  const cx = g.width / 2;
  const cy = g.height / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  for (let v = 0; v < g.height; v++) {
    for (let u = 0; u < g.width; u++) {
      const dx = u - cx;
      const dy = v - cy;
      const x = Math.round(cx + cos * dx - sin * dy);
      const y = Math.round(cy + sin * dx + cos * dy);
      out[v * g.width + u] = x >= 0 && x < g.width && y >= 0 && y < g.height ? g.data[y * g.width + x] : 0;
    }
  }
  return { width: g.width, height: g.height, data: out };
}

/** Where a point of the original picture lands in the straightened one. */
export function toStraight(p: Point, angle: number, width: number, height: number): Point {
  const dx = p.x - width / 2;
  const dy = p.y - height / 2;
  return { x: width / 2 + Math.cos(angle) * dx + Math.sin(angle) * dy, y: height / 2 - Math.sin(angle) * dx + Math.cos(angle) * dy };
}

/** `stringCount` string rows, roughly evenly spaced, among the strongest horizontal lines. */
function stringRows(g: Gray, stringCount = STRINGS): { rows: number[]; seen: number } | null {
  const profile = new Float32Array(g.height);
  for (let y = 1; y < g.height - 1; y++) {
    let sum = 0;
    for (let x = 0; x < g.width; x++) sum += Math.abs(at(g, x, y + 1) - at(g, x, y - 1));
    profile[y] = sum / g.width;
  }
  const p = smooth(profile, 3);
  const max = Math.max(...p);
  const candidates = peaks(p, 2, percentile(p, 80))
    .sort((a, b) => p[b] - p[a])
    .slice(0, 28)
    .sort((a, b) => a - b);
  let best: { score: number; rows: number[]; seen: number } | null = null;
  for (let i = 0; i < candidates.length; i++) {
    for (let j = i + 1; j < candidates.length; j++) {
      const gap = (candidates[j] - candidates[i]) / (stringCount - 1);
      if (gap < 5) continue;
      let score = 0;
      let seen = 0;
      const rows: number[] = [];
      for (let k = 0; k < stringCount; k++) {
        const target = candidates[i] + k * gap;
        const near = candidates.reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
        if (Math.abs(near - target) > gap * 0.3) {
          score -= 1;
          rows.push(target);
        } else {
          score += p[near] / max;
          seen++;
          rows.push(near);
        }
      }
      if (!best || score > best.score) best = { score, rows, seen };
    }
  }
  return best && { rows: best.rows, seen: best.seen };
}

/**
 * Whether `stringCount` rows look like the strings of a neck in close-up: (nearly) all of them seen,
 * evenly spaced (the perspective spreads them a little), and filling part of the picture, not all of
 * it (lines of a window, a shelf or a video's title card do not).
 */
function looksLikeStrings({ rows, seen }: { rows: number[]; seen: number }, height: number, stringCount = STRINGS): boolean {
  const spread = rows[stringCount - 1] - rows[0];
  const gaps = rows.slice(1).map((r, i) => r - rows[i]);
  const maxGap = Math.max(...gaps);
  const minGap = Math.min(...gaps);
  // Classical/nylon guitars have dim clear treble strings and fingers cover part of the neck:
  // allow 4 of 6 strings when their spacing is very uniform (strictly verified by fret inliers below).
  const minSeen = stringCount >= 6 ? stringCount - 2 : stringCount - 1;
  const maxRatio = seen < stringCount - 1 ? 1.35 : 1.6;
  return seen >= minSeen && spread >= height * MIN_STRING_SPREAD && spread <= height * MAX_STRING_SPREAD && maxGap <= minGap * maxRatio;
}

/** Fret wires: columns where a vertical edge crosses the whole band of strings. */
function fretColumns(g: Gray, top: number, bottom: number): number[] {
  const profile = new Float32Array(g.width);
  const y0 = Math.max(0, Math.round(top));
  const y1 = Math.min(g.height - 1, Math.round(bottom));
  const len = Math.max(1, y1 - y0 + 1);
  const column = new Float32Array(len);
  const idx = Math.min(len - 1, Math.floor(0.4 * len));
  for (let x = 1; x < g.width - 1; x++) {
    for (let y = y0; y <= y1; y++) column[y - y0] = Math.abs(g.data[y * g.width + x + 1] - g.data[y * g.width + x - 1]);
    column.sort();
    // A low percentile across the strings: a fret crosses all of them, a finger only some.
    profile[x] = column[idx];
  }
  const p = smooth(profile, 3);
  return peaks(p, 4, percentile(p, 85));
}

/**
 * Candidate nut bars across the strings: bright bars wider than a fret wire (0.6%..5.5% of frame
 * width), ignoring huge bright slabs like a pale spruce guitar body or white shirt that can be
 * brighter than the nut on classical/acoustic guitars.
 */
function findNutCandidates(g: Gray, top: number, bottom: number): { from: number; to: number }[] {
  const bright = new Float32Array(g.width);
  const y0 = Math.max(0, Math.round(top));
  const y1 = Math.min(g.height - 1, Math.round(bottom));
  const len = Math.max(1, y1 - y0 + 1);
  const column = new Float32Array(len);
  const idx = Math.min(len - 1, Math.floor(0.3 * len));
  for (let x = 0; x < g.width; x++) {
    for (let y = y0; y <= y1; y++) column[y - y0] = g.data[y * g.width + x];
    column.sort();
    bright[x] = column[idx];
  }
  const minW = Math.max(3, g.width * 0.006);
  const maxW = Math.max(minW + 2, g.width * 0.06);
  const p50 = percentile(bright, 50);
  const maxB = Math.max(...bright);
  const seenKeys = new Set<string>();
  const candidates: { from: number; to: number; score: number }[] = [];
  // Try both the 97th-percentile threshold (clean necks) and a midpoint threshold (recovers the nut
  // even when a wide bright guitar body or white sleeve occupies >10% of the frame width and pushes
  // high percentiles up to 250; wide slabs are rejected by maxW).
  const thresholds = [
    Math.max(percentile(bright, 97), p50 + (maxB - p50) * 0.5),
    p50 + (maxB - p50) * 0.5,
  ];
  for (const threshold of thresholds) {
    let start = -1;
    for (let x = 0; x <= g.width; x++) {
      const on = x < g.width && bright[x] >= threshold;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        const w = x - 1 - start;
        if (w >= minW && w <= maxW) {
          const key = `${start}-${x - 1}`;
          if (!seenKeys.has(key)) {
            seenKeys.add(key);
            let sum = 0;
            for (let k = start; k < x; k++) sum += bright[k];
            candidates.push({ from: start, to: x - 1, score: (sum / (w + 1)) * Math.min(w, g.width * 0.025) });
          }
        }
        start = -1;
      }
    }
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 2);
}

/** The scale that puts the frets where wires were found, counting from the nut. */
function fitScale(wires: number[], nut: number, width: number): { scale: number; inliers: number } | null {
  if (wires.length < 4) return null;
  let bestScore = -Infinity;
  let bestScale = 0;
  let bestInliers = 0;
  const model = new Float64Array(FRET_FACTORS.length);
  for (let step = 0; step < 300; step++) {
    const scale = width * (0.15 + (step * (4 - 0.15)) / 299);
    let mLen = 0;
    for (let i = 0; i < FRET_FACTORS.length; i++) {
      const x = nut - scale * FRET_FACTORS[i];
      if (x > 0) model[mLen++] = x;
      else break;
    }
    if (mLen < 4) continue;
    const spacing = scale * FIRST_FRET_FACTOR;
    const tol = spacing * 0.12;
    let inliers = 0;
    let off = 0;
    for (let wi = 0; wi < wires.length; wi++) {
      const w = wires[wi];
      let d = Infinity;
      for (let mi = 0; mi < mLen; mi++) {
        const diff = Math.abs(model[mi] - w);
        if (diff < d) d = diff;
      }
      if (d < tol) {
        inliers += 1;
        off += d / spacing;
      }
    }
    const score = inliers - 0.02 * off;
    if (score > bestScore) {
      bestScore = score;
      bestScale = scale;
      bestInliers = inliers;
    }
  }
  return bestScore > -Infinity ? { scale: bestScale, inliers: bestInliers } : null;
}

/**
 * The neck in a frame, when it is seen close enough to tell its frets apart; null otherwise.
 * When `hintAngle` (from the previous frame) is supplied, it is tried first so stationary shots
 * skip the expensive full-frame edge-orientation search.
 */
export function findNeck(g: Gray, stringCount = STRINGS, hintAngle?: number): Neck | null {
  if (hintAngle !== undefined) {
    const quick = neckAlong(g, refineAngle(g, hintAngle, 1.5), stringCount);
    if (quick) return quick;
  }
  let best: Neck | null = null;
  for (const rough of stringAngles(g)) {
    const neck = neckAlong(g, refineAngle(g, rough), stringCount);
    if (neck && (!best || neck.inliers > best.inliers)) best = neck;
  }
  return best;
}

function neckAlong(g: Gray, angle: number, stringCount = STRINGS): Neck | null {
  const straight = straighten(g, angle);
  const found = stringRows(straight, stringCount);
  if (!found || !looksLikeStrings(found, g.height, stringCount)) return null;
  const strings = found.rows;
  const top = strings[0];
  const bottom = strings[stringCount - 1];
  const nutBars = findNutCandidates(straight, top, bottom);
  if (nutBars.length === 0) return null;
  const wires = fretColumns(straight, top, bottom);
  // The frets lie on the body's side of the nut, whichever end of the picture the headstock is at:
  // the side where they fit the fret rule best.
  const spread = bottom - top;
  const closeStrings = spread >= g.height * MIN_STRING_SPREAD_CLOSE;
  let best: Neck | null = null;
  for (const nutBar of nutBars) {
    for (const mirrored of [false, true]) {
      const along = (x: number) => (mirrored ? straight.width - 1 - x : x);
      const nut = mirrored ? along(nutBar.to) : nutBar.from;
      const fit = fitScale(
        wires.map(along).filter((x) => x < nut - 5).sort((a, b) => a - b),
        nut,
        straight.width,
      );
      if (!fit) continue;
      const firstFret = fit.scale * (1 - 2 ** (-1 / 12));
      if (firstFret < g.width * MIN_FIRST_FRET) continue;
      const needed = closeStrings && firstFret >= g.width * MIN_FIRST_FRET_CLOSE && found.seen >= stringCount - 1 ? MIN_INLIERS_CLOSE : MIN_INLIERS_MEDIUM;
      if (fit.inliers < needed) continue;
      if (!best || fit.inliers > best.inliers) best = { angle, strings, nut, scale: fit.scale, mirrored, inliers: fit.inliers };
    }
  }
  return best;
}

/**
 * The fret a fingertip presses, or null when it is off the neck (above or below the strings, on the
 * headstock, or past `maxFret`).
 */
export function fretAt(neck: Neck, tip: Point, width: number, height: number, maxFret = 19): number | null {
  const count = neck.strings.length;
  if (count < 2) return null;
  const p = toStraight(tip, neck.angle, width, height);
  const spacing = (neck.strings[count - 1] - neck.strings[0]) / (count - 1);
  if (p.y < neck.strings[0] - spacing * 0.7 || p.y > neck.strings[count - 1] + spacing * 0.7) return null;
  const x = neck.mirrored ? width - 1 - p.x : p.x;
  const d = (neck.nut - x) / neck.scale;
  if (d < -0.02 || d >= 1) return null;
  // A finger presses just behind its fret wire.
  const fret = Math.floor(-12 * Math.log2(1 - Math.max(d, 1e-6))) + 1;
  return fret <= maxFret ? fret : null;
}
