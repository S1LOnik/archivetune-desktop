import { useState } from 'react';
import { Download, ExternalLink, Info, RefreshCw, RotateCw } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { DESKTOP_ISSUES_URL, DESKTOP_RELEASES_URL, DESKTOP_REPOSITORY_URL } from '../../shared/desktopUpdater';
import { useDesktopUpdate } from '../lib/useDesktopUpdate';

const MOBILE_REPOSITORY_URL = 'https://github.com/S1LOnik/ArchiveTune-Extended';

export default function DesktopUpdates() {
  const state = useDesktopUpdate();
  const updater = window.electronAPI?.updater;
  const release = state?.release;
  const [actionError, setActionError] = useState('');
  const busy = state?.phase === 'checking' || state?.phase === 'installing';
  const ready = state?.phase === 'ready';

  const run = (action: 'check' | 'install' | 'restart') => {
    setActionError('');
    updater?.[action]().catch(error => {
      console.error(error);
      setActionError('Action failed. Please try again.');
    });
  };

  let status = actionError || state?.message;
  if (!status && state?.phase === 'checked') {
    status = !state.available
      ? "You're up to date."
      : state.canInstall ? 'Update available.' : 'An update for this installation is available on GitHub.';
  }
  if (state?.phase === 'checking') status = 'Checking GitHub…';
  if (!updater) status = 'Update checks are available in the ArchiveTune Desktop app.';

  return (
    <section aria-labelledby="desktop-updates-title" className="settings-section p-5 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Info className="text-primary" size={22} />
          <div>
            <h2 id="desktop-updates-title" className="text-base font-bold text-on-surface">About & Updates</h2>
            <p className="text-xs text-on-surface-variant">ArchiveTune Desktop</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!updater || busy || ready} onClick={() => run('check')}
            className="inline-flex items-center gap-2 rounded-xl bg-surface-container-high px-3 py-2 text-xs font-bold text-on-surface hover:bg-surface-container-highest focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary transition-colors disabled:opacity-50">
            <RefreshCw size={14} className={state?.phase === 'checking' ? 'animate-spin motion-reduce:animate-none' : ''} /> Check for updates
          </button>
          {state?.canInstall && !ready && (
            <button type="button" disabled={busy} onClick={() => run('install')}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-xs font-bold text-on-primary hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary transition-opacity disabled:opacity-50">
              <Download size={14} /> Update
            </button>
          )}
          {ready && (
            <button type="button" onClick={() => run('restart')}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-xs font-bold text-on-primary hover:opacity-90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary transition-opacity">
              <RotateCw size={14} /> Restart
            </button>
          )}
        </div>
      </header>

      <dl className="flex flex-wrap gap-x-8 gap-y-2 rounded-2xl bg-surface-container-high/60 px-4 py-3">
        <div>
          <dt className="text-xs text-on-surface-variant">Current version</dt>
          <dd className="text-sm font-bold tabular-nums text-on-surface">{state?.currentVersion ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-on-surface-variant">Latest GitHub release</dt>
          <dd className="text-sm font-bold tabular-nums text-primary">{state?.release?.version ?? '—'}</dd>
        </div>
      </dl>
      {status && <p role="status" className="whitespace-pre-wrap break-words text-sm text-on-surface-variant">{status}</p>}
      {state?.progress !== undefined && (
        <progress aria-label="Downloading update" max={100} value={state.progress} className="w-full accent-primary" />
      )}

      {release && (
        <div className="space-y-2 border-t border-outline-variant/30 pt-3">
          <button type="button" onClick={() => window.electronAPI?.openExternal(release.url)}
            className="inline-flex items-center gap-1.5 break-words text-sm font-bold text-primary hover:underline">
            {release.title} <ExternalLink size={12} />
          </button>
          <div className="max-h-48 space-y-2 overflow-auto break-words text-sm leading-relaxed text-on-surface-variant
            [&_h1]:font-bold [&_h2]:font-bold [&_h3]:font-bold [&_ul]:list-disc [&_ol]:list-decimal [&_li]:ml-5 [&_pre]:overflow-auto">
            {release.notes
              ? <ReactMarkdown skipHtml disallowedElements={['img']} components={{ a: ({ children }) => <span>{children}</span> }}>{release.notes}</ReactMarkdown>
              : <p>No release notes available.</p>}
          </div>
        </div>
      )}

      <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-outline-variant/30 pt-3">
        {[
          { url: DESKTOP_REPOSITORY_URL, label: 'GitHub' },
          { url: DESKTOP_RELEASES_URL, label: 'Releases' },
          { url: DESKTOP_ISSUES_URL, label: 'Report a bug' },
        ].map(({ url, label }) => (
          <button key={url} type="button" onClick={() => window.electronAPI?.openExternal(url)}
            className="inline-flex items-center gap-1.5 rounded text-xs font-bold text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary">
            {label} <ExternalLink size={12} />
          </button>
        ))}
        <p className="text-xs text-on-surface-variant">
          Inspired by mobile{' '}
          <a href={MOBILE_REPOSITORY_URL} target="_blank" rel="noreferrer" className="font-bold text-primary underline"
            onClick={event => {
              if (!window.electronAPI) return;
              event.preventDefault();
              window.electronAPI.openExternal(MOBILE_REPOSITORY_URL);
            }}>
            ArchiveTune
          </a>
          , Feishin, Pear Desktop, and Nuclear
        </p>
      </footer>
    </section>
  );
}
