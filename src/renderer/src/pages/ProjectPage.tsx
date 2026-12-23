import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, Check, ChevronDown, Download, History, Keyboard, Loader2, Minus, Pencil, Plus, PlusCircle, Redo2, Sparkles, Timer, Trash2, Undo2, X } from 'lucide-react';
import InstrumentIcon from '@/components/InstrumentIcon';
import NoteValueIcon from '@/components/NoteValueIcon';
import ScoreView, { type NoteDrag, type PlaybackSource } from '@/components/ScoreView';
import { TrackList, TrackScore } from '@/components/TrackList';
import { useStemAudio } from '@/lib/stemAudio';
import Tour, { type TourStep } from '@/components/Tour';
import SwitchPartDialog from '@/components/SwitchPartDialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Toggle } from '@/components/ui/toggle';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';
import { requireApi } from '@/lib/api';
import { useMenuMusic } from '@/lib/menuMusic';
import { useHandVision } from '@/lib/vision/useHandVision';
import { formatDate, formatDuration, isVideoFile } from '@/lib/format';
import { arrange, detectCapo, detectTuning, handAgreement, isReentrantTuning, meterTicks } from '@/lib/music/arrange';
import { matchesValue, noteSpan, tickTime, valueChoices } from '@/lib/music/length';
import { allNoteLocations, applyEdit, findNote, insertNote, locateSource, otherPositions, staffStep, type NoteEdit, type NoteLocation } from '@/lib/music/edit';
import { toAlphaTex, toMidi } from '@/lib/music/export';
import { hasParts, partNotes } from '@/lib/music/parts';
import { rejoinPart } from '@/lib/music/guitarPart';
import { toGuitarPro } from '@/lib/music/guitarPro';
import { anchorBeat, beatGrid, chooseTempoMode, clickBarPhase, clickGrid, constantGrid, detectTempoChanges, followPlayer } from '@/lib/music/tempo';
import { alphaTexPitch, detectKey, detectMeter, estimateTempo, makeKey } from '@/lib/music/theory';
import { isOverlayOpen } from '@/lib/overlay';
import { scoreToPdf } from '@/lib/printScore';
import { evaluateVideoTab } from '@/lib/music/videoTab';
import { useTour } from '@/lib/useTour';
import {
  MAX_TRANSPOSE,
  projectMediaUrl,
  type ClickTrack,
  type PartId,
  type ExportFormat,
  type HandVision,
  type NoteEvent,
  type Project,
  type ProjectSettings,
  type TempoMode,
  type TrackId,
  type TrackInfo,
  type TranscriptionProgress,
} from '../../../shared/ipc';
import { assessNotes } from '../../../shared/music-signal';
import { getTuning, INSTRUMENTS, MAX_CAPO, samePart, type InstrumentId } from '../../../shared/instruments';
import { METERS, type MeterId } from '../../../shared/meters';

const EXPORTS: { format: ExportFormat; label: string; use: string }[] = [
  { format: 'pdf', label: 'PDF (.pdf)', use: 'Notation and tab to print, or to read on a tablet' },
  { format: 'gp', label: 'Guitar Pro 7 (.gp)', use: 'Tab and notation for Guitar Pro, TuxGuitar or MuseScore' },
  { format: 'midi', label: 'MIDI (.mid)', use: 'The notes for a DAW or a notation program' },
  { format: 'alphatex', label: 'alphaTex (.alphatex)', use: 'The score as text, to edit by hand' },
];

const PROJECT_TOUR: TourStep[] = [
  {
    target: 'chips',
    title: 'What TaBello heard',
    body: 'Instrument, part, tuning, capo, time signature, tempo and key. ✦ marks what was detected: click a chip only if a guess is wrong.',
  },
  {
    target: 'player',
    title: 'Play and practise',
    body: 'Compare Transcription with Original. Loop the current bar or mark A and B, then turn on Build speed to get faster each time.',
  },
  {
    target: 'neck',
    title: 'The neck',
    body: 'Follow frets to step through a phrase, or try 3D and drag to rotate. In 2D, select a note and click a circled alternative to move it.',
  },
  {
    target: 'edit',
    title: 'Fix a note',
    body: 'Click a note to hear it. Drag it on the staff to change the note, on the tab to change string, sideways to move it in time. Arrow keys work too, and ? lists every shortcut.',
  },
  {
    target: 'versions',
    title: 'Save versions',
    body: 'Edits stay a draft until you save a version (Ctrl+S). Go back to any version, or to the notes as detected, from here.',
  },
  { target: 'export', title: 'Export', body: 'A PDF to print, Guitar Pro, MIDI or alphaTex: the version on screen, as it is.' },
];

const SHORTCUTS: [keys: string, action: string][] = [
  ['Space', 'Play / pause playback'],
  ['← / →', 'Select previous / next note'],
  ['↑ / ↓', 'Move selected note up / down a semitone'],
  ['Alt + ↑ / ↓', 'Move selected note to another string (same pitch)'],
  ['0 – 9', 'Type a fret number directly (two digits quickly for 10+)'],
  ['A', 'Add a new note next to the selection (or at bar 1)'],
  ['Delete / Backspace', 'Delete the selected note'],
  ['Esc', 'Deselect the current note'],
  ['Ctrl / Cmd + Z', 'Undo last edit'],
  ['Ctrl / Cmd + Shift + Z', 'Redo edit'],
  ['Ctrl / Cmd + S', 'Save current edits as a version'],
  ['?', 'Open this shortcuts reference'],
];

/** Fast structural comparison of two NoteEvent arrays (avoids JSON.stringify on every edit). */
function notesEqual(a: NoteEvent[], b: NoteEvent[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.start !== y.start ||
      x.duration !== y.duration ||
      x.pitch !== y.pitch ||
      x.velocity !== y.velocity ||
      x.string !== y.string ||
      x.attack !== y.attack ||
      x.onset !== y.onset ||
      x.bend !== y.bend ||
      x.release !== y.release ||
      x.slideIn !== y.slideIn ||
      x.slideOut !== y.slideOut ||
      x.vibrato !== y.vibrato ||
      x.exactLength !== y.exactLength
    ) {
      return false;
    }
  }
  return true;
}

const clampTempo = (bpm: number) => Math.min(400, Math.max(20, Math.round(bpm * 10) / 10));
const ordinal = (n: number) => `${n}${['th', 'st', 'nd', 'rd'][n % 100 > 10 && n % 100 < 14 ? 0 : n % 10] ?? 'th'}`;

/** A setting shown as a chip: its value, opening a list or a menu to change it. */
const CHIP =
  'inline-flex h-10 w-auto items-center gap-1.5 rounded-full border bg-background/40 px-3 text-sm font-medium hover:bg-secondary/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-secondary [&>span]:line-clamp-1';
const DETECTED = 'Detected from the recording: click to change it';

/** An on/off option shown as a chip: ticked when on. */
const Option = ({
  pressed,
  onPressedChange,
  label,
  title,
  children,
}: {
  pressed: boolean;
  onPressedChange: (pressed: boolean) => void;
  label: string;
  title: string;
  children: ReactNode;
}) => (
  <Toggle
    pressed={pressed}
    onPressedChange={onPressedChange}
    aria-label={label}
    title={title}
    className="h-10 gap-1.5 rounded-full border px-4 text-muted-foreground data-[state=on]:border-gh-yellow/60 data-[state=on]:bg-gh-yellow/10 data-[state=on]:text-gh-yellow"
  >
    {pressed ? <Check className="h-4 w-4" aria-hidden /> : <Plus className="h-4 w-4" aria-hidden />}
    {children}
  </Toggle>
);

/** Scientific pitch name, e.g. "E4", for the note editor. */
const pitchName = (midi: number) => {
  const name = alphaTexPitch(midi);
  return name[0].toUpperCase() + name.slice(1).replace('#', '♯');
};
/** Seconds of video each look at the hand stands for (handVision.ts looks every half second). */
const HAND_STEP = 0.5;
/**
 * What the hand seen in the video does to the tab, and over how much of it: often only part of a
 * lesson is a close-up of the neck, and only there does it guide the frets.
 */
const handTitle = (vision: HandVision, duration: number) => {
  const low = Math.min(...vision.windows.map((w) => w.low));
  const high = Math.max(...vision.windows.map((w) => w.high));
  const share = duration > 0 ? Math.min(100, Math.round(((vision.windows.length * HAND_STEP) / duration) * 100)) : 0;
  return (
    `The fretting hand was seen on the neck in about ${Math.max(1, share)}% of the video (frets ${low}–${high}). ` +
    'There, the notes are written where it plays; elsewhere they are placed from the sound. ' +
    "Watched on your computer by MediaPipe's hand model."
  );
};
const TEMPO_MODE_NAMES: Record<Exclude<TempoMode, 'auto'>, string> = { steady: 'steady', sections: 'by section', player: 'following the player' };
const TEMPO_MODE_CHOICES: { mode: TempoMode; label: string; hint: string }[] = [
  { mode: 'auto', label: 'Auto', hint: 'Chosen from the recording: by section, or following the player when the beat stretches and pushes often' },
  { mode: 'steady', label: 'Steady', hint: 'One tempo for the whole piece' },
  { mode: 'sections', label: 'By section', hint: 'A tempo that holds over a few bars and changes where the music speeds up or slows down' },
  { mode: 'player', label: 'Follow the player', hint: 'Beat by beat: for a piece played freely (rubato), so the bars stay with what is heard' },
];
const STRING_NAMES = ['1st', '2nd', '3rd', '4th', '5th', '6th'];
/** Name of a string, given its index in the tuning's physical order (lowest first). */
const stringName = (string: number, count: number) => STRING_NAMES[count - 1 - string] ?? `${count - string}th`;
/** The grid a dragged note moves by, from its length in quarter notes. */
const SLOT_NAMES: Record<string, string> = { '0.25': 'sixteenth', '0.5': 'eighth', '1': 'quarter' };

const ProjectEditor = ({ project }: { project: Project }) => {
  const tour = useTour('project');
  const [title, setTitle] = useState(project.title);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(project.title);
  const [settings, setSettings] = useState<ProjectSettings>(project.settings);
  const [staffMode, setStaffMode] = useState<'both' | 'tabs' | 'score'>('both');
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [notes, setNotes] = useState<NoteEvent[]>(project.notes);
  // Versions of the notes: the one shown, and its notes. Edits are a draft (kept on disk, so nothing
  // is lost) until they are saved as a version.
  const [versions, setVersions] = useState(project.versions);
  const [currentVersion, setCurrentVersion] = useState(project.currentVersion);
  const [baseNotes, setBaseNotes] = useState(project.baseNotes);
  const unsaved = useMemo(() => !notesEqual(notes, baseNotes), [notes, baseNotes]);
  const versionName = currentVersion === null ? 'Detected' : (versions.find((v) => v.id === currentVersion)?.name ?? 'Version');
  /** A version asked for while there are unsaved changes (undefined: none). */
  const [pendingVersion, setPendingVersion] = useState<string | null | undefined>(undefined);
  const [history, setHistory] = useState<NoteEvent[][]>([]);
  const [future, setFuture] = useState<NoteEvent[][]>([]);
  const [selected, setSelected] = useState<NoteLocation | null>(null);
  /** An edited note to select again once the tab is rearranged (an index into the sounding notes). */
  const [follow, setFollow] = useState<number | null>(null);
  /** Bumped to play the selected note, so an edit is heard. */
  const [preview, setPreview] = useState(0);
  /** Bumped at each edit: the player then sounds the transcription, edits included. */
  const [editCount, setEditCount] = useState(0);
  // An instrument of another part, waiting for the user to have it transcribed.
  const [otherPart, setOtherPart] = useState<InstrumentId | null>(null);
  const [isolateAgain, setIsolateAgain] = useState(false);
  const [media, setMedia] = useState<HTMLMediaElement | null>(null);
  const [mediaError, setMediaError] = useState(false);
  // The parts saved when the recording was separated, and the one being transcribed.
  const [tracks, setTracks] = useState<TrackInfo[]>(project.tracks ?? []);
  const [transcribingTrack, setTranscribingTrack] = useState<{ id: TrackId; fraction: number } | null>(null);
  /** What the player sounds: the transcription, the recording or the part alone. */
  const [playSource, setPlaySource] = useState<PlaybackSource>('synth');
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const saveTimer = useRef<number>();
  const notesTimer = useRef<number>();
  const pendingSettingsRef = useRef<ProjectSettings | null>(null);
  const pendingNotesRef = useRef<NoteEvent[] | null>(null);

  // Detection runs on the notes as opened, so hand edits do not shift the tempo or bar lines.
  const detectionNotes = useRef(project.notes).current;
  // A metronome heard in the recording gives the beats exactly (its accents, the bars); so does the
  // prioritized tab read from the video (saved as metronome on initial analysis, or upgraded here
  // for older projects).
  const [tabClicks, setTabClicks] = useState<ClickTrack | null>(null);
  const clickTrack = tabClicks ?? project.metronome;
  const clicks = useMemo(() => (clickTrack ? clickGrid(clickTrack) : null), [clickTrack]);
  const detectedTempo = useMemo(
    () => (clicks ? { bpm: clicks.bpm, offset: clicks.beats[0] } : estimateTempo(detectionNotes)),
    [clicks, detectionNotes],
  );
  const instrument = INSTRUMENTS[settings.instrument];
  const bpm = settings.tempo ?? detectedTempo.bpm;
  // Re-align offset/bar phase against the active BPM when the user overrides tempo (e.g. ½× / 2×).
  const activeTempoEstimate = useMemo(
    () => (settings.tempo === null ? detectedTempo : { bpm, offset: detectedTempo.offset }),
    [settings.tempo, detectedTempo, bpm],
  );
  const steadyMeter = useMemo(() => detectMeter(detectionNotes, activeTempoEstimate), [detectionNotes, activeTempoEstimate]);
  // The metronome's beats, unless a tempo was chosen by hand.
  const metronomeBeats = clicks && settings.tempo === null ? clicks : null;
  // How the tempo follows the recording; "auto" chooses between sections and beat by beat.
  const autoTempoMode = useMemo(
    () => (settings.tempoMode === 'auto' && !metronomeBeats && detectionNotes.length > 0 ? chooseTempoMode(detectionNotes, bpm) : 'sections'),
    [settings.tempoMode, metronomeBeats, detectionNotes, bpm],
  );
  const tempoMode: Exclude<TempoMode, 'auto'> = settings.tempoMode === 'auto' ? autoTempoMode : settings.tempoMode;
  // Tempo changes are tracked around the chosen tempo, so ½× and 2× still apply.
  const tempoChanges = useMemo(() => {
    if (tempoMode === 'steady' || metronomeBeats || detectionNotes.length === 0) return null;
    return tempoMode === 'player' ? followPlayer(detectionNotes, bpm) : detectTempoChanges(detectionNotes, bpm);
  }, [tempoMode, metronomeBeats, detectionNotes, bpm]);
  const beats = metronomeBeats ? metronomeBeats.beats : tempoChanges?.variable ? tempoChanges.beats : undefined;
  const detectedMeter = useMemo(() => {
    const heard = beats ? detectMeter(detectionNotes, activeTempoEstimate, beats) : steadyMeter;
    // The metronome's accents tell the bars: how many beats, and where they start.
    let earliest = Infinity;
    for (const n of detectionNotes) if (n.start < earliest) earliest = n.start;
    const phase = metronomeBeats && detectionNotes.length > 0 ? clickBarPhase(metronomeBeats, earliest) : null;
    if (phase === null || !metronomeBeats) return heard;
    const triplets = heard.meter.endsWith('-triplets') || heard.meter === '6/8';
    if (metronomeBeats.beatsPerBar === 2 && triplets) return { ...heard, meter: '6/8' as MeterId, barPhase: phase };
    if (metronomeBeats.beatsPerBar !== 3 && metronomeBeats.beatsPerBar !== 4) return heard;
    const meter: MeterId = metronomeBeats.beatsPerBar === 3 ? (triplets ? '3/4-triplets' : '3/4') : triplets ? '4/4-triplets' : '4/4';
    return { ...heard, meter, barPhase: phase };
  }, [beats, metronomeBeats, detectionNotes, activeTempoEstimate, steadyMeter]);
  const meterId: MeterId = settings.meter ?? detectedMeter.meter;
  const meter = METERS[meterId];
  const timing = useMemo(() => {
    // Downbeats found for the detected meter still apply to a chosen meter with as many beats per bar.
    const barPhase = METERS[detectedMeter.meter].beatsPerBar === meter.beatsPerBar ? detectedMeter.barPhase : 0;
    // The phase counts from the first note heard; as a time, the bars stay where they are whichever
    // note comes first in what is written (an edited version, the tab in the video, one part).
    const grid = beats && beats.length >= 2 ? beatGrid(beats) : constantGrid(bpm, steadyMeter.offset);
    let earliest = Infinity;
    for (const n of detectionNotes) if (n.start < earliest) earliest = n.start;
    const downbeat =
      clickTrack && clickTrack.accents.length > 0 && (tabClicks !== null || !!project.vision?.tab)
        ? clickTrack.accents[0]
        : earliest < Infinity
          ? grid.toTime(anchorBeat(grid, earliest) + barPhase)
          : undefined;
    return { bpm, offset: steadyMeter.offset, beats, meter: meterId, barPhase, downbeat };
  }, [bpm, steadyMeter, beats, detectedMeter, meter, meterId, detectionNotes, clickTrack, tabClicks, project.vision?.tab]);
  const [tempoText, setTempoText] = useState(String(bpm));
  useEffect(() => setTempoText(String(bpm)), [bpm]);

  const detectedTuning = useMemo(
    () => detectTuning(detectionNotes, instrument.tunings, { frets: instrument.frets, ...timing }),
    [detectionNotes, instrument, timing],
  );
  const tuning = settings.tuningId === null ? detectedTuning : getTuning(settings.instrument, settings.tuningId);
  // Notes lower than the tuning's lowest string: in a recording not isolated, other instruments
  // (a bass under a guitar) are heard too.
  const band = useMemo(() => {
    if (project.isolated || settings.instrument === 'bass' || notes.length === 0) return false;
    const lowest = Math.min(...tuning.strings);
    const below = notes.filter((n) => n.pitch < lowest).length;
    return below >= 2 && below / notes.length >= 0.01;
  }, [project.isolated, settings.instrument, notes, tuning]);
  const key = useMemo(() => detectKey(detectionNotes, isReentrantTuning(tuning.strings)), [detectionNotes, tuning.strings]);
  // Transposed, the part is written and played higher or lower than the recording.
  const transpose = settings.transpose;
  const shift = (list: NoteEvent[], semitones: number) => (semitones ? list.map((n) => ({ ...n, pitch: n.pitch + semitones })) : list);
  const sounding = useMemo(() => shift(notes, transpose), [notes, transpose]);
  // The part written: everything, the melody on top or the accompaniment (sources: their indices).
  // Melody and accompaniment are offered when the notes hold both (not for a single line).
  const twoParts = useMemo(() => hasParts(detectionNotes), [detectionNotes]);
  const partId: PartId = twoParts ? settings.part : 'all';
  const part = useMemo(() => partNotes(sounding, partId), [sounding, partId]);
  const detectionSounding = useMemo(() => shift(detectionNotes, transpose), [detectionNotes, transpose]);
  const shownKey = useMemo(() => (transpose ? makeKey((((key.tonic + transpose) % 12) + 12) % 12, key.mode) : key), [key, transpose]);
  const detectedCapo = useMemo(
    () => detectCapo(detectionSounding, { tuning: tuning.strings, frets: instrument.frets, ...timing }, MAX_CAPO),
    [detectionSounding, tuning, instrument, timing],
  );
  const capo = settings.capo ?? detectedCapo;
  // "Same shapes": moving the part up a semitone moves the capo up a fret, so the tab stays the same.
  const [sameShapes, setSameShapes] = useState(true);
  const canTranspose = (step: number) =>
    Math.abs(transpose + step) <= MAX_TRANSPOSE && (!sameShapes || (capo + step >= 0 && capo + step <= MAX_CAPO));
  const transposeBy = (step: number) =>
    updateSettings({ ...settings, transpose: transpose + step, capo: sameShapes ? capo + step : settings.capo });

  // The fretting hand seen in the video (watched once, in the background) guides where notes go.
  const hand = useHandVision(project, tuning.strings.length, instrument.frets);
  const handWindows = settings.videoHand && hand.state === 'done' && hand.vision.windows.length > 0 ? hand.vision.windows : undefined;
  const arrangement = useMemo(
    () => arrange(part.notes, { tuning: tuning.strings, frets: instrument.frets, ...timing, capo, techniques: settings.techniques, handWindows }),
    [part, instrument, tuning, timing, capo, settings.techniques, handWindows],
  );
  // Legacy video projects opened before initial-load video analysis re-watch once in the background
  // and silently prioritize the on-screen tab when it matches the recording (no switch UI).
  const hasVideoTab = hand.state === 'done' && !!hand.vision.tab;
  const autoUpgradedRef = useRef(false);

  // The tab checked against the video: only meaningful when notes were placed from the audio
  // (when an on-screen tab was prioritized, strings and frets are already locked to the video's tab).
  const usingVideoTab = hasVideoTab && notes.some((n) => n.string !== undefined);
  const agreement = useMemo(
    () => (!usingVideoTab && hand.state === 'done' && hand.vision.windows.length > 0 ? handAgreement(arrangement, part.notes, hand.vision.windows, capo) : null),
    [usingVideoTab, hand, arrangement, part, capo],
  );
  const tex = useMemo(
    () => toAlphaTex(arrangement, { title, bpm, key: shownKey, instrument, tuning: tuning.strings, capo, chords: settings.chords, staffMode }),
    [arrangement, title, bpm, shownKey, instrument, tuning, capo, settings.chords, staffMode],
  );

  // Settings apply instantly; saving to disk is debounced and flushed on unmount / window close.
  const flushPendingSaves = () => {
    window.clearTimeout(saveTimer.current);
    window.clearTimeout(notesTimer.current);
    if (pendingSettingsRef.current) {
      const payload = pendingSettingsRef.current;
      pendingSettingsRef.current = null;
      void requireApi().updateProjectSettings(project.id, payload).then((r) => {
        if (r.ok) void queryClient.invalidateQueries({ queryKey: ['projects'] });
      });
    }
    if (pendingNotesRef.current) {
      const payload = pendingNotesRef.current;
      pendingNotesRef.current = null;
      void requireApi().updateProjectNotes(project.id, payload).then((r) => {
        if (r.ok) void queryClient.invalidateQueries({ queryKey: ['projects'] });
      });
    }
  };
  const flushRef = useRef(flushPendingSaves);
  flushRef.current = flushPendingSaves;

  const updateSettings = (next: ProjectSettings) => {
    setSettings(next);
    setSelected(null);
    pendingSettingsRef.current = next;
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(async () => {
      pendingSettingsRef.current = null;
      const result = await requireApi().updateProjectSettings(project.id, next);
      if (result.ok) void queryClient.invalidateQueries({ queryKey: ['projects'] });
      else toast({ title: 'Could not save settings', description: result.error.message, variant: 'destructive' });
    }, 400);
  };

  const saveNotes = (next: NoteEvent[]) => {
    setNotes(next);
    pendingNotesRef.current = next;
    window.clearTimeout(notesTimer.current);
    notesTimer.current = window.setTimeout(async () => {
      pendingNotesRef.current = null;
      const result = await requireApi().updateProjectNotes(project.id, next);
      if (result.ok) void queryClient.invalidateQueries({ queryKey: ['projects'] });
      else toast({ title: 'Could not save your edits', description: result.error.message, variant: 'destructive' });
    }, 600);
  };
  useEffect(() => {
    const onUnload = () => flushRef.current();
    window.addEventListener('beforeunload', onUnload);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      flushRef.current();
    };
  }, []);

  // The neck under the player: as many frets as the part reaches (12 at least).
  // A track of the separated recording on screen (the project's own part: none).
  const openTrack = tracks.find((t) => t.id === settings.track && !t.main) ?? null;
  // The project's own part, alone, to play along with (when it was separated).
  const mainStem = useStemAudio(project.id, tracks.find((t) => t.main), media);
  const openTrackById = async (id: TrackId | null) => {
    const track = id === null ? undefined : tracks.find((t) => t.id === id);
    if (id !== null && track && !track.transcribed) {
      const api = requireApi();
      setTranscribingTrack({ id, fraction: 0 });
      const stop = api.onTranscriptionProgress((progress: TranscriptionProgress) =>
        setTranscribingTrack({ id, fraction: progress.stage === 'transcribing' ? progress.fraction : progress.stage === 'saving' ? 1 : 0 }),
      );
      try {
        const result = await api.transcribeTrack(project.id, id);
        if (!result.ok) {
          if (result.error.code !== 'cancelled') toast({ title: 'Could not transcribe this track', description: result.error.message, variant: 'destructive' });
          return;
        }
        setTracks(result.value);
      } finally {
        stop();
        setTranscribingTrack(null);
      }
    }
    setSelected(null);
    setPlaySource('synth');
    updateSettings({ ...settingsRef.current, track: id });
  };

  const neck = useMemo(() => {
    let highest = 0;
    for (const bars of arrangement.bass ? [arrangement.bars, arrangement.bass] : [arrangement.bars]) {
      for (const beatsInBar of bars) {
        for (const b of beatsInBar) {
          for (const n of b.notes) if (n.fret > highest) highest = n.fret;
        }
      }
    }
    return {
      // The strings as tuned (the capo is drawn on the neck).
      instrument: instrument.id,
      tuning: tuning.strings,
      strings: tuning.strings.map((open) => pitchName(open).replace(/\d+$/, '')),
      capo,
      frets: Math.min(instrument.frets, Math.max(12, highest + capo + 2)),
    };
  }, [arrangement, tuning, capo, instrument]);

  const selectedNote = selected && findNote(arrangement, selected);
  const editContext = { tuning: tuning.strings, capo, frets: instrument.frets };

  // The selected note's value (whole, half…): how long it is written, and how long it may be.
  const span = selected ? noteSpan(arrangement, selected) : null;
  const slotTicks = meterTicks(meter).slot;
  // Plain or dotted values on offer: as the note is, unless the dot was just switched for it.
  const spanKey = selected && span ? `${selected.voice ?? 0}-${selected.bar}-${selected.beat}-${selected.string}-${span.length}` : '';
  const [dotChoice, setDotChoice] = useState<{ key: string; dotted: boolean } | null>(null);
  const dotted = dotChoice?.key === spanKey ? dotChoice.dotted : !!span && valueChoices(true).some((choice) => matchesValue(span.length, choice));
  const setDotted = (on: boolean) => setDotChoice({ key: spanKey, dotted: on });
  /** Gives the selected note (and the notes played with it) a value, in ticks. */
  const setValue = (ticks: number) => {
    if (!selected || !span) return;
    const beat = (selected.voice === 1 && arrangement.bass ? arrangement.bass : arrangement.bars)[selected.bar][selected.beat];
    edit({ type: 'length', end: tickTime(arrangement, span.bar, span.tick + ticks) }, beat.notes.flatMap((n) => n.sources));
  };

  /** Why an edit cannot be played, in words. */
  const unplayable = (change: NoteEdit, note: { pitch: number; fret: number }): string => {
    const count = tuning.strings.length;
    if (change.type === 'fret') return `Fret ${change.fret} is not on the neck: frets go from 0 to ${instrument.frets - capo}${capo ? ' above the capo' : ''}.`;
    if (change.type === 'string' && change.keep === 'pitch') {
      const open = tuning.strings[change.string] + capo;
      if (change.string < 0 || change.string >= count) return 'There is no string beyond this one.';
      return `${pitchName(note.pitch)} cannot be played on the ${stringName(change.string, count)} string: it is ${note.pitch < open ? 'lower than the open string' : 'beyond its last fret'}.`;
    }
    if (change.type === 'string') return `Fret ${note.fret} is not on the ${stringName(change.string, count)} string.`;
    if (change.type === 'length') return 'That value does not fit before the next note.';
    if (change.type === 'move' && change.string !== undefined) return `${pitchName(note.pitch + change.semitones)} cannot be played on the ${stringName(change.string, count)} string.`;
    return `That note is out of the ${instrument.name.toLowerCase()}'s range.`;
  };

  /** Applies an edit to the selected note (or to `sources`, notes of the part, when given). */
  const edit = (change: NoteEdit, sources = selectedNote?.sources) => {
    if (!selected || !selectedNote || !sources) return;
    // The arrangement's notes are the part's: edit the same notes in the whole transcription.
    const placed = { ...selectedNote, sources: sources.map((k) => part.sources[k]) };
    const result = applyEdit(sounding, placed, selected, change, editContext);
    if (!result) {
      toast({ title: "Can't play that", description: unplayable(change, selectedNote) });
      return;
    }
    setHistory((h) => [...h.slice(-99), notes]);
    setFuture([]);
    setEditCount((n) => n + 1);
    // Select the note again where the new arrangement puts it, and play it.
    setSelected(null);
    setFollow(change.type === 'delete' ? null : placed.sources[0]);
    // Edits are made in the written key and stored in the recording's.
    saveNotes(shift(result.notes, -transpose));
  };

  /** Adds a new note (after the selected note, or at bar 1 if none selected) so missed notes can be filled in. */
  const addNote = () => {
    const beatDuration = 60 / bpm;
    let start = arrangement.startTime;
    let string = Math.max(0, tuning.strings.length - 1);
    let fret = 0;
    if (selected && selectedNote && span) {
      // Place one half-beat after the selected note (or on the next open string at the same beat if crowded).
      start = tickTime(arrangement, span.bar, span.tick + Math.max(slotTicks, Math.min(span.length, meterTicks(meter).beat / 2)));
      string = selected.string;
      fret = selectedNote.fret;
    }
    const inserted = insertNote(sounding, { start, duration: beatDuration / 2, string, fret }, editContext);
    if (!inserted) {
      toast({ title: 'Could not insert note', description: 'Position is outside the instrument range.' });
      return;
    }
    setHistory((h) => [...h.slice(-99), notes]);
    setFuture([]);
    setEditCount((n) => n + 1);
    setSelected(null);
    setFollow(inserted.index);
    saveNotes(shift(inserted.notes, -transpose));
  };

  /** Moves note selection backward (-1) or forward (+1) in reading order. */
  const stepSelection = (delta: -1 | 1) => {
    const list = allNoteLocations(arrangement);
    if (list.length === 0) return;
    if (!selected) {
      selectNote(delta > 0 ? list[0] : list[list.length - 1]);
      return;
    }
    const idx = list.findIndex(
      (n) => n.bar === selected.bar && n.beat === selected.beat && n.string === selected.string && (n.voice ?? 0) === (selected.voice ?? 0),
    );
    const nextIdx = idx < 0 ? 0 : (idx + delta + list.length) % list.length;
    selectNote(list[nextIdx]);
  };

  const commitTitle = async () => {
    setEditingTitle(false);
    const clean = titleDraft.trim();
    if (!clean || clean === title) {
      setTitleDraft(title);
      return;
    }
    const result = await requireApi().renameProject(project.id, clean);
    if (result.ok) {
      setTitle(result.value.title);
      setTitleDraft(result.value.title);
      void queryClient.invalidateQueries({ queryKey: ['projects'] });
      toast({ title: 'Renamed project', description: result.value.title });
    } else {
      setTitleDraft(title);
      toast({ title: 'Could not rename', description: result.error.message, variant: 'destructive' });
    }
  };

  useEffect(() => {
    if (follow === null) return;
    setFollow(null);
    setSelected(locateSource(arrangement, (sources) => sources.some((k) => part.sources[k] === follow)));
    setPreview((n) => n + 1);
  }, [follow, arrangement, part]);

  const selectNote = (location: NoteLocation | null) => {
    setSelected(location);
    if (location) setPreview((n) => n + 1);
  };

  // A drag moves a note: on the staff by its lines and spaces (in the key), on the tab onto another
  // string (the same note, played elsewhere), and sideways by steps of the rhythmic grid.
  const slotsPerBar = meter.beatsPerBar * meter.slotsPerBeat;
  const dragTarget = (location: NoteLocation, drag: NoteDrag) => {
    const note = findNote(arrangement, location);
    if (!note) return null;
    const slots = Math.round(drag.bars * slotsPerBar);
    if (drag.on === 'staff') return { note, slots, pitch: staffStep(note.pitch, drag.steps, shownKey), string: undefined };
    const wanted = location.string + drag.steps;
    const string = Math.min(tuning.strings.length - 1, Math.max(0, wanted));
    return { note, slots, pitch: note.pitch, string: string === location.string ? undefined : string, beyond: wanted !== string };
  };
  const describeDrag = (location: NoteLocation, drag: NoteDrag) => {
    const target = dragTarget(location, drag);
    if (!target) return '';
    const slot = SLOT_NAMES[String(meter.quartersPerBeat / meter.slotsPerBeat)] ?? 'step';
    const when =
      target.slots === 0 ? '' : `${Math.abs(target.slots)} ${slot}${Math.abs(target.slots) > 1 ? 's' : ''} ${target.slots > 0 ? 'later' : 'earlier'}`;
    if (target.string === undefined) return [pitchName(target.pitch), 'beyond' in target && target.beyond ? 'no string there' : '', when].filter(Boolean).join(' · ');
    const fret = target.pitch - tuning.strings[target.string] - capo;
    const where = fret >= 0 && fret <= instrument.frets - capo ? `${stringLabel(target.string)} string, fret ${fret}` : `not on the ${stringLabel(target.string)} string`;
    return [pitchName(target.pitch), where, when].filter(Boolean).join(' · ');
  };
  const dragNote = (location: NoteLocation, drag: NoteDrag) => {
    const target = dragTarget(location, drag);
    if (!target || (target.pitch === target.note.pitch && target.string === undefined && target.slots === 0)) return;
    const { barTimes } = arrangement;
    const barSeconds = (barTimes[location.bar + 1] ?? barTimes[location.bar]) - barTimes[location.bar];
    edit({ type: 'move', semitones: target.pitch - target.note.pitch, seconds: (target.slots * barSeconds) / slotsPerBar, string: target.string });
  };
  /** A string by its open note, as guitarists say it: "G string". */
  const stringLabel = (string: number) => {
    const names = tuning.strings.map((open) => pitchName(open + capo).replace(/\d+$/, ''));
    const same = names.flatMap((name, s) => (name === names[string] ? [s] : []));
    if (same.length < 2) return names[string];
    return `${string === same[0] ? 'low' : 'high'} ${names[string]}`;
  };

  const undo = () => {
    const previous = history.at(-1);
    if (!previous) return;
    setHistory((h) => h.slice(0, -1));
    setFuture((f) => [...f.slice(-99), notes]);
    setSelected(null);
    saveNotes(previous);
  };

  const redo = () => {
    const next = future.at(-1);
    if (!next) return;
    setFuture((f) => f.slice(0, -1));
    setHistory((h) => [...h.slice(-99), notes]);
    setSelected(null);
    saveNotes(next);
  };

  /** Saves the notes on screen as a new version: the OK that confirms the edits. */
  const saveVersion = async () => {
    window.clearTimeout(notesTimer.current);
    pendingNotesRef.current = null;
    const result = await requireApi().saveNoteVersion(project.id, notes);
    if (!result.ok) {
      toast({ title: 'Could not save the version', description: result.error.message, variant: 'destructive' });
      return false;
    }
    setVersions(result.value.versions);
    setCurrentVersion(result.value.currentVersion);
    setBaseNotes(notes);
    const saved = result.value.versions.find((v) => v.id === result.value.currentVersion);
    toast({ title: `Saved as ${saved?.name ?? 'a new version'}`, description: 'Pick it again any time from Versions.' });
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
    return true;
  };

  // Upgrade older projects (whose vision was not yet captured at v4 during initial transcription):
  // compare the freshly scanned on-screen tab with the audio and prioritize it automatically.
  const freshVision = hand.state === 'done' && hand.fresh === true ? hand.vision : null;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    if (autoUpgradedRef.current || !freshVision?.tab || unsaved || currentVersion || versions.length || editCount || usingVideoTab) return;
    const evaluation = evaluateVideoTab(freshVision.tab, detectionNotes, INSTRUMENTS[settingsRef.current.instrument].tunings, 4, project.durationSeconds);
    if (!evaluation?.preferVideoTab) return;
    autoUpgradedRef.current = true;
    window.clearTimeout(notesTimer.current);
    pendingNotesRef.current = null;
    void requireApi()
      .applyProjectVideoTab(project.id, {
        notes: evaluation.reading.notes,
        metronome: evaluation.reading.clicks,
        tuningId: evaluation.tuning.id,
      })
      .then((res) => {
        if (!res.ok) return;
        void requireApi().getProject(project.id).then((result) => {
          if (result.ok) setVersions(result.value.versions);
        });
        setNotes(evaluation.reading.notes);
        setBaseNotes(evaluation.reading.notes);
        setTabClicks(evaluation.reading.clicks);
        setSettings((prev) => ({ ...prev, tuningId: evaluation.tuning.id, capo: 0, tempo: null, meter: null }));
        setCurrentVersion(null);
        setHistory([]);
        setFuture([]);
        setSelected(null);
        void queryClient.invalidateQueries({ queryKey: ['projects'] });
      });
  }, [freshVision, unsaved, currentVersion, versions.length, editCount, usingVideoTab, detectionNotes, project.id, project.durationSeconds, queryClient]);

  /** Back to the current version's notes (undoable). */
  const discardChanges = () => {
    setHistory((h) => [...h.slice(-99), notes]);
    setFuture([]);
    setSelected(null);
    saveNotes(baseNotes);
  };

  const openVersion = async (id: string | null) => {
    window.clearTimeout(notesTimer.current);
    pendingNotesRef.current = null;
    const result = await requireApi().loadNoteVersion(project.id, id);
    if (!result.ok) {
      toast({ title: 'Could not open the version', description: result.error.message, variant: 'destructive' });
      return;
    }
    setNotes(result.value);
    setBaseNotes(result.value);
    setCurrentVersion(id);
    setHistory([]);
    setFuture([]);
    setSelected(null);
    void queryClient.invalidateQueries({ queryKey: ['projects'] });
  };

  /** Opens a version, asking first what to do with unsaved changes. */
  const chooseVersion = (id: string | null) => {
    if (id === currentVersion && !unsaved) return;
    if (unsaved) setPendingVersion(id);
    else void openVersion(id);
  };

  // Keyboard editing: single stable listener via ref; ignores open menus/dialogs and text fields.
  const fretTyping = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyHandlerRef.current = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
        target.isContentEditable ||
        target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'))
    ) {
      return;
    }
    if (isOverlayOpen()) return;
    const lower = e.key.toLowerCase();
    if (e.key === '?' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      setShortcutsOpen((open) => !open);
      return;
    }
    if ((e.ctrlKey || e.metaKey) && lower === 's') {
      e.preventDefault();
      if (unsaved) void saveVersion();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && ((lower === 'z' && e.shiftKey) || lower === 'y')) {
      if (future.length > 0) {
        e.preventDefault();
        redo();
      }
      return;
    }
    if ((e.ctrlKey || e.metaKey) && lower === 'z') {
      if (history.length > 0) {
        e.preventDefault();
        undo();
      }
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && lower === 'a') {
      e.preventDefault();
      addNote();
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      stepSelection(-1);
      return;
    }
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      stepSelection(1);
      return;
    }
    if (!selected || !selectedNote) return;
    if (e.key === 'Delete' || e.key === 'Backspace') edit({ type: 'delete' });
    else if (e.key === 'ArrowUp' && e.altKey) edit({ type: 'string', string: selected.string + 1, keep: 'pitch' });
    else if (e.key === 'ArrowDown' && e.altKey) edit({ type: 'string', string: selected.string - 1, keep: 'pitch' });
    else if (e.key === 'ArrowUp') edit({ type: 'pitch', delta: 1 });
    else if (e.key === 'ArrowDown') edit({ type: 'pitch', delta: -1 });
    else if (e.key === 'Escape') setSelected(null);
    else if (/^[0-9]$/.test(e.key)) {
      // Two digits typed quickly make a two-digit fret.
      const now = Date.now();
      const typing = fretTyping.current;
      const text = now - typing.at < 800 && typing.text.length === 1 ? typing.text + e.key : e.key;
      fretTyping.current = { text, at: now };
      edit({ type: 'fret', fret: Number(text) });
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    const listener = (e: KeyboardEvent) => keyHandlerRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const commitTempo = () => {
    const value = Number(tempoText);
    if (Number.isFinite(value) && value > 0) updateSettings({ ...settings, tempo: clampTempo(value) });
    else setTempoText(String(bpm));
  };

  const exportAs = async (format: ExportFormat) => {
    try {
      const data =
        format === 'pdf' ? await scoreToPdf(tex)
        : format === 'midi' ? toMidi(part.notes, { title, bpm: bpm * meter.quartersPerBeat, instrument }, arrangement)
        : format === 'gp' ? toGuitarPro(tex)
        : new TextEncoder().encode(tex);
      // The file is named after the version exported (what is on screen).
      const suggestedName = `${title}${currentVersion === null ? '' : ` (${versionName})`}${unsaved ? ' (edited)' : ''}`;
      const result = await requireApi().exportFile({ format, suggestedName, data });
      if (!result.ok) throw new Error(result.error.message);
      if (result.value) toast({ title: 'Exported', description: result.value });
    } catch (e) {
      toast({ title: 'Export failed', description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    }
  };

  const mediaUrl = projectMediaUrl(project.id);

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-6" style={{ '--instrument': instrument.color } as CSSProperties}>
      <div className="flex flex-wrap items-start gap-4 animate-rise-in">
        <span className="mt-7 flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[color:var(--instrument)] text-black shadow-[0_0_30px_-4px_var(--instrument)]">
          <InstrumentIcon instrument={instrument.id} className="h-7 w-7" />
        </span>
        <div className="min-w-0 flex-1">
          <Link to="/library" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground mb-1">
            <ArrowLeft className="h-4 w-4 mr-1" /> Library
          </Link>
          {editingTitle ? (
            <div className="flex items-center gap-2 max-w-lg">
              <Input
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={() => void commitTitle()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void commitTitle();
                  if (e.key === 'Escape') {
                    setTitleDraft(title);
                    setEditingTitle(false);
                  }
                }}
                aria-label="Project title"
                autoFocus
                className="h-10 font-display text-2xl"
              />
            </div>
          ) : (
            <div className="flex items-center gap-2 group">
              <h1 className="text-3xl truncate">{title}</h1>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 rounded-full opacity-60 group-hover:opacity-100 focus-visible:opacity-100"
                    onClick={() => {
                      setTitleDraft(title);
                      setEditingTitle(true);
                    }}
                    aria-label="Rename project"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Rename project</TooltipContent>
              </Tooltip>
            </div>
          )}
          <p className="text-sm text-muted-foreground">
            {project.sourceName} · {formatDuration(project.durationSeconds)} · {notes.length} notes · {formatDate(project.createdAt)}
            {project.isolated && ` · ${instrument.name.toLowerCase()} isolated from the mix`}
          </p>
        </div>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="mt-7 h-11 rounded-full px-4" aria-label="Versions" title="The versions of the notes you saved" data-tour="versions">
              <History className="h-4 w-4 mr-2" aria-hidden />
              <span data-testid="version-name">{versionName}</span>
              {unsaved && (
                <span className="ml-1.5 h-2 w-2 rounded-full bg-gh-yellow" title="Unsaved changes" aria-label="with unsaved changes" />
              )}
              <ChevronDown className="h-4 w-4 ml-1 opacity-50" aria-hidden />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80">
            <DropdownMenuLabel className="font-normal text-muted-foreground">Versions of the notes</DropdownMenuLabel>
            {[...versions].reverse().map((version) => (
              <DropdownMenuItem key={version.id} onSelect={() => chooseVersion(version.id)} className="gap-2">
                <Check className={`h-4 w-4 ${version.id === currentVersion ? '' : 'invisible'}`} aria-hidden />
                <span className="font-medium">{version.name}</span>
                <span className="ml-auto text-xs text-muted-foreground">
                  {formatDate(version.createdAt)} · {version.noteCount} notes
                </span>
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onSelect={() => chooseVersion(null)} className="gap-2">
              <Check className={`h-4 w-4 ${currentVersion === null ? '' : 'invisible'}`} aria-hidden />
              <span className="font-medium">Detected</span>
              <span className="ml-auto text-xs text-muted-foreground">as TaBello transcribed it</span>
            </DropdownMenuItem>
            {unsaved && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void saveVersion()} className="gap-2 text-gh-yellow">
                  <Check className="h-4 w-4" aria-hidden /> Save the changes as a new version
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <AlertDialog open={pendingVersion !== undefined} onOpenChange={(open) => !open && setPendingVersion(undefined)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Unsaved changes</AlertDialogTitle>
              <AlertDialogDescription>
                Your changes to {versionName === 'Detected' ? 'the detected notes' : versionName} are not saved as a version yet. Save them before
                opening the other version, or discard them?
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <Button
                variant="outline"
                onClick={() => {
                  const target = pendingVersion;
                  setPendingVersion(undefined);
                  if (target !== undefined) void openVersion(target);
                }}
              >
                Discard them
              </Button>
              <AlertDialogAction
                onClick={async (e) => {
                  e.preventDefault();
                  const target = pendingVersion;
                  if (target !== undefined && (await saveVersion())) {
                    setPendingVersion(undefined);
                    void openVersion(target);
                  }
                }}
              >
                Save, then open
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button className="btn-fire mt-7 h-11 rounded-full px-6" data-tour="export">
              <Download className="h-4 w-4 mr-2" /> Export
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel className="font-normal text-muted-foreground" data-testid="export-version">
              Exports {versionName === 'Detected' ? 'the detected notes' : versionName}
              {unsaved && ', with your unsaved changes'}
            </DropdownMenuLabel>
            {EXPORTS.map(({ format, label, use }) => (
              <DropdownMenuItem key={format} onSelect={() => void exportAs(format)} className="flex-col items-start gap-0.5 py-2">
                <span className="font-medium">{label}</span>
                <span className="text-xs text-muted-foreground">{use}</span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex flex-wrap items-center gap-2 animate-rise-in [animation-delay:80ms]" aria-label="What is written" data-tour="chips">
        <Select
          value={settings.instrument}
          onValueChange={(value) => {
            const id = value as InstrumentId;
            // Guitar and ukulele: the same notes, written for the other neck. The bass: its own part.
            if (samePart(settings.instrument, id)) updateSettings({ ...settings, instrument: id, tuningId: null, capo: null });
            else setOtherPart(id);
          }}
        >
          <SelectTrigger id="instrument" className={CHIP} aria-label="Instrument" title="The instrument the tab is written for">
            <InstrumentIcon instrument={instrument.id} className="h-4 w-4 text-[color:var(--instrument)]" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.values(INSTRUMENTS).map((i) =>
              samePart(settings.instrument, i.id) ? (
                <SelectItem key={i.id} value={i.id}>{i.name}</SelectItem>
              ) : (
                <SelectItem key={i.id} value={i.id} disabled={!project.sourceAvailable}>
                  {i.name} · {project.sourceAvailable ? 'transcribe' : 'needs the recording'}
                </SelectItem>
              ),
            )}
          </SelectContent>
        </Select>
        <SwitchPartDialog project={project} from={settings.instrument} to={otherPart} onClose={() => setOtherPart(null)} />
        <SwitchPartDialog
          project={project}
          from={settings.instrument}
          to={isolateAgain ? settings.instrument : null}
          isolate
          onClose={() => setIsolateAgain(false)}
        />

        {twoParts && (
          <Select value={partId} onValueChange={(value) => updateSettings({ ...settings, part: value as PartId })}>
            <SelectTrigger id="part" className={CHIP} aria-label="Part" title="Two guitars, or a melody over its accompaniment: write one of them">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everything</SelectItem>
              <SelectItem value="melody">Melody / lead</SelectItem>
              <SelectItem value="accompaniment">Accompaniment</SelectItem>
            </SelectContent>
          </Select>
        )}

        <span className="mx-1 h-6 w-px bg-border" aria-hidden />

        <Select value={settings.tuningId ?? 'auto'} onValueChange={(value) => updateSettings({ ...settings, tuningId: value === 'auto' ? null : value })}>
          <SelectTrigger id="tuning" className={CHIP} aria-label="Tuning" title={settings.tuningId === null ? DETECTED : 'Tuning'}>
            {settings.tuningId === null && <Sparkles className="h-3.5 w-3.5 text-gh-yellow" aria-hidden />}
            <SelectValue>{tuning.name}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Auto ({detectedTuning.name})</SelectItem>
            {instrument.tunings.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
          </SelectContent>
        </Select>

        <Select value={settings.capo === null ? 'auto' : String(settings.capo)} onValueChange={(value) => updateSettings({ ...settings, capo: value === 'auto' ? null : Number(value) })}>
          <SelectTrigger id="capo" className={CHIP} aria-label="Capo" title={settings.capo === null ? DETECTED : 'Capo'}>
            {settings.capo === null && <Sparkles className="h-3.5 w-3.5 text-gh-yellow" aria-hidden />}
            <SelectValue>{capo === 0 ? 'No capo' : `Capo ${ordinal(capo)} fret`}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Auto ({detectedCapo === 0 ? 'no capo' : `capo ${ordinal(detectedCapo)} fret`})</SelectItem>
            <SelectItem value="0">No capo</SelectItem>
            {Array.from({ length: MAX_CAPO }, (_, i) => i + 1).map((fret) => (
              <SelectItem key={fret} value={String(fret)}>Capo {ordinal(fret)} fret</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={settings.meter ?? 'auto'} onValueChange={(value) => updateSettings({ ...settings, meter: value === 'auto' ? null : (value as MeterId) })}>
          <SelectTrigger id="meter" className={CHIP} aria-label="Time signature" title={settings.meter === null ? DETECTED : 'Time signature'}>
            {settings.meter === null && <Sparkles className="h-3.5 w-3.5 text-gh-yellow" aria-hidden />}
            <SelectValue>{meter.name}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Auto ({METERS[detectedMeter.meter].name})</SelectItem>
            {Object.values(METERS).map((m) => <SelectItem key={m.id} value={m.id}>{m.name}</SelectItem>)}
          </SelectContent>
        </Select>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" id="tempo-menu" className={CHIP} aria-label="Tempo" title={settings.tempo === null ? DETECTED : 'Tempo'}>
              {settings.tempo === null && <Sparkles className="h-3.5 w-3.5 text-gh-yellow" aria-hidden />}
              <span data-testid="tempo">{bpm} BPM</span>
              {beats && tempoChanges && (
                <span className="text-muted-foreground" data-testid="tempo-range">
                  ({tempoChanges.range[0]}–{tempoChanges.range[1]})
                </span>
              )}
              <ChevronDown className="h-4 w-4 opacity-50" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuLabel className="font-normal text-muted-foreground">
              {meter.quartersPerBeat === 1 ? 'Beats' : 'Dotted quarters'} per minute · detected {detectedTempo.bpm}
            </DropdownMenuLabel>
            <div className="flex items-center gap-2 px-2 pb-2">
              <Input
                id="tempo"
                aria-label="Tempo in BPM"
                className="h-9 w-24"
                inputMode="decimal"
                value={tempoText}
                onChange={(e) => setTempoText(e.target.value)}
                onBlur={commitTempo}
                // Typed digits are the field's, not the menu's quick search.
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter') commitTempo();
                }}
              />
              <span className="text-sm text-muted-foreground">BPM</span>
            </div>
            <DropdownMenuItem onSelect={() => updateSettings({ ...settings, tempo: clampTempo(bpm / 2) })}>
              Half · {clampTempo(bpm / 2)} BPM <span className="ml-auto text-xs text-muted-foreground">if it feels twice too fast</span>
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => updateSettings({ ...settings, tempo: clampTempo(bpm * 2) })}>
              Double · {clampTempo(bpm * 2)} BPM <span className="ml-auto text-xs text-muted-foreground">if it feels too slow</span>
            </DropdownMenuItem>
            <DropdownMenuItem disabled={settings.tempo === null} onSelect={() => updateSettings({ ...settings, tempo: null })}>
              Detected · {detectedTempo.bpm} BPM
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="font-normal text-muted-foreground">How the tempo follows the recording</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={settings.tempoMode} onValueChange={(value) => updateSettings({ ...settings, tempoMode: value as TempoMode })}>
              {TEMPO_MODE_CHOICES.map(({ mode, label, hint }) => (
                <DropdownMenuRadioItem key={mode} value={mode} title={hint} onSelect={(e) => e.preventDefault()} data-testid={`tempo-mode-${mode}`}>
                  {label}
                  {mode === 'auto' && settings.tempoMode === 'auto' && (
                    <span className="ml-auto text-xs text-muted-foreground">{metronomeBeats ? 'metronome' : TEMPO_MODE_NAMES[autoTempoMode]}</span>
                  )}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" id="key-menu" className={CHIP} aria-label="Key and transpose" title="The key, detected; transpose from here">
              <span data-testid="key">{shownKey.name}</span>
              {transpose !== 0 ? (
                <span className="text-gh-yellow" data-testid="transpose">
                  {transpose > 0 ? `+${transpose}` : transpose}
                </span>
              ) : (
                <span className="text-xs text-muted-foreground">±</span>
              )}
              <ChevronDown className="h-4 w-4 opacity-50" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-72">
            <DropdownMenuLabel className="font-normal text-muted-foreground">
              {transpose === 0
                ? 'Transpose, a semitone at a time'
                : `Sounds ${Math.abs(transpose)} semitone${Math.abs(transpose) === 1 ? '' : 's'} ${transpose > 0 ? 'higher' : 'lower'} than the recording`}
            </DropdownMenuLabel>
            {/* The menu stays open: transposing is often a few steps. */}
            <DropdownMenuItem disabled={!canTranspose(1)} onSelect={(e) => { e.preventDefault(); transposeBy(1); }}>
              Up a semitone
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!canTranspose(-1)} onSelect={(e) => { e.preventDefault(); transposeBy(-1); }}>
              Down a semitone
            </DropdownMenuItem>
            <DropdownMenuCheckboxItem
              checked={sameShapes}
              onCheckedChange={setSameShapes}
              onSelect={(e) => e.preventDefault()}
              title="Keep the same shapes and frets: the capo moves with the key (a capo makes the song sound higher)"
            >
              Same shapes (move the capo)
            </DropdownMenuCheckboxItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={transpose === 0} onSelect={() => updateSettings({ ...settings, transpose: 0, capo: null })}>
              Back to the recording&apos;s key
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button type="button" className={CHIP} aria-label="Show in the score">
              Show <ChevronDown className="h-4 w-4 opacity-50" aria-hidden />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel className="font-normal text-muted-foreground">Layout</DropdownMenuLabel>
            {([
              ['both', 'Notation + Tablature'],
              ['tabs', 'Tablature only'],
              ['score', 'Notation only'],
            ] as const).map(([mode, label]) => (
              <DropdownMenuCheckboxItem key={mode} checked={staffMode === mode} onCheckedChange={() => setStaffMode(mode)} onSelect={(e) => e.preventDefault()}>
                {label}
              </DropdownMenuCheckboxItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="font-normal text-muted-foreground">Markings</DropdownMenuLabel>
            <DropdownMenuCheckboxItem checked={settings.chords} onCheckedChange={(chords) => updateSettings({ ...settings, chords })} onSelect={(e) => e.preventDefault()}>
              Chord names and diagrams
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              checked={settings.techniques}
              onCheckedChange={(techniques) => updateSettings({ ...settings, techniques })}
              onSelect={(e) => e.preventDefault()}
            >
              Techniques (bends, slides, hammer-ons…)
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {metronomeBeats && (
            <span
              className="inline-flex items-center gap-1.5 rounded-md bg-gh-blue/10 px-2.5 py-1 text-xs font-medium text-gh-blue"
              title={
                hasVideoTab || tabClicks
                  ? 'Prioritized from the tab shown in the video, synchronized to the recording'
                  : 'A metronome was heard in the recording: its clicks give the beats and its accents the bars (it is left out of the transcription)'
              }
              data-testid="metronome"
            >
              <Timer className="h-3.5 w-3.5" aria-hidden />
              {hasVideoTab || tabClicks ? 'Tab from video' : 'Metronome'} · {metronomeBeats.bpm} BPM
            </span>
          )}
          {hand.state === 'watching' && (
            <span className="inline-flex items-center gap-1.5 rounded-md bg-secondary/70 px-2.5 py-1 text-xs text-muted-foreground" role="status" data-testid="hand-vision">
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              Watching the video · {Math.round(hand.progress * 100)}%
            </span>
          )}
          {!usingVideoTab && hand.state === 'done' && hand.vision.windows.length > 0 && (
            <Option
              pressed={settings.videoHand}
              onPressedChange={(videoHand) => updateSettings({ ...settings, videoHand })}
              label="Hand from the video"
              title={handTitle(hand.vision, project.durationSeconds)}
            >
              Hand from the video
            </Option>
          )}
          {agreement && agreement.checked > 0 && (
            <span
              className={`inline-flex items-center rounded-md px-2.5 py-1 text-xs font-medium ${
                agreement.agree === agreement.checked ? 'bg-gh-green/10 text-gh-green' : 'bg-gh-yellow/10 text-gh-yellow'
              }`}
              title={
                agreement.agree === agreement.checked
                  ? `Where the hand is in sight, all ${agreement.checked} fretted notes of the tab are under it: the video confirms where they are played.`
                  : `Where the hand is in sight, ${agreement.checked - agreement.agree} of ${agreement.checked} fretted notes of the tab are elsewhere on the neck: the sound put them there. Worth a listen, or a look at the video.`
              }
              data-testid="hand-agreement"
            >
              {agreement.agree === agreement.checked ? 'Video agrees' : 'Video differs'} · {agreement.agree}/{agreement.checked}
            </span>
          )}
        </div>
      </div>

      {project.sourceAvailable ? (
        mediaError ? (
          <p role="status" className="rounded-xl border bg-card/60 px-4 py-2.5 text-xs text-muted-foreground">
            Your recording (<code>{project.sourceName}</code>) uses a codec the built-in player cannot play directly, so play-along uses the transcription synth.
          </p>
        ) : isVideoFile(project.sourceName) ? (
          <video
            ref={setMedia}
            controls
            src={mediaUrl}
            onError={() => setMediaError(true)}
            className="w-full max-h-72 rounded-2xl bg-black border"
            aria-label="Original recording"
          />
        ) : (
          // No controls of its own: the player's Original button plays it, with the score following.
          <audio ref={setMedia} src={mediaUrl} preload="auto" onError={() => setMediaError(true)} className="hidden" aria-label="Original recording" />
        )
      ) : (
        <p className="text-sm text-muted-foreground">
          The original file is no longer at <code>{project.sourcePath}</code>, so it can't be played back.
        </p>
      )}

      {hand.state === 'watching' && (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-gh-blue/40 bg-gh-blue/10 px-4 py-2.5 text-sm text-gh-blue"
          role="status"
          data-testid="video-scanning"
        >
          <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden />
          <span className="min-w-0 flex-1">
            <strong>Analyzing the video ({Math.round(hand.progress * 100)}%)</strong> — reading any on-screen tab and fretting hand positions…
          </span>
        </div>
      )}

      {band && (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-gh-yellow/50 bg-gh-yellow/10 px-4 py-3 text-sm text-gh-yellow"
          role="status"
          data-testid="band-warning"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">
            Some notes are lower than the {instrument.name.toLowerCase()} can play: other instruments (a bass?) seem to play along,
            and their notes can end up in the tab.
          </span>
          <Button size="sm" variant="outline" className="rounded-full" onClick={() => setIsolateAgain(true)}>
            Isolate the {instrument.name.toLowerCase()}
          </Button>
        </div>
      )}

      {mainStem.audio}
      <TrackList tracks={tracks} mainName={instrument.name} current={openTrack?.id ?? null} transcribing={transcribingTrack} onOpen={(id) => void openTrackById(id)} />
      {partId !== 'all' && playSource !== 'synth' && !openTrack && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-gh-blue/40 bg-gh-blue/10 px-4 py-2.5 text-sm text-gh-blue" role="status" data-testid="part-notice">
          <span className="min-w-0 flex-1">
            The score shows the {partId === 'melody' ? 'melody' : 'accompaniment'} only, but the {playSource === 'track' ? 'track' : 'recording'} plays
            everything: hear the {partId === 'melody' ? 'melody' : 'accompaniment'} alone with the transcription.
          </span>
          <Button size="sm" variant="outline" className="rounded-full" onClick={() => setPlaySource('synth')}>
            Hear the transcription
          </Button>
        </div>
      )}
      {openTrack ? (
        <TrackScore
          projectId={project.id}
          track={openTrack}
          title={title}
          key_={shownKey}
          timing={timing}
          chords={settings.chords}
          asTab={settings.trackTab?.includes(openTrack.id) ?? false}
          onRejoin={(part) => {
            const merged = rejoinPart(notes, part);
            if (merged !== notes) {
              setHistory(h => [...h.slice(-99), notes]);
              setFuture([]);
              saveNotes(merged);
            }
            void openTrackById(null);
            toast({ title: merged === notes ? 'All notes are already on the main tab' : `Copied ${merged.length - notes.length} notes to the draft`,
              description: merged === notes ? undefined : 'Undo to revert, or save the draft as a version.' });
          }}
          onAsTabChange={(asTab) =>
            updateSettings({ ...settings, trackTab: asTab ? [...(settings.trackTab ?? []), openTrack.id] : (settings.trackTab ?? []).filter((t) => t !== openTrack.id) })
          }
          media={transpose || mediaError ? null : media}
          video={media}
        />
      ) : (
      <ScoreView
        toneProfile={project.tone}
        tex={tex}
        // The recording cannot follow a transposed part (or an unplayable codec).
        media={transpose || mediaError ? null : media}
        trackMedia={transpose ? null : mainStem.element}
        source={playSource}
        onSourceChange={setPlaySource}
        mediaOffset={arrangement.startTime}
        onNoteClick={selectNote}
        selected={selected}
        onNoteDrag={dragNote}
        neck={{
          ...neck,
          // The other places the selected note can be played, to move it there from the neck.
          alternatives: selected && selectedNote ? otherPositions(selectedNote.pitch, selected.string, editContext).map((o) => ({ string: o.string, fret: o.fret + capo })) : [],
          onMove: selectedNote ? (string, fret) => edit({
            type: 'move', semitones: tuning.strings[string] + fret - selectedNote.pitch, seconds: 0, string,
          }) : undefined,
          onPick: (string: number) => edit({ type: 'string', string, keep: 'pitch' }),
        }}
        dragLabel={describeDrag}
        previewKey={preview}
        editKey={editCount}
        toolbar={
          <>
            {selected && selectedNote ? (
              <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Selected note">
                <span className="rounded-full bg-gh-yellow/15 px-2.5 py-0.5 font-display text-sm text-gh-yellow" data-testid="selected-note-info">
                  {pitchName(selectedNote.pitch)}
                </span>
                <span className="text-muted-foreground">
                  {stringLabel(selected.string)} string, fret <span data-testid="note-fret">{selectedNote.fret}</span> · bar {selected.bar + 1}
                </span>
                <Button variant="outline" size="icon" className="h-7 w-7 rounded-full" onClick={() => edit({ type: 'pitch', delta: -1 })} aria-label="Down a semitone" title="Down a semitone (↓)">
                  <Minus className="h-3.5 w-3.5" />
                </Button>
                <Button variant="outline" size="icon" className="h-7 w-7 rounded-full" onClick={() => edit({ type: 'pitch', delta: 1 })} aria-label="Up a semitone" title="Up a semitone (↑)">
                  <Plus className="h-3.5 w-3.5" />
                </Button>
                {span && (
                  <div className="flex items-center rounded-full border p-0.5" role="group" aria-label="Note value">
                    {valueChoices(dotted).map((choice) => {
                      const fits = choice.ticks <= span.room + 1e-6 && Number.isInteger(choice.ticks / slotTicks);
                      const current = matchesValue(span.length, choice);
                      return (
                        <button
                          key={choice.value}
                          type="button"
                          disabled={!fits}
                          aria-pressed={current}
                          aria-label={choice.name}
                          title={fits ? `${choice.name} (${choice.british})` : `${choice.name}: longer than the time before the next note`}
                          onClick={() => !current && setValue(choice.ticks)}
                          className="flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent aria-pressed:bg-gh-yellow/20 aria-pressed:text-gh-yellow"
                        >
                          <NoteValueIcon value={choice.value} dotted={choice.dotted} className="h-4 w-3.5" />
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      aria-pressed={dotted}
                      aria-label="Dotted"
                      title="Dotted: half as long again"
                      onClick={() => {
                        const base = valueChoices(dotted).find((choice) => matchesValue(span.length, choice));
                        const next = base && valueChoices(!dotted).find((choice) => choice.value === base.value);
                        setDotted(!dotted);
                        if (next && next.ticks <= span.room + 1e-6 && Number.isInteger(next.ticks / slotTicks)) setValue(next.ticks);
                      }}
                      className="flex h-6 w-6 items-center justify-center rounded-full text-base font-bold leading-none text-muted-foreground hover:bg-secondary hover:text-foreground aria-pressed:bg-gh-yellow/20 aria-pressed:text-gh-yellow"
                    >
                      ·
                    </button>
                  </div>
                )}
                {otherPositions(selectedNote.pitch, selected.string, editContext).length > 0 && (
                  <span className="ml-0.5 text-muted-foreground">Also at</span>
                )}
                {otherPositions(selectedNote.pitch, selected.string, editContext).map((other) => (
                  <Button
                    key={other.string}
                    variant="outline"
                    size="sm"
                    className="h-7 rounded-full px-2.5 text-xs"
                    onClick={() => edit({ type: 'string', string: other.string, keep: 'pitch' })}
                    title={`The same note on the ${stringLabel(other.string)} string, fret ${other.fret}`}
                  >
                    {stringLabel(other.string)} · {other.fret}
                  </Button>
                ))}
                <Button variant="outline" size="icon" className="h-7 w-7 rounded-full" onClick={() => edit({ type: 'delete' })} title="Delete (Del)" aria-label="Delete note">
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
                <Button variant="ghost" size="icon" className="h-7 w-7 rounded-full" onClick={() => setSelected(null)} title="Done (Esc)" aria-label="Done">
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            ) : (
              <span className="text-xs text-muted-foreground" data-testid="edit-hint">
                Click a note to edit · type <kbd className="rounded border px-1 py-0.5 text-[10px]">0–9</kbd> for fret ·{' '}
                <kbd className="rounded border px-1 py-0.5 text-[10px]">←/→</kbd> step notes · drag on staff/tab to move.
              </span>
            )}
            <div className="ml-auto flex items-center gap-1">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="outline" size="sm" className="h-7 rounded-full px-2.5 text-xs" onClick={addNote} aria-label="Add note">
                    <PlusCircle className="h-3.5 w-3.5 mr-1" /> Add
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Insert a missing note (shortcut: A)</TooltipContent>
              </Tooltip>
              {history.length > 0 && (
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={undo} title="Undo (Ctrl+Z)">
                  <Undo2 className="h-3.5 w-3.5 mr-1" /> Undo
                </Button>
              )}
              {future.length > 0 && (
                <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={redo} title="Redo (Ctrl+Shift+Z)">
                  <Redo2 className="h-3.5 w-3.5 mr-1" /> Redo
                </Button>
              )}
              {unsaved && (
                <>
                  <span className="flex items-center gap-1 text-xs text-gh-yellow px-1" data-testid="unsaved">
                    <span className="h-2 w-2 rounded-full bg-gh-yellow" aria-hidden /> Unsaved
                  </span>
                  <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" onClick={discardChanges} title={`Back to ${versionName === 'Detected' ? 'the detected notes' : versionName}`}>
                    Discard
                  </Button>
                  <Button size="sm" className="btn-fire h-7 rounded-full px-3 text-xs" onClick={() => void saveVersion()} title="Keep these notes as a new version (Ctrl+S)">
                    <Check className="h-3.5 w-3.5 mr-1" /> Save version
                  </Button>
                </>
              )}
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-7 w-7 rounded-full text-muted-foreground" onClick={() => setShortcutsOpen(true)} aria-label="Keyboard shortcuts">
                    <Keyboard className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>Keyboard shortcuts (?)</TooltipContent>
              </Tooltip>
            </div>
          </>
        }
      />
      )}

      <Dialog open={shortcutsOpen} onOpenChange={setShortcutsOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Keyboard className="h-5 w-5 text-gh-orange" /> Keyboard shortcuts
            </DialogTitle>
            <DialogDescription>Edit and practice without reaching for the mouse.</DialogDescription>
          </DialogHeader>
          <dl className="divide-y divide-border/60 text-sm">
            {SHORTCUTS.map(([keys, action]) => (
              <div key={keys} className="flex items-center justify-between gap-4 py-2">
                <dt className="text-muted-foreground">{action}</dt>
                <dd className="shrink-0">
                  <kbd className="rounded-md border bg-secondary px-2 py-0.5 font-mono text-xs text-foreground">{keys}</kbd>
                </dd>
              </div>
            ))}
          </dl>
        </DialogContent>
      </Dialog>

      {assessNotes(notes, project.durationSeconds) === 'thin' && (
        <div
          className="flex items-start gap-2 rounded-xl border border-gh-yellow/50 bg-gh-yellow/10 px-4 py-3 text-sm text-gh-yellow"
          role="status"
          data-testid="thin-warning"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span>
            Very little was found in this recording — it may not be a clear recording of an instrument, or the wrong
            instrument may be selected. Check it by ear, or go back and try another file.
          </span>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        Automatic transcription is a starting point: check it by ear.{' '}
        {arrangement.droppedNotes === 1 && '1 note was left out because it could not be played together with the others on this instrument.'}
        {arrangement.droppedNotes > 1 &&
          `${arrangement.droppedNotes} notes were left out because they could not be played together on this instrument.`}
      </p>

      <Tour steps={PROJECT_TOUR} open={tour.open} onClose={tour.close} />
    </div>
  );
};

const ProjectPage = () => {
  const { id = '' } = useParams();
  // No menu music over a song.
  useMenuMusic(false);
  const { data: project, error, isLoading } = useQuery({
    queryKey: ['project', id],
    queryFn: async () => {
      const result = await requireApi().getProject(id);
      if (!result.ok) throw new Error(result.error.message);
      return result.value;
    },
    // Read from disk at every visit: the editor starts from what it is given, and a copy cached from
    // an earlier visit would lack the edits and versions made since.
    gcTime: 0,
  });

  if (isLoading) {
    return (
      <div className="flex justify-center py-24 text-muted-foreground">
        <Loader2 className="h-5 w-5 mr-2 animate-spin" /> Loading project…
      </div>
    );
  }
  if (!project) {
    return (
      <div className="max-w-xl mx-auto py-24 text-center">
        <p className="mb-4">{error instanceof Error ? error.message : 'Project not found.'}</p>
        <Button asChild variant="outline"><Link to="/library">Back to library</Link></Button>
      </div>
    );
  }
  // Keyed so switching projects resets the editor state.
  return <ProjectEditor key={project.id} project={project} />;
};

export default ProjectPage;
