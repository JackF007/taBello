import { useCallback, useEffect, useState } from 'react';
import { usePreferences } from '@/lib/preferences';
import type { TourId } from '../../../shared/ipc';

/** Time for the page to appear (it rises in) before the tour points at its parts. */
const SETTLE_MS = 700;

/**
 * Opens a tour the first time its page is ready, and remembers once it has been seen. The footer's
 * "Show the tips again" forgets every tour, so the page's starts again.
 */
export function useTour(id: TourId, ready = true) {
  const { preferences, updatePreferences } = usePreferences();
  const [open, setOpen] = useState(false);
  const seen = preferences?.toursSeen.includes(id) ?? true;

  useEffect(() => {
    if (!ready || seen) return;
    const timer = setTimeout(() => setOpen(true), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [ready, seen]);

  const close = useCallback(() => {
    setOpen(false);
    if (preferences && !preferences.toursSeen.includes(id)) updatePreferences({ toursSeen: [...preferences.toursSeen, id] });
  }, [id, preferences, updatePreferences]);

  return { open: open && !seen, close };
}
