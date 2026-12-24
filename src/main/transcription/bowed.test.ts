import { describe, expect, it } from 'vitest';
import type { NoteEvent } from '../../shared/ipc';
import { isBowed, splitBowed } from './bowed';

const RATE = 22050;

/** A note with two harmonics: plucked (loudest at once, dying away) or bowed (swelling in over 200 ms). */
function render(audio: Float32Array, note: NoteEvent, bowed: boolean): void {
  const f0 = 440 * 2 ** ((note.pitch - 69) / 12);
  const from = Math.round(note.start * RATE);
  const length = Math.round(note.duration * RATE);
  for (let i = 0; i < length && from + i < audio.length; i++) {
    const t = i / RATE;
    const gain = bowed ? Math.min(1, t / 0.2) * 0.3 : Math.min(1, t / 0.003) * 0.5 * Math.exp(-t * 3);
    audio[from + i] += gain * (Math.sin(2 * Math.PI * f0 * t) + 0.4 * Math.sin(4 * Math.PI * f0 * t));
  }
}

function piece(kinds: boolean[]): { audio: Float32Array; notes: NoteEvent[] } {
  const notes = kinds.map((_, i) => ({ start: 0.2 + i * 0.6, duration: 0.5, pitch: 60 + (i % 12), velocity: 0.7 }));
  const audio = new Float32Array(Math.ceil((notes.length * 0.6 + 0.5) * RATE));
  notes.forEach((note, i) => render(audio, note, kinds[i]));
  return { audio, notes };
}

describe('bowed notes', () => {
  it('tells a swelling note from a plucked one', () => {
    const { audio, notes } = piece([false, true]);
    expect(isBowed(audio, RATE, notes[0])).toBe(false);
    expect(isBowed(audio, RATE, notes[1])).toBe(true);
  });

  it('takes the bowed notes of a duet apart', () => {
    const kinds = Array.from({ length: 60 }, (_, i) => i % 2 === 1);
    const { audio, notes } = piece(kinds);
    const { plucked, bowed } = splitBowed(audio, RATE, notes);
    expect(bowed).toHaveLength(30);
    expect(plucked).toHaveLength(30);
    expect(bowed.every((n) => kinds[notes.indexOf(n)])).toBe(true);
  });

  it('leaves a guitar alone when only a few notes look bowed (false alarms)', () => {
    const kinds = Array.from({ length: 60 }, (_, i) => i === 7 || i === 30);
    const { audio, notes } = piece(kinds);
    const { plucked, bowed } = splitBowed(audio, RATE, notes);
    expect(bowed).toEqual([]);
    expect(plucked).toEqual(notes);
  });
});

it('does not turn swells below open G3 into a violin part', () => {
  const { audio, notes } = piece(Array.from({ length: 60 }, () => false));
  audio.fill(0);
  notes.forEach((note, i) => {
    note.pitch = 40 + i % 12;
    render(audio, note, i % 2 === 0);
  });
  expect(splitBowed(audio, RATE, notes, true).plucked).toBe(notes);
});

it('keeps isolated swells, chord attacks and a solo line in the guitar score', () => {
  const { audio, notes } = piece(Array.from({ length: 60 }, () => true));
  expect(splitBowed(audio, RATE, notes).bowed).toEqual([]);
  const chords = notes.flatMap(n => [n, { ...n, pitch: 45 }]);
  expect(splitBowed(audio, RATE, chords).plucked).toBe(chords);
  const sparse = notes.filter((_, i) => i % 15 === 0);
  expect(splitBowed(audio, RATE, sparse, true).bowed).toEqual([]);
});

it('allows a short duet only on request without losing or duplicating notes', () => {
  const { audio, notes } = piece([true, false, true, false, true, false, true, false]);
  expect(splitBowed(audio, RATE, notes).bowed).toEqual([]);
  const { plucked, bowed } = splitBowed(audio, RATE, notes, true);
  expect(bowed.length).toBe(4);
  expect([...plucked, ...bowed].sort((a,b) => a.start - b.start)).toEqual(notes);
});
