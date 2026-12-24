import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, ShieldCheck, Sparkles } from 'lucide-react';
import AboutAi from '@/components/AboutAi';
import InstrumentPicker from '@/components/InstrumentPicker';
import IsolateControl from '@/components/IsolateControl';
import SampleTracks from '@/components/SampleTracks';
import Tour, { type TourStep } from '@/components/Tour';
import UploadSection from '@/components/UploadSection';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useToast } from '@/hooks/use-toast';
import { requireApi, tabello } from '@/lib/api';
import { formatDuration, isVideoFile } from '@/lib/format';
import { useMenuMusic } from '@/lib/menuMusic';
import { evaluateVideoTab } from '@/lib/music/videoTab';
import { ISOLATE_STAGES, overallPercent, STAGES, VIDEO_ISOLATE_STAGES, VIDEO_STAGES } from '@/lib/progress';
import { useSeparationModel } from '@/lib/separationModel';
import { cn } from '@/lib/utils';
import { useTour } from '@/lib/useTour';
import { watchHand } from '@/lib/vision/handVision';
import type { IpcResult, ProjectSummary, Sensitivity, ViolinMode, TranscriptionProgress } from '../../../shared/ipc';
import { INSTRUMENTS, type InstrumentId } from '../../../shared/instruments';
import type { Sample } from '../../../shared/samples';

interface ReasoningStep {
  id: string;
  text: string;
  done?: boolean;
}

interface ScanTelemetry {
  time: number;
  duration: number;
  frames: number;
  tabFrames: number;
  handFrames: number;
}

const SENSITIVITY_LABELS: Record<Sensitivity, string> = {
  low: 'Strict',
  normal: 'Balanced',
  high: 'Sensitive',
};

const SENSITIVITY_HINTS: Record<Sensitivity, string> = {
  low: 'Ignores background noise and ghost overtones best (recommended for noisy rooms).',
  normal: 'Good balance of note accuracy and clean tablature for most recordings.',
  high: 'Picks up soft or distant notes (recommended for quiet fingerstyle or acoustic demos).',
};

const HOME_TOUR: TourStep[] = [
  { target: 'instrument', title: 'Pick your instrument', body: 'Guitar, bass or ukulele: the tab is written for its neck, its tunings and its range.' },
  { target: 'sensitivity', title: 'How much to write', body: 'Strict keeps only the notes TaBello is sure of; Sensitive also catches quiet ones. Balanced suits most recordings.' },
  { target: 'isolate', title: 'Playing with a band?', body: 'Turn on Isolate to take your instrument out of the mix first. The model runs locally after a one-time download. On CPU this can take longer than the song.' },
  { target: 'drop', title: 'Drop a recording', body: 'Audio or video, up to 15 minutes. Everything happens on your computer: nothing is uploaded.' },
  { target: 'samples', title: 'Or try a sample', body: 'Public-domain pieces to see what TaBello writes before using your own recordings.' },
];

const TranscribePage = () => {
  const [instrument, setInstrument] = useState<InstrumentId>('guitar');
  const [sensitivity, setSensitivity] = useState<Sensitivity>('normal');
  const [violin, setViolin] = useState<ViolinMode>('auto');
  const { data: projects } = useQuery({ queryKey: ['projects'], queryFn: () => requireApi().listProjects(), enabled: !!tabello });
  const latest = projects?.reduce<ProjectSummary | undefined>((a, b) => !a || b.updatedAt > a.updatedAt ? b : a, undefined);
  const [tabCNN, setTabCNN] = useState(false);
  const [isolate, setIsolate] = useState(false);
  const [source, setSource] = useState<{ name: string; isolate: boolean; video: boolean } | null>(null);
  const [progress, setProgress] = useState<TranscriptionProgress | null>(null);
  const [thoughts, setThoughts] = useState<ReasoningStep[]>([]);
  const [scanStats, setScanStats] = useState<ScanTelemetry | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const { data: model } = useSeparationModel();
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const videoJobRef = useRef(false);
  const videoAbortRef = useRef<AbortController | null>(null);
  const startVisionRef = useRef<(() => void) | null>(null);
  const audioDoneRef = useRef(false);
  const visionFractionRef = useRef(0);
  const activeInstrumentRef = useRef<InstrumentId>('guitar');
  const finishedCleanlyRef = useRef(false);

  const pushThought = (id: string, text: string) => {
    setThoughts((prev) => {
      if (prev.some((t) => t.id === id)) return prev;
      return [...prev.map((t) => ({ ...t, done: true })), { id, text, done: false }];
    });
  };

  const finishThoughts = () => {
    setThoughts((prev) => prev.map((t) => ({ ...t, done: true })));
  };

  useEffect(() => {
    return tabello?.onTranscriptionProgress((next) => {
      // For videos, hold off the final 'saving' bar until visual tab/hand analysis finishes too.
      if (videoJobRef.current && next.stage === 'saving') {
        setProgress({ stage: 'transcribing', fraction: 1 });
        return;
      }
      setProgress(next);
      const instName = INSTRUMENTS[activeInstrumentRef.current].name.toLowerCase();
      if (next.stage === 'extracting') {
        pushThought('extracting', 'Extracting audio track and checking for musical instruments (rejecting speech, noise or silence)…');
      } else if (next.stage === 'separating') {
        pushThought('separating', `Musical signal confirmed — isolating the ${instName} stem from the mix…`);
        if (videoJobRef.current) startVisionRef.current?.();
      } else if (next.stage === 'transcribing') {
        pushThought('transcribing', 'Audio verified — listening for notes, chords, rhythmic attacks and pitch contours…');
        if (videoJobRef.current) startVisionRef.current?.();
      } else if (next.stage === 'saving' && !videoJobRef.current) {
        pushThought('saving', 'Building final score and saving project…');
      }
    });
  }, []);
  // Abort any in-flight video scan and clear widget state if the user navigates away mid-scan.
  useEffect(() => {
    return () => {
      if (videoAbortRef.current) {
        videoAbortRef.current.abort();
        videoAbortRef.current = null;
      }
      if (!finishedCleanlyRef.current) {
        void tabello?.setActivityStatus({ state: 'idle', title: '', stage: '', detail: '', percent: 0 });
      }
    };
  }, []);

  // The menu music gives way while a song is being transcribed.
  useMenuMusic(progress === null);

  const run = async (
    name: string,
    withIsolation: boolean,
    part: InstrumentId,
    transcribe: () => Promise<IpcResult<ProjectSummary>>,
    videoFile?: File,
  ) => {
    const isVideo = !!videoFile && isVideoFile(videoFile.name);
    videoJobRef.current = isVideo;
    audioDoneRef.current = false;
    visionFractionRef.current = 0;
    finishedCleanlyRef.current = false;
    activeInstrumentRef.current = part;
    setSource({ name, isolate: withIsolation, video: isVideo });
    setError(null);
    setScanStats(null);
    setThoughts([{ id: 'starting', text: 'Preparing local offline analysis pipeline…', done: false }]);
    setProgress({ stage: 'starting', fraction: 0 });

    let createdProjectId: string | null = null;
    let previewUrl: string | null = null;
    const visionTask: { promise: Promise<Awaited<ReturnType<typeof watchHand>>> | null } = { promise: null };
    const inst = INSTRUMENTS[part];
    const stringCount = inst.tunings[0].strings.length;
    const controller = isVideo && videoFile ? new AbortController() : null;
    if (controller) videoAbortRef.current = controller;

    // Launches video scanning (on-screen tabs + fretting hand) in parallel with audio inference
    // as soon as audio extraction confirms a musical signal, cutting total wait time dramatically.
    const startVision = () => {
      if (!isVideo || !videoFile || !controller || visionTask.promise || controller.signal.aborted) return;
      previewUrl = URL.createObjectURL(videoFile);
      pushThought('watching-start', 'Scanning video frames in parallel for on-screen tablature and fretting hand…');
      visionTask.promise = watchHand(previewUrl, {
        signal: controller.signal,
        stringCount,
        maxFret: inst.frets,
        onProgress: (fraction) => {
          visionFractionRef.current = fraction;
          if (!controller.signal.aborted && audioDoneRef.current) {
            setProgress({ stage: 'watching', fraction });
          }
        },
        onInsight: (insight) => {
          if (insight.kind === 'tab-detected') {
            pushThought('watching-tab', 'On-screen tablature spotted — reading fret numbers, strings and highlighted bars…');
          } else if (insight.kind === 'neck-detected') {
            pushThought('watching-neck', 'Instrument neck and fretting hand detected — tracking finger positions across the fretboard…');
          } else if (insight.kind === 'scan-progress') {
            setScanStats({
              time: insight.time,
              duration: insight.duration,
              frames: insight.frames,
              tabFrames: insight.tabFrames,
              handFrames: insight.handFrames,
            });
            if (insight.fraction >= 0.35 && insight.tabFrames > 0) {
              pushThought(
                'watching-mid',
                'Following scrolling tab bars and cross-checking fret digits across consecutive frames…',
              );
            } else if (insight.fraction >= 0.45 && insight.tabFrames === 0 && insight.handFrames === 0) {
              pushThought(
                'watching-mid-hand',
                'Scanning video timeline for neck close-ups and fret positions…',
              );
            }
            if (insight.fraction >= 0.72 && insight.tabFrames > 0) {
              pushThought(
                'watching-consensus',
                'Building consensus readings for each highlighted bar to filter out compression artifacts…',
              );
            }
            if (insight.fraction >= 0.9) {
              pushThought(
                'watching-wrap',
                insight.tabFrames > 0
                  ? 'Finishing visual scan — preparing to compare on-screen tablature against detected audio notes…'
                  : 'Finishing visual scan — preparing to apply tracked hand positions to the arrangement…',
              );
            }
          }
        },
      });
      // Observe an early failure immediately. The await below still handles the original error.
      void visionTask.promise.catch(() => undefined);
    };
    startVisionRef.current = startVision;

    try {
      const result = await transcribe();
      if (!result.ok) {
        controller?.abort();
        await visionTask.promise?.catch(() => undefined);
        if (result.error.code === 'cancelled') toast({ title: 'Transcription cancelled' });
        else setError(result.error.message);
        return;
      }

      createdProjectId = result.value.id;
      audioDoneRef.current = true;

      // Finish visual analysis (already running in parallel if audio took >1s) and evaluate
      // Priority A (on-screen tab + audio) → Priority B (fretting hand + audio) → Priority C (audio).
      if (isVideo && videoFile && controller) {
        startVision();
        setProgress({ stage: 'watching', fraction: visionFractionRef.current });
        try {
          const vision = await visionTask.promise!;

          if (controller.signal.aborted) throw new DOMException('Stopped', 'AbortError');
          await requireApi().saveProjectVision(createdProjectId, vision);

          let usedVideoTab = false;
          if (vision.tab) {
            const loaded = await requireApi().getProject(createdProjectId);
            if (!loaded.ok) throw new Error(loaded.error.message);
            const heard = loaded.value.notes;
            const evaluation = evaluateVideoTab(vision.tab, heard, inst.tunings, 4, loaded.value.durationSeconds);
            if (evaluation?.preferVideoTab) {
              const bpm = Math.round((4 * 60) / evaluation.reading.barSeconds);
              const matchPct = Math.round(evaluation.audioMatchRatio * 100);
              pushThought(
                'compare-tab',
                `On-screen tab confirmed by audio (${matchPct}% pitch match, ${evaluation.reading.count} notes, ${vision.tab.bars.length} bars, ${evaluation.tuning.name}, ~${bpm} BPM) — prioritizing video tab and syncing beats…`,
              );
              const applied = await requireApi().applyProjectVideoTab(createdProjectId, {
                notes: evaluation.reading.notes,
                metronome: evaluation.reading.clicks,
                tuningId: evaluation.tuning.id,
              });
              usedVideoTab = applied.ok;
              if (!applied.ok) console.warn('Could not apply prioritized video tab', applied.error);
            } else if (evaluation) {
              const matchPct = Math.round(evaluation.audioMatchRatio * 100);
              pushThought(
                'compare-audio',
                `On-screen tab had low agreement with played audio (${matchPct}% match) — falling back to hand & audio analysis.`,
              );
            }
          }
          if (!usedVideoTab && vision.windows.length > 0) {
            const lowFret = Math.min(...vision.windows.map((w) => w.low));
            const highFret = Math.max(...vision.windows.map((w) => w.high));
            pushThought(
              'compare-hand',
              `Fretting hand tracked across ${vision.windows.length} moments (frets ${lowFret}–${highFret}) — prioritizing observed hand positions over audio-only guesses.`,
            );
          } else if (!usedVideoTab) {
            pushThought('compare-none', 'No reliable visual timing or hand position. Using the audio transcription.');
          }
        } catch (visionError) {
          if (visionError instanceof DOMException && visionError.name === 'AbortError') {
            await requireApi().deleteProject(createdProjectId);
            toast({ title: 'Transcription cancelled' });
            return;
          }
          // Video codec could not be decoded in Chromium: keep the audio transcription cleanly.
          console.warn('Video visual analysis could not complete', visionError);
          pushThought('vision-fallback', 'Could not visually decode video frames — continuing with audio transcription.');
        } finally {
          videoAbortRef.current = null;
        }
      }

      setProgress({ stage: 'saving', fraction: 1 });
      pushThought('saving', 'Finalizing score and opening project…');
      finishThoughts();
      finishedCleanlyRef.current = true;
      void tabello?.setActivityStatus({
        state: 'done',
        title: name,
        stage: 'Ready to view',
        detail: 'Transcription complete — click to open your tablature',
        percent: 100,
      });
      await queryClient.invalidateQueries({ queryKey: ['projects'] });
      navigate(`/project/${createdProjectId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      startVisionRef.current = null;
      audioDoneRef.current = false;
      if (previewUrl) URL.revokeObjectURL(previewUrl);
      videoJobRef.current = false;
      videoAbortRef.current = null;
      setProgress(null);
      setScanStats(null);
      setCancelling(false);
      if (!finishedCleanlyRef.current) {
        void tabello?.setActivityStatus({ state: 'idle', title: '', stage: '', detail: '', percent: 0 });
      }
    }
  };

  const useIsolation = isolate && !!model?.installed;
  const start = (selected: File) =>
    run(
      selected.name,
      useIsolation,
      instrument,
      () => requireApi().transcribe(selected, { instrument, sensitivity, violin, tabCNN: instrument === 'guitar' && tabCNN, isolate: useIsolation }),
      selected,
    );

  // A solo sample is transcribed for its instrument; a band mix for the instrument chosen above,
  // isolated when the model is there. Either way the choice above stays as the user left it.
  const trySample = (sample: Sample) => {
    const withIsolation = sample.band ? !!model?.installed : useIsolation;
    const part = sample.band ? instrument : sample.instrument;
    void run(sample.title, withIsolation, part, () =>
      requireApi().transcribeSample(sample.id, { instrument: part, sensitivity, violin, tabCNN: instrument === 'guitar' && part === 'guitar' && tabCNN, isolate: withIsolation }),
    );
  };

  const busy = progress !== null;
  const tour = useTour('home');
  const stages = source?.video
    ? source.isolate
      ? VIDEO_ISOLATE_STAGES
      : VIDEO_STAGES
    : source?.isolate
      ? ISOLATE_STAGES
      : STAGES;
  const currentStage = stages.findIndex((s) => s.stage === progress?.stage);
  const percent = progress ? overallPercent(stages, progress) : 0;

  // Keep the floating background mini-widget synchronized with live transcription & vision progress.
  useEffect(() => {
    if (!progress || !source || finishedCleanlyRef.current) return;
    const activeThought = thoughts.at(-1)?.text ?? '';
    const meta = scanStats
      ? [
          `${formatDuration(scanStats.time)} / ${formatDuration(scanStats.duration)}`,
          `${scanStats.frames}f`,
          scanStats.tabFrames > 0 ? `${scanStats.tabFrames} tab` : '',
          scanStats.handFrames > 0 ? `${scanStats.handFrames} hand` : '',
        ]
          .filter(Boolean)
          .join(' · ')
      : undefined;
    void tabello?.setActivityStatus({
      state: 'active',
      title: source.name,
      stage: stages[currentStage]?.label ?? 'Working',
      detail: activeThought || `${stages[currentStage]?.label ?? 'Processing'}…`,
      percent,
      stagePercent: Math.round((progress.fraction ?? 0) * 100),
      ...(meta ? { meta } : {}),
    });
  }, [progress, source, thoughts, scanStats, stages, currentStage, percent]);

  return (
    <div className="max-w-6xl mx-auto px-6 py-7">
      <header className="mb-6 flex flex-wrap items-center justify-between gap-4 animate-rise-in">
        <h1 className="text-3xl sm:text-4xl">New <span className="text-fire">transcription</span></h1>
        <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <ShieldCheck className="h-4 w-4 text-gh-green" /> Audio stays 100% offline
        </span>
      </header>

      <section className={cn('grid gap-5 animate-rise-in', !busy && 'lg:grid-cols-[1.05fr_1fr]')}>
        <div className={cn('panel p-5 space-y-5', busy && 'hidden')}>
        <div data-tour="instrument">
          <div className="mb-3 flex items-center justify-between gap-2"><h2 className="text-sm uppercase tracking-widest text-muted-foreground">1 · Pick your instrument</h2><AboutAi className="text-muted-foreground" /></div>
          <InstrumentPicker value={instrument} onChange={setInstrument} disabled={busy} />
        </div>

        <div className="space-y-1.5" data-tour="sensitivity">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm uppercase tracking-widest text-muted-foreground">Sensitivity</span>
            <ToggleGroup
              type="single"
              value={sensitivity}
              onValueChange={(value) => value && setSensitivity(value as Sensitivity)}
              disabled={busy}
              className="rounded-full bg-secondary p-1"
            >
              {(Object.keys(SENSITIVITY_LABELS) as Sensitivity[]).map((s) => (
                <ToggleGroupItem
                  key={s}
                  value={s}
                  className="h-8 rounded-full px-4 data-[state=on]:bg-background data-[state=on]:text-foreground"
                >
                  {SENSITIVITY_LABELS[s]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
          <p className="text-xs text-muted-foreground">{SENSITIVITY_HINTS[sensitivity]}</p>
        </div>

        {instrument === 'guitar' && (
          <label className="flex items-start gap-3 text-sm cursor-pointer">
            <input type="checkbox" className="mt-1 accent-fire" checked={tabCNN} disabled={busy} onChange={(e) => setTabCNN(e.target.checked)} />
            <span>Guitar+ · TabCNN
              <span className="block text-xs text-muted-foreground">Cross-check notes and strings locally. Standard EADGBE, no capo. Takes longer and can miss quiet notes.</span>
            </span>
          </label>
        )}

        <div data-tour="isolate">
          <IsolateControl
            instrumentName={INSTRUMENTS[instrument].name.toLowerCase()}
            checked={isolate}
            onCheckedChange={setIsolate}
            disabled={busy}
          />
        </div>

        {instrument === 'guitar' && (
          <div className="border-t pt-4 space-y-2">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <label htmlFor="violin" className="text-sm font-medium">Violin part</label>
              <select id="violin" className="rounded-full border bg-secondary px-3 py-1.5 text-sm" disabled={busy}
                value={violin} onChange={(e) => setViolin(e.target.value as ViolinMode)}>
                <option value="auto">Auto</option>
                <option value="off">Guitar only</option>
                <option value="duet">Guitar + violin</option>
              </select>
            </div>
            <p className="text-xs text-muted-foreground">
              {violin === 'off' ? 'Keep every detected note in the guitar tab.'
                : violin === 'auto' ? 'Create a separate score only for sustained passages that sound bowed.'
                : 'Look for shorter violin phrases too. Notes are estimated from the mix and may include guitar.'}
            </p>
          </div>
        )}
        </div>

        <div className="flex min-w-0 flex-col panel p-5" data-tour="drop">
          <h2 className="text-sm uppercase tracking-widest text-muted-foreground mb-3">2 · Drop your {INSTRUMENTS[instrument].name.toLowerCase()} recording</h2>
          {busy ? (
            <div className="rounded-2xl border bg-background/60 p-6 space-y-5" aria-live="polite">
              <div className="flex items-center gap-4">
                <div className="min-w-0">
                  <p className="font-medium truncate">{source?.name}</p>
                  <p className="text-sm text-muted-foreground">{stages[currentStage]?.label}…</p>
                </div>
                <span className="ml-auto font-display text-3xl tabular-nums text-fire">{percent}%</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  disabled={cancelling}
                  onClick={() => {
                    setCancelling(true);
                    videoAbortRef.current?.abort();
                    void requireApi().cancelTranscription();
                  }}
                >
                  {cancelling ? 'Cancelling…' : 'Cancel'}
                </Button>
              </div>
              <div
                className="h-3 w-full overflow-hidden rounded-full bg-secondary"
                role="progressbar"
                aria-label="Transcription progress"
                aria-valuenow={percent}
                aria-valuemin={0}
                aria-valuemax={100}
              >
                <div className="h-full gh-rainbow transition-[width] duration-500 ease-out" style={{ width: `${percent}%` }}>
                  <div className="h-full w-full progress-stripes" />
                </div>
              </div>
              <ol
                className={cn(
                  'grid gap-2 text-xs',
                  stages.length === 6 ? 'grid-cols-6' : stages.length === 5 ? 'grid-cols-5' : 'grid-cols-4',
                )}
              >
                {stages.map((s, i) => (
                  <li
                    key={s.stage}
                    style={{ '--stage': s.color } as CSSProperties}
                    className={cn(
                      'flex items-center gap-1.5',
                      i < currentStage ? 'text-foreground' : i === currentStage ? 'text-[color:var(--stage)] font-semibold' : 'text-muted-foreground',
                    )}
                  >
                    <span
                      className={cn('h-2 w-2 shrink-0 rounded-full', i <= currentStage ? 'bg-[color:var(--stage)]' : 'bg-secondary', i === currentStage && 'animate-pulse')}
                    />
                    <span className="truncate">{s.label}</span>
                  </li>
                ))}
              </ol>

              {thoughts.length > 0 && (
                <div
                  className="mx-auto max-w-2xl rounded-xl border border-border/70 bg-card/80 px-4 py-3.5 shadow-sm space-y-3"
                  data-testid="analysis-reasoning"
                >
                  <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    <Sparkles className="h-3.5 w-3.5 text-gh-yellow animate-pulse" aria-hidden />
                    <span>TaBello reasoning</span>
                    {progress && (
                      <span className="ml-auto font-mono text-[11px] tabular-nums text-foreground/80">
                        {stages[currentStage]?.label} · {Math.round(progress.fraction * 100)}%
                      </span>
                    )}
                  </div>
                  <ul className="space-y-2 text-xs leading-relaxed">
                    {thoughts.map((step) => (
                      <li
                        key={step.id}
                        className={cn(
                          'flex items-start gap-2 transition-opacity duration-300',
                          step.done ? 'text-muted-foreground/80' : 'text-foreground font-medium',
                        )}
                      >
                        {step.done ? (
                          <Check className="h-3.5 w-3.5 mt-0.5 shrink-0 text-gh-green" aria-hidden />
                        ) : (
                          <Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-gh-yellow animate-spin" aria-hidden />
                        )}
                        <span>{step.text}</span>
                      </li>
                    ))}
                  </ul>
                  {progress && progress.stage !== 'starting' && progress.stage !== 'saving' && (
                    <div className="pt-1 border-t border-border/50 space-y-1.5" data-testid="analysis-subprogress">
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
                        <div
                          className="h-full rounded-full bg-gh-yellow transition-[width] duration-200 ease-out"
                          style={{ width: `${Math.max(2, Math.round(progress.fraction * 100))}%` }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground tabular-nums">
                        {scanStats ? (
                          <>
                            <span>
                              Video {formatDuration(scanStats.time)} / {formatDuration(scanStats.duration)} · {scanStats.frames} frames
                            </span>
                            <span>
                              {scanStats.tabFrames > 0 ? `${scanStats.tabFrames} tab frames` : 'Checking for tab'}
                              {scanStats.handFrames > 0 ? ` · ${scanStats.handFrames} hand sightings` : ''}
                            </span>
                          </>
                        ) : (
                          <>
                            <span>{stages[currentStage]?.label}…</span>
                            <span>{Math.round(progress.fraction * 100)}%</span>
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <>
              <UploadSection onFileSelected={start} maxMinutes={useIsolation ? 10 : 15} />
              {latest && (
                <Link to={`/project/${latest.id}`} className="mt-4 flex items-center gap-4 rounded-xl border bg-secondary/40 p-4 hover:bg-secondary">
                  <div className="min-w-0 flex-1">
                    <span className="text-xs text-muted-foreground">Continue practicing</span>
                    <div className="truncate font-medium">{latest.title}</div>
                  </div>
                  <span className="text-xs text-gh-yellow">{formatDuration(latest.durationSeconds)} →</span>
                </Link>
              )}
            </>
          )}
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm">
            <p className="font-medium text-destructive">Could not transcribe {source?.name}</p>
            <p className="mt-1 text-muted-foreground">{error}</p>
          </div>
        )}
      </section>

      <section className="panel p-6 mt-5 animate-rise-in [animation-delay:200ms]" aria-labelledby="samples-heading" data-tour="samples">
        <h2 id="samples-heading" className="text-sm uppercase tracking-widest text-muted-foreground mb-1">
          No recording at hand? Try a sample
        </h2>
        <p className="text-sm text-muted-foreground mb-4">
          Famous public-domain pieces, played by TaBello's own synthesizer.
        </p>
        <SampleTracks onTry={trySample} disabled={busy} instrument={instrument} />
      </section>

      <Tour steps={HOME_TOUR} open={tour.open && !busy} onClose={tour.close} />
    </div>
  );
};

export default TranscribePage;
