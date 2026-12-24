import { useId } from 'react';
import { fretWindow } from '@/lib/music/practice';

/** A note to light on the neck: string 0 is the lowest (thickest), frets from the nut. */
export interface FretboardNote {
  string: number;
  fret: number;
  /** A note picked now (bright) or one still ringing (dimmer). */
  ringing?: boolean;
  tick?: number;
  duration?: number;
  bend?: { offset: number; value: number }[];
  vibrato?: boolean;
  /** The note selected for editing. */
  selected?: boolean;
  /** Another place the selected note can be played: picking it moves the note there. */
  alternative?: boolean;
}

interface FretboardProps {
  /** Open-string names, lowest string first. */
  strings: string[];
  /** Colors by string, lowest first (the tab's). */
  colors: string[];
  capo: number;
  /** Frets drawn after the nut. */
  frets: number;
  notes: FretboardNote[];
  follow?: boolean;
  /** Called with the string of an alternative place picked on the neck. */
  onPick?: (string: number) => void;
}

const WIDTH = 1000;
const NUT = 64;
const RIGHT = 990;
const TOP = 27;
const GAP = 22;
const INLAYS = [3, 5, 7, 9, 15, 17, 19, 21];

/**
 * The neck, drawn to scale (each fret 2^(-1/12) shorter than the one before), with the notes being
 * played lit where the fingers go: the same colors as the tab's strings.
 */
const Fretboard = ({ strings, colors, capo, frets, notes, follow, onPick }: FretboardProps) => {
  const id = useId().replace(/:/g, '');
  const count = strings.length;
  const height = TOP * 2 + GAP * (count - 1) + 18;
  // Show the whole neck while editing so alternative fingerings remain reachable.
  const focused = follow && !notes.some((n) => n.alternative || n.selected);
  const { start, end } = focused ? fretWindow(frets, capo, notes) : { start: 0, end: frets };
  const visible = Array.from({ length: end - start }, (_, i) => start + i + 1);
  const wire = (n: number) => NUT + ((RIGHT - NUT) * (1 - 2 ** (-(n - start) / 12))) / (1 - 2 ** (-(end - start) / 12));
  // Strings top to bottom as in the tab: the highest first.
  const y = (string: number) => TOP + GAP * (count - 1 - string);
  const between = (n: number) => (wire(n - 1) + wire(n)) / 2;
  const middle = TOP + (GAP * (count - 1)) / 2;
  // A finger presses just behind the fret wire.
  const fingerX = (fret: number) => wire(fret - 1) + (wire(fret) - wire(fret - 1)) * 0.62;

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${height}`}
      className="block w-full select-none"
      role="img"
      aria-label={notes.some((n) => !n.alternative) ? `Notes on the neck: ${notes.filter((n) => !n.alternative).map((n) => `${strings[n.string]} string, ${n.fret !== capo ? `fret ${n.fret - capo}` : 'open'}`).join('; ')}` : 'The neck'}
      data-testid="fretboard"
      data-first-fret={start + 1}
      data-last-fret={end}
    >
      <defs>
        <linearGradient id={`${id}-wood`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#2a2140" />
          <stop offset="0.5" stopColor="#1c1630" />
          <stop offset="1" stopColor="#261d3b" />
        </linearGradient>
        <filter id={`${id}-glow`} x="-100%" y="-100%" width="300%" height="300%">
          <feGaussianBlur stdDeviation="4" result="blur" />
          <feMerge>
            <feMergeNode in="blur" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      {/* The board, nut and fret wires. */}
      <rect x={NUT} y={TOP - 9} width={RIGHT - NUT} height={GAP * (count - 1) + 18} rx="4" fill={`url(#${id}-wood)`} />
      {INLAYS.filter((n) => n > start && n <= end).map((n) => (
        <circle key={n} cx={between(n)} cy={middle} r="4.5" fill="#4b4370" opacity="0.8" />
      ))}
      {start < 12 && end >= 12 && (
        <>
          <circle cx={between(12)} cy={middle - GAP} r="4.5" fill="#4b4370" opacity="0.8" />
          <circle cx={between(12)} cy={middle + GAP} r="4.5" fill="#4b4370" opacity="0.8" />
        </>
      )}
      {visible.map((n) => (
        <line key={n} x1={wire(n)} x2={wire(n)} y1={TOP - 9} y2={TOP + GAP * (count - 1) + 9} stroke="#8d8aad" strokeWidth="2" opacity="0.7" />
      ))}
      <rect x={NUT - 5} y={TOP - 10} width="7" height={GAP * (count - 1) + 20} rx="2" fill={start === 0 ? '#ece6d6' : '#58558a'} />
      {visible.filter((n) => focused || INLAYS.includes(n) || n === 12).map((n) => (
        <text key={n} x={between(n)} y={height - 3} textAnchor="middle" fontSize="12" fill="#ada8ce">
          {n}
        </text>
      ))}

      {/* Strings: the low ones (lowest index) thicker, high ones thinner. */}
      {strings.map((name, s) => (
        <g key={s}>
          <text x={NUT - 22} y={y(s) + 4} textAnchor="middle" fontSize="12" fontWeight="600" fill={colors[s % colors.length]}>
            {name}
          </text>
          <line x1={NUT} x2={RIGHT} y1={y(s)} y2={y(s)} stroke="#d6d4e8" strokeWidth={0.8 + (count - 1 - s) * 0.38} opacity="0.75" />
        </g>
      ))}

      {capo > 0 && capo >= start && capo <= end && (
        <g>
          <rect x={wire(capo) - 9} y={TOP - 13} width="10" height={GAP * (count - 1) + 26} rx="4" fill="#0b0a14" stroke="#5d5a8f" />
          <text x={wire(capo) - 4} y={TOP - 16} textAnchor="middle" fontSize="10" fill="#a3a3c2">
            capo
          </text>
        </g>
      )}

      {/* The notes. */}
      {notes.map((note) => {
        const color = colors[note.string % colors.length];
        const open = note.fret === capo;
        // Place open-string rings on the capo bar itself (not past it, avoiding fret-1 collisions at high capos).
        const cx = open ? (capo > 0 && capo >= start ? wire(capo) - 4 : NUT - 42) : fingerX(note.fret);
        const cy = y(note.string);
        if (note.alternative) {
          // Beyond the frets drawn: still offered by the note's bar, not here.
          if (note.fret > frets) return null;
          const label = `Move it to the ${strings[note.string]} string, ${open ? 'open' : `fret ${note.fret - capo}`}`;
          return (
            <g
              key={`${note.string}-${note.fret}-a`}
              role="button"
              tabIndex={0}
              aria-label={label}
              className="fret-alternative cursor-pointer"
              onClick={() => onPick?.(note.string)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onPick?.(note.string);
                }
              }}
            >
              <title>{label}</title>
              <circle cx={cx} cy={cy} r="10.5" fill="#0d0c1b" stroke={color} strokeWidth="2" strokeDasharray="3 2.5" />
              <text x={cx} y={cy + 4} textAnchor="middle" fontSize="10" fontWeight="700" fill={color}>
                {open ? '0' : note.fret - capo}
              </text>
            </g>
          );
        }
        return (
          <g
            key={`${note.string}-${note.fret}-${note.ringing ? 'r' : 'p'}`}
            className={note.ringing ? 'fret-note-ringing' : 'fret-note'}
            style={{ transformOrigin: `${cx}px ${cy}px` }}
          >
            {open ? (
              <circle cx={cx} cy={cy} r="8" fill="none" stroke={color} strokeWidth="3" filter={`url(#${id}-glow)`} />
            ) : (
              <>
                <circle cx={cx} cy={cy} r="10.5" fill={color} filter={`url(#${id}-glow)`} />
                <text x={cx} y={cy + 4} textAnchor="middle" fontSize="11" fontWeight="700" fill="#0d0c1b">
                  {note.fret - capo}
                </text>
              </>
            )}
            {note.selected && <circle cx={cx} cy={cy} r="15" fill="none" stroke="#ffd600" strokeWidth="2.5" />}
          </g>
        );
      })}
    </svg>
  );
};

export default Fretboard;
