import * as T from 'three';
import { describe, expect, it } from 'vitest';
import { dimensions } from './model';
import { bendAt, lateral, stringBank } from './strings';
import { grip } from './hands';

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


it('follows a two-semitone bend and its release in score time', () => {
  const note = { string: 3, fret: 7, tick: 480, duration: 960, bend: [{ offset: 0, value: 0 }, { offset: 30, value: 4 }, { offset: 60, value: 0 }] };
  expect([480,720,960,1200,1440].map(t => bendAt(note,t))).toEqual([0,1,2,1,0]);
});

it('fixes the capo and bridge, with no wave behind the pressed fret', () => {
  for (const phase of [0, 0.5, 1]) {
    const y = (x: number) => lateral(x, 4, 14, 64, 0.6, 0.2, phase);
    expect(y(4)).toBe(0);
    expect(y(9)).toBeCloseTo(0.3);
    expect(y(14)).toBeCloseTo(0.6);
    expect(y(39)).toBeCloseTo(0.3 + 0.2 * Math.cos(phase));
    expect(y(64)).toBe(0);
  }
});

it('respects capo, open strings and the maximum reach of the fretting hand', () => {
  const shape = [{ fret: 2, string: 0 }, { fret: 5, string: 2 }, { fret: 3, string: 4 }, { fret: 15, string: 5 }];
  expect(grip(shape, 2).filter(Boolean)).toEqual([shape[2], shape[1]]);
  expect(grip(shape.slice(0, 1), 2).filter(Boolean)).toEqual([]);
});

it('stops animating at rest, ignores tied attacks and keeps the bend on pause', () => {
  const strings = stringBank(new T.Group(), 'guitar', 6, 0);
  const note = { string: 4, fret: 7, tick: 480, duration: 480, bend: [{ offset: 0, value: 0 }, { offset: 60, value: 4 }] };
  const colors = ['#abcdef'];
  strings.update([note], true, colors);
  const line = strings.bank[4];
  const attack = line.started;
  expect(Number.isFinite(attack)).toBe(true);
  expect(strings.draw([note], 720, attack + 50, true, false)).toBe(true);
  expect(line.shift).toBeCloseTo(-0.32);
  const tie = { ...note, tick: 960, ringing: true };
  strings.update([tie], true, colors);
  expect(line.started).toBe(attack);
  strings.update([note], false, colors);
  expect(strings.draw([note], 720, attack + 150, false, false)).toBe(false);
  expect(line.shift).toBeCloseTo(-0.32);
  strings.update([], false, colors);
  expect(strings.draw([], 0, attack + 200, false, false)).toBe(false);
  expect(line.shift).toBe(0);
  expect(line.material.emissiveIntensity).toBe(0);
});
