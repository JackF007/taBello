import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { tabello } from '@/lib/api';
import { setMusicEnabled, setMusicVolume } from '@/lib/menuMusic';
import type { Preferences } from '../../../shared/ipc';

export const PREFERENCES_KEY = ['preferences'] as const;

export function usePreferences() {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: PREFERENCES_KEY,
    queryFn: async () => (tabello ? tabello.getPreferences() : null),
    enabled: !!tabello,
  });

  const mutation = useMutation({
    mutationFn: async (next: Preferences) => {
      if (!tabello) return next;
      return tabello.setPreferences(next);
    },
    onMutate: (next) => {
      queryClient.setQueryData(PREFERENCES_KEY, next);
      setMusicEnabled(next.music);
      setMusicVolume(next.musicVolume);
    },
    onSuccess: (saved) => {
      queryClient.setQueryData(PREFERENCES_KEY, saved);
      setMusicEnabled(saved.music);
      setMusicVolume(saved.musicVolume);
    },
  });

  const updatePreferences = (patch: Partial<Preferences>) => {
    const current = queryClient.getQueryData<Preferences>(PREFERENCES_KEY) ?? query.data;
    if (!current) return;
    mutation.mutate({ ...current, ...patch });
  };

  return { preferences: query.data ?? null, updatePreferences };
}
