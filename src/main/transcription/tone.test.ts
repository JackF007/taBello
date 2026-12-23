import { describe, expect, it } from 'vitest';
import { validTone } from '../../shared/tone';
import { estimateTone } from './tone';

const rate = 22050;
const notes = Array.from({ length: 60 }, (_, i) => ({ start: i / 5, duration: 0.18, pitch: 57, velocity: 0.8 }));
const wave = (hz: number) => Float32Array.from({ length: 12 * rate }, (_, i) => 0.4 * Math.sin(2 * Math.PI * hz * i / rate));

describe('recorded tone', () => {
  it('distinguishes bright from dark attacks and limits the work per song', () => {
    const dark = estimateTone(wave(220), rate, notes)!;
    const bright = estimateTone(wave(2200), rate, notes)!;
    expect(validTone(bright)).toBe(true);
    expect(bright.windows).toBe(48);
    expect(bright.balanceDb - dark.balanceDb).toBeGreaterThan(18);
  });

  it('rejects silence, a single strum, and corrupt profiles', () => {
    expect(estimateTone(wave(0), rate, notes)).toBeUndefined();
    expect(estimateTone(wave(220), rate, notes.map((n) => ({ ...n, start: 0 })))).toBeUndefined();
    expect(validTone({ balanceDb: NaN, windows: 5 })).toBe(false);
    expect(validTone({ balanceDb: 0, windows: 500 })).toBe(false);
  });
});
