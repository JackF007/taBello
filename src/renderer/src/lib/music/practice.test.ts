import { describe, expect, it } from 'vitest';
import { adjacentAttack, fretWindow, loopRange, trainingRate } from './practice';

describe('practice controls', () => {
  it('keeps a position steady and includes ringing and high frets', () => {
    expect(fretWindow(22, 0, [{ fret: 5 }])).toEqual(fretWindow(22, 0, [{ fret: 8 }]));
    expect(fretWindow(22, 2, [{ fret: 2 }, { fret: 22 }])).toEqual({ start: 14, end: 22 });
    const chord = fretWindow(19, 0, [{ fret: 3 }, { fret: 13 }]);
    expect(chord.start).toBeLessThan(3);
    expect(chord.end).toBeGreaterThanOrEqual(13);
    expect(fretWindow(12, 0, [])).toEqual({ start: 0, end: 8 });
  });

  it('keeps musical ticks across playback speeds and rejects reversed or tiny loops', () => {
    const start = { tick: 480, ratio: 0.1 };
    expect(loopRange(start, { tick: 1440, ratio: 0.3 })).toEqual({ startTick: 480, endTick: 1440 });
    for (const tick of [0, 480, 481, NaN]) expect(loopRange(start, { tick, ratio: 0 })).toBeNull();
  });
});

it('practises only notes inside the phrase, including its start and excluding its end', () => {
  const attacks = [0, 480, 960, 1200].map((tick) => ({ tick, notes: [] }));
  const phrase = { startTick: 480, endTick: 1200 };
  expect(adjacentAttack(attacks, 960, 1, phrase)?.tick).toBe(480);
  expect(adjacentAttack(attacks, 480, -1, phrase)?.tick).toBe(960);
  expect(adjacentAttack(attacks, 480, 1)?.tick).toBe(960);
  expect(adjacentAttack(attacks, 1200, 1)).toBeNull();
  expect(adjacentAttack(attacks, 0, -1)).toBeNull();
  expect(adjacentAttack([], 0, 1, phrase)).toBeNull();
});

it('starts at the chosen slow speed and stops accelerating at full tempo', () => {
  expect(trainingRate(1, true)).toBe(0.6);
  expect(trainingRate(0.4, true)).toBe(0.4);
  expect(trainingRate(0.6)).toBe(0.65);
  expect(trainingRate(0.95)).toBe(1);
  expect(trainingRate(1)).toBe(1);
});
