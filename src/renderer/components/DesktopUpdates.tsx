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
      setActionError('Не удалось выполнить действие. Повторите попытку.');
    });
  };

  let status = actionError || state?.message;
  if (!status && state?.phase === 'checked') {
    status = !state.available
      ? 'У вас актуальная версия.'
      : state.canInstall ? 'Доступно обновление.' : 'Для этой установки обновление доступно на GitHub.';
  }
  if (state?.phase === 'checking') status = 'Проверяем GitHub…';
  if (!updater) status = 'Проверка обновлений доступна в приложении ArchiveTune Desktop.';

  return (
    <section aria-labelledby="desktop-updates-title" className="settings-section p-5 space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Info className="text-primary" size={22} />
          <div>
            <h2 id="desktop-updates-title" className="text-base font-bold text-on-surface">О приложении и обновления</h2>
            <p className="text-xs text-on-surface-variant">ArchiveTune Desktop</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!updater || busy || ready} onClick={() => run('check')}
            className="inline-flex items-center gap-2 rounded-xl bg-surface-container-high px-3 py-2 text-xs font-bold text-on-surface hover:bg-surface-container-highest disabled:opacity-50">
            <RefreshCw size={14} /> Проверить обновления
          </button>
          {state?.canInstall && !ready && (
            <button type="button" disabled={busy} onClick={() => run('install')}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-xs font-bold text-on-primary disabled:opacity-50">
              <Download size={14} /> Обновить
            </button>
          )}
          {ready && (
            <button type="button" onClick={() => run('restart')}
              className="inline-flex items-center gap-2 rounded-xl bg-primary px-3 py-2 text-xs font-bold text-on-primary">
              <RotateCw size={14} /> Перезапустить
            </button>
          )}
        </div>
      </header>

      <dl className="flex flex-wrap gap-x-8 gap-y-2 rounded-2xl bg-surface-container-high/60 px-4 py-3">
        <div>
          <dt className="text-xs text-on-surface-variant">Текущая версия</dt>
          <dd className="text-sm font-bold tabular-nums text-on-surface">{state?.currentVersion ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-xs text-on-surface-variant">Последний релиз GitHub</dt>
          <dd className="text-sm font-bold tabular-nums text-primary">{state?.release?.version ?? '—'}</dd>
        </div>
      </dl>
      {status && <p role="status" className="whitespace-pre-wrap break-words text-sm text-on-surface-variant">{status}</p>}
      {state?.progress !== undefined && (
        <progress aria-label="Загрузка обновления" max={100} value={state.progress} className="w-full accent-primary" />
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
              : <p>Описание релиза отсутствует.</p>}
          </div>
        </div>
      )}

      <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-outline-variant/30 pt-3">
        {[
          { url: DESKTOP_REPOSITORY_URL, label: 'GitHub' },
          { url: DESKTOP_RELEASES_URL, label: 'Релизы' },
          { url: DESKTOP_ISSUES_URL, label: 'Сообщить об ошибке' },
        ].map(({ url, label }) => (
          <button key={url} type="button" onClick={() => window.electronAPI?.openExternal(url)}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-primary hover:underline">
            {label} <ExternalLink size={12} />
          </button>
        ))}
        <p className="text-xs text-on-surface-variant">
          Вдохновлено мобильным{' '}
          <a href={MOBILE_REPOSITORY_URL} target="_blank" rel="noreferrer" className="font-bold text-primary underline"
            onClick={event => {
              if (!window.electronAPI) return;
              event.preventDefault();
              window.electronAPI.openExternal(MOBILE_REPOSITORY_URL);
            }}>
            ArchiveTune
          </a>
          , Feishin, Pear Desktop и Nuclear
        </p>
      </footer>
    </section>
  );
}
