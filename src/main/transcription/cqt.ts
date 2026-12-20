// TabCNN's input is a constant-Q transform at 22,050 Hz, from C1 through
// eight octaves at two bins per semitone. Reuse 24 Hann kernels by halving
// the sampling rate (with anti-alias filtering) for each lower octave.
export const BINS = 192;
export const HOP = 512;
const kernels = Array.from({ length: 24 }, (_, i) => {
  const f = (440 * 2 ** ((24 - 69) / 12 + 7 + i / 24)) / 22050;
  const n = Math.round(1 / (f * Math.tanh(Math.LN2 / 24)));
  const real = new Float32Array(n);
  const imag = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    const w = (1 - Math.cos((2 * Math.PI * j) / n)) / Math.sqrt(n);
    real[j] = w * Math.cos(2 * Math.PI * j * f);
    imag[j] = w * Math.sin(2 * Math.PI * j * f);
  }
  return { n, real, imag };
});

const taps = Float32Array.from({ length: 31 }, (_, i) => {
  const x = i - 15;
  return (x === 0 ? 0.5 : Math.sin((Math.PI * x) / 2) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 15));
});

function half(a: Float32Array) {
  const b = new Float32Array(a.length >> 1);
  for (let i = 0; i < b.length; i++) {
    let v = a[i * 2] * 0.5;
    for (let j = 0; j < 15; j += 2) v += taps[j] * ((a[i * 2 + j - 15] ?? 0) + (a[i * 2 + 15 - j] ?? 0));
    b[i] = v;
  }
  return b;
}

export function cqt(audio: Float32Array) {
  const times = 1 + Math.floor(audio.length / HOP);
  const c = new Float32Array(times * BINS);
  let max = 1e-5;
  for (let octave = 7; octave >= 0; octave--) {
    const div = 1 << (7 - octave);
    if (octave < 7) audio = half(audio);
    for (let p = 0; p < 24; p++) {
      const { n, real, imag } = kernels[p];
      for (let t = 0; t < times; t++) {
        const start = t * (HOP / div) - (n >> 1);
        let r = 0, i = 0;
        const to = Math.min(n, audio.length - start);
        for (let j = Math.max(0, -start); j < to; j++) {
          r += audio[start + j] * real[j];
          i += audio[start + j] * imag[j];
        }
        const v = Math.sqrt((r * r + i * i) * div);
        c[t * BINS + 24 * octave + p] = v;
        max = Math.max(max, v);
      }
    }
  }
  // 80 dB below the clip peak maps to zero. A silent clip stays silent.
  if (max > 1e-5) {
    for (let i = 0; i < c.length; i++) c[i] = Math.max(0, 1 + Math.log10(Math.max(1e-5, c[i]) / max) / 4);
  } else c.fill(0);
  return c;
}
