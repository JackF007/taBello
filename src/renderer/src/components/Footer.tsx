import { useEffect, useState } from 'react';
import { tabello } from '@/lib/api';
import { usePreferences } from '@/lib/preferences';
import { DOCS_URL, REPORT_URL, type AppInfo } from '../../../shared/ipc';

const link = 'underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded';

const Footer = () => {
  const [appInfo, setAppInfo] = useState<AppInfo | null>(null);
  const { preferences, updatePreferences } = usePreferences();

  useEffect(() => {
    tabello?.getAppInfo().then(setAppInfo).catch(() => setAppInfo(null));
  }, []);

  return (
    <footer className="space-y-1.5 py-5 px-6 text-xs text-muted-foreground text-center">
      <p>TaBello{appInfo && ` v${appInfo.version}`} · © 2026 JackF007 · free software (GPL-3.0) · audio stays 100% on your computer</p>
      {tabello && (
        <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
          <a href={REPORT_URL} target="_blank" rel="noreferrer" className={link}>
            Report a problem
          </a>
          <span aria-hidden>·</span>
          <a href={DOCS_URL} target="_blank" rel="noreferrer" className={link} title="How TaBello turns a recording into a tab, for the technically curious">
            How it works
          </a>
          <span aria-hidden>·</span>
          <button type="button" className={link} onClick={() => void tabello?.openLogFolder()} title="The log of errors, to attach to a report (it stays on your computer)">
            Show the log
          </button>
          {preferences && (
            <>
              <span aria-hidden>·</span>
              <button
                type="button"
                className={link}
                onClick={() => updatePreferences({ checkForUpdates: !preferences.checkForUpdates })}
                title="At startup, TaBello asks GitHub whether a newer version is out (nothing else is sent)"
              >
                Check for updates: {preferences.checkForUpdates ? 'on' : 'off'}
              </button>
              <span aria-hidden>·</span>
              <button
                type="button"
                className={link}
                onClick={() => updatePreferences({ toursSeen: [] })}
                title="The short tour of each page, shown at the first start"
              >
                Show the tips again
              </button>
              <span aria-hidden>·</span>
              <button
                type="button"
                className={link}
                onClick={() => updatePreferences({ music: !preferences.music })}
                title="The soft tune TaBello plays in its menus; it stops whenever a song is open"
              >
                Music: {preferences.music ? 'on' : 'off'}
              </button>
            </>
          )}
        </p>
      )}
    </footer>
  );
};

export default Footer;
