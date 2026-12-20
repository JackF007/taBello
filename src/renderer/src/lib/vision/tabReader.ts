// Reads a tab shown in a video. Many lessons run a tab (Guitar Pro, Songsterr…) under or over the
// player: contrasting fret numbers on the lines of the strings, bar lines, and the bar being played on a
// tinted background. From one frame: where the tab is, its bars, its numbers and the highlighted
// bar. Plain image processing, no model; tabTimeline.ts follows the frames in time.
import { GLYPH_TEMPLATES } from './tabGlyphs';

/** Glyphs are compared as squares of this many pixels. */
export const GLYPH_SIZE = 12;

/** A picture as a canvas gives it: RGBA, row by row. */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8ClampedArray | Uint8Array;
}

/** The lines of the strings: y of each (top string first), the space between them, their extent. */
export interface TabStaff {
  lines: number[];
  spacing: number;
  left: number;
  right: number;
}

/** A number (or an X) written on a string. */
export interface TabNumber {
  /** Centre of the number, in pixels. */
  x: number;
  /** 0 = the top line (the highest string). */
  line: number;
  /** The fret; null for a muted (X) note. */
  fret: number | null;
  /** In parentheses: a note held on from before, not played again. */
  tied: boolean;
}

export interface TabFrame {
  staff: TabStaff;
  /** x of each bar line, left to right (the staff's ends included when drawn). */
  bars: number[];
  numbers: TabNumber[];
  /** The tinted span marking what is being played, if any. */
  highlight: [number, number] | null;
}

const luma = (data: RgbaImage['data'], i: number) => (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;

/** Brightness of each pixel, 0–255. */
function grayOf(image: RgbaImage): Float32Array {
  const gray = new Float32Array(image.width * image.height);
  for (let p = 0; p < gray.length; p++) gray[p] = luma(image.data, p * 4);
  return gray;
}

function median(values: Float32Array | number[]): number {
  const sorted = Float32Array.from(values).sort();
  return sorted[sorted.length >> 1] ?? 0;
}

/** Row medians from a reusable byte histogram. No per-row allocation or sorting at 720p. */
function paperRows(gray: Float32Array, width: number, height: number) {
  const rows = new Uint8Array(height);
  const hist = new Uint32Array(256);
  const middle = Math.ceil(width / 2) >> 1;
  for (let y = 0; y < height; y++) {
    hist.fill(0);
    for (let x = 0; x < width; x += 2) hist[Math.round(gray[y * width + x])]++;
    let k = 0;
    for (let n = hist[0]; n <= middle && k < 255; ) n += hist[++k];
    rows[y] = k;
  }
  return rows;
}

/** Positive contrast against the local paper. A staff line can fill most of its own row. */
function inkOf(gray: Float32Array, rows: Uint8Array, width: number, height: number) {
  const ink = new Float32Array(width * height);
  const probe = Math.max(3, Math.round(Math.max(width / 320, height / 180)));
  for (let y = 0; y < height; y++) {
    const above = rows[Math.max(0, y - probe)];
    const below = rows[Math.min(height - 1, y + probe)];
    const paper = Math.max(rows[y], above, below);
    if (paper >= 170) {
      for (let x = y * width; x < (y + 1) * width; x++) ink[x] = Math.max(0, paper - gray[x]);
    } else if (Math.max(above, below) <= 85) {
      // Dark players use very faint grey rules. Boost those while retaining white digit detail.
      const background = Math.min(rows[y], above, below);
      for (let x = y * width; x < (y + 1) * width; x++) {
        const contrast = gray[x] - background;
        if (contrast > 0) ink[x] = contrast + Math.min(20, contrast);
      }
    }
  }
  return ink;
}

/** Ink this strong counts as drawn. */
const INKED = 28;

/** Finds the lines of a tab with `strings` strings: equally spaced long horizontal lines on paper. */
function findStaff(ink: Float32Array, width: number, height: number, strings: number): TabStaff | null {
  const share = new Float32Array(height);
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) if (ink[y * width + x] > INKED) count++;
    share[y] = count / width;
  }
  // Lines: runs of rows mostly drawn across, at their weighted centre. Thickness scales with resolution
  // (1–2px at 360p, 3–6px at 1080p).
  const maxLineSpan = Math.max(3, Math.round(Math.max(width / 220, height / 110)));
  const centres: { y: number; share: number }[] = [];
  for (let y = 0; y < height; y++) {
    if (share[y] < 0.35) continue;
    let end = y;
    while (end + 1 < height && share[end + 1] >= 0.35) end++;
    if (end - y <= maxLineSpan) {
      let weight = 0;
      let sum = 0;
      for (let r = y; r <= end; r++) [weight, sum] = [weight + share[r], sum + share[r] * r];
      centres.push({ y: sum / weight, share: weight / (end - y + 1) });
    }
    y = end;
  }
  // A slide or vibrato arc can run almost parallel to a rule. Suppress weaker
  // neighbours closer than the minimum spacing instead of splitting the staff.
  for (let i = centres.length - 1; i > 0; i--) {
    if (centres[i].y - centres[i - 1].y < 6) {
      centres.splice(centres[i].share > centres[i - 1].share ? i - 1 : i, 1);
    }
  }
  const maxSpacing = Math.max(60, Math.round(height * 0.18));
  let best: { lines: number[]; score: number } | null = null;
  for (let i = 0; i + strings <= centres.length; i++) {
    const group = centres.slice(i, i + strings);
    const gaps = group.slice(1).map((c, k) => c.y - group[k].y);
    const spacing = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    if (spacing < 7 || spacing > maxSpacing || gaps.some((g) => Math.abs(g - spacing) > spacing * 0.12)) continue;
    const score = group.reduce((a, c) => a + c.share, 0);
    if (!best || score > best.score) best = { lines: group.map((c) => c.y), score };
  }
  if (!best) return null;
  const lines = best.lines;
  const spacing = (lines[lines.length - 1] - lines[0]) / (lines.length - 1);
  // Its extent: where most lines are drawn.
  const lineHalf = Math.max(1, Math.round(spacing * 0.12));
  let left = width;
  let right = -1;
  for (let x = 0; x < width; x++) {
    const drawn = lines.filter((l) => {
      const r = Math.round(l);
      for (let dy = -lineHalf; dy <= lineHalf; dy++) {
        const y = r + dy;
        if (y >= 0 && y < height && ink[y * width + x] > INKED) return true;
      }
      return false;
    }).length;
    if (drawn >= lines.length - 1) [left, right] = [Math.min(left, x), x];
  }
  return right > left ? { lines, spacing, left, right } : null;
}

/**
 * Bar lines: thin vertical columns drawn from the top line to the bottom one, and no further (a
 * note's stem also crosses the staff, but runs on below it to the rhythm; a full 6-string chord
 * spans the staff too, but its digits are much wider than a bar line).
 */
function findBars(ink: Float32Array, width: number, height: number, staff: TabStaff): { bars: number[]; columns: number[] } {
  const s = staff.spacing;
  const top = Math.round(staff.lines[0]);
  const bottom = Math.round(staff.lines[staff.lines.length - 1]);
  const below = Math.min(height - 1, Math.round(bottom + s * 0.6));
  const barStep = Math.max(1, Math.round(s * 0.08));
  const inked = (x: number, y: number) => {
    for (let dx = 0; dx <= barStep; dx++) if (x + dx < width && ink[y * width + x + dx] > INKED) return true;
    return false;
  };
  const midYs = staff.lines.slice(1).map((l, i) => Math.round((staff.lines[i] + l) / 2));
  const lineBand = Math.max(1.5, s * 0.15);
  const onStaffLine = (y: number) => staff.lines.some((l) => Math.abs(y - l) <= lineBand);
  // Maximum stroke width of a real bar line (scales with staff spacing; digits are ~0.5–0.8s wide).
  const maxBarWidth = Math.max(3, Math.round(s * 0.34));
  const columns: number[] = [];
  for (let x = staff.left; x <= staff.right; x++) {
    let drawn = 0;
    let wide = 0;
    let nonLine = 0;
    for (let y = top; y <= bottom; y++) {
      if (inked(x, y)) drawn++;
      if (!onStaffLine(y)) {
        nonLine++;
        if (ink[y * width + x] > INKED) {
          let l = x;
          let r = x;
          while (l > 0 && x - l <= maxBarWidth && ink[y * width + l - 1] > INKED) l--;
          while (r + 1 < width && r - x <= maxBarWidth && ink[y * width + r + 1] > INKED) r++;
          if (r - l + 1 > maxBarWidth) wide++;
        }
      }
    }
    const crossesAllGaps = midYs.every((y) => inked(x, y));
    if (
      drawn >= (bottom - top + 1) * 0.92 &&
      crossesAllGaps &&
      (nonLine === 0 || wide / nonLine < 0.35) &&
      !inked(x, below) &&
      !inked(Math.max(0, x - barStep), below)
    ) {
      columns.push(x);
    }
  }
  // A double bar line counts once.
  const bars: number[] = [];
  for (const x of columns) {
    if (bars.length > 0 && x - bars[bars.length - 1] < s * 0.6) continue;
    bars.push(x);
  }
  return { bars, columns };
}

interface Blob {
  left: number;
  right: number;
  top: number;
  bottom: number;
  pixels: number[];
}

/** Marks drawn by hand on the staff: everything inked but its lines and bar lines, in pieces. */
function blobsOn(ink: Float32Array, width: number, height: number, staff: TabStaff, barColumns: number[]): Blob[] {
  const s = staff.spacing;
  const y0 = Math.max(0, Math.floor(staff.lines[0] - 0.75 * s));
  const y1 = Math.min(height - 1, Math.ceil(staff.lines[staff.lines.length - 1] + 0.75 * s));
  const x0 = Math.max(0, staff.left - Math.round(s));
  const x1 = Math.min(width - 1, staff.right + Math.round(s));
  const w = x1 - x0 + 1;
  const mask = new Uint8Array(w * (y1 - y0 + 1));
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (ink[y * width + x] > INKED) mask[(y - y0) * w + (x - x0)] = 1;
  const at = (x: number, y: number) => (y >= y0 && y <= y1 ? mask[(y - y0) * w + x] : 0);
  // The lines: on their rows, what has no ink just above and below (a number's strokes cross its
  // line, the line itself does not), in runs long enough not to be a stroke of a number. Also keep
  // pixels clearly darker than the gray staff line itself so digit strokes on the line stay intact.
  const lineInkSamples: number[] = [];
  for (const line of staff.lines) {
    const r = Math.round(line);
    for (let x = staff.left; x <= staff.right; x += 2) {
      const v = ink[r * width + x];
      if (v > INKED) lineInkSamples.push(v);
    }
  }
  const staffLineInk = lineInkSamples.length > 0 ? median(lineInkSamples) : 90;
  const strokeThreshold = Math.max(staffLineInk * 1.4, staffLineInk + 35);
  const halfLine = Math.max(1, Math.round(s * 0.12));
  const probeGap = Math.max(2, Math.round(s * 0.2));
  for (const line of staff.lines) {
    const top = Math.floor(line) - halfLine;
    const bottom = Math.ceil(line) + halfLine;
    const plain = new Uint8Array(w);
    for (let x = 0; x < w; x++) plain[x] = at(x, top - probeGap) || at(x, bottom + probeGap) ? 0 : 1;
    for (let y = Math.max(top, y0); y <= Math.min(bottom, y1); y++) {
      const row = (y - y0) * w;
      for (let x = 0; x < w; ) {
        if (!mask[row + x] || !plain[x] || ink[y * width + (x + x0)] > strokeThreshold) {
          x++;
          continue;
        }
        let end = x;
        while (end + 1 < w && mask[row + end + 1] && plain[end + 1] && ink[y * width + (end + 1 + x0)] <= strokeThreshold) end++;
        if (end - x + 1 >= s * 0.3) for (let k = x; k <= end; k++) mask[row + k] = 0;
        x = end + 1;
      }
    }
  }
  // Read tall symbols before slicing at the string boundaries. At 360p a
  // one-pixel compression halo can join a chord into a fake time signature.
  // Inspect the dark core, keeping the soft strokes for digit recognition.
  const compact = s <= 11;
  const core = compact ? mask.map((v, i) => v && ink[(y0 + Math.floor(i / w)) * width + x0 + i % w] >= 82 ? 1 : 0) : mask;
  for (const big of components(core, w, y1 - y0 + 1)) {
    const [left, top, right, bottom] = big.box;
    const h = bottom - top + 1;
    const span = right - left + 1;
    const centre = (top + bottom) / 2 + y0;
    const middle = Math.abs(centre - (staff.lines[0] + staff.lines.at(-1)!) / 2) < 0.9 * s;
    const signature = h > 1.5 * s && h < 3.2 * s && span > (compact ? 0.75 : 0.9) * s;
    const rest = compact && middle && h >= s && h < 2.4 * s && span >= 0.45 * s && span < s &&
      big.pixels.some((p) => ink[(y0 + Math.floor(p / w)) * width + x0 + p % w] > 196);
    if (!signature && !rest) continue;
    if (!compact) {
      for (const p of big.pixels) mask[p] = 0;
    } else {
      for (let y = top; y <= bottom; y++) mask.fill(0, y * w + Math.max(0, left - 1), y * w + Math.min(w, right + 2));
    }
  }
  // Halfway between two lines there is nothing of a number: cut there, so numbers on neighbouring
  // strings, and stems running through them, come apart.
  for (let i = 0; i + 1 < staff.lines.length; i++) {
    const y = Math.round((staff.lines[i] + staff.lines[i + 1]) / 2);
    if (y >= y0 && y <= y1) mask.fill(0, (y - y0) * w, (y - y0 + 1) * w);
  }
  const barPad = Math.max(1, Math.round(s * 0.14));
  for (const bar of barColumns) for (let y = 0; y <= y1 - y0; y++) for (let x = bar - barPad; x <= bar + barPad + 1; x++) if (x >= x0 && x <= x1) mask[y * w + (x - x0)] = 0;
  return components(mask, w, y1 - y0 + 1).map(({ pixels, box: [left, top, right, bottom] }) => ({
    left: left + x0,
    right: right + x0,
    top: top + y0,
    bottom: bottom + y0,
    pixels: pixels.map((p) => (Math.floor(p / w) + y0) * width + ((p % w) + x0)),
  }));
}

/** Connected pieces of a mask (8 neighbours), with their boxes [left, top, right, bottom]. */
function components(mask: Uint8Array, w: number, h: number): { pixels: number[]; box: [number, number, number, number] }[] {
  const seen = new Uint8Array(mask.length);
  const out: { pixels: number[]; box: [number, number, number, number] }[] = [];
  const stack: number[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (!mask[start] || seen[start]) continue;
    const pixels: number[] = [];
    const box: [number, number, number, number] = [w, h, -1, -1];
    seen[start] = 1;
    stack.push(start);
    while (stack.length > 0) {
      const p = stack.pop()!;
      pixels.push(p);
      const x = p % w;
      const y = (p - x) / w;
      box[0] = Math.min(box[0], x);
      box[1] = Math.min(box[1], y);
      box[2] = Math.max(box[2], x);
      box[3] = Math.max(box[3], y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
          const q = ny * w + nx;
          if (mask[q] && !seen[q]) {
            seen[q] = 1;
            stack.push(q);
          }
        }
      }
    }
    out.push({ pixels, box });
  }
  return out;
}

/**
 * A glyph scaled to GLYPH_SIZE rows (its height), centred across GLYPH_SIZE columns, as zero-mean
 * unit vector of ink: two glyphs compare by their dot product. Also returns its width / height.
 */
export function normalizeGlyph(inkAt: (x: number, y: number) => number, width: number, height: number): { vector: Float32Array; aspect: number } {
  const n = GLYPH_SIZE;
  const scale = (n - 2) / height;
  const scaledWidth = width * scale;
  const offset = (n - scaledWidth) / 2;
  const vector = new Float32Array(n * n);
  const SUB = 4;
  for (let ty = 0; ty < n; ty++) {
    for (let tx = 0; tx < n; tx++) {
      let sum = 0;
      for (let sy = 0; sy < SUB; sy++) {
        for (let sx = 0; sx < SUB; sx++) {
          const x = (tx + (sx + 0.5) / SUB - offset) / scale;
          const y = (ty + (sy + 0.5) / SUB - 1) / scale;
          if (x < 0 || y < 0 || x >= width || y >= height) continue;
          sum += inkAt(Math.floor(x), Math.floor(y));
        }
      }
      vector[ty * n + tx] = sum / (SUB * SUB);
    }
  }
  const mean = vector.reduce((a, b) => a + b, 0) / vector.length;
  let norm = 0;
  for (let k = 0; k < vector.length; k++) {
    vector[k] -= mean;
    norm += vector[k] ** 2;
  }
  norm = Math.sqrt(norm) || 1;
  for (let k = 0; k < vector.length; k++) vector[k] /= norm;
  return { vector, aspect: width / height };
}

const TEMPLATES = GLYPH_TEMPLATES.map(({ char, aspect, data }) => {
  const vector = new Float32Array(data.length);
  data.forEach((v, k) => (vector[k] = v));
  return { char, aspect, vector };
});

/** The character a blob most looks like, with how sure (dot product, aspect accounted for). */
function classifyGlyph(glyph: { vector: Float32Array; aspect: number }, allowParens = true): { char: string; score: number } {
  let best = { char: '?', score: -Infinity };
  for (const template of TEMPLATES) {
    if (!allowParens && (template.char === '(' || template.char === ')')) continue;
    let dot = 0;
    for (let k = 0; k < glyph.vector.length; k++) dot += glyph.vector[k] * template.vector[k];
    const score = dot - 0.35 * Math.abs(Math.log(glyph.aspect / template.aspect));
    if (score > best.score) best = { char: template.char, score };
  }
  return best;
}

/** Below this, a blob is not taken for a character (a tie, a stray mark). */
const MIN_SCORE = 0.55;

/**
 * A tie or a beam can touch a number and make one wide mark of them: cut it where only a thin
 * curve runs (columns with little ink), keeping the pieces as tall as a number.
 */
function splitWide(blob: Blob, width: number, s: number): Blob[] {
  if (blob.right - blob.left + 1 <= 0.8 * s) return [blob];
  const columns = new Map<number, number[]>();
  for (const p of blob.pixels) {
    const x = p % width;
    columns.set(x, [...(columns.get(x) ?? []), p]);
  }
  const pieces: Blob[] = [];
  let current: Blob | null = null;
  for (let x = blob.left; x <= blob.right; x++) {
    const pixels = columns.get(x) ?? [];
    if (pixels.length < 0.18 * s) {
      if (current) pieces.push(current);
      current = null;
      continue;
    }
    current ??= { left: x, right: x, top: Infinity, bottom: -Infinity, pixels: [] };
    current.right = x;
    for (const p of pixels) {
      const y = (p - x) / width;
      current.top = Math.min(current.top, y);
      current.bottom = Math.max(current.bottom, y);
      current.pixels.push(p);
    }
  }
  if (current) pieces.push(current);
  return pieces;
}

/** Takes off the ends of a mark that are only pieces of its line (a number touching the line). */
function trimLine(blob: Blob, width: number, line: number, halfLine: number): Blob {
  const onLine = (y: number) => y >= Math.floor(line) - halfLine && y <= Math.ceil(line) + halfLine;
  const columns = new Map<number, number[]>();
  for (const p of blob.pixels) {
    const x = p % width;
    columns.set(x, [...(columns.get(x) ?? []), p]);
  }
  const lineOnly = (x: number) => (columns.get(x) ?? []).every((p) => onLine((p - x) / width));
  let left = blob.left;
  let right = blob.right;
  while (left < right && lineOnly(left)) left++;
  while (right > left && lineOnly(right)) right--;
  if (left === blob.left && right === blob.right) return blob;
  const pixels = blob.pixels.filter((p) => p % width >= left && p % width <= right);
  const ys = pixels.map((p) => Math.floor(p / width));
  return { left, right, top: Math.min(...ys), bottom: Math.max(...ys), pixels };
}

/** Widest row of a mark away from its line: a stem stays a pixel or two wide there. */
function coreWidth(blob: Blob, width: number, line: number, halfLine: number): number {
  const rows = new Map<number, [number, number]>();
  for (const p of blob.pixels) {
    const x = p % width;
    const y = (p - x) / width;
    if (y >= Math.floor(line) - halfLine && y <= Math.ceil(line) + halfLine) continue;
    const [lo, hi] = rows.get(y) ?? [x, x];
    rows.set(y, [Math.min(lo, x), Math.max(hi, x)]);
  }
  return Math.max(0, ...[...rows.values()].map(([lo, hi]) => hi - lo + 1));
}

/**
 * Trims faint anti-aliasing / stem-tip rows and columns off a blob's outer border so a single
 * stray pixel just above INKED does not shift the glyph inside the template grid.
 */
function trimFaintEdges(blob: Blob, ink: Float32Array, width: number): Blob {
  let peak = 0;
  for (const p of blob.pixels) if (ink[p] > peak) peak = ink[p];
  const cutoff = Math.max(INKED, peak * 0.3);
  const rowMax = new Map<number, number>();
  const colMax = new Map<number, number>();
  for (const p of blob.pixels) {
    const x = p % width;
    const y = (p - x) / width;
    const v = ink[p];
    rowMax.set(y, Math.max(rowMax.get(y) ?? 0, v));
    colMax.set(x, Math.max(colMax.get(x) ?? 0, v));
  }
  let { left, right, top, bottom } = blob;
  while (top < bottom && (rowMax.get(top) ?? 0) < cutoff) top++;
  while (bottom > top && (rowMax.get(bottom) ?? 0) < cutoff) bottom--;
  while (left < right && (colMax.get(left) ?? 0) < cutoff) left++;
  while (right > left && (colMax.get(right) ?? 0) < cutoff) right--;
  if (left === blob.left && right === blob.right && top === blob.top && bottom === blob.bottom) return blob;
  const pixels = blob.pixels.filter((p) => {
    const x = p % width;
    const y = (p - x) / width;
    return x >= left && x <= right && y >= top && y <= bottom;
  });
  return pixels.length > 0 ? { left, right, top, bottom, pixels } : blob;
}

/** Called with each mark looked at, when tuning the reader. */
export type TabDebug = (mark: { left: number; right: number; top: number; bottom: number; line: number; char: string; score: number; kept: boolean }) => void;

function readNumbers(ink: Float32Array, width: number, height: number, staff: TabStaff, bars: number[], blobs: Blob[], dark: boolean, debug?: TabDebug): TabNumber[] {
  const s = staff.spacing;
  const halfLine = Math.max(1, Math.round(s * 0.12));
  const stemMargin = Math.max(2, Math.round(s * 0.2));
  const marks: { left: number; right: number; line: number; char: string; altDigit?: { char: string; score: number } }[] = [];
  const lines = staff.lines;
  const halfway = (i: number) => Math.round((lines[i] + lines[i + 1]) / 2);
  // The TAB clef at the start of a line of music (an opening bar line right at staff.left).
  const clefEnd = bars.length > 0 && bars[0] - staff.left <= Math.max(3, s * 0.35) ? staff.left + 3.2 * s : -Infinity;
  for (const piece of blobs.flatMap((b) => splitWide(b, width, s))) {
    const nearest = lines.reduce((best, l, i) => (Math.abs(l - (piece.top + piece.bottom) / 2) < Math.abs(lines[best] - (piece.top + piece.bottom) / 2) ? i : best), 0);
    const trimmedLine = trimLine(piece, width, lines[nearest], halfLine);
    const blob = trimFaintEdges(trimmedLine, ink, width);
    const w = blob.right - blob.left + 1;
    const h = blob.bottom - blob.top + 1;
    const centre = (blob.top + blob.bottom) / 2;
    const line = lines.findIndex((l) => Math.abs(l - centre) <= 0.42 * s);
    // A stem, cut at the halfway rows: stays thin (1–2px) and continues vertically across the
    // halfway boundary above or below onto neighbouring strings or down to the rhythm beam.
    const cx = Math.round((blob.left + blob.right) / 2);
    const thin = line >= 0 && coreWidth(trimmedLine, width, lines[line], halfLine) < 0.28 * s;
    const hitsTop = line > 0 ? trimmedLine.top <= halfway(line - 1) + stemMargin : trimmedLine.top <= lines[0] - 0.65 * s;
    const hitsBottom = line < lines.length - 1 ? trimmedLine.bottom >= halfway(line) - stemMargin : trimmedLine.bottom >= lines[line] + 0.65 * s;
    const stemContinuesBelow =
      line >= 0 &&
      thin &&
      hitsBottom &&
      Array.from({ length: Math.max(2, Math.round(s * 0.4)) }, (_, k) => {
        const y = Math.min(height - 1, trimmedLine.bottom + 1 + k);
        return ink[y * width + cx] > INKED || (cx > 0 && ink[y * width + cx - 1] > INKED) || (cx + 1 < width && ink[y * width + cx + 1] > INKED);
      }).filter(Boolean).length >= 2;
    const stem = (thin && hitsTop && hitsBottom) || stemContinuesBelow;
    if (h < (dark ? 0.36 : 0.55) * s || h > 1.15 * s || w > 1.1 * s || w < 0.2 * s || h / w < 0.75 || line < 0 || stem || blob.right < clefEnd) {
      if (h >= 0.3 * s) debug?.({ left: blob.left, right: blob.right, top: blob.top, bottom: blob.bottom, line, char: 'size', score: 0, kept: false });
      continue;
    }
    const own = new Set(blob.pixels);
    const glyph = normalizeGlyph(
      (x, y) => {
        const p = (blob.top + y) * width + (blob.left + x);
        return own.has(p) ? ink[p] : 0;
      },
      w,
      h,
    );
    const best = classifyGlyph(glyph, true);
    const altDigit = best.char === '(' || best.char === ')' ? classifyGlyph(glyph, false) : undefined;
    debug?.({ left: blob.left, right: blob.right, top: blob.top, bottom: blob.bottom, line, char: best.char, score: best.score, kept: best.score >= MIN_SCORE });
    if (best.score < MIN_SCORE) continue;
    marks.push({ left: blob.left, right: blob.right, line, char: best.char, altDigit });
  }
  // Characters side by side on a string make one number ("12", "(7)").
  marks.sort((a, b) => a.line - b.line || a.left - b.left);
  const numbers: TabNumber[] = [];
  for (let i = 0; i < marks.length; ) {
    let j = i;
    while (
      j + 1 < marks.length &&
      marks[j + 1].line === marks[i].line &&
      marks[j + 1].left - marks[j].right <= 0.55 * s &&
      !(marks[i].char === '(' && marks[j].char === ')')
    )
      j++;
    const group = marks.slice(i, j + 1);
    const raw = group.map((m) => m.char).join('');
    // Resolve narrow sans-serif "1" that matched "(" or ")": parentheses only wrap a digit in pairs.
    const resolved = group.map((m, idx) => {
      if (m.char !== '(' && m.char !== ')') return m.char;
      const paired = raw.startsWith('(') && raw.endsWith(')') && group.length >= 3 && (idx === 0 || idx === group.length - 1);
      if (paired) return m.char;
      if (m.altDigit && m.altDigit.score >= MIN_SCORE) return m.altDigit.char;
      return '';
    });
    const text = resolved.join('');
    const tied = text.startsWith('(') && text.endsWith(')');
    const core = text.replace(/[()]/g, '');
    const x = (group[0].left + group[group.length - 1].right) / 2;
    if (/^[xX]$/.test(core)) numbers.push({ x, line: marks[i].line, fret: null, tied });
    else if (/^\d{1,2}$/.test(core) && Number(core) <= 24) numbers.push({ x, line: marks[i].line, fret: Number(core), tied });
    i = j + 1;
  }
  return numbers.sort((a, b) => a.x - b.x || a.line - b.line);
}

/**
 * The tinted (or shaded) span over the staff: the bar (or beat) being played. Compares each
 * column's mean paper colour against the unhighlighted paper baseline, so even subtle cream/beige
 * highlights under video compression stand out cleanly.
 */
function findHighlight(image: RgbaImage, ink: Float32Array, staff: TabStaff, dark: boolean): [number, number] | null {
  const { width, height, data } = image;
  // Include the quiet margin just above the top line when it is paper (most players paint the bar
  // highlight across it too, free of notes and staff lines).
  const staffTop = Math.max(0, Math.round(staff.lines[0] - staff.spacing * 0.5));
  const staffBottom = Math.min(height - 1, Math.round(staff.lines[staff.lines.length - 1] + staff.spacing * 0.5));
  const headerTop = Math.max(0, Math.round(staff.lines[0] - staff.spacing * 2.2));
  let top = staffTop;
  if (!dark && headerTop < staffTop) {
    let paperRows = 0;
    for (let y = headerTop; y < staffTop; y++) {
      let bright = 0;
      let total = 0;
      for (let x = staff.left; x <= staff.right; x += 4) {
        total++;
        if (luma(data, (y * width + x) * 4) > 200) bright++;
      }
      if (total > 0 && bright / total > 0.7) paperRows++;
    }
    if (paperRows >= Math.max(2, Math.floor((staffTop - headerTop) * 0.6))) top = headerTop;
  }

  const span = staff.right - staff.left + 1;
  const colR = new Float32Array(span);
  const colG = new Float32Array(span);
  const colB = new Float32Array(span);
  const valid = new Uint8Array(span);
  const neutralScore: { idx: number; rank: number }[] = [];

  for (let k = 0; k < span; k++) {
    const x = staff.left + k;
    let r = 0;
    let g = 0;
    let b = 0;
    let count = 0;
    for (let y = top; y <= staffBottom; y++) {
      const p = y * width + x;
      if (ink[p] > (dark ? 28 : 18)) continue;
      const i = p * 4;
      const cr = dark ? 255 - data[i] : data[i];
      const cg = dark ? 255 - data[i + 1] : data[i + 1];
      const cb = dark ? 255 - data[i + 2] : data[i + 2];
      if (dark && Math.min(cr, cg, cb) < 170) continue;
      if (Math.max(cr, cg, cb) < 150) continue;
      r += cr;
      g += cg;
      b += cb;
      count++;
    }
    if (count >= 4) {
      colR[k] = r / count;
      colG[k] = g / count;
      colB[k] = b / count;
      valid[k] = 1;
      const chroma = Math.max(colR[k], colG[k], colB[k]) - Math.min(colR[k], colG[k], colB[k]);
      const brightness = (colR[k] + colG[k] + colB[k]) / 3;
      neutralScore.push({ idx: k, rank: brightness - 2 * chroma });
    }
  }
  if (neutralScore.length < staff.spacing * 2) return null;

  // Baseline unhighlighted paper: the brightest, most neutral half of the staff.
  neutralScore.sort((a, b) => b.rank - a.rank);
  const baseCount = Math.max(1, Math.floor(neutralScore.length * 0.5));
  const base = neutralScore.slice(0, baseCount);
  const bgR = median(base.map((c) => colR[c.idx]));
  const bgG = median(base.map((c) => colG[c.idx]));
  const bgB = median(base.map((c) => colB[c.idx]));

  const rawDiff = new Float32Array(span);
  for (let k = 0; k < span; k++) {
    if (!valid[k]) continue;
    rawDiff[k] = Math.abs(colR[k] - bgR) + Math.abs(colG[k] - bgG) + Math.abs(colB[k] - bgB);
  }
  // Light horizontal smoothing scaled to staff spacing so dense chord columns stay connected.
  const diff = new Float32Array(span);
  const HALF = Math.max(3, Math.round(staff.spacing * 0.35));
  for (let k = 0; k < span; k++) {
    let sum = 0;
    let n = 0;
    for (let d = -HALF; d <= HALF; d++) {
      const j = k + d;
      if (j >= 0 && j < span && valid[j]) {
        sum += rawDiff[j];
        n++;
      }
    }
    diff[k] = n > 0 ? sum / n : 0;
  }

  const HIGHLIGHT_DIFF = 10;
  let best: [number, number] | null = null;
  for (let k = 0; k < span; k++) {
    if (diff[k] < HIGHLIGHT_DIFF) continue;
    let end = k;
    while (end + 1 < span && diff[end + 1] >= HIGHLIGHT_DIFF) end++;
    // Trim smoothed bleed at the outer edges back to the actual highlighted columns.
    let lo = k;
    let hi = end;
    while (lo < hi && (!valid[lo] || rawDiff[lo] < HIGHLIGHT_DIFF * 0.7)) lo++;
    while (hi > lo && (!valid[hi] || rawDiff[hi] < HIGHLIGHT_DIFF * 0.7)) hi--;
    if (hi - lo > staff.spacing && (!best || hi - lo > best[1] - best[0])) best = [staff.left + lo, staff.left + hi];
    k = end;
  }
  return best;
}

/** Reads the tab in a frame, or null when there is none (for an instrument with `strings` strings). */
export function readTabFrame(image: RgbaImage, strings = 6, debug?: TabDebug): TabFrame | null {
  const { width, height } = image;
  const gray = grayOf(image);
  const rows = paperRows(gray, width, height);
  const ink = inkOf(gray, rows, width, height);
  const staff = findStaff(ink, width, height, strings);
  if (!staff) return null;
  const dark = rows[Math.round(staff.lines[0] + staff.spacing / 2)] <= 85;
  if (dark) {
    // A presenter overlaid at either edge can look like a bright grid and even a tinted
    // bar. Keep the span where the rules themselves stand out from the gaps between them.
    const gap = Math.max(2, Math.round(staff.spacing * 0.3));
    const lines = staff.lines.map(Math.round);
    let left = width;
    let right = -1;
    for (let x = staff.left; x <= staff.right; x++) {
      let visible = 0;
      for (const y of lines) {
        const i = y * width + x;
        const rule = Math.max(gray[i - width] ?? 0, gray[i], gray[i + width] ?? 0);
        const paper = Math.max(gray[i - gap * width] ?? 0, gray[i + gap * width] ?? 0);
        if (rule - paper >= 8) visible++;
      }
      if (visible >= strings - 1) {
        left = Math.min(left, x);
        right = x;
      }
    }
    if (right - left < width * 0.25) return null;
    staff.left = Math.max(staff.left, left - 2);
    staff.right = Math.min(staff.right, right + 2);
  }
  const { bars, columns } = findBars(ink, width, height, staff);
  const numbers = readNumbers(ink, width, height, staff, bars, blobsOn(ink, width, height, staff, columns), dark, debug)
    .filter((n) => !dark || (n.x >= staff.left && n.x <= staff.right));
  // A dark fretboard, shelf or mixer grid alone is not evidence of tablature.
  if (dark && numbers.length < 2) return null;
  return { staff, bars, numbers, highlight: findHighlight(image, ink, staff, dark) };
}
