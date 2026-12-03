import { useEffect } from 'react';
import { tabello } from '@/lib/api';

// TaBello's menu music (scripts/generate-menu-music.ts), as in a game: it loops softly on the
// pages without a song and fades out while a song is transcribed or open, so it never plays over
// one. Web Audio loops the file without a gap, which an <audio> element does not.

const URL = 'sounds/menu-music.ogg';
const DEFAULT_VOLUME = 0.35;
const FADE_IN = 2;
const FADE_OUT = 1.2;

let enabled = false;
let wanted = false;
let volume = DEFAULT_VOLUME;
let playing = false;
let context: AudioContext | null = null;
let buffer: Promise<AudioBuffer> | null = null;
let active: { source: AudioBufferSourceNode; gain: GainNode } | null = null;
const listeners = new Set<(isPlaying: boolean) => void>();

/** For the end-to-end tests and Header equalizer: whether the music is playing. */
function mark(isPlaying: boolean): void {
  playing = isPlaying;
  document.documentElement.dataset.music = isPlaying ? 'playing' : 'stopped';
  for (const listener of listeners) listener(isPlaying);
}

export function isMenuMusicPlaying(): boolean {
  return playing;
}

export function subscribeMenuMusic(listener: (isPlaying: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

async function start(): Promise<void> {
  if (active) return;
  context ??= new AudioContext();
  buffer ??= fetch(URL)
    .then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    })
    .then((data) => context!.decodeAudioData(data))
    .catch((err) => {
      // Never cache a rejected load permanently.
      buffer = null;
      throw err;
    });
  const audio = await buffer;
  // The page or preference may have changed while the file was loading.
  if (!enabled || !wanted || active || volume <= 0) return;
  await context.resume();
  const source = context.createBufferSource();
  const gain = context.createGain();
  source.buffer = audio;
  source.loop = true;
  source.connect(gain);
  gain.connect(context.destination);
  const now = context.currentTime;
  gain.gain.setValueAtTime(0, now);
  gain.gain.linearRampToValueAtTime(volume, now + FADE_IN);
  source.start();
  active = { source, gain };
  mark(true);
}

function stop(): void {
  if (!context || !active) return;
  // Give each source its own GainNode so a quick stop→start never overlaps on a shared gain.
  const fading = active;
  active = null;
  const now = context.currentTime;
  fading.gain.gain.cancelScheduledValues(now);
  fading.gain.gain.setValueAtTime(fading.gain.gain.value, now);
  fading.gain.gain.linearRampToValueAtTime(0, now + FADE_OUT);
  fading.source.onended = () => {
    fading.source.disconnect();
    fading.gain.disconnect();
  };
  fading.source.stop(now + FADE_OUT);
  mark(false);
}

function update(): void {
  if (enabled && wanted && volume > 0) {
    // A sound that cannot play (no audio device) is no reason to complain.
    start().catch(() => mark(false));
  } else {
    stop();
  }
}

/** Turns the music on or off (the "Music" preference). */
export function setMusicEnabled(on: boolean): void {
  enabled = on;
  update();
}

/** Adjusts the menu music volume (0..1) live. */
export function setMusicVolume(next: number): void {
  volume = Math.min(1, Math.max(0, next));
  if (context && active) {
    if (volume <= 0) {
      stop();
      return;
    }
    const now = context.currentTime;
    active.gain.gain.cancelScheduledValues(now);
    active.gain.gain.setValueAtTime(active.gain.gain.value, now);
    active.gain.gain.linearRampToValueAtTime(volume, now + 0.15);
  } else {
    update();
  }
}

/** At startup: the music plays unless the user turned it off. */
export async function initMusic(): Promise<void> {
  mark(false);
  if (!tabello) return;
  try {
    const prefs = await tabello.getPreferences();
    volume = prefs.musicVolume;
    setMusicEnabled(prefs.music);
  } catch {
    // Without preferences, silence.
  }
}

/** Each page says whether the music fits it: yes in the menus, no with a song. */
export function useMenuMusic(fits: boolean): void {
  useEffect(() => {
    wanted = fits;
    update();
  }, [fits]);
}
