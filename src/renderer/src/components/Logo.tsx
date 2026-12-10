import { useId } from 'react';
import { cn } from '@/lib/utils';

// TaBello's mark (build/icon.svg without its tile): a sound wave opening into the strings of a tab.
const WAVE = '176,512 184,455 192,408 200,377 208,365 216,371 225,394 233,429 241,472 249,517 257,557 265,589 273,609 281,615 289,608 298,590 306,565 314,535 322,506 330,480 338,462 346,451 354,450 362,456 370,468 378,484 387,501 395,517 403,529 411,537 419,540 427,538 435,534 443,527 451,520 460,514 468,510 476,509 484,509 492,510 500,512';
const STRINGS = [
  'M500 512 C 570 512 550 337 630 337 L 860 337',
  'M500 512 C 570 512 550 407 630 407 L 860 407',
  'M500 512 C 570 512 550 477 630 477 L 860 477',
  'M500 512 C 570 512 550 547 630 547 L 860 547',
  'M500 512 C 570 512 550 617 630 617 L 860 617',
  'M500 512 C 570 512 550 687 630 687 L 860 687',
];
const NOTES: [number, number, string][] = [
  [706, 337, 'var(--gh-green)'],
  [784, 477, 'var(--gh-red)'],
  [690, 617, 'var(--gh-yellow)'],
  [772, 687, 'var(--gh-blue)'],
];

/** The logo; its wave moves while the menu music plays. */
const Logo = ({ active = false, className }: { active?: boolean; className?: string }) => {
  const fire = useId();
  return (
    <svg viewBox="150 300 740 424" className={cn('h-6 w-auto', className)} aria-hidden="true">
      <defs>
        <linearGradient id={fire} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#FFC23D" />
          <stop offset="1" stopColor="#FF5E1F" />
        </linearGradient>
      </defs>
      <polyline
        points={WAVE}
        fill="none"
        stroke={`url(#${fire})`}
        strokeWidth="36"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn('logo-wave', active && 'logo-wave-playing')}
      />
      {STRINGS.map((d) => (
        <path key={d} d={d} fill="none" stroke="#FFFFFF" strokeOpacity="0.9" strokeWidth="14" strokeLinecap="round" />
      ))}
      {NOTES.map(([cx, cy, color]) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="38" fill={color} stroke="hsl(var(--background))" strokeWidth="12" />
      ))}
    </svg>
  );
};

export default Logo;
