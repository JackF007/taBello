import { describe, expect, it } from 'vitest';
import { dimensions } from './model';

describe('instrument scale and string layout', () => {
  for (const [instrument, count] of [['guitar', 6], ['bass', 4], ['bass', 5], ['ukulele', 4]] as const) {
    it(`places the octave at half the scale and keeps all ${count} ${instrument} strings on the neck`, () => {
      const { scale, width, lane, wire, frets } = dimensions(instrument, count);
      expect(wire(0)).toBe(0);
      expect(wire(12)).toBeCloseTo(scale / 2);
      for (let n = 1; n <= frets; n++) expect(wire(n)).toBeGreaterThan(wire(n - 1));
      for (let i = 0; i < count; i++) {
        expect(Math.abs(lane(i))).toBeLessThan(width / 2);
        expect(lane(i)).toBeCloseTo(-lane(count - 1 - i));
      }
    });
  }
});
