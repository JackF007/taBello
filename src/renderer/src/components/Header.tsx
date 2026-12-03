import { useEffect, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Volume1, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { isMenuMusicPlaying, subscribeMenuMusic } from '@/lib/menuMusic';
import { usePreferences } from '@/lib/preferences';
import { cn } from '@/lib/utils';
import Equalizer from './Equalizer';

const navClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    'relative px-4 py-1.5 rounded-full text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    isActive ? 'bg-secondary text-foreground shadow-[inset_0_0_0_1px_hsl(var(--border))]' : 'text-muted-foreground hover:text-foreground',
  );

const Header = () => {
  const headerRef = useRef<HTMLElement>(null);
  const { preferences, updatePreferences } = usePreferences();
  const [musicPlaying, setMusicPlaying] = useState(isMenuMusicPlaying);

  useEffect(() => subscribeMenuMusic(setMusicPlaying), []);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const sync = () => document.documentElement.style.setProperty('--header-h', `${el.offsetHeight}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const muted = !preferences?.music || preferences.musicVolume <= 0;
  const VolumeIcon = muted ? VolumeX : preferences.musicVolume < 0.45 ? Volume1 : Volume2;

  return (
    <header ref={headerRef} className="sticky top-0 z-50 border-b bg-background/80 backdrop-blur-md">
      <div className="max-w-6xl mx-auto flex items-center gap-8 px-6 py-3">
        <NavLink
          to="/"
          className="flex items-center gap-2.5 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="TaBello home"
        >
          <Equalizer active={musicPlaying} className="h-5" />
          <span className="font-display text-xl tracking-wide">
            Ta<span className="text-fire">Bello</span>
          </span>
        </NavLink>
        <nav className="flex gap-1" aria-label="Main">
          <NavLink to="/" end className={navClass}>Transcribe</NavLink>
          <NavLink to="/library" className={navClass}>Library</NavLink>
        </nav>

        {preferences && (
          <div className="ml-auto flex items-center gap-1">
            <DropdownMenu>
              <Tooltip>
                <TooltipTrigger asChild>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-9 rounded-full px-3 text-muted-foreground hover:text-foreground gap-1.5"
                      aria-label={muted ? 'Menu music muted — open volume controls' : `Menu music at ${Math.round(preferences.musicVolume * 100)}%`}
                    >
                      <VolumeIcon className={cn('h-4 w-4', !muted && 'text-gh-orange')} aria-hidden />
                      <span className="text-xs hidden sm:inline">{muted ? 'Muted' : `${Math.round(preferences.musicVolume * 100)}%`}</span>
                    </Button>
                  </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent>Menu music volume &amp; mute (pauses automatically when a song is open)</TooltipContent>
              </Tooltip>
              <DropdownMenuContent align="end" className="w-64 p-3">
                <DropdownMenuLabel className="px-0 pt-0 pb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Menu music
                </DropdownMenuLabel>
                <div className="flex items-center gap-2.5">
                  <Button
                    variant="outline"
                    size="icon"
                    className="h-8 w-8 shrink-0 rounded-full"
                    onClick={() => updatePreferences({ music: !preferences.music, ...(preferences.musicVolume === 0 ? { musicVolume: 0.35 } : {}) })}
                    aria-label={muted ? 'Unmute menu music' : 'Mute menu music'}
                  >
                    <VolumeIcon className="h-4 w-4" />
                  </Button>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    aria-label="Menu music volume"
                    value={preferences.music ? Math.round(preferences.musicVolume * 100) : 0}
                    onChange={(e) => {
                      const v = Number(e.target.value) / 100;
                      updatePreferences({ music: v > 0, musicVolume: v });
                    }}
                    className="h-1.5 flex-1 cursor-pointer accent-[var(--gh-orange)]"
                  />
                  <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">
                    {preferences.music ? `${Math.round(preferences.musicVolume * 100)}%` : 'Off'}
                  </span>
                </div>
                <DropdownMenuSeparator className="my-2" />
                <p className="text-[11px] leading-snug text-muted-foreground">
                  Soft ambient loop on menu screens. Fades out automatically while transcribing or playing a project.
                </p>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      <div className="h-[1px] bg-gradient-to-r from-transparent via-gh-orange/60 to-transparent" />
    </header>
  );
};

export default Header;
