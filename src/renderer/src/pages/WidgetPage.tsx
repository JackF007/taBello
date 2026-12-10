import { useEffect, useState, type CSSProperties } from 'react';
import { CheckCircle2, GripVertical, Loader2, Sparkles, X } from 'lucide-react';
import { tabello } from '@/lib/api';
import type { ActivityStatus } from '../../../shared/ipc';

const INITIAL: ActivityStatus = {
  state: 'active',
  title: 'TaBello',
  stage: 'Analyzing…',
  detail: 'Working offline in the background…',
  percent: 0,
};

/**
 * Compact always-on-top floating card shown in the corner of the screen when the user switches to
 * another app while TaBello is transcribing or watching a video in the background.
 */
const WidgetPage = () => {
  const [status, setStatus] = useState<ActivityStatus>(INITIAL);

  useEffect(() => {
    document.documentElement.classList.add('widget-mode');
    document.body.classList.add('widget-mode');
    void tabello?.getActivityStatus().then((current) => {
      if (current && current.state !== 'idle') setStatus(current);
    });
    const unsubscribe = tabello?.onActivityStatus((next) => {
      if (next.state !== 'idle') setStatus(next);
    });
    return () => {
      unsubscribe?.();
      document.documentElement.classList.remove('widget-mode');
      document.body.classList.remove('widget-mode');
    };
  }, []);

  const done = status.state === 'done';

  return (
    <div className="h-screen w-screen p-2 select-none overflow-hidden">
      <div
        role="button"
        tabIndex={0}
        onClick={() => void tabello?.focusMainWindow()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void tabello?.focusMainWindow();
          }
        }}
        title="Click to return to TaBello"
        className="group relative h-full w-full rounded-2xl border border-border/90 bg-[hsl(246_35%_7%/0.96)] px-3.5 py-2.5 text-left shadow-[0_12px_32px_-6px_rgb(0_0_0/0.85)] backdrop-blur-md transition-colors hover:border-gh-orange/60 cursor-pointer flex flex-col justify-between"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="shrink-0 text-muted-foreground/50 hover:text-muted-foreground cursor-grab active:cursor-grabbing -ml-1"
            style={{ WebkitAppRegion: 'drag' } as CSSProperties}
            onClick={(e) => e.stopPropagation()}
            title="Drag widget"
          >
            <GripVertical className="h-3.5 w-3.5" aria-hidden />
          </span>

          {done ? (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-gh-green" aria-hidden />
          ) : (
            <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
              <Loader2 className="h-4 w-4 animate-spin text-gh-orange" aria-hidden />
            </span>
          )}

          <span className="text-xs font-semibold truncate text-foreground flex-1 min-w-0">
            {status.title || 'TaBello'}
          </span>

          <span
            className={
              done
                ? 'font-display text-sm tabular-nums text-gh-green shrink-0'
                : 'font-display text-sm tabular-nums text-fire shrink-0'
            }
          >
            {status.percent}%
          </span>

          <button
            type="button"
            aria-label="Hide widget"
            title="Hide widget (analysis continues in background)"
            onClick={(e) => {
              e.stopPropagation();
              void tabello?.dismissWidget();
            }}
            className="shrink-0 rounded-full p-1 text-muted-foreground/70 hover:bg-secondary hover:text-foreground transition-colors"
            style={{ WebkitAppRegion: 'no-drag' } as CSSProperties}
          >
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>

        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground min-w-0">
            <Sparkles className="h-3 w-3 shrink-0 text-gh-yellow/90" aria-hidden />
            <span className="font-medium text-foreground/90 shrink-0">{status.stage}</span>
            {status.meta && (
              <span className="ml-auto font-mono text-[10px] text-muted-foreground/80 truncate">
                {status.meta}
              </span>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground/90 truncate leading-tight">
            {status.detail || (done ? 'Ready — click to open your tablature' : 'Working offline in the background…')}
          </p>
        </div>

        <div className="space-y-1">
          <div className="h-1.5 w-full rounded-full bg-secondary/90 overflow-hidden">
            <div
              className="h-full rounded-full transition-[width] duration-300 ease-out"
              style={{
                width: `${Math.max(2, Math.min(100, status.percent))}%`,
                backgroundImage: done
                  ? 'linear-gradient(90deg, var(--gh-green), var(--gh-blue))'
                  : 'linear-gradient(90deg, var(--gh-green), var(--gh-yellow), var(--gh-orange), var(--gh-red))',
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default WidgetPage;
