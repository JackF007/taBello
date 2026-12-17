// separateParts with stand-in ONNX sessions of both export layouts: each part's waveform is the mix
// scaled by (part index + 1) / 10, and the spectrogram branch is silent.
import { describe, expect, it, vi } from 'vitest';

const SEGMENT = Math.floor(7.8 * 44100);
const fake = vi.hoisted(() => ({ layout: 'split' as 'split' | 'interleaved', stems: 6 }));

vi.mock('onnxruntime-web', () => {
  class Tensor {
    constructor(
      readonly type: string,
      readonly data: Float32Array,
      readonly dims: number[],
    ) {}
    dispose(): void {}
  }
  const waveOf = (audio: Float32Array, stems: number) => {
    const out = new Float32Array(stems * audio.length);
    for (let s = 0; s < stems; s++) for (let i = 0; i < audio.length; i++) out[s * audio.length + i] = ((s + 1) / 10) * audio[i];
    return new Tensor('float32', out, [1, stems, 2, audio.length / 2]);
  };
  return {
    Tensor,
    env: { wasm: {}, logLevel: 'error' },
    InferenceSession: {
      create: async () => {
        const split = fake.layout === 'split';
        return {
          inputNames: split ? ['spec_real', 'spec_imag', 'audio'] : ['input', 'onnx::ReduceMean_1'],
          outputNames: split ? ['out_spec_real', 'out_spec_imag', 'out_wave'] : ['output', '5073'],
          release: async () => undefined,
          run: async (feeds: Record<string, Tensor>) => {
            if (split) {
              const [, channels, freq, time] = feeds.spec_real.dims;
              const zeros = () => new Tensor('float32', new Float32Array(fake.stems * channels * freq * time), [1, fake.stems, channels, freq, time]);
              return { out_spec_real: zeros(), out_spec_imag: zeros(), out_wave: waveOf(feeds.audio.data, fake.stems) };
            }
            const [, channels, freq, time] = feeds['onnx::ReduceMean_1'].dims;
            return {
              output: new Tensor('float32', new Float32Array(fake.stems * channels * freq * time), [1, fake.stems, channels, freq, time]),
              '5073': waveOf(feeds.input.data, fake.stems),
            };
          },
        };
      },
    },
  };
});

const { separateParts } = await import('./demucs');

const mix = Float32Array.from({ length: Math.round(2.4 * SEGMENT) }, (_, i) => Math.sin(i / 50) * 0.5);

async function run(parts: Parameters<typeof separateParts>[2]) {
  const out = new Map<string, Float32Array[]>();
  await separateParts(mix, mix, parts, { modelPath: 'fake.onnx', wasmDir: '.' }, (part, samples) => {
    out.set(part, [...(out.get(part) ?? []), samples]);
  });
  return new Map([...out].map(([part, stretches]) => [part, { stretches, audio: Float32Array.from(stretches.flatMap((s) => [...s])) }]));
}

const maxError = (audio: Float32Array, scale: number) => audio.reduce((max, v, i) => Math.max(max, Math.abs(v - scale * mix[i])), 0);

describe('separateParts', () => {
  for (const layout of ['split', 'interleaved'] as const) {
    it(`reads each part of the ${layout} layout, streamed in stretches`, { timeout: 120_000 }, async () => {
      fake.layout = layout;
      fake.stems = layout === 'split' ? 6 : 4;
      const parts = layout === 'split' ? (['guitar', 'bass', 'piano'] as const) : (['bass', 'other'] as const);
      const out = await run(parts);
      for (const part of parts) {
        const { stretches, audio } = out.get(part)!;
        expect(audio.length).toBe(mix.length);
        // Given out chunk by chunk: never more than a chunk held.
        expect(stretches.length).toBeGreaterThan(2);
        expect(Math.max(...stretches.map((s) => s.length))).toBeLessThanOrEqual(SEGMENT);
        const index = ['drums', 'bass', 'other', 'vocals', 'guitar', 'piano'].indexOf(part);
        expect(maxError(audio, (index + 1) / 10)).toBeLessThan(1e-4);
      }
    });
  }

  it('takes guitar and piano from "other" with a four-part model', { timeout: 120_000 }, async () => {
    fake.layout = 'interleaved';
    fake.stems = 4;
    const out = await run(['guitar']);
    expect(maxError(out.get('guitar')!.audio, 0.3)).toBeLessThan(1e-4);
  });
});
