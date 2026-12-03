import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** One stop of a tour: the element marked data-tour="target", and what to say about it. */
export interface TourStep {
  target: string;
  title: string;
  body: string;
}

interface TourProps {
  steps: TourStep[];
  open: boolean;
  /** Called when the tour ends, finished or skipped. */
  onClose: () => void;
}

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

const find = (target: string) => document.querySelector<HTMLElement>(`[data-tour="${target}"]`);
/** Room around the highlighted element, and between it and the card. */
const PAD = 8;
const GAP = 14;
const CARD_WIDTH = 340;
const MARGIN = 16;

/**
 * A guided tour: dims the page except for one part of it at a time, with a card that says what it
 * is for. Steps whose element is not on the page are left out. Esc skips it, arrow keys step.
 */
const Tour = ({ steps, open, onClose }: TourProps) => {
  // The steps that can be shown, decided when the tour opens.
  const shown = useMemo(() => (open ? steps.filter((step) => find(step.target)) : []), [open, steps]);
  const [index, setIndex] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const [cardHeight, setCardHeight] = useState(0);
  const cardRef = useRef<HTMLDivElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  const step = shown[index];
  const active = open && !!step;

  useEffect(() => {
    if (open) setIndex(0);
  }, [open]);

  // Brings the step's element into sight, then follows it (scrolling, resizing, the page settling).
  useEffect(() => {
    if (!active) return;
    const element = find(step.target);
    if (!element) return;
    element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    let frame = 0;
    let last = '';
    const follow = () => {
      const current = find(step.target);
      if (current) {
        const r = current.getBoundingClientRect();
        const next = { top: r.top - PAD, left: r.left - PAD, width: r.width + 2 * PAD, height: r.height + 2 * PAD };
        const key = `${Math.round(next.top)},${Math.round(next.left)},${Math.round(next.width)},${Math.round(next.height)}`;
        if (key !== last) {
          last = key;
          setBox(next);
        }
      }
      frame = requestAnimationFrame(follow);
    };
    follow();
    nextRef.current?.focus({ preventScroll: true });
    return () => cancelAnimationFrame(frame);
  }, [active, step]);

  useLayoutEffect(() => {
    if (cardRef.current) setCardHeight(cardRef.current.offsetHeight);
  }, [box, index]);

  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') setIndex((i) => Math.min(i + 1, shown.length - 1));
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(i - 1, 0));
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [active, shown.length, onClose]);

  if (!active || !box) return null;

  const last = index === shown.length - 1;
  const width = Math.min(CARD_WIDTH, window.innerWidth - 2 * MARGIN);
  // Under the element when there is room, else above it, else over its top.
  const below = box.top + box.height + GAP;
  const above = box.top - GAP - cardHeight;
  const top =
    below + cardHeight <= window.innerHeight - MARGIN ? below
    : above >= MARGIN ? above
    : Math.max(MARGIN, Math.min(box.top + MARGIN, window.innerHeight - cardHeight - MARGIN));
  const left = Math.max(MARGIN, Math.min(box.left, window.innerWidth - width - MARGIN));

  return createPortal(
    <div className="fixed inset-0 z-[2000]" data-testid="tour">
      {/* The page stays visible, dimmed, around the part being shown; clicks wait for the tour. */}
      <div
        className="pointer-events-none fixed rounded-2xl ring-2 ring-gh-orange transition-all duration-300 ease-out"
        style={{ ...box, boxShadow: '0 0 0 9999px rgb(6 5 16 / 0.72)' }}
        aria-hidden
      />
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        className="panel fixed p-5 shadow-2xl transition-[top,left] duration-300 ease-out"
        style={{ top, left, width }}
      >
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-xs uppercase tracking-widest text-muted-foreground">
            {index + 1} of {shown.length}
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Skip the tour"
            className="rounded-full p-1 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <h2 id="tour-title" className="font-display text-lg">
          {step.title}
        </h2>
        <p id="tour-body" className="mt-1 text-sm text-muted-foreground">
          {step.body}
        </p>
        <div className="mt-4 flex items-center gap-2">
          <div className="flex gap-1" aria-hidden>
            {shown.map((s, i) => (
              <span key={s.target} className={`h-1.5 w-1.5 rounded-full ${i === index ? 'bg-gh-orange' : 'bg-secondary'}`} />
            ))}
          </div>
          <div className="ml-auto flex gap-2">
            {index > 0 && (
              <Button variant="ghost" size="sm" className="rounded-full" onClick={() => setIndex(index - 1)}>
                Back
              </Button>
            )}
            <Button ref={nextRef} size="sm" className="btn-fire rounded-full px-4" onClick={() => (last ? onClose() : setIndex(index + 1))}>
              {last ? 'Got it' : 'Next'}
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default Tour;
