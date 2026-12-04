import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { requireApi } from '@/lib/api';
import { isVideoFile } from '@/lib/format';
import { projectMediaUrl, type HandVision, type Project } from '../../../../shared/ipc';
import { watchHand } from './handVision';

export type HandVisionState =
  | { state: 'none' } // no video to watch, or it could not be watched: the tab comes from the sound
  | { state: 'watching'; progress: number }
  | { state: 'done'; vision: HandVision };

/**
 * The fretting hand seen in a project's video: watched once, in the background, the first time the
 * project is opened, then kept with the project. It is only a help: where the hand is not seen, or
 * the video cannot be watched at all, the notes are placed from the sound alone, without a warning.
 */
export function useHandVision(project: Project, stringCount = 6, maxFret = 19): HandVisionState {
  const queryClient = useQueryClient();
  const video = project.sourceAvailable && isVideoFile(project.sourceName);
  // Watched before TaBello read tabs in videos: watched again, for the tab.
  const watched = project.vision && (project.vision.version >= 2 || !video) ? project.vision : null;
  const [state, setState] = useState<HandVisionState>(() =>
    watched ? { state: 'done', vision: watched } : video ? { state: 'watching', progress: 0 } : project.vision ? { state: 'done', vision: project.vision } : { state: 'none' },
  );

  useEffect(() => {
    if (watched || !video) return;
    const controller = new AbortController();
    watchHand(projectMediaUrl(project.id), {
      signal: controller.signal,
      stringCount,
      maxFret,
      onProgress: (progress) => {
        if (!controller.signal.aborted) setState({ state: 'watching', progress });
      },
    })
      .then(async (vision) => {
        if (controller.signal.aborted) return;
        setState({ state: 'done', vision });
        await requireApi().saveProjectVision(project.id, vision);
        queryClient.setQueryData<Project>(['project', project.id], (old) => (old ? { ...old, vision } : old));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (!(error instanceof DOMException && error.name === 'AbortError')) {
          // Not kept: the next time the project opens, the video is watched again.
          console.warn('The hand could not be watched in the video', error);
          setState({ state: 'none' });
        }
      });
    return () => controller.abort();
  }, [project.id, watched, video, stringCount, maxFret, queryClient]);

  return state;
}
