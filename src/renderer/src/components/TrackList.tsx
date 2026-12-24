// The tracks of a separated recording: the part the tab was made from, the other parts saved with it
// (bass, piano, vocals, the rest) and the bowed notes told apart from a guitar's (a violin). Each is
// opened on its own score; one not transcribed yet is transcribed when first opened.
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Guitar, Loader2, Music2, Sparkles } from 'lucide-react';
import ScoreView from '@/components/ScoreView';
import { Switch } from '@/components/ui/switch';
import { formatDuration } from '@/lib/format';
import { requireApi } from '@/lib/api';
import { useStemAudio } from '@/lib/stemAudio';
import { arrange, type ArrangeOptions } from '@/lib/music/arrange';
import { toAlphaTex } from '@/lib/music/export';
import { asGuitarPart, STAFF_SOUNDS, STAFF_FRETS, STAFF_TUNING } from '@/lib/music/guitarPart';
import type { Key } from '@/lib/music/theory';
import type { NoteEvent, TrackId, TrackInfo } from '../../../shared/ipc';
import { INSTRUMENTS, PART_NAMES, PART_WRITTEN_AS, type Instrument, type InstrumentId } from '../../../shared/instruments';

/** How a track is written: as a fretted instrument, or on a staff. */
function trackWrittenAs(track: TrackId, asTab: boolean): InstrumentId | 'staff' {
  return asTab && PART_WRITTEN_AS[track] === 'staff' ? 'guitar' : PART_WRITTEN_AS[track];
}

interface TrackListProps {
  tracks: TrackInfo[];
  /** Name of the project's own part, when it is not among the tracks (not separated). */
  mainName: string;
  /** The track open (null: the project's own notes). */
  current: TrackId | null;
  /** The track being transcribed, and how far (0..1). */
  transcribing: { id: TrackId; fraction: number } | null;
  onOpen: (track: TrackId | null) => void;
}

const chip =
  'inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-xs transition-colors hover:bg-secondary aria-pressed:border-gh-yellow aria-pressed:bg-gh-yellow/15 aria-pressed:text-gh-yellow disabled:opacity-50';

export const TrackList = ({ tracks, mainName, current, transcribing, onOpen }: TrackListProps) => {
  const others = tracks.filter((t) => !t.main);
  if (others.length === 0) return null;
  const main = tracks.find((t) => t.main);
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Tracks" data-testid="track-list">
      <span className="text-xs text-muted-foreground">Tracks</span>
      <button type="button" className={chip} aria-pressed={current === null} onClick={() => onOpen(null)} title="The tab made from the recording">
        <Guitar className="h-3.5 w-3.5" /> {main ? PART_NAMES[main.id] : mainName}
      </button>
      {others.map((track) => {
        const busy = transcribing?.id === track.id;
        return (
          <button
            key={track.id}
            type="button"
            className={chip}
            aria-pressed={current === track.id}
            disabled={transcribing !== null && !busy}
            onClick={() => onOpen(track.id)}
            title={
              track.transcribed
                ? `Open the ${PART_NAMES[track.id].toLowerCase()} part`
                : `Transcribe the ${PART_NAMES[track.id].toLowerCase()} part (separated from the recording when it was isolated)`
            }
            data-testid={`track-${track.id}`}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Music2 className="h-3.5 w-3.5" />}
            {PART_NAMES[track.id]}
            {busy ? (
              <span className="tabular-nums">{Math.round(transcribing.fraction * 100)}%</span>
            ) : (
              !track.transcribed && <Sparkles className="h-3 w-3 text-gh-yellow" aria-label="not transcribed yet" />
            )}
          </button>
        );
      })}
    </div>
  );
};

interface TrackScoreProps {
  projectId: string;
  track: TrackInfo;
  title: string;
  key_: Key;
  /** The project's beats and bars: shared by all its tracks. */
  timing: Pick<ArrangeOptions, 'bpm' | 'offset' | 'beats' | 'meter' | 'barPhase' | 'downbeat'>;
  chords: boolean;
  /** Written as guitar tab, though its part is written on a staff. */
  asTab: boolean;
  onRejoin: (notes: NoteEvent[]) => void;
  onAsTabChange: (asTab: boolean) => void;
  /** The original recording (null while it cannot follow). */
  media: HTMLMediaElement | null;
  video: HTMLMediaElement | null;
}

/** One track's score, to read and hear (edits stay with the project's own notes). */
export const TrackScore = ({ projectId, track, title, key_, timing, chords, asTab, onAsTabChange, onRejoin, media, video }: TrackScoreProps) => {
  const { data: notes, error } = useQuery<NoteEvent[]>({
    queryKey: ['track-notes', projectId, track.id],
    queryFn: async () => {
      const result = await requireApi().getTrackNotes(projectId, track.id);
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    },
  });
  const stem = useStemAudio(projectId, track, video);
  const writtenAs = trackWrittenAs(track.id, asTab);
  const tex = useMemo(() => {
    if (!notes) return null;
    const staff = writtenAs === 'staff';
    const base = staff ? INSTRUMENTS.guitar : INSTRUMENTS[writtenAs];
    const instrument: Instrument = staff
      ? { ...base, name: PART_NAMES[track.id], alphaTexInstrument: STAFF_SOUNDS[track.id] ?? base.alphaTexInstrument }
      : { ...base, name: `${PART_NAMES[track.id]} (${base.name.toLowerCase()})` };
    const tuning = staff ? STAFF_TUNING : base.tunings[0].strings;
    const frets = staff ? STAFF_FRETS : base.frets;
    // Another instrument's notes on a neck: moved onto it, chords thinned to what a hand can play.
    const written = !staff && PART_WRITTEN_AS[track.id] !== writtenAs ? asGuitarPart(notes, tuning, frets) : notes;
    const arrangement = arrange(written, { tuning, frets, ...timing, capo: 0, techniques: !staff, voices: !staff });
    return {
      arrangement,
      text: toAlphaTex(arrangement, { title: `${title} · ${PART_NAMES[track.id]}`, bpm: timing.bpm, key: key_, instrument, tuning, chords, staffOnly: staff }),
    };
  }, [notes, writtenAs, track.id, timing, title, key_, chords]);

  return (
    <div className="space-y-2" data-testid="track-score">
      {stem.audio}
      <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card/60 px-4 py-2 text-xs text-muted-foreground">
        <span>
          <strong className="text-foreground">{PART_NAMES[track.id]}</strong>
          {track.id === 'bowed'
            ? ' · Estimated from the mix. Play uses synthesized notes. Original plays the full recording.'
            : ': separated from the recording.'}{' '}
          {notes?.length ? `${notes.length} notes · first entry at ${formatDuration(notes[0].start)}` : ''}
        </span>
        {track.id === 'bowed' && !!notes?.length && (
          <button type="button" className={chip} onClick={() => onRejoin(notes)}
            title="Copy missing notes into the main draft. Undo with Ctrl+Z. The violin score stays available.">
            Copy notes to main tab
          </button>
        )}
        {PART_WRITTEN_AS[track.id] === 'staff' && (
          <label className="ml-auto flex items-center gap-2">
            <Switch checked={asTab} onCheckedChange={onAsTabChange} aria-label="Write as guitar tab" />
            Write as guitar tab
          </label>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {(error as Error).message}
        </p>
      ) : notes?.length === 0 || (tex && notes && tex.arrangement.droppedNotes >= notes.length) ? (
        <p role="status">No playable notes found for this part. Try the original recording on the main tab.</p>
      ) : !tex ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading the track…
        </p>
      ) : (
        <ScoreView tex={tex.text} media={media} trackMedia={stem.element} mediaOffset={tex.arrangement.startTime} />
      )}
    </div>
  );
};
