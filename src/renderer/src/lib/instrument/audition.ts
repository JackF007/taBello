// Short local pluck for the fret picker, also available in Original mode.
export function audition(context: AudioContext, pitch: number, tone: number) {
  void context.resume();
  const t = context.currentTime;
  const frequency = 440 * 2 ** ((pitch - 69) / 12);
  for (const h of [1, 2, 3, 4, 6, 8]) {
    if (frequency * h >= context.sampleRate / 2) break;
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.value = frequency * h;
    const level = h === 1 ? 0.13 : (0.18 * tone) / h;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(level, t + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.6 / Math.sqrt(h));
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(t);
    oscillator.stop(t + 1.65);
  }
}
