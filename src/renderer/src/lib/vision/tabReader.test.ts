import { describe, expect, it } from 'vitest';
import { GLYPH_TEMPLATES } from './tabGlyphs';
import { GLYPH_SIZE, readTabFrame, type RgbaImage, type TabFrame } from './tabReader';
import { followTab } from './tabTimeline';

/**
 * Draws a tab like a lesson video shows one: six lines on paper, bar lines, numbers on the strings
 * (from the reader's own glyphs, scaled), stems down to the rhythm, a tinted bar being played.
 */
function drawTab(bars: { line: number; fret: number | 'X'; at: number }[][], highlighted: number | null, width = 960, height = 220): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  const spacing = 18;
  const top = 60;
  const left = 40;
  const right = width - 20;
  const set = (x: number, y: number, v: number, tint = false) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 4;
    data[i] = v;
    data[i + 1] = tint && v > 200 ? v - 12 : v;
    data[i + 2] = tint && v > 200 ? v - 40 : v;
    data[i + 3] = 255;
  };
  const barWidth = (right - left) / bars.length;
  const tinted = (x: number) => highlighted !== null && x > left + highlighted * barWidth && x < left + (highlighted + 1) * barWidth;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, 245, y > top - 15 && y < top + 5 * spacing + 15 && tinted(x));
  for (let l = 0; l < 6; l++) for (let x = left; x <= right; x++) set(x, top + l * spacing, 150, tinted(x));
  for (let b = 0; b <= bars.length; b++) for (let y = top; y <= top + 5 * spacing; y++) set(Math.round(left + b * barWidth), y, 60);
  const glyph = (char: string) => GLYPH_TEMPLATES.find((t) => t.char === char)!;
  bars.forEach((notes, b) => {
    for (const { line, fret, at } of notes) {
      const text = String(fret);
      const cx = Math.round(left + (b + at) * barWidth);
      const cy = top + line * spacing;
      const h = 13;
      const chars = [...text].map(glyph);
      const widths = chars.map((c) => Math.round(c.aspect * h));
      let x0 = cx - Math.round((widths.reduce((a, w) => a + w + 1, 0) - 1) / 2);
      // The paper behind the number hides its line.
      for (let y = cy - 8; y <= cy + 8; y++) for (let x = x0 - 2; x <= x0 + widths.reduce((a, w) => a + w + 1, 0); x++) set(x, y, 245, tinted(x));
      chars.forEach((c, k) => {
        // The template is a zero-mean vector: its positive values are the ink.
        const max = Math.max(...c.data);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < widths[k]; x++) {
            const tx = Math.floor((x / widths[k]) * c.aspect * (GLYPH_SIZE - 2) + (GLYPH_SIZE - c.aspect * (GLYPH_SIZE - 2)) / 2);
            const ty = Math.floor((y / h) * (GLYPH_SIZE - 2) + 1);
            const v = c.data[ty * GLYPH_SIZE + tx];
            if (v > max * 0.25) set(x0 + x, cy - Math.floor(h / 2) + y, 20);
          }
        }
        x0 += widths[k] + 1;
      });
      // A stem from the lowest number down to the rhythm under the staff.
      for (let y = cy + 9; y < top + 5 * spacing + 30; y++) set(cx, y, 90);
    }
  });
  return { width, height, data };
}

const columnsOf = (frame: TabFrame) => frame.numbers.map((n) => `${n.line}:${n.fret ?? 'x'}`).sort();

describe('readTabFrame', () => {
  const bars = [
    [
      { line: 0, fret: 1, at: 0.2 },
      { line: 2, fret: 3, at: 0.2 },
      { line: 3, fret: 0, at: 0.2 },
      { line: 1, fret: 5, at: 0.6 },
    ],
    [
      { line: 5, fret: 3, at: 0.25 },
      { line: 4, fret: 12, at: 0.6 },
    ],
    [
      { line: 2, fret: 'X' as const, at: 0.3 },
      { line: 3, fret: 7, at: 0.7 },
    ],
  ];

  it('finds the lines, the bars and the numbers on each string', () => {
    const frame = readTabFrame(drawTab(bars, null))!;
    expect(frame).not.toBeNull();
    expect(frame.staff.lines.map(Math.round)).toEqual([60, 78, 96, 114, 132, 150]);
    expect(frame.bars).toHaveLength(4);
    expect(columnsOf(frame)).toEqual(['0:1', '1:5', '2:3', '2:x', '3:0', '3:7', '4:12', '5:3']);
    expect(frame.highlight).toBeNull();
  });

  it('reads a dark player with dim rules and a tinted bar, and rejects an empty grid', () => {
    const invert = (img: RgbaImage) => {
      for (let i = 0; i < img.data.length; i++) {
        if (i % 4 !== 3) img.data[i] = img.data[i] === 150 ? 34 : 255 - img.data[i];
      }
      return img;
    };
    const frame = readTabFrame(invert(drawTab(bars, 1)))!;
    expect(columnsOf(frame)).toEqual(['0:1', '1:5', '2:3', '2:x', '3:0', '3:7', '4:12', '5:3']);
    expect(frame.highlight?.[0]).toBeCloseTo(frame.bars[1], -1);
    expect(readTabFrame(invert(drawTab([[], [], []], null)))).toBeNull();
    const covered = invert(drawTab(bars, null));
    for (let y = 0; y < covered.height; y++) {
      covered.data.fill(120, (y * covered.width + 720) * 4, (y + 1) * covered.width * 4);
    }
    const partial = readTabFrame(covered)!;
    expect(partial.staff.right).toBeLessThan(725);
    expect(partial.highlight).toBeNull();
  });

  it('finds the bar being played', () => {
    const frame = readTabFrame(drawTab(bars, 1))!;
    const [from, to] = frame.highlight!;
    expect(from).toBeGreaterThan(frame.bars[1] - 3);
    expect(to).toBeLessThan(frame.bars[2] + 3);
  });

  it('finds a subtle cream/beige bar highlight like Guitar Pro videos', () => {
    const img = drawTab(bars, 1);
    // Replace the synthetic tint with a subtle warm beige (242, 233, 225 on 245, 245, 245).
    for (let i = 0; i < img.data.length; i += 4) {
      if (img.data[i] === 245 && img.data[i + 2] < 240) {
        img.data[i] = 242;
        img.data[i + 1] = 233;
        img.data[i + 2] = 225;
      }
    }
    const frame = readTabFrame(img)!;
    expect(frame.highlight).not.toBeNull();
    const [from, to] = frame.highlight!;
    expect(from).toBeGreaterThan(frame.bars[1] - 5);
    expect(to).toBeLessThan(frame.bars[2] + 5);
  });

  it('reads a high-resolution (1080p) tab with thicker staff and bar lines', () => {
    const width = 1920;
    const height = 360;
    const data = new Uint8ClampedArray(width * height * 4);
    const spacing = 30;
    const top = 110;
    const left = 60;
    const right = width - 40;
    const set = (x: number, y: number, v: number, tint = false) => {
      if (x < 0 || y < 0 || x >= width || y >= height) return;
      const i = (y * width + x) * 4;
      data[i] = tint && v > 200 ? 242 : v;
      data[i + 1] = tint && v > 200 ? 232 : v;
      data[i + 2] = tint && v > 200 ? 223 : v;
      data[i + 3] = 255;
    };
    const barWidth = (right - left) / bars.length;
    const tinted = (x: number) => x > left + barWidth && x < left + 2 * barWidth;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) set(x, y, 245, y > top - 40 && y < top + 5 * spacing + 25 && tinted(x));
    // 4px thick staff lines, as seen in 1080p video captures.
    for (let l = 0; l < 6; l++) for (let dy = 0; dy < 4; dy++) for (let x = left; x <= right; x++) set(x, top + l * spacing + dy, 150, tinted(x));
    // 4px thick bar lines.
    for (let b = 0; b <= bars.length; b++) {
      const bx = Math.round(left + b * barWidth);
      for (let dx = 0; dx < 4; dx++) for (let y = top; y <= top + 5 * spacing + 3; y++) set(bx + dx, y, 60);
    }
    const glyph = (char: string) => GLYPH_TEMPLATES.find((t) => t.char === char)!;
    bars.forEach((notes, b) => {
      for (const { line, fret, at } of notes) {
        const text = String(fret);
        const cx = Math.round(left + (b + at) * barWidth);
        const cy = top + line * spacing + 1;
        const h = 22;
        const chars = [...text].map(glyph);
        const widths = chars.map((c) => Math.round(c.aspect * h));
        let x0 = cx - Math.round((widths.reduce((a, w) => a + w + 2, 0) - 2) / 2);
        for (let y = cy - 13; y <= cy + 13; y++) for (let x = x0 - 3; x <= x0 + widths.reduce((a, w) => a + w + 2, 0) + 1; x++) set(x, y, 245, tinted(x));
        chars.forEach((c, k) => {
          const max = Math.max(...c.data);
          for (let y = 0; y < h; y++) {
            for (let x = 0; x < widths[k]; x++) {
              const tx = Math.floor((x / widths[k]) * c.aspect * (GLYPH_SIZE - 2) + (GLYPH_SIZE - c.aspect * (GLYPH_SIZE - 2)) / 2);
              const ty = Math.floor((y / h) * (GLYPH_SIZE - 2) + 1);
              if (c.data[ty * GLYPH_SIZE + tx] > max * 0.25) set(x0 + x, cy - Math.floor(h / 2) + y, 20);
            }
          }
          x0 += widths[k] + 2;
        });
      }
    });
    const frame = readTabFrame({ width, height, data })!;
    expect(frame).not.toBeNull();
    expect(frame.bars).toHaveLength(4);
    expect(frame.highlight).not.toBeNull();
    expect(columnsOf(frame)).toEqual(['0:1', '1:5', '2:3', '2:x', '3:0', '3:7', '4:12', '5:3']);
  });

  it('finds no tab in a picture without one', () => {
    const blank: RgbaImage = { width: 320, height: 200, data: new Uint8ClampedArray(320 * 200 * 4).fill(120) };
    expect(readTabFrame(blank)).toBeNull();
  });
});

describe('followTab', () => {
  it('times each bar by when it lit up, and joins its readings', () => {
    const bars = [0, 1, 2, 3, 4].map((b) => [{ line: 1, fret: b + 1, at: 0.4 }, { line: 4, fret: 2, at: 0.7 }]);
    // Two seconds a bar, a frame every half second.
    const samples = Array.from({ length: 20 }, (_, k) => ({ time: k * 0.5, frame: readTabFrame(drawTab(bars, Math.min(4, Math.floor(k / 4)))) }));
    const tab = followTab(samples, 6)!;
    expect(tab.bars.map((b) => b.start)).toEqual([0, 2, 4, 6, 8]);
    expect(tab.bars.slice(0, 4).every((b) => b.end - b.start === 2)).toBe(true);
    expect(tab.bars.map((b) => b.columns.map((c) => c.notes.map((n) => n.fret).join()).join('|'))).toEqual(['1|2', '2|2', '3|2', '4|2', '5|2']);
  });

  it('joins a scrolling bar with its own continuation instead of merging it into the previous bar', () => {
    const page1 = [
      [{ line: 0, fret: 1, at: 0.3 }],
      [{ line: 1, fret: 6, at: 0.3 }, { line: 2, fret: 8, at: 0.7 }],
      [{ line: 0, fret: 3, at: 0.2 }, { line: 2, fret: 5, at: 0.6 }],
    ];
    const page2 = [
      [{ line: 0, fret: 3, at: 0.2 }, { line: 2, fret: 5, at: 0.6 }],
      [{ line: 3, fret: 2, at: 0.4 }],
      [{ line: 4, fret: 7, at: 0.5 }],
    ];
    // Bar 1 (0..4s), Bar 2 (4..8s), Bar 3 split by scroll (8..9.5s on page 1 + 9.5..12s on page 2), Bar 4 (12..16s), Bar 5 (16..20s).
    const samples = Array.from({ length: 40 }, (_, k) => {
      const time = k * 0.5;
      const frame =
        time < 4 ? readTabFrame(drawTab(page1, 0))
        : time < 8 ? readTabFrame(drawTab(page1, 1))
        : time < 9.5 ? readTabFrame(drawTab(page1, 2))
        : time < 12 ? readTabFrame(drawTab(page2, 0))
        : time < 16 ? readTabFrame(drawTab(page2, 1))
        : readTabFrame(drawTab(page2, 2));
      return { time, frame };
    });
    const tab = followTab(samples, 6)!;
    expect(tab.bars).toHaveLength(5);
    expect(tab.bars.map((b) => b.start)).toEqual([0, 4, 8, 12, 16]);
    expect(tab.bars[1].columns.map((c) => c.notes[0].fret)).toEqual([6, 8]);
    expect(tab.bars[2].columns.map((c) => c.notes[0].fret)).toEqual([3, 5]);
  });

  it('finds nothing in a video without a highlighted tab', () => {
    expect(followTab([{ time: 0, frame: null }, { time: 0.5, frame: null }], 6)).toBeNull();
  });
});

it('keeps a short adjacent measure even if it repeats the same chord', () => {
  const samples = [];
  let time = 0;
  for (const [i, frames] of [8, 8, 3, 8, 8].entries()) {
    const left = 20 + i * 120;
    const frame: TabFrame = {
      staff: { lines: [20, 29, 38, 47, 56, 65], spacing: 9, left: 20, right: 620 },
      bars: [20, 140, 260, 380, 500, 620],
      highlight: [left, left + 120],
      numbers: [{ x: left + 18, line: 2, fret: 3, tied: false }],
    };
    for (let k = 0; k < frames; k++, time += 0.5) samples.push({ frame, time });
  }
  expect(followTab(samples, 6)?.bars.map((bar) => bar.start)).toEqual([0, 4, 8, 9.5, 13.5]);
});

it('rejects a tall rest across the middle of a compact tab while keeping an adjacent fret', () => {
  const width = 400, height = 100;
  const data = new Uint8ClampedArray(width * height * 4).fill(245);
  const ink = (x: number, y: number, v: number) => data.fill(v, (y * width + x) * 4, (y * width + x) * 4 + 3);
  for (let l = 0; l < 6; l++) for (let x = 5; x < 395; x++) ink(x, 20 + 9 * l, 170);
  for (const [x, y, glyph] of [
    [90, 34, [' ##  #', '### ##', '##### ', ' ## # ', '    # ', '   #  ', '   #  ', '  ##  ', '  #   ', '  #   ']],
    [180, 34, ['  # ', ' ## ', '# # ', '  # ', '  # ', '  # ', '  # ', ' ###']],
  ] as const) {
    glyph.forEach((row, i) => [...row].forEach((ch, j) => ink(x + j, y + i, ch === '#' ? 10 : 245)));
  }
  const frame = readTabFrame({ data, width, height })!;
  expect(frame.numbers.some((n) => n.x < 140)).toBe(false);
  expect(frame.numbers.some((n) => n.x > 175 && n.line === 2)).toBe(true);
});
