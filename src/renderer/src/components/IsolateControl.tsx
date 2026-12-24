import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowUpCircle, Download, FolderOpen, Info, Layers, Loader2, RotateCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/hooks/use-toast';
import { requireApi } from '@/lib/api';
import { formatMegabytes } from '@/lib/format';
import { useSeparationModel } from '@/lib/separationModel';
import type { SeparationModelStatus } from '../../../shared/ipc';

interface IsolateControlProps {
  /** e.g. "guitar". */
  instrumentName: string;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
}

/**
 * The "isolate the instrument" switch. TaBello downloads the separation model (Demucs) by itself at
 * its first start, as it is not bundled because of its license; meanwhile the switch shows the
 * download. If it failed, it can be retried; if the user removed the model, turning the switch on
 * offers to download it again.
 */
const IsolateControl = ({ instrumentName, checked, onCheckedChange, disabled }: IsolateControlProps) => {
  const { data: model } = useSeparationModel();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const download = model?.downloading ? (model.progress ?? 0) : null;

  const installed = (status: SeparationModelStatus) => {
    queryClient.setQueryData(['separation-model'], status);
    if (status.installed) {
      setDialogOpen(false);
      onCheckedChange(true);
      toast({ title: 'Separation model installed', description: 'Band recordings can now be split into six parts: guitar, bass, piano, vocals, drums and the rest.' });
    }
  };

  const startDownload = async () => {
    const result = await requireApi().downloadSeparationModel();
    if (result.ok) installed(result.value);
    else if (result.error.code !== 'cancelled') toast({ title: 'Download failed', description: result.error.message, variant: 'destructive' });
  };

  const importFile = async () => {
    const result = await requireApi().importSeparationModel();
    if (!result.ok) toast({ title: 'Could not import the model', description: result.error.message, variant: 'destructive' });
    else if (result.value) installed(result.value);
  };

  const remove = async () => {
    setConfirmRemove(false);
    queryClient.setQueryData(['separation-model'], await requireApi().deleteSeparationModel());
    onCheckedChange(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-3">
      <Switch
        id="isolate"
        checked={checked && !!model?.installed}
        disabled={disabled || !model}
        onCheckedChange={(on) => (on && !model?.installed ? setDialogOpen(true) : onCheckedChange(on))}
      />
      <label htmlFor="isolate" className="text-sm flex-1 min-w-48">
        <span className="font-medium">Isolate the {instrumentName}</span>
        <span className="block text-xs text-muted-foreground">Separate a band recording. This can take as long as the song.</span>
      </label>
      {!model?.installed && download !== null && !dialogOpen && (
        <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground" aria-live="polite" title="Demucs, by Meta: its weights are for personal and research use">
          <Loader2 className="h-3.5 w-3.5 animate-spin text-gh-yellow" />
          <span>Downloading the separation model (Demucs by Meta, for personal and research use)… {Math.round(download * 100)}%</span>
          <Progress value={download * 100} className="h-1.5 w-24" aria-label="Separation model download" />
          <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => void requireApi().cancelSeparationModelDownload()}>
            Stop
          </Button>
        </div>
      )}
      {model && !model.installed && download === null && model.error && (
        <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground" role="status">
          <span title={model.error}>The separation model could not be downloaded (no connection?).</span>
          <Button variant="ghost" size="sm" className="h-7 px-2" onClick={() => void startDownload()} disabled={disabled}>
            <RotateCw className="h-3.5 w-3.5 mr-1" /> Retry
          </Button>
        </div>
      )}
      {model?.installed && (
        <div className="ml-auto flex items-center gap-1 text-xs text-muted-foreground">
          <Tooltip>
            <TooltipTrigger asChild>
              <span tabIndex={0} className="inline-flex cursor-help items-center gap-1.5 rounded-full border px-2.5 py-1" data-testid="model-info">
                <Layers className="h-3.5 w-3.5 text-gh-yellow" /> Demucs, the AI that isolates instruments
                {!model.sixPart && ' (4 parts)'}
                <Info className="h-3.5 w-3.5" />
              </span>
            </TooltipTrigger>
            <TooltipContent className="max-w-xs text-sm leading-snug">
              {model.sixPart ? (
                <>
                  Demucs (by Meta) is the AI model behind <em>Isolate</em>: it splits a band recording into six parts (guitar, bass, piano,
                  vocals, drums and the rest), so the instrument you chose is transcribed alone. The other parts are kept with the tab,
                  to listen to or transcribe later. A violin playing with a guitar ends up in the guitar's part: TaBello tells its bowed
                  notes apart, as a track of their own.
                </>
              ) : (
                <>
                  This is the four-part Demucs of earlier versions (drums, bass, vocals and the rest): guitars are isolated with everything
                  else that is not drums, bass or voice. The six-part model has a part for the guitar and one for the piano.
                </>
              )}{' '}
              It runs on your computer and takes {formatMegabytes(model.sizeBytes)}. Removing it frees that space; your tabs stay, only{' '}
              <em>Isolate</em> stops until you download it again.
            </TooltipContent>
          </Tooltip>
          {!model.sixPart && download === null && (
            <Button variant="ghost" size="sm" className="text-gh-yellow" onClick={() => setDialogOpen(true)} disabled={disabled}>
              <ArrowUpCircle className="h-3.5 w-3.5 mr-1" /> Get the six-part model
            </Button>
          )}
          {!model.sixPart && download !== null && (
            <span aria-live="polite">Downloading the six-part model… {Math.round(download * 100)}%</span>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground"
            onClick={() => setConfirmRemove(true)}
            disabled={disabled}
            aria-label={`Remove Demucs (${formatMegabytes(model.sizeBytes)})`}
          >
            <Trash2 className="h-3.5 w-3.5 mr-1" /> Remove ({formatMegabytes(model.sizeBytes)})
          </Button>
        </div>
      )}

      <Dialog open={confirmRemove} onOpenChange={setConfirmRemove}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove the separation model?</DialogTitle>
            <DialogDescription>
              This deletes Demucs, the AI model (by Meta) that isolates an instrument from a band recording, and frees
              {model && ` ${formatMegabytes(model.sizeBytes)}`}. Your transcriptions stay. TaBello still writes tabs; only <em>Isolate</em>{' '}
              stops working until you download the model again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" onClick={() => setConfirmRemove(false)}>
              Keep it
            </Button>
            <Button variant="destructive" onClick={() => void remove()}>
              <Trash2 className="h-4 w-4 mr-1" /> Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={dialogOpen} onOpenChange={(open) => download === null && setDialogOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Layers className="h-5 w-5 text-gh-yellow" /> Download the separation model
            </DialogTitle>
            <DialogDescription>
              To isolate an instrument from a mix, TaBello uses Demucs (Hybrid Transformer Demucs by Meta, six parts: guitar, bass,
              piano, vocals, drums and the rest), which runs on your computer like everything else. Its model is downloaded once from
              Hugging Face ({model && formatMegabytes(model.downloadBytes)}) and checked before use.
            </DialogDescription>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            The model's weights come from Meta and are licensed for personal and research use only, so they are not included in
            TaBello itself. By downloading them you accept those terms.
          </p>
          {download !== null && (
            <div className="space-y-1" aria-live="polite">
              <Progress value={download * 100} aria-label="Model download" />
              <p className="text-xs text-muted-foreground">Downloading… {Math.round(download * 100)}%</p>
            </div>
          )}
          <DialogFooter className="gap-2 sm:gap-0">
            {download === null ? (
              <>
                <Button variant="ghost" onClick={() => void importFile()}>
                  <FolderOpen className="h-4 w-4 mr-1" /> Import file…
                </Button>
                <Button className="btn-fire" onClick={() => void startDownload()}>
                  <Download className="h-4 w-4 mr-1" /> Download
                </Button>
              </>
            ) : (
              <Button variant="outline" onClick={() => void requireApi().cancelSeparationModelDownload()}>
                <Loader2 className="h-4 w-4 mr-1 animate-spin" /> Cancel
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default IsolateControl;
