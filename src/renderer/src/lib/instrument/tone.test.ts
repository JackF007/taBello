import { describe, expect, it, vi } from 'vitest';
import { attachTone, cleanTone } from './tone';

const output = () => ({ sampleRate: 44100, addSamples: vi.fn<(samples: Float32Array) => void>(), resetSamples: vi.fn() });
const block = () => Float32Array.from({ length: 8192 }, (_, i) => i % 2 ? 0 : 0.2 * Math.sin(Math.PI * i * 3000 / 44100));

describe('synth tone', () => {
  it('passes through by default and restores the original output after a source switch', () => {
    const out = output();
    const original = out.addSamples;
    const detach = attachTone(out, () => cleanTone);
    const samples = block();
    out.addSamples(samples);
    expect(samples).toEqual(block());
    expect(original).toHaveBeenCalledOnce();
    detach();
    expect(out.addSamples).toBe(original);
  });

  it('attenuates bright content for a dark target, preserving stereo separation and clearing memory on seek', () => {
    const out = output();
    const reset = out.resetSamples;
    attachTone(out, () => ({ ...cleanTone, targetDb: -15 }));
    const first = block();
    out.addSamples(first);
    const second = block();
    out.addSamples(second);
    expect(Math.max(...second.subarray(7000))).toBeLessThan(0.1);
    expect(second.every((v, i) => i % 2 === 0 || v === 0)).toBe(true);
    out.resetSamples();
    expect(reset).toHaveBeenCalledOnce();
    const next = block();
    out.addSamples(next);
    expect(next).toEqual(first);
  });

  it('keeps driven output finite and in range', () => {
    const out = output();
    attachTone(out, () => ({ trebleDb: 9, drive: 1 }));
    const samples = block().map((x) => 5 * x);
    out.addSamples(samples);
    expect(samples.every((v) => Math.abs(v) <= 1)).toBe(true);
    expect(Math.max(...samples.subarray(7000))).toBeLessThan(0.4);
  });
});
