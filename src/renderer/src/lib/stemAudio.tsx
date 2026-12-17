// The saved audio of a track (a part of the separated recording), played with the score; the video
// follows it, muted.
import { useEffect, useState } from 'react';
import { projectStemUrl, type TrackInfo } from '../../../shared/ipc';
import { PART_NAMES } from '../../../shared/instruments';

/**
 * While a track plays alone, the video follows it, muted: the picture stays with the music heard.
 */
function useVideoFollows(video: HTMLMediaElement | null, audio: HTMLMediaElement | null): void {
  useEffect(() => {
    if (!video || !audio || !(video instanceof HTMLVideoElement)) return;
    const wasMuted = video.muted;
    const align = () => {
      if (Math.abs(video.currentTime - audio.currentTime) > 0.15) video.currentTime = audio.currentTime;
    };
    const onPlay = () => {
      video.muted = true;
      align();
      void video.play().catch(() => undefined);
    };
    const onPause = () => {
      video.pause();
      video.muted = wasMuted;
    };
    const onRate = () => (video.playbackRate = audio.playbackRate);
    audio.addEventListener('play', onPlay);
    audio.addEventListener('pause', onPause);
    audio.addEventListener('seeked', align);
    audio.addEventListener('timeupdate', align);
    audio.addEventListener('ratechange', onRate);
    return () => {
      audio.removeEventListener('play', onPlay);
      audio.removeEventListener('pause', onPause);
      audio.removeEventListener('seeked', align);
      audio.removeEventListener('timeupdate', align);
      audio.removeEventListener('ratechange', onRate);
      video.muted = wasMuted;
    };
  }, [video, audio]);
}

/** The saved audio of one part, hidden: the player's Track button plays it. */
export function useStemAudio(projectId: string, track: TrackInfo | undefined, video: HTMLMediaElement | null) {
  const [element, setElement] = useState<HTMLAudioElement | null>(null);
  useVideoFollows(video, element);
  const audio =
    track?.audio && track.id !== 'bowed' ? (
      <audio key={track.id} ref={setElement} src={projectStemUrl(projectId, track.id)} preload="auto" className="hidden" aria-label={`${PART_NAMES[track.id]} track`} />
    ) : null;
  return { audio, element: audio ? element : null };
}

