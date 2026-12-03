import { useEffect, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import AboutAi from '@/components/AboutAi';
import InstrumentPicker from '@/components/InstrumentPicker';
import IsolateControl from '@/components/IsolateControl';
import SampleTracks from '@/components/SampleTracks';
import Tour, { type TourStep } from '@/components/Tour';
import NoteHighway from '@/components/NoteHighway';
import UploadSection from '@/components/UploadSection';
import { Button } from '@/components/ui/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useToast } from '@/hooks/use-toast';
import { requireApi, tabello } from '@/lib/api';
import { useMenuMusic } from '@/lib/menuMusic';
import { ISOLATE_STAGES, overallPercent, STAGES } from '@/lib/progress';
import { useSeparationModel } from '@/lib/separationModel';
import { cn } from '@/lib/utils';
import { useTour } from '@/lib/useTour';
import type { IpcResult, ProjectSummary, Sensitivity, TranscriptionProgress } from '../../../shared/ipc';
import { INSTRUMENTS, type InstrumentId } from '../../../shared/instruments';
import type { Sample } from '../../../shared/samples';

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
  { target: 'isolate', title: 'Playing with a band?', body: 'Turn on Isolate to take your instrument out of the mix first. It downloads a model once and takes about as long as the song.' },
  { target: 'drop', title: 'Drop a recording', body: 'Audio or video, up to 15 minutes. Everything happens on your computer: nothing is uploaded.' },
  { target: 'samples', title: 'Or try a sample', body: 'Public-domain pieces to see what TaBello writes before using your own recordings.' },
];

const TranscribePage = () => {
  const [instrument, setInstrument] = useState<InstrumentId>('guitar');
  const [sensitivity, setSensitivity] = useState<Sensitivity>('normal');
  const [isolate, setIsolate] = useState(false);
  const [source, setSource] = useState<{ name: string; isolate: boolean } | null>(null);
  const [progress, setProgress] = useState<TranscriptionProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const { data: model } = useSeparationModel();
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  useEffect(() => tabello?.onTranscriptionProgress(setProgress), []);
  // The menu music gives way while a song is being transcribed.
  useMenuMusic(progress === null);

  const run = async (name: string, withIsolation: boolean, transcribe: () => Promise<IpcResult<ProjectSummary>>) => {
    setSource({ name, isolate: withIsolation });
    setError(null);
    setProgress({ stage: 'starting', fraction: 0 });
    try {
      const result = await transcribe();
      if (result.ok) {
        await queryClient.invalidateQueries({ queryKey: ['projects'] });
        navigate(`/project/${result.value.id}`);
      } else if (result.error.code === 'cancelled') {
        toast({ title: 'Transcription cancelled' });
      } else {
        setError(result.error.message);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setProgress(null);
      setCancelling(false);
    }
  };

  const useIsolation = isolate && !!model?.installed;
  const start = (selected: File) =>
    run(selected.name, useIsolation, () => requireApi().transcribe(selected, { instrument, sensitivity, isolate: useIsolation }));

  // A solo sample is transcribed for its instrument; a band mix for the instrument chosen above,
  // isolated when the model is there. Either way the choice above stays as the user left it.
  const trySample = (sample: Sample) => {
    const withIsolation = sample.band ? !!model?.installed : useIsolation;
    const part = sample.band ? instrument : sample.instrument;
    void run(sample.title, withIsolation, () => requireApi().transcribeSample(sample.id, { instrument: part, sensitivity, isolate: withIsolation }));
  };

  const busy = progress !== null;
  const tour = useTour('home');
  const stages = source?.isolate ? ISOLATE_STAGES : STAGES;
  const currentStage = stages.findIndex((s) => s.stage === progress?.stage);
  const percent = progress ? overallPercent(stages, progress) : 0;

  return (
    <div className="max-w-6xl mx-auto px-6 py-10">
      <section className="grid items-center gap-10 lg:grid-cols-[1.1fr_0.9fr] mb-10">
        <div className="animate-rise-in">
          <span className="inline-flex items-center gap-1.5 rounded-full border bg-card/70 px-3 py-1 text-xs font-semibold text-muted-foreground mb-5">
            <ShieldCheck className="h-3.5 w-3.5 text-gh-green" /> Audio stays 100% offline
          </span>
          <h1 className="text-5xl leading-[1.05] mb-5">
            Turn any recording
            <br />
            into <span className="text-fire">tabs &amp; sheet music</span>
          </h1>
          <p className="text-lg text-muted-foreground max-w-lg">
            Guitar, bass or ukulele: TaBello listens and writes the tab, capo included, entirely on your computer. Nothing is
            uploaded.
          </p>
        </div>
        <NoteHighway speed={busy ? 'fast' : 'idle'} className="h-64 mx-auto w-full max-w-md" />
      </section>

      <section className="panel p-6 space-y-6 animate-rise-in [animation-delay:120ms]">
        <div data-tour="instrument">
          <h2 className="text-sm uppercase tracking-widest text-muted-foreground mb-3">1 · Pick your instrument</h2>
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
            <AboutAi className="ml-auto text-muted-foreground" />
          </div>
          <p className="text-xs text-muted-foreground">{SENSITIVITY_HINTS[sensitivity]}</p>
        </div>

        <div data-tour="isolate">
          <IsolateControl
            instrumentName={INSTRUMENTS[instrument].name.toLowerCase()}
            checked={isolate}
            onCheckedChange={setIsolate}
            disabled={busy}
          />
        </div>

        <div data-tour="drop">
          <h2 className="text-sm uppercase tracking-widest text-muted-foreground mb-3">2 · Drop your {INSTRUMENTS[instrument].name.toLowerCase()} recording</h2>
          {busy ? (
            <div className="rounded-2xl border bg-background/60 p-6" aria-live="polite">
              <div className="flex items-center gap-4 mb-5">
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
              <ol className={cn('mt-4 grid gap-2 text-xs', stages.length === 5 ? 'grid-cols-5' : 'grid-cols-4')}>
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
                      className={cn('h-2 w-2 rounded-full', i <= currentStage ? 'bg-[color:var(--stage)]' : 'bg-secondary', i === currentStage && 'animate-pulse')}
                    />
                    {s.label}
                  </li>
                ))}
              </ol>
            </div>
          ) : (
            <UploadSection onFileSelected={start} maxMinutes={useIsolation ? 10 : 15} />
          )}
        </div>

        {error && (
          <div role="alert" className="rounded-xl border border-destructive/50 bg-destructive/10 p-4 text-sm">
            <p className="font-medium text-destructive">Could not transcribe {source?.name}</p>
            <p className="mt-1 text-muted-foreground">{error}</p>
          </div>
        )}
      </section>

      <section className="panel p-6 mt-10 animate-rise-in [animation-delay:200ms]" aria-labelledby="samples-heading" data-tour="samples">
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
