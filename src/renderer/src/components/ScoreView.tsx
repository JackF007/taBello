import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlphaTabApi, LayoutMode, LogLevel, model, NotationElement, PlayerMode, ScrollMode, synth } from '@coderline/alphatab';
import { AudioLines, ChevronLeft, ChevronRight, FlipHorizontal2, Guitar, Hourglass, Loader2, Pause, Play, Repeat, RotateCcw, Square, Timer, X, ZoomIn } from 'lucide-react';
import type { ToneProfile } from '../../../shared/tone';
import { attachTone, cleanTone } from '@/lib/instrument/tone';
import { audition } from '@/lib/instrument/audition';
import Equalizer from '@/components/Equalizer';
import Fretboard, { type FretboardNote } from '@/components/Fretboard';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Toggle } from '@/components/ui/toggle';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { formatDuration } from '@/lib/format';
import type { NoteLocation } from '@/lib/music/edit';
import { createMediaHandler, mediaTimeToScore } from '@/lib/playAlong';
import { adjacentAttack, loopRange, trainingRate, type Attack, type LoopPoint } from '@/lib/music/practice';
import { alphaTexPitch } from '@/lib/music/theory';
import { isOverlayOpen } from '@/lib/overlay';

import type { InstrumentId } from '../../../shared/instruments';

const loadInstrument = () => import('./Instrument3D');
const Instrument3D = lazy(loadInstrument);
// Parse Three.js on intent. The canvas and WebGL context still wait for the click.
const prepareInstrument = () => { void loadInstrument().catch(() => undefined); };

interface ScoreViewProps {
  toneProfile?: ToneProfile;
  /** alphaTex source of the score to render. */
  tex: string;
  /** The original recording, to play the score along with it. */
  media?: HTMLMediaElement | null;
  /** The part of the recording written (a track saved when it was separated), to play along with it. */
  trackMedia?: HTMLMediaElement | null;
  /** What is heard, when the page decides it (with onSourceChange). */
  source?: PlaybackSource;
  onSourceChange?: (source: PlaybackSource) => void;
  /** Time in the recording, in seconds, where bar 1 starts. */
  mediaOffset?: number;
  /**
   * When set, notes can be picked: a click on one selects it (and moves the cursor there), a click
   * elsewhere passes null.
   */
  onNoteClick?: (location: NoteLocation | null) => void;
  /** Note to highlight. */
  selected?: NoteLocation | null;
  /**
   * When set, a note can be dragged: on the staff up or down by lines and spaces, on the tab onto
   * another string, and left or right in time (in bars, a fraction of the width of its bar). Called
   * on release.
   */
  onNoteDrag?: (location: NoteLocation, drag: NoteDrag) => void;
  /** What a drag in progress would do, shown next to the pointer. */
  dragLabel?: (location: NoteLocation, drag: NoteDrag) => string;
  /** Changing this plays the selected note (after an edit, to hear it). */
  previewKey?: number;
  /**
   * Changing this means a note was edited: the transcription is played from then on (the original
   * recording cannot sound an edit).
   */
  editKey?: number;
  /**
   * The instrument's neck, to show where the notes being played are: open-string names, lowest
   * first. With a note selected, `alternatives` are the other places it can be played (frets from
   * the nut), and picking one calls `onPick` with its string.
   */
  neck?: { instrument: InstrumentId; tuning: number[]; strings: string[]; capo: number; frets: number; alternatives?: { string: number; fret: number }[]; onPick?: (string: number) => void; onMove?: (string: number, fret: number) => void };
  /** Extra controls for the transport bar. */
  controls?: ReactNode;
  /** An extra toolbar row below the transport bar. */
  toolbar?: ReactNode;
}

/** What is heard: the transcription (synthesized), the recording, or the part written alone. */
export type PlaybackSource = 'synth' | 'original' | 'track';
type Source = PlaybackSource;

export interface NoteDrag {
  /** Where the note was taken: its head on the staff, or its number on the tab. */
  on: 'staff' | 'tab';
  /** Lines and spaces up on the staff, or strings up on the tab (negative: down). */
  steps: number;
  bars: number;
}

/** Pixels before a press becomes a drag. */
const DRAG_THRESHOLD = 5;
/** The score's scale, and alphaTab's staff space at scale 1 (its music font size, 36, over 4). */
const SCALE = 0.9;
const STAFF_SPACE = 9;
/** A line or a space of the staff, and the distance between two strings of the tab, in pixels. */
const STAFF_STEP = (STAFF_SPACE * SCALE) / 2;
const TAB_LINE = Math.floor(STAFF_SPACE * 1.5) * SCALE;
/**
 * The ledger lines a note at height `y` needs, given the staff's five lines (top first): one every
 * line space beyond the staff, up to the note.
 */
function ledgerLines(staff: number[], y: number): number[] {
  if (staff.length < 5) return [];
  const gap = (staff[4] - staff[0]) / 4;
  const lines: number[] = [];
  for (let line = staff[0] - gap; line >= y - gap / 4; line -= gap) lines.push(line);
  for (let line = staff[4] + gap; line <= y + gap / 4; line += gap) lines.push(line);
  return lines;
}

/** How far from a note head a press still takes the note. */
const HIT_SLOP = 6;

const SPEEDS = ['0.25', '0.4', '0.5', '0.6', '0.7', '0.75', '0.8', '0.9', '1', '1.1', '1.25'];
const ZOOMS = [
  { value: '0.8', label: '80%' },
  { value: '0.9', label: '90%' },
  { value: '1', label: '100%' },
  { value: '1.15', label: '115%' },
];
/** The lens: its radius in pixels, and how much it magnifies. */
const LENS_RADIUS = 70;
const LENS_ZOOM = 2.2;
/** Pixels of the score kept in sight above the line being played. */
const SCROLL_CONTEXT = 24;

// Tab numbers take the Guitar Hero fret colors, from the lowest string up.
const STRING_COLORS = ['#2ee05a', '#ff3355', '#ffd600', '#2e9bff', '#ff8a1f', '#b45cff'];

/** Colors each tablature number by its string, so strings are easy to follow at a glance. */
function colorTabByString(score: model.Score): void {
  for (const track of score.tracks) {
    for (const staff of track.staves) {
      if (!staff.showTablature) continue;
      for (const bar of staff.bars) {
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
            for (const note of beat.notes) {
              const style = new model.NoteStyle();
              // alphaTab numbers strings from 1 = lowest.
              style.colors.set(model.NoteSubElement.GuitarTabFretNumber, model.Color.fromJson(STRING_COLORS[(note.string - 1) % STRING_COLORS.length]));
              note.style = style;
            }
          }
        }
      }
    }
  }
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Renders notation and tablature with alphaTab and plays it back, either with the bundled soundfont
 * or by following the original recording (cursor in sync, same speed and loop controls).
 */
const ScoreView = ({
  toneProfile,
  tex,
  media = null,
  trackMedia = null,
  source: chosenSource,
  onSourceChange,
  mediaOffset = 0,
  onNoteClick, selected = null, onNoteDrag, dragLabel, previewKey, editKey, neck, controls, toolbar }: ScoreViewProps) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickyRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lensCloneRef = useRef<HTMLDivElement>(null);
  const apiRef = useRef<AlphaTabApi | null>(null);
  const [ownSource, setOwnSource] = useState<Source>('synth');
  const source = chosenSource ?? ownSource;
  const setSource = useCallback(
    (next: Source) => {
      setOwnSource(next);
      onSourceChange?.(next);
    },
    [onSourceChange],
  );
  // The recording, or the track, the score follows (null: the transcription is synthesized).
  const external = source === 'original' ? media : source === 'track' ? trackMedia : null;
  const isOriginal = external !== null;
  const [isRendering, setIsRendering] = useState(true);
  /** The score whose notes are laid out (and where they are drawn is known). */
  const [laidOut, setLaidOut] = useState<string | null>(null);
  const [isPlayerReady, setIsPlayerReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [metronome, setMetronome] = useState(false);
  /** A bar of clicks before playing starts. */
  const [countIn, setCountIn] = useState(false);
  const [showNeck, setShowNeck] = useState(true);
  /** Notes sounding now (from the playback cursor), and the one selected for editing. */
  const [playing, setPlaying] = useState<FretboardNote[]>([]);
  const [chosen, setChosen] = useState<FretboardNote | null>(null);
  const [loop, setLoop] = useState(false);
  const [hasRange, setHasRange] = useState(false);
  const [in3D, setIn3D] = useState(false);
  const [full, setFull] = useState(false);
  const [hands, setHands] = useState(false);
  const [wireframe, setWireframe] = useState(false);
  const [tone, setTone] = useState(0.65);
  const [showTone, setShowTone] = useState(false);
  const [sound, setSound] = useState(cleanTone);
  const soundRef = useRef(sound);
  soundRef.current = sound;
  const [picked, setPicked] = useState<FretboardNote | null>(null);
  const fretAudio = useRef<AudioContext | null>(null);
  useEffect(() => () => { void fretAudio.current?.close(); }, []);
  useEffect(() => { setPicked(null); }, [isPlaying, in3D, selected, neck?.tuning, neck?.capo]);
  const [flipped, setFlipped] = useState(false);
  const [resetView, setResetView] = useState(0);
  const [followFrets, setFollowFrets] = useState(false);
  const [markers, setMarkers] = useState<{ a: LoopPoint; b?: LoopPoint } | null>(null);
  const resume = useRef<{ tex: string; tick: number; range: AlphaTabApi['playbackRange']; playing: boolean } | null>(null);
  const [speed, setSpeed] = useState('1');
  const [training, setTraining] = useState(false);
  const [passes, setPasses] = useState(0);
  const [attacks, setAttacks] = useState<Attack[]>([]);
  const [cursorTick, setCursorTick] = useState(0);
  const [phrase, setPhrase] = useState<AlphaTabApi['playbackRange']>(null);
  const [zoom, setZoom] = useState(String(SCALE));
  const [position, setPosition] = useState({ currentMs: 0, endMs: 0, currentBar: 1, totalBars: 1 });
  const [error, setError] = useState<string | null>(null);
  const [highlights, setHighlights] = useState<Box[]>([]);
  /** The selected note's moment, as a band across the staves (where a dragged note leaves from). */
  const [column, setColumn] = useState<Box | null>(null);
  /** What the dragged note becomes, shown in a lens around it (centre, in the score's pixels). */
  const [dragTip, setDragTip] = useState<{ x: number; y: number; text: string } | null>(null);
  /** Where a dragged note would land, drawn over the score, and its moment when moved in time. */
  const [ghost, setGhost] = useState<Box | null>(null);
  /** The score's drawing under a dragged note, shown magnified around it. */
  const [lens, setLens] = useState<(Box & { svg: SVGSVGElement | null; font: string; on: 'staff' | 'tab'; staff: number[] }) | null>(null);
  const lensRef = useRef<typeof lens>(null);
  const [target, setTarget] = useState<Box | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fallbackToNeck = useCallback(() => {
    setIn3D(false);
    setNotice('3D needs WebGL 2. You can keep playing in 2D.');
  }, []);

  // Reset source back to synth when original media becomes unavailable (e.g. while transposed).
  useEffect(() => {
    if (source !== 'synth' && !external) {
      setSource('synth');
      setNotice('Original audio is unavailable while transposed; playing the transcription instead.');
    }
  }, [external, source, setSource]);

  // Safely clone the score SVG node into the magnifier lens (no innerHTML / dangerouslySetInnerHTML).
  useEffect(() => {
    const host = lensCloneRef.current;
    if (!host) return;
    host.replaceChildren();
    if (!lens?.svg) return;
    const cloned = lens.svg.cloneNode(true) as SVGSVGElement;
    cloned.style.filter = 'brightness(2.2) saturate(0.6)';
    if (lens.font) {
      for (const el of cloned.querySelectorAll<SVGElement>('.at')) {
        el.style.fontFamily = lens.font;
        el.style.lineHeight = '1';
      }
    }
    host.appendChild(cloned);
  }, [lens]);

  // Latest values for alphaTab callbacks, which are registered once per player.
  const texRef = useRef(tex);
  texRef.current = tex;
  const offsetRef = useRef(mediaOffset);
  offsetRef.current = mediaOffset;
  const noteClickRef = useRef(onNoteClick);
  noteClickRef.current = onNoteClick;
  const dragRef = useRef({ onNoteDrag, dragLabel });
  dragRef.current = { onNoteDrag, dragLabel };
  /** The note pressed: where, on which staff, its head, its beat and its bar's width. */
  const pressRef = useRef<{
    x: number;
    y: number;
    location: NoteLocation;
    on: 'staff' | 'tab';
    head: Box;
    beat: model.Beat;
    barWidth: number;
    /** The staves of the note's line: the height of the band showing where it goes. */
    system: { y: number; h: number };
    /** The drawing of that line, copied into the lens once the drag starts. */
    svg: SVGSVGElement | null;
    dragging?: boolean;
  } | null>(null);
  /** The selected note is to be played once the transcription's sounds are ready. */
  const pendingPreviewRef = useRef(false);
  const loadedTexRef = useRef<string | null>(null);
  const selectedRef = useRef(selected);
  const neckRef = useRef(neck);
  neckRef.current = neck;
  selectedRef.current = selected;
  const settingsRef = useRef({ metronome, countIn, loop, speed, zoom, training });
  settingsRef.current = { metronome, countIn, loop, speed, zoom, training };

  const updateHighlight = useCallback(() => {
    const api = apiRef.current;
    const location = selectedRef.current;
    const beat = location && api?.score?.tracks[0]?.staves[0]?.bars[location.bar]?.voices[location.voice ?? 0]?.beats[location.beat];
    const note = beat?.notes.find((n) => n.string - 1 === location!.string);
    // The note in both staves: its head in the notation and its number in the tablature, so an
    // edit shows in both.
    const bounds = note ? (api?.boundsLookup?.findBeats(beat!)?.flatMap((b) => b.notes ?? []).filter((n) => n.note === note) ?? []) : [];
    setHighlights(bounds.map(({ noteHeadBounds: box }) => ({ x: box.x, y: box.y, w: box.w, h: box.h })));
    const first = bounds[0];
    if (first) {
      const system = first.beatBounds.barBounds.masterBarBounds.visualBounds;
      const beatBox = first.beatBounds.visualBounds;
      setColumn({ x: beatBox.x - 6, y: system.y - 6, w: beatBox.w + 12, h: system.h + 12 });
    } else setColumn(null);
    setChosen(note ? { string: note.string - 1, fret: note.fret + (neckRef.current?.capo ?? 0), selected: true } : null);
  }, []);

  useEffect(updateHighlight, [selected, updateHighlight]);

  /** The line of the score last brought into sight while playing. */
  const lastLineRef = useRef(-1);
  /**
   * Keeps the line being played in sight: when playback moves to a line hidden under the controls or
   * below the window, the page scrolls to put it just under them, with a little of the score above.
   */
  const followLine = useCallback((api: AlphaTabApi, beat: model.Beat) => {
    const line = api.boundsLookup?.findBeat(beat)?.barBounds.masterBarBounds.staffSystemBounds;
    const container = containerRef.current;
    if (!line || !container || line.index === lastLineRef.current) return;
    lastLineRef.current = line.index;
    const top = container.getBoundingClientRect().top + line.realBounds.y;
    const headerHeight = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--header-h')) || 57;
    const covered = headerHeight + (stickyRef.current?.offsetHeight ?? 0);
    if (top >= covered && top + line.realBounds.h <= window.innerHeight) return;
    window.scrollTo({ top: window.scrollY + top - covered - SCROLL_CONTEXT, behavior: 'smooth' });
  }, []);

  /** Plays the selected note with the transcription's sound. */
  const lastPreviewRef = useRef(0);
  const playSelected = useCallback((api: AlphaTabApi) => {
    // One sound for one change, even when both an edit and a new selection ask for it.
    if (performance.now() - lastPreviewRef.current < 300) return;
    lastPreviewRef.current = performance.now();
    const location = selectedRef.current;
    const beat = location && api.score?.tracks[0]?.staves[0]?.bars[location.bar]?.voices[location.voice ?? 0]?.beats[location.beat];
    const note = beat?.notes.find((n) => n.string - 1 === location!.string);
    if (note) api.playNote(note);
  }, []);

  // One alphaTab instance per sound source: switching player modes means a new player.
  useEffect(() => {
    if (!containerRef.current || !scrollRef.current) return;
    const original = external !== null;
    setIsPlayerReady(false);
    setIsPlaying(false);
    let previous = resume.current;
    resume.current = null;
    setHasRange(false);
    // Relative paths: assets are bundled in public/assets and served from the app's own origin.
    const api = new AlphaTabApi(containerRef.current, {
      core: { logLevel: LogLevel.Warning, fontDirectory: './assets/font/', includeNoteBounds: true },
      // Dynamics are not detected, so alphaTab's default marking would be made up.
      notation: { elements: new Map([[NotationElement.EffectDynamics, false]]) },
      display: {
        layoutMode: LayoutMode.Page,
        scale: Number(settingsRef.current.zoom) || SCALE,
        resources: {
          mainGlyphColor: '#eeeef8',
          secondaryGlyphColor: '#a3a3c2',
          scoreInfoColor: '#eeeef8',
          staffLineColor: '#58558a',
          barSeparatorColor: '#7c78b8',
          barNumberColor: '#ff8a1f',
          elementFonts: new Map([[NotationElement.ScoreTitle, '28px "Russo One", sans-serif']]),
        },
      },
      player: {
        playerMode: original ? PlayerMode.EnabledExternalMedia : PlayerMode.EnabledSynthesizer,
        // GeneralUser GS guitars and bass, built by scripts/build-soundfont.py.
        soundFont: './soundfont/generaluser-gs-tabello.sf2',
        scrollElement: scrollRef.current,
        // Scroll to the line being played with some of the score above it in sight (at the start: the
        // title and chord diagrams).
        scrollOffsetY: -SCROLL_CONTEXT,
        scrollMode: ScrollMode.Off,
        enableCursor: true,
        enableAnimatedBeatCursor: true,
        enableUserInteraction: true,
      },
    });
    api.scoreLoaded.on((score) => {
      colorTabByString(score);
      // Merge the voices once per score, so stepping a fingerstyle passage moves
      // bass and melody together, regardless of ties or rests in either voice.
      const byTick = new Map<number, Attack['notes']>();
      if (neckRef.current) {
        for (const bar of score.tracks[0]?.staves[0]?.bars ?? []) {
          for (const voice of bar.voices) for (const beat of voice.beats) {
            for (const n of beat.notes) {
              if (n.isTieDestination || n.string <= 0) continue;
              const tick = beat.absolutePlaybackStart;
              const notes = byTick.get(tick) ?? [];
              notes.push({ string: n.string - 1, fret: n.fret + neckRef.current.capo });
              byTick.set(tick, notes);
            }
          }
        }
      }
      setAttacks(Array.from(byTick, ([tick, notes]) => ({ tick, notes })).sort((a, b) => a.tick - b.tick));
      setPosition((p) => ({ ...p, totalBars: Math.max(1, score.masterBars.length) }));
    });
    api.renderStarted.on(() => setIsRendering(true));
    // Note positions are known only once the whole score is laid out: until then the score is
    // still rendering (and a note pressed may not be where it is drawn).
    api.postRenderFinished.on(() => {
      updateHighlight();
      setIsRendering(false);
      setLaidOut(loadedTexRef.current);
    });
    api.playerFinished.on(() => {
      if (apiRef.current !== api || !api.isLooping || !settingsRef.current.training) return;
      const rate = trainingRate(api.playbackSpeed);
      setPasses((n) => n + 1);
      if (rate !== api.playbackSpeed) {
        api.playbackSpeed = rate;
        setSpeed(String(rate));
      }
    });
    // The notes under the cursor, for the neck: a picked note bright, a tied one still ringing.
    const showBeats = (activeBeats: model.Beat[]) => {
      if (activeBeats[0]) {
        setCursorTick(Math.max(...activeBeats.map((b) => b.absolutePlaybackStart)));
        const barNum = activeBeats[0].voice.bar.index + 1;
        setPosition((prev) => (prev.currentBar === barNum ? prev : { ...prev, currentBar: barNum }));
        if (api.playerState === synth.PlayerState.Playing) followLine(api, activeBeats[0]);
      }
      const capo = neckRef.current?.capo ?? 0;
      setPlaying(
        activeBeats
          .filter((beat) => beat.voice.bar.staff.index === 0 && beat.voice.bar.staff.track.index === 0)
          .flatMap((beat) => beat.notes.map((n) => ({ string: n.string - 1, fret: n.fret + capo, ringing: n.isTieDestination,
            tick: beat.absolutePlaybackStart, duration: beat.playbackDuration,
            bend: n.bendPoints ?? undefined, vibrato: !!(n.vibrato || beat.vibrato),
           }))),
      );
    };
    api.activeBeatsChanged.on(({ activeBeats }) => showBeats(activeBeats));
    // alphaTab only publishes active beats during playback. While paused, derive
    // both the displayed notes and the step origin from the same score beat.
    const showPausedBeat = (tick: number) => {
      const lookup = api.tickCache?.findBeat(new Set([0]), Math.round(tick));
      if (lookup) showBeats(lookup.beatLookup.highlightedBeats.map((item) => item.beat));
      else {
        setCursorTick(tick);
        setPlaying([]);
      }
    };
    api.playerPositionChanged.on((e) => {
      if (e.isSeek && api.playerState !== synth.PlayerState.Playing) showPausedBeat(e.currentTick);
      setPosition((prev) =>
        Math.abs(prev.currentMs - e.currentTime) < 120 && prev.endMs === e.endTime
          ? prev
          : { ...prev, currentMs: e.currentTime, endMs: e.endTime },
      );
    });
    let detachTone: (() => void) | undefined;
    api.playerReady.on(() => {
      if (!original && !detachTone && api.player) detachTone = attachTone(api.player.output, () => soundRef.current);
      if (original) (api.player!.output as synth.IExternalMediaSynthOutput).handler = createMediaHandler(external, () => offsetRef.current);
      const { metronome: click, countIn: counting, loop: looping, speed: rate } = settingsRef.current;
      api.metronomeVolume = click && !original ? 1 : 0;
      api.countInVolume = counting && !original ? 1 : 0;
      api.isLooping = looping;
      api.playbackSpeed = Number(rate);
      setIsPlayerReady(true);
      // A source switch rebuilds alphaTab. Keep the musical position, independent
      // of playback speed, tempo changes and the recording's lead-in.
      if (previous && previous.tex === loadedTexRef.current && apiRef.current === api) {
        if (previous.range) api.playbackRange = previous.range;
        api.tickPosition = previous.tick;
        if (previous.playing && !pendingPreviewRef.current) api.play();
      }
      previous = null;
      if (pendingPreviewRef.current && !original) {
        pendingPreviewRef.current = false;
        playSelected(api);
      }
    });
    api.playerStateChanged.on((e) => {
      const nowPlaying = e.state === synth.PlayerState.Playing;
      setIsPlaying(nowPlaying);
      // Never play the native media element over synth playback.
      if (nowPlaying && !original && media && !media.paused) media.pause();
      if (nowPlaying && !original && trackMedia && !trackMedia.paused) trackMedia.pause();
      // The score follows the cursor once it plays: opened, it stays at its top (title, chord diagrams).
      // The page follows the line played (see followLine): alphaTab's own scrolling would measure
      // the whole page as its window.
      if (nowPlaying) lastLineRef.current = -1;
    });
    api.playbackRangeChanged.on(({ playbackRange }) => {
      if (apiRef.current !== api) return;
      setHasRange(playbackRange !== null);
      setPhrase(playbackRange);
      // Selecting bars directly in the score supersedes A/B.
      setMarkers((m) => {
        if (!m || !playbackRange) return m?.b ? null : m;
        return m.a.tick === playbackRange.startTick && m.b?.tick === playbackRange.endTick ? m : null;
      });
    });
    api.error.on((e) => {
      console.error('alphaTab error', e);
      setError(e.message);
      setIsRendering(false);
      setLaidOut(loadedTexRef.current);
    });
    apiRef.current = api;
    setError(null);
    loadedTexRef.current = texRef.current;
    api.tex(texRef.current);

    // Follow the recording's clock: smoothly while it plays, and when it is paused or sought with
    // its own controls.
    const cleanups: (() => void)[] = [];
    if (external) {
      const output = () => api.player?.output as synth.IExternalMediaSynthOutput | undefined;
      const sync = () => output()?.updatePosition(mediaTimeToScore(external.currentTime, offsetRef.current, external.playbackRate));
      let frame = 0;
      const tick = () => {
        sync();
        frame = requestAnimationFrame(tick);
      };
      const onPlay = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(tick);
        if (api.playerState !== synth.PlayerState.Playing) api.play();
      };
      const onPause = () => {
        cancelAnimationFrame(frame);
        sync();
        if (api.playerState === synth.PlayerState.Playing) api.pause();
      };
      const onSeeked = () => {
        sync();
        if (external.paused) showPausedBeat(api.tickPosition);
      };
      external.addEventListener('play', onPlay);
      external.addEventListener('pause', onPause);
      external.addEventListener('seeked', onSeeked);
      cleanups.push(() => {
        cancelAnimationFrame(frame);
        external.removeEventListener('play', onPlay);
        external.removeEventListener('pause', onPause);
        external.removeEventListener('seeked', onSeeked);
        external.pause();
        external.playbackRate = 1;
      });
    } else if (media) {
      // If the user hits Play on the native <video>/<audio> while in synth mode, pause synth to avoid overlapping audio.
      const onNativePlay = () => {
        if (api.playerState === synth.PlayerState.Playing) api.pause();
      };
      media.addEventListener('play', onNativePlay);
      cleanups.push(() => media.removeEventListener('play', onNativePlay));
    }
    return () => {
      if (api.player && loadedTexRef.current && api.endTick > 0) {
        resume.current = {
          tex: loadedTexRef.current, tick: api.tickPosition, range: api.playbackRange,
          playing: api.playerState === synth.PlayerState.Playing,
        };
      }
      cleanups.forEach((cleanup) => cleanup());
      detachTone?.();
      api.destroy();
      apiRef.current = null;
    };
  }, [source, external, media, trackMedia, updateHighlight, playSelected, followLine]);

  useEffect(() => {
    const api = apiRef.current;
    if (!api || tex === loadedTexRef.current) return;
    setError(null);
    if (api.playbackRange) {
      api.isLooping = false;
      setLoop(false);
    }
    api.stop();
    setTraining(false);
    setCursorTick(0);
    setPhrase(null);
    setMarkers(null);
    setHasRange(false);
    api.playbackRange = null;
    setPlaying([]);
    loadedTexRef.current = tex;
    api.tex(tex);
  }, [tex]);

  const editable = !!onNoteClick;
  // Busy from the moment a new score is given (an edit), not only once alphaTab starts on it.
  const busy = isRendering || laidOut !== tex;

  // Plays the selected note, to hear it or an edit (with the transcription's sound only: the
  // original recording cannot play one note).
  useEffect(() => {
    const api = apiRef.current;
    if (!previewKey || !api || !selectedRef.current || isOriginal) return;
    if (isPlayerReady) playSelected(api);
    else pendingPreviewRef.current = true;
    // Only a new key plays: not a change of selection or player.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewKey]);

  // An edit is heard: the original recording cannot play it, so the transcription takes over.
  useEffect(() => {
    if (!editKey || !isOriginal) return;
    pendingPreviewRef.current = true;
    setSource('synth');
    setNotice('Playing the transcription now, so you hear your changes.');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editKey]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Taking a note: a press on a note head (staff) or number (tab) selects it, and dragging it moves
  // it; a press anywhere else is alphaTab's (moving the cursor, selecting bars to loop). The
  // pointer is followed on the whole window, so the drag can leave the score.
  useEffect(() => {
    if (!editable) return;
    const container = containerRef.current;
    if (!container) return;
    /** The note under a point of the score, with the staff it was taken on. */
    const noteAt = (x: number, y: number) => {
      const lookup = apiRef.current?.boundsLookup;
      if (!lookup) return null;
      const near = (box: { x: number; y: number; w: number; h: number }) =>
        Math.max(box.x - x, x - box.x - box.w, 0) + Math.max(box.y - y, y - box.y - box.h, 0);
      // Every note head of the bar under the point, in all voices: a melody note and the bass note
      // under it share a moment, and alphaTab's own lookup finds only one of their beats.
      const heads = lookup.staffSystems
        .filter((system) => near({ ...system.realBounds, x }) <= HIT_SLOP)
        .flatMap((system) => system.bars.filter((bar) => near({ ...bar.realBounds, y }) <= HIT_SLOP))
        .flatMap((bar) => bar.bars)
        .flatMap((bar) => bar.beats)
        .flatMap((beat) => beat.notes ?? []);
      const hit = heads.filter((n) => near(n.noteHeadBounds) <= HIT_SLOP).sort((a, b) => near(a.noteHeadBounds) - near(b.noteHeadBounds))[0];
      if (!hit) return null;
      // The same note on both staves: the notation's head is above the tab's number.
      const same = heads.filter((n) => n.note === hit.note).sort((a, b) => a.noteHeadBounds.y - b.noteHeadBounds.y);
      const on: 'staff' | 'tab' = same.length > 1 && same.indexOf(hit) > 0 ? 'tab' : 'staff';
      const { x: hx, y: hy, w, h } = hit.noteHeadBounds;
      const bar = hit.beatBounds.barBounds.masterBarBounds.visualBounds;
      return { note: hit.note, beat: hit.note.beat, on, head: { x: hx, y: hy, w, h }, barWidth: bar.w, system: { y: bar.y, h: bar.h } };
    };
    const local = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };
    const measure = (e: PointerEvent): NoteDrag | null => {
      const press = pressRef.current;
      if (!press) return null;
      const dx = e.clientX - press.x;
      const dy = e.clientY - press.y;
      if (!press.dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD) return null;
      press.dragging = true;
      const scaleFactor = (Number(settingsRef.current.zoom) || SCALE) / SCALE;
      const steps = -Math.round(dy / ((press.on === 'staff' ? STAFF_STEP : TAB_LINE) * scaleFactor));
      return { on: press.on, steps, bars: dx / press.barWidth };
    };
    const onDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const { x, y } = local(e);
      const found = noteAt(x, y);
      if (!found) {
        noteClickRef.current?.(null);
        return;
      }
      // The press is the note's: alphaTab does not start selecting bars from it.
      const api = apiRef.current!;
      api.settings.player.enableUserInteraction = false;
      const { note, beat, on, head, barWidth, system } = found;
      const location = { bar: beat.voice.bar.index, beat: beat.index, string: note.string - 1, voice: beat.voice.index };
      // The drawing of the line pressed (alphaTab draws the score in several pieces).
      const svg =
        [...container.querySelectorAll('svg')].find((piece) => {
          const r = piece.getBoundingClientRect();
          return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        }) ?? null;
      pressRef.current = { x: e.clientX, y: e.clientY, location, on, head, beat, barWidth: barWidth || 1, system, svg };
      // Release focus from any previously clicked button/dropdown trigger so arrow keys & Space act on the score.
      if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
        document.activeElement.blur();
      }
      noteClickRef.current?.(location);
    };
    const onMove = (e: PointerEvent) => {
      const press = pressRef.current;
      if (!press) {
        // A hand over a note: it can be taken.
        if (e.target instanceof Node && container.contains(e.target)) {
          const { x, y } = local(e);
          container.style.cursor = noteAt(x, y) ? 'grab' : '';
        }
        return;
      }
      const drag = measure(e);
      if (!drag) return;
      container.style.cursor = 'grabbing';
      const scaleFactor = (Number(settingsRef.current.zoom) || SCALE) / SCALE;
      const lift = drag.steps * (press.on === 'staff' ? STAFF_STEP : TAB_LINE) * scaleFactor;
      const x = press.head.x + (e.clientX - press.x);
      setGhost({ ...press.head, x, y: press.head.y - lift });
      if (!lensRef.current) {
        // The score around the note, magnified: its drawing is copied once, with its music font.
        const origin = container.getBoundingClientRect();
        const box = press.svg?.getBoundingClientRect() ?? origin;
        const glyph = press.svg?.querySelector('.at');
        // The five lines of the staff at the note (thin lines across its bar, wider than a ledger
        // line; the staff's are above the tab's), to draw ledger lines in the lens for a note
        // dragged above or below them.
        const noteX = origin.left + press.head.x + press.head.w / 2;
        const lines = [...(press.svg?.querySelectorAll('rect') ?? [])]
          .map((rect) => rect.getBoundingClientRect())
          .filter((r) => r.height < 2.5 && r.width > press.head.w * 3 && r.left <= noteX && r.right >= noteX)
          .map((r) => r.top + r.height / 2 - origin.top)
          .sort((a, b) => a - b)
          .filter((y, i, all) => i === 0 || y - all[i - 1] > 1);
        lensRef.current = {
          svg: press.svg,
          x: box.left - origin.left,
          y: box.top - origin.top,
          w: box.width,
          h: box.height,
          font: glyph ? getComputedStyle(glyph).fontFamily : '',
          on: press.on,
          staff: lines.length >= 5 ? lines.slice(0, 5) : [],
        };
        setLens(lensRef.current);
      }
      setDragTip({ x: x + press.head.w / 2, y: press.head.y - lift + press.head.h / 2, text: dragRef.current.dragLabel?.(press.location, drag) ?? '' });
      setTarget(Math.abs(e.clientX - press.x) > press.head.w ? { x: x - 6, y: press.system.y - 6, w: press.head.w + 12, h: press.system.h + 12 } : null);
    };
    let releaseTimer = 0;
    const resetDrag = () => {
      pressRef.current = null;
      setDragTip(null);
      setGhost(null);
      lensRef.current = null;
      setLens(null);
      setTarget(null);
      container.style.cursor = '';
      const api = apiRef.current;
      window.clearTimeout(releaseTimer);
      // After alphaTab has seen the release, presses elsewhere are its own again.
      releaseTimer = window.setTimeout(() => {
        if (api && apiRef.current === api) api.settings.player.enableUserInteraction = true;
      });
      return api;
    };
    const onUp = (e: PointerEvent) => {
      const press = pressRef.current;
      if (!press) return;
      const drag = measure(e);
      const api = resetDrag();
      if (drag) dragRef.current.onNoteDrag?.(press.location, drag);
      // A click on a note also moves the cursor there (and the recording, when following it).
      else if (api) api.tickPosition = press.beat.absolutePlaybackStart;
    };
    const onAbortDrag = () => {
      if (pressRef.current) resetDrag();
    };
    // Capture: the press is known before alphaTab handles it.
    container.addEventListener('pointerdown', onDown, true);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onAbortDrag);
    window.addEventListener('blur', onAbortDrag);
    return () => {
      window.clearTimeout(releaseTimer);
      container.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onAbortDrag);
      window.removeEventListener('blur', onAbortDrag);
    };
  }, [editable]);

  // Space bar plays and pauses whenever focus is not inside a text field, menu, or dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.ctrlKey || e.metaKey || e.altKey) return;
      const targetEl = e.target as HTMLElement | null;
      if (
        targetEl &&
        (['INPUT', 'TEXTAREA', 'SELECT'].includes(targetEl.tagName) ||
          targetEl.isContentEditable ||
          targetEl.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="button"]'))
      ) {
        return;
      }
      if (isOverlayOpen()) return;
      e.preventDefault();
      apiRef.current?.playPause();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const toggleCountIn = (on: boolean) => {
    setCountIn(on);
    if (apiRef.current) apiRef.current.countInVolume = on ? 1 : 0;
  };

  const toggleMetronome = (on: boolean) => {
    setMetronome(on);
    if (apiRef.current) apiRef.current.metronomeVolume = on ? 1 : 0;
  };

  const toggleLoop = (on: boolean) => {
    setLoop(on);
    if (!on) setTraining(false);
    if (apiRef.current) apiRef.current.isLooping = on;
  };

  const clearRange = () => {
    const api = apiRef.current;
    if (!api) return;
    api.playbackRange = null;
    api.clearPlaybackRangeHighlight();
    setMarkers(null);
    toggleLoop(false);
    setHasRange(false);
  };

  const markLoop = (end: boolean) => {
    const api = apiRef.current;
    if (!api || api.endTime <= 0) return;
    const point = { tick: Math.max(0, Math.round(api.tickPosition)), ratio: Math.max(0, Math.min(1, api.timePosition / api.endTime)) };
    if (!end || !markers) {
      clearRange();
      setMarkers({ a: point });
      return;
    }
    const range = loopRange(markers.a, point);
    if (!range) {
      setNotice('Move the cursor at least a sixteenth note past A, then set B.');
      return;
    }
    setNotice(null);
    setMarkers({ a: markers.a, b: point });
    api.playbackRange = range;
    api.tickPosition = range.startTick;
    toggleLoop(true);
  };

  const loopBar = () => {
    const api = apiRef.current;
    const bar = api?.score?.masterBars[position.currentBar - 1];
    if (!api || !bar || !api.tickCache) return;
    const { start, end } = api.tickCache.getMasterBar(bar);
    if (end <= start) return;
    setMarkers(null);
    setPasses(0);
    api.playbackRange = { startTick: start, endTick: end };
    api.tickPosition = start;
    toggleLoop(true);
  };

  const toggleTraining = (on: boolean) => {
    const api = apiRef.current;
    if (!api) return;
    setTraining(on);
    if (!on) return;
    setPasses(0);
    const rate = trainingRate(Number(speed), true);
    api.playbackSpeed = rate;
    setSpeed(String(rate));
    api.tickPosition = api.playbackRange?.startTick ?? 0;
  };

  const activeRange = loop ? phrase : null;
  const previousAttack = adjacentAttack(attacks, cursorTick, -1, activeRange);
  const nextAttack = adjacentAttack(attacks, cursorTick, 1, activeRange);
  const stepTo = (attack: Attack | null) => {
    const api = apiRef.current;
    if (!api || !attack) return;
    if (api.playerState === synth.PlayerState.Playing) api.pause();
    onNoteClick?.(null);
    api.tickPosition = attack.tick;
    setPlaying(attack.notes);
    setCursorTick(attack.tick);
    const beat = api.tickCache?.findBeat(new Set([0]), attack.tick)?.beat;
    if (beat) followLine(api, beat);
  };

  const changeSpeed = (value: string) => {
    if (Number(value) >= 1) setTraining(false);
    setSpeed(value);
    if (apiRef.current) apiRef.current.playbackSpeed = Number(value);
  };

  const changeZoom = (value: string) => {
    setZoom(value);
    const api = apiRef.current;
    if (!api) return;
    api.settings.display.scale = Number(value);
    api.updateSettings();
    api.render();
  };

  const seekRatio = (ratio: number) => {
    const api = apiRef.current;
    if (!api || position.endMs <= 0) return;
    api.timePosition = Math.max(0, Math.min(position.endMs, ratio * position.endMs));
  };

  const progressPct = position.endMs > 0 ? Math.min(100, Math.max(0, (position.currentMs / position.endMs) * 100)) : 0;

  return (
    // Clipped, not hidden: the controls and the neck can then stay in sight while the page scrolls.
    <div className="panel overflow-clip">
      {/* The player's controls, the selected note and the neck stay in sight under the app's header,
          while the score scrolls with the page under them. */}
      <div ref={stickyRef} className="sticky top-[var(--header-h,57px)] z-30 bg-card/95 backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-1.5 border-b px-3 py-1.5" data-tour="player">
        <Button
          onClick={() => apiRef.current?.playPause()}
          disabled={!isPlayerReady}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="btn-fire h-8 rounded-full px-4 text-xs"
        >
          {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
          <span className="ml-1">{isPlaying ? 'Pause' : 'Play'}</span>
        </Button>
        <Button
          variant="outline"
          size="icon"
          className="h-8 w-8 rounded-full"
          onClick={() => {
            apiRef.current?.stop();
            setPlaying([]);
          }}
          disabled={!isPlayerReady}
          aria-label="Stop"
        >
          <Square className="h-3 w-3" />
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <span>
              <Toggle
                pressed={loop}
                onPressedChange={toggleLoop}
                aria-label="Loop"
                disabled={!isPlayerReady}
                className="h-8 rounded-full px-2.5 text-xs data-[state=on]:bg-secondary data-[state=on]:text-gh-yellow"
              >
                <Repeat className="h-3.5 w-3.5 mr-1" /> Loop
              </Toggle>
            </span>
          </TooltipTrigger>
          <TooltipContent>Loop the selected bars (drag across bars in the score), or the whole piece</TooltipContent>
        </Tooltip>
        {(hasRange || markers) && (
          <Button variant="ghost" size="sm" className="h-7 rounded-full px-2 text-xs text-gh-blue" onClick={clearRange}>
            <X className="h-3.5 w-3.5 mr-1" /> Clear loop
          </Button>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <span>
              <Toggle
                pressed={metronome && !isOriginal}
                onPressedChange={toggleMetronome}
                aria-label="Metronome"
                disabled={!isPlayerReady || isOriginal}
                className="h-8 rounded-full px-2.5 text-xs data-[state=on]:bg-secondary data-[state=on]:text-gh-yellow"
              >
                <Timer className="h-3.5 w-3.5 mr-1" /> Metronome
              </Toggle>
            </span>
          </TooltipTrigger>
          <TooltipContent>{isOriginal ? 'Metronome is available in Transcription playback mode' : 'Play a steady click on each beat'}</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <span>
              <Toggle
                pressed={countIn && !isOriginal}
                onPressedChange={toggleCountIn}
                aria-label="Count-in"
                disabled={!isPlayerReady || isOriginal}
                className="h-8 rounded-full px-2.5 text-xs data-[state=on]:bg-secondary data-[state=on]:text-gh-yellow"
              >
                <Hourglass className="h-3.5 w-3.5 mr-1" /> Count-in
              </Toggle>
            </span>
          </TooltipTrigger>
          <TooltipContent>{isOriginal ? 'Count-in is available in Transcription playback mode' : 'A bar of clicks before playback starts'}</TooltipContent>
        </Tooltip>
        {neck && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span>
                <Toggle
                  pressed={showNeck}
                  onPressedChange={setShowNeck}
                  aria-label="Neck"
                  className="h-8 rounded-full px-2.5 text-xs data-[state=on]:bg-secondary data-[state=on]:text-gh-yellow"
                >
                  <Guitar className="h-3.5 w-3.5 mr-1" /> Neck
                </Toggle>
              </span>
            </TooltipTrigger>
            <TooltipContent>Show live finger positions on the fretboard</TooltipContent>
          </Tooltip>
        )}
        {controls}
        <Equalizer active={isPlaying} className="h-4 ml-0.5" />
        <div className="flex flex-wrap items-center gap-1.5 ml-auto text-xs text-muted-foreground">
          {(media || trackMedia) && (
            <ToggleGroup
              type="single"
              value={isOriginal ? source : 'synth'}
              onValueChange={(value) => value && setSource(value as Source)}
              aria-label="Sound"
              className="rounded-full border p-0.5"
            >
              <ToggleGroupItem value="synth" className="h-7 rounded-full px-2.5 text-xs" title="Hear the transcription">
                Transcription
              </ToggleGroupItem>
              {media && (
                <ToggleGroupItem value="original" className="h-7 rounded-full px-2.5 text-xs" title="Hear the original recording, with the score following it">
                  <AudioLines className="h-3.5 w-3.5 mr-1" /> Original
                </ToggleGroupItem>
              )}
              {trackMedia && (
                <ToggleGroupItem value="track" className="h-7 rounded-full px-2.5 text-xs" title="Hear this part alone, as separated from the recording, with the score following it">
                  <AudioLines className="h-3.5 w-3.5 mr-1" /> Track
                </ToggleGroupItem>
              )}
            </ToggleGroup>
          )}
          {!isOriginal && neck && (
            <Toggle pressed={showTone} onPressedChange={setShowTone} aria-label="Tone" aria-expanded={showTone}
              className="h-8 rounded-full border px-3 text-xs" title="Adjust the sound of the transcription">
              Tone{sound.targetDb !== undefined || sound.trebleDb || sound.drive ? ' •' : ''}
            </Toggle>
          )}
          <Select value={speed} onValueChange={changeSpeed}>
            <SelectTrigger className="h-8 w-[72px] rounded-full text-xs px-2.5" aria-label="Playback speed" title="Playback speed">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {!SPEEDS.includes(speed) && <SelectItem value={speed}>{Math.round(Number(speed) * 100)}%</SelectItem>}
              {SPEEDS.map((s) => (
                <SelectItem key={s} value={s}>{Math.round(Number(s) * 100)}%</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={zoom} onValueChange={changeZoom}>
            <SelectTrigger className="h-8 w-[76px] rounded-full text-xs gap-1 px-2" aria-label="Score zoom" title="Score zoom">
              <ZoomIn className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ZOOMS.map((z) => (
                <SelectItem key={z.value} value={z.value}>{z.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {!isPlayerReady && !error && (
          <span className="flex items-center text-xs text-muted-foreground">
            <Loader2 className="h-3 w-3 mr-1 animate-spin" /> Loading sounds…
          </span>
        )}
      </div>

      {showTone && !isOriginal && neck && (
        <div role="group" aria-label="Transcription tone" className="flex flex-wrap items-center gap-x-5 gap-y-1 border-b bg-secondary/30 px-3 py-1 text-xs">
          <Toggle disabled={!toneProfile} pressed={sound.targetDb !== undefined}
            onPressedChange={(match) => setSound({ ...sound, targetDb: match ? toneProfile?.balanceDb : undefined })}
            className="h-7 rounded-full border px-3 text-xs data-[state=on]:text-fire"
            title={toneProfile ? `Approximate the recording’s brightness from ${toneProfile.windows} attacks` : 'Transcribe again with at least three clear attacks to estimate brightness'}>
            Match tone
          </Toggle>
          <label className="flex items-center gap-2">Treble
            <input type="range" min="-9" max="9" value={sound.trebleDb} className="w-24 accent-fire" aria-label="Treble"
              onChange={(e) => setSound({ ...sound, trebleDb: Number(e.target.value) })} />
            <span className="w-10 tabular-nums text-muted-foreground">{sound.trebleDb} dB</span>
          </label>
          <label className="flex items-center gap-2">Drive
            <input type="range" min="0" max="100" value={Math.round(sound.drive * 100)} className="w-24 accent-fire" aria-label="Drive"
              onChange={(e) => setSound({ ...sound, drive: Number(e.target.value) / 100 })} />
            <span className="w-9 tabular-nums text-muted-foreground">{Math.round(sound.drive * 100)}%</span>
          </label>
          <Button className="ml-auto h-7 text-xs" variant="ghost" onClick={() => setSound(cleanTone)}>Reset tone</Button>
        </div>
      )}

      {/* Compact playback progress scrubber + bar/time counter */}
      {isPlayerReady && position.endMs > 0 && (
        <div className="flex items-center gap-2.5 border-b bg-background/30 px-3 py-1 text-[11px] leading-none text-muted-foreground">
          <button type="button" aria-label="Loop current bar" title="Repeat just this bar"
            onClick={loopBar} className="flex items-center gap-1 rounded px-1 py-1.5 tabular-nums shrink-0 font-medium text-foreground/80 hover:bg-secondary hover:text-gh-yellow">
            <Repeat className="h-3 w-3" /> Bar {position.currentBar} / {position.totalBars}
          </button>
          {loop && (
            <Toggle pressed={training} onPressedChange={toggleTraining} aria-label="Build speed"
              title="Start at your reduced speed or 60% if at full tempo. Add 5 percentage points per loop up to full speed."
              className="h-6 shrink-0 rounded-full px-2 text-[11px] data-[state=on]:bg-secondary data-[state=on]:text-gh-yellow">
              {training ? `Pass ${passes + 1} · ${Math.round(Number(speed) * 100)}%` : 'Build speed'}
            </Toggle>
          )}
          <div className="flex items-center gap-1" role="group" aria-label="Practice loop">
            {(['a', 'b'] as const).map((key) => (
              <button
                key={key}
                type="button"
                aria-label={key === 'a' ? 'Set loop start A' : 'Set loop end B'}
                title={key === 'a' ? 'Start a phrase here' : 'Repeat from A to here'}
                disabled={key === 'b' && !markers}
                data-set={!!markers?.[key]}
                className="h-6 w-6 rounded-md border font-semibold text-foreground hover:bg-secondary disabled:opacity-40 data-[set=true]:border-gh-yellow/60 data-[set=true]:text-gh-yellow"
                onClick={() => markLoop(key === 'b')}
              >
                {key.toUpperCase()}
              </button>
            ))}
          </div>
          <div
            role="slider"
            tabIndex={0}
            aria-label="Playback position"
            aria-valuemin={0}
            aria-valuemax={Math.round(position.endMs / 1000)}
            aria-valuenow={Math.round(position.currentMs / 1000)}
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              seekRatio((e.clientX - rect.left) / rect.width);
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                seekRatio((position.currentMs + 3000) / position.endMs);
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                seekRatio((position.currentMs - 3000) / position.endMs);
              }
            }}
            className="relative h-5 min-w-16 flex-1 cursor-pointer rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <div className="absolute inset-x-0 top-[7px] h-1.5 rounded-full bg-secondary overflow-hidden">
              <div className="h-full bg-gradient-to-r from-gh-orange to-gh-yellow transition-[width] duration-100" style={{ width: `${progressPct}%` }} />
            </div>
            {markers && (
              <span className="pointer-events-none absolute top-0.5 h-4 border-l-2 border-gh-yellow bg-gh-yellow/20"
                style={{ left: `${100 * markers.a.ratio}%`, width: `${100 * ((markers.b?.ratio ?? markers.a.ratio) - markers.a.ratio)}%`, borderRightWidth: markers.b ? 2 : 0 }} />
            )}
          </div>
          <span className="tabular-nums shrink-0">
            {formatDuration(position.currentMs / 1000)} / {formatDuration(position.endMs / 1000)}
          </span>
        </div>
      )}

      {toolbar && <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1.5" data-tour="edit">{toolbar}</div>}
      {neck && showNeck && (
        <div className="border-b bg-[#0d0c1b] px-3 py-1" data-tour="neck">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Toggle pressed={in3D} onPressedChange={setIn3D} onPointerEnter={prepareInstrument} onFocus={prepareInstrument}
              aria-label="3D instrument" title="Orbit a 3D model of this instrument"
              className="h-6 shrink-0 rounded-full border px-2.5 text-xs data-[state=on]:border-gh-yellow/40 data-[state=on]:text-gh-yellow">
              3D
            </Toggle>
            {in3D ? (
              <div role="group" aria-label="Camera" className="flex items-center gap-1">
                <ToggleGroup type="single" value={followFrets ? 'follow' : full ? 'full' : 'neck'}
                  onValueChange={(v) => { if (v) { setFollowFrets(v === 'follow'); setFull(v === 'full'); } }}
                  className="rounded-full border p-0.5">
                  {['Full', 'Neck', 'Follow'].map((name) => (
                    <ToggleGroupItem key={name} value={name.toLowerCase()} aria-label={name + ' view'}
                      className="h-6 rounded-full px-2.5 text-xs">{name}</ToggleGroupItem>
                  ))}
                </ToggleGroup>
                <Toggle pressed={hands} onPressedChange={setHands} aria-label="Suggested hands"
                  title="Estimated fingering and fingerpicking pattern from the tab" className="h-6 rounded-full px-2 text-xs">Hands</Toggle>
                <Toggle pressed={wireframe} onPressedChange={setWireframe} aria-label="Wireframe"
                  title="Show the instrument mesh" className="h-6 rounded-full px-2 text-xs">Wireframe</Toggle>
                <Toggle pressed={flipped} onPressedChange={setFlipped} aria-label="Flip instrument"
                  title="Switch between a player's view and a front view" className="h-6 w-6 p-0">
                  <FlipHorizontal2 className="h-3.5 w-3.5" />
                </Toggle>
                <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Reset camera" title="Reset camera"
                  onClick={() => setResetView((n) => n + 1)}><RotateCcw className="h-3.5 w-3.5" /></Button>
              </div>
            ) : (
            <Toggle pressed={followFrets} onPressedChange={setFollowFrets} aria-label="Follow frets"
              title="Zoom to the frets being played. Selecting a note shows the whole neck."
              className="h-6 shrink-0 rounded-full px-2 text-xs data-[state=on]:bg-secondary data-[state=on]:text-gh-yellow">
              <ZoomIn className="mr-1 h-3 w-3" /> Follow frets
            </Toggle>
            )}
            {followFrets && (
              <div role="group" aria-label="Step through notes" className="flex items-center gap-0.5">
                <Button size="icon" variant="ghost" className="h-6 w-6" aria-label="Previous attack" title="Previous note or chord"
                  disabled={!previousAttack || !isPlayerReady} onClick={() => stepTo(previousAttack)}><ChevronLeft className="h-4 w-4" /></Button>
                <Button size="icon" variant="ghost" className="h-6 w-6" aria-label="Next attack" title="Next note or chord"
                  disabled={!nextAttack || !isPlayerReady} onClick={() => stepTo(nextAttack)}><ChevronRight className="h-4 w-4" /></Button>
              </div>
            )}
            <div className="flex flex-wrap gap-2 font-medium tabular-nums" data-testid="live-notes">
              {(picked && in3D && !isPlaying ? [picked] : chosen && !isPlaying ? [chosen] : playing).map((n, i) => {
                const open = neck.tuning[n.string];
                if (open === undefined) return null;
                const name = alphaTexPitch(open + n.fret).toUpperCase().replace('#', '♯');
                return (
                  <span key={i} className="shrink-0" style={{ color: STRING_COLORS[n.string % STRING_COLORS.length] }}>
                    {name} <span className="text-muted-foreground">· {neck.strings[n.string]} {n.fret === neck.capo ? 'open' : 'fret ' + (n.fret - neck.capo)}</span>
                  </span>
                );
              })}
            </div>
            {in3D && picked && !isPlaying && (
              <div className="flex items-center gap-2 text-xs">
                <label className="flex items-center gap-1">Preview tone
                  <input type="range" min="0.05" max="1" step="0.05" value={tone} className="w-16 accent-fire"
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      setTone(value);
                      if (fretAudio.current) audition(fretAudio.current, neck.tuning[picked.string] + picked.fret, value);
                    }} />
                </label>
                {selected && neck.onMove && (
                  <Button size="sm" className="h-6 text-xs" onClick={() => {
                    neck.onMove?.(picked.string, picked.fret);
                    setPicked(null);
                  }}>Replace selected note</Button>
                )}
                <Button variant="ghost" size="icon" className="h-6 w-6" aria-label="Close fret preview" onClick={() => setPicked(null)}>
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
            )}
            {in3D && !picked && !followFrets && <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">Click a fret to play · Drag to rotate · Scroll to zoom</span>}
            {followFrets && nextAttack && (
              <button type="button" className="ml-auto shrink-0 rounded px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary"
                title="Pause on the next note or chord" onClick={() => stepTo(nextAttack)} data-testid="upcoming-notes">
                Next {nextAttack.notes.map((n) => (
                  <span key={n.string} className="ml-1.5 font-medium" style={{ color: STRING_COLORS[n.string % STRING_COLORS.length] }}>
                    {neck.strings[n.string]} {n.fret - neck.capo}
                  </span>
                ))}
              </button>
            )}
          </div>
          {in3D ? (
            <Suspense fallback={<div className="flex h-44 items-center justify-center text-sm">Loading instrument…</div>}>
              <Instrument3D instrument={neck.instrument} strings={neck.strings.length} capo={neck.capo}
                colors={STRING_COLORS} notes={picked && !isPlaying ? [picked] : chosen && !isPlaying ? [chosen] : playing}
                playing={isPlaying} getTick={() => apiRef.current?.tickPosition ?? 0}
                hands={hands} onHandError={() => { setHands(false); setNotice('Hand models unavailable. The 3D neck is still active.'); }}
                wireframe={wireframe} onFret={(string, fret) => {
                  fretAudio.current ??= new AudioContext();
                  audition(fretAudio.current, neck.tuning[string] + fret, tone);
                  if (!isPlaying) setPicked({ string, fret });
                }}
                shot={followFrets ? 'follow' : full ? 'full' : 'neck'} reset={resetView} flipped={flipped} onUnavailable={fallbackToNeck} />
            </Suspense>
          ) : (
          <Fretboard
            follow={followFrets}
            strings={neck.strings}
            colors={STRING_COLORS}
            capo={neck.capo}
            frets={neck.frets}
            // Playing: the notes sounding (and the selected one). Paused with a note selected: that
            // note, and the other places it can be played, to move it there.
            notes={
              chosen && !isPlaying
                ? [chosen, ...(neck.alternatives ?? []).map((a) => ({ ...a, alternative: true }))]
                : followFrets ? playing : [...playing.filter((n) => !chosen || n.string !== chosen.string || n.fret !== chosen.fret), ...(chosen ? [chosen] : [])]
            }
            onPick={neck.onPick}
          />
          )}
        </div>
      )}
      </div>

      {error && <p role="alert" className="px-4 py-3 text-sm text-destructive">Could not render the score: {error}</p>}

      <div ref={scrollRef} data-testid="score" aria-busy={busy} className="relative bg-[#0d0c1b]">
        {notice && (
          <p
            role="status"
            data-testid="score-notice"
            className="pointer-events-none absolute right-3 top-2 z-20 rounded-full border border-gh-yellow/40 bg-card/95 px-3 py-1 text-xs text-gh-yellow shadow-lg backdrop-blur"
          >
            {notice}
          </p>
        )}
        {busy && (
          <div className="absolute inset-x-0 top-6 z-10 flex justify-center text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 mr-2 animate-spin" /> Rendering score…
          </div>
        )}
        <div className="relative">
          {/* Notes can be dragged: no text selection. */}
          {column && selected && (
            <div aria-hidden className="pointer-events-none absolute rounded-xl bg-gh-yellow/[0.07]" style={{ left: column.x, top: column.y, width: column.w, height: column.h }} />
          )}
          {target && (
            <div
              aria-hidden
              data-testid="drag-target"
              className="pointer-events-none absolute rounded-xl border-2 border-dashed border-gh-yellow/50"
              style={{ left: target.x, top: target.y, width: target.w, height: target.h }}
            />
          )}
          <div ref={containerRef} className={`min-h-[300px] ${editable ? 'select-none' : ''}`} />
          {highlights.map((box, i) => (
            <div
              key={i}
              aria-hidden
              data-testid="selected-note"
              className="pointer-events-none absolute rounded-md border-2 border-gh-yellow shadow-[0_0_12px_2px_rgba(255,214,0,0.6)]"
              style={{ left: box.x - 4, top: box.y - 3, width: box.w + 8, height: box.h + 6 }}
            />
          ))}
          {lens && dragTip && ghost && (
            // A lens on the dragged note: the score around where it lands, magnified, with the note there.
            <div
              aria-hidden
              data-testid="drag-lens"
              className="lens-clone pointer-events-none absolute z-[1001] overflow-hidden rounded-full border-2 border-gh-yellow/80 bg-[#0d0c1b] shadow-[0_0_28px_6px_rgba(255,214,0,0.3)]"
              style={{ left: dragTip.x - LENS_RADIUS, top: dragTip.y - LENS_RADIUS, width: LENS_RADIUS * 2, height: LENS_RADIUS * 2 }}
            >
              <div
                ref={lensCloneRef}
                className="absolute origin-top-left"
                style={{
                  left: LENS_RADIUS - (dragTip.x - lens.x) * LENS_ZOOM,
                  top: LENS_RADIUS - (dragTip.y - lens.y) * LENS_ZOOM,
                  width: lens.w,
                  height: lens.h,
                  transform: `scale(${LENS_ZOOM})`,
                }}
              />
              {/* Ledger lines up to the note, when it lands above or below the staff. */}
              {lens.on === 'staff' &&
                ledgerLines(lens.staff, dragTip.y).map((y) => (
                  <div
                    key={y}
                    className="absolute h-[2px] bg-[#d6d4e8]"
                    style={{ left: LENS_RADIUS - ghost.w * LENS_ZOOM, width: ghost.w * 2 * LENS_ZOOM, top: LENS_RADIUS + (y - dragTip.y) * LENS_ZOOM - 1 }}
                  />
                ))}
              {/* The note where it lands: a note head on the staff, its fret number on the tab. */}
              <div
                data-testid="drag-ghost"
                className={`absolute flex items-center justify-center border-2 border-gh-yellow bg-gh-yellow/40 font-display text-base font-bold text-gh-yellow shadow-[0_0_14px_2px_rgba(255,214,0,0.6)] ${
                  lens.on === 'staff' ? '-rotate-[20deg] rounded-[50%]' : 'rounded-md bg-[#0d0c1b]'
                }`}
                style={{
                  left: LENS_RADIUS - ((ghost.w + (lens.on === 'tab' ? 6 : 0)) * LENS_ZOOM) / 2,
                  top: LENS_RADIUS - (ghost.h * LENS_ZOOM) / 2,
                  width: (ghost.w + (lens.on === 'tab' ? 6 : 0)) * LENS_ZOOM,
                  height: ghost.h * LENS_ZOOM,
                }}
              >
                {lens.on === 'tab' && /fret (\d+)/.exec(dragTip.text)?.[1]}
              </div>
            </div>
          )}
          {dragTip && (
            <div
              role="status"
              data-testid="drag-tip"
              className="pointer-events-none absolute z-[1001] -translate-x-1/2 whitespace-nowrap text-center"
              style={{
                left: dragTip.x,
                top: dragTip.y - LENS_RADIUS < 72 ? dragTip.y + LENS_RADIUS + 12 : dragTip.y - LENS_RADIUS - (dragTip.text.includes(' · ') ? 64 : 42),
              }}
            >
              <div className="font-display text-3xl leading-none text-gh-yellow drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">{dragTip.text.split(' · ')[0]}</div>
              {dragTip.text.includes(' · ') && (
                <div className="mt-1 rounded-full bg-card/90 px-2 py-0.5 text-xs font-semibold text-foreground">{dragTip.text.split(' · ').slice(1).join(' · ')}</div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default ScoreView;
