import { Crossover } from '../../../../shared/tone';

export interface ToneControls {
  targetDb?: number;
  trebleDb: number;
  drive: number;
}

export const cleanTone: ToneControls = { trebleDb: 0, drive: 0 };

type Output = {
  readonly sampleRate: number;
  addSamples(samples: Float32Array): void;
  resetSamples(): void;
};

/** Process stereo frames before alphaSynth queues them. Measure dry energy over
 * ~0.6s, then glide to the target, limiting the automatic correction to ±9 dB.
 * The two channels share gains but never filter state. */
function processor(rate: number) {
  const channels = [new Crossover(rate), new Crossover(rate)];
  const smooth = 1 - Math.exp(-1 / (0.03 * rate));
  let bass = 0;
  let treble = 0;
  let gain = 1;
  let drive = 0;
  return (samples: Float32Array, controls: ToneControls) => {
    const { targetDb, trebleDb } = controls;
    const active = targetDb !== undefined || trebleDb !== 0 || controls.drive !== 0;
    if (!active && Math.abs(gain - 1) < 1e-5 && drive < 1e-5) return;
    let correction = 0;
    if (targetDb !== undefined && bass + treble > 1e-8) {
      const dry = 10 * Math.log10((treble + 1e-12) / (bass + 1e-12));
      correction = Math.max(-9, Math.min(9, targetDb - dry));
    }
    const target = 10 ** ((correction + trebleDb) / 20);
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < samples.length; i++) {
      if (!(i & 1)) {
        gain += smooth * (target - gain);
        drive += smooth * (controls.drive - drive);
      }
      const low = channels[i & 1].low(samples[i]);
      const high = samples[i] - low;
      lo += low * low;
      hi += high * high;
      const eq = low + high * gain;
      const wet = drive > 1e-5 ? eq * (1 + drive) / (1 + 8 * drive * Math.abs(eq)) : eq;
      samples[i] = Math.min(1, Math.max(-1, wet));
    }
    if (samples.length && (lo + hi) / samples.length > 1e-8) {
      const weight = 1 - Math.exp(-samples.length / (2 * rate * 0.6));
      bass += weight * (lo / samples.length - bass);
      treble += weight * (hi / samples.length - treble);
    }
  };
}

/** Decorate only the public output of the local synth. Never process the media element. */
export function attachTone(output: Output, controls: () => ToneControls) {
  const { addSamples, resetSamples } = output;
  let process = processor(output.sampleRate);
  output.addSamples = (samples) => {
    process(samples, controls());
    addSamples.call(output, samples);
  };
  output.resetSamples = () => {
    process = processor(output.sampleRate);
    resetSamples.call(output);
  };
  return () => {
    output.addSamples = addSamples;
    output.resetSamples = resetSamples;
  };
}
