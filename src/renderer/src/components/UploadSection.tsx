import { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { MEDIA_EXTENSIONS } from '../../../shared/ipc';

interface UploadSectionProps {
  onFileSelected: (file: File) => void;
  disabled?: boolean;
  /** Maximum supported duration in minutes (15 normally, 10 with Isolate). */
  maxMinutes?: number;
}

const ACCEPT = ['audio/*', 'video/*', ...MEDIA_EXTENSIONS.map((ext) => `.${ext}`)].join(',');

function isMediaFile(file: File): boolean {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  return file.type.startsWith('audio/') || file.type.startsWith('video/') || (MEDIA_EXTENSIONS as readonly string[]).includes(extension);
}

/** Drop zone + file picker. Files stay on disk: only their path is handed to the main process. */
const UploadSection = ({ onFileSelected, disabled = false, maxMinutes = 15 }: UploadSectionProps) => {
  const [isDragging, setIsDragging] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { toast } = useToast();

  const processFile = (file: File | undefined) => {
    if (!file || disabled) return;
    if (!isMediaFile(file)) {
      toast({
        title: 'Unsupported file',
        description: `Choose an audio or video file (${MEDIA_EXTENSIONS.slice(0, 6).join(', ')}, …).`,
        variant: 'destructive',
      });
      return;
    }
    onFileSelected(file);
  };

  return (
    <div
      onDragEnter={(e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepthRef.current += 1;
        if (!disabled) setIsDragging(true);
      }}
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!disabled && !isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        dragDepthRef.current = 0;
        setIsDragging(false);
        processFile(e.dataTransfer.files[0]);
      }}
      data-active={isDragging}
      className={`neon-border rounded-2xl bg-gradient-to-br from-gh-orange/10 via-card to-gh-yellow/5 px-4 py-8 flex-1 flex flex-col items-center justify-center text-center transition-transform duration-200
        ${isDragging ? 'scale-[1.01]' : ''}
        ${disabled ? 'opacity-50 pointer-events-none' : ''}`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={ACCEPT}
        onChange={(e) => {
          processFile(e.target.files?.[0]);
          e.target.value = '';
        }}
        className="hidden"
        id="file-upload"
        disabled={disabled}
      />
      <span className={`mb-4 flex h-14 w-14 items-center justify-center rounded-full bg-secondary transition-transform duration-300 ${isDragging ? 'scale-110 -translate-y-1' : ''}`}>
        <Upload className="h-7 w-7 text-gh-orange" />
      </span>
      <h3 className="text-lg font-semibold">{isDragging ? 'Drop to transcribe' : 'Drop an audio or video file here'}</h3>
      <p className="mt-1 text-sm text-muted-foreground">MP3, WAV, FLAC, M4A, MP4, MOV, MKV… up to {maxMinutes} minutes</p>
      <Button className="btn-fire mt-6 h-11 rounded-full px-8 text-base" onClick={() => fileInputRef.current?.click()} disabled={disabled}>
        Choose file
      </Button>
    </div>
  );
};

export default UploadSection;
