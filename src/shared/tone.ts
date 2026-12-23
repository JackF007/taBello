/** Energy ratio (dB) of the upper and lower bands of the recorded attacks. */
export interface ToneProfile {
  balanceDb: number;
  windows: number;
}

export function validTone(value: unknown): value is ToneProfile {
  if (!value || typeof value !== 'object') return false;
  const { balanceDb, windows } = value as ToneProfile;
  return Number.isFinite(balanceDb) && Math.abs(balanceDb) <= 60 && Number.isInteger(windows) && windows >= 3 && windows <= 48;
}

/** Complementary one-pole filters at 1 kHz. High = input - low. */
export class Crossover {
  private readonly coefficient: number;
  private memory = 0;

  constructor(sampleRate: number) {
    const g = Math.tan(Math.PI * 1000 / sampleRate);
    this.coefficient = g / (1 + g);
  }

  low(input: number) {
    const change = (input - this.memory) * this.coefficient;
    this.memory += 2 * change;
    return this.memory - change;
  }
}
