import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { requireApi, tabello } from '@/lib/api';
import { formatDuration, isVideoFile } from '@/lib/format';
import { projectMediaUrl, type HandVision, type Project } from '../../../../shared/ipc';
import { watchHand } from './handVision';

export type HandVisionState =
  | { state: 'none' } // no video to watch, or it could not be watched: the tab comes from the sound
  | { state: 'watching'; progress: number }
  | { state: 'done'; vision: HandVision; fresh?: boolean };

/**
 * The fretting hand seen in a project's video: watched once, in the background, the first time the
 * project is opened, then kept with the project. It is only a help: where the hand is not seen, or
 * the video cannot be watched at all, the notes are placed from the sound alone, without a warning.
 */
export function useHandVision(project: Project, stringCount = 6, maxFret = 19): HandVisionState {
  const queryClient = useQueryClient();
  const video = project.sourceAvailable && isVideoFile(project.sourceName);
  // Keep usable v4 scans. Retry empty ones once with the dark-theme reader.
  const watched = project.vision && (project.vision.version >= 5 ||
    (project.vision.version === 4 && (project.vision.tab || project.vision.windows.length > 0)) || !video) ? project.vision : null;
  const [state, setState] = useState<HandVisionState>(() =>
    watched ? { state: 'done', vision: watched } : video ? { state: 'watching', progress: 0 } : project.vision ? { state: 'done', vision: project.vision } : { state: 'none' },
  );

  useEffect(() => {
    if (watched || !video) return;
    const controller = new AbortController();
    let completed = false;
    watchHand(projectMediaUrl(project.id), {
      signal: controller.signal,
      stringCount,
      maxFret,
      onProgress: (progress) => {
        if (!controller.signal.aborted) setState({ state: 'watching', progress });
      },
      onInsight: (insight) => {
        if (controller.signal.aborted || insight.kind !== 'scan-progress') return;
        const pct = Math.round(insight.fraction * 100);
        const meta = [
          `${formatDuration(insight.time)} / ${formatDuration(insight.duration)}`,
          insight.tabFrames > 0 ? `${insight.tabFrames} tab` : '',
          insight.handFrames > 0 ? `${insight.handFrames} hand` : '',
        ]
          .filter(Boolean)
          .join(' · ');
        void tabello?.setActivityStatus({
          state: 'active',
          title: project.title,
          stage: 'Watching video',
          detail:
            insight.tabFrames > 0
              ? 'Reading on-screen tablature & tracking finger positions…'
              : 'Scanning video for guitar neck & fretting hand…',
          percent: pct,
          stagePercent: pct,
          meta,
        });
      },
    })
      .then(async (vision) => {
        if (controller.signal.aborted) return;
        completed = true;
        setState({ state: 'done', vision, fresh: true });
        void tabello?.setActivityStatus({
          state: 'done',
          title: project.title,
          stage: 'Video scan complete',
          detail: vision.tab ? 'On-screen tab read' : vision.windows.length ? 'Finger positions found' : 'Using the audio transcription',
          percent: 100,
        });
        await requireApi().saveProjectVision(project.id, vision);
        queryClient.setQueryData<Project>(['project', project.id], (old) => (old ? { ...old, vision } : old));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        void tabello?.setActivityStatus({ state: 'idle', title: '', stage: '', detail: '', percent: 0 });
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          // Not kept: the next time the project opens, the video is watched again.
          console.warn('The hand could not be watched in the video', error);
          setState({ state: 'none' });
        }
      });
    return () => {
      controller.abort();
      if (!completed) void tabello?.setActivityStatus({ state: 'idle', title: '', stage: '', detail: '', percent: 0 });
    };
  }, [project.id, project.title, watched, video, stringCount, maxFret, queryClient]);

  return state;
}
