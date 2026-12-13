import { lyricsProviders, type LyricsProvider } from '../../shared/lyricsPriority';
import { useEffect, useState } from 'react';
import { normalizeLyricsGithubRepo } from '../../shared/lyricsArchiveConfig';
import { usePlayerStore, useUIStore } from '../store';

const buttonClass = 'rounded-lg bg-surface-container-highest px-3 py-2 text-xs font-bold text-on-surface hover:bg-primary/15 disabled:opacity-40';

export default function LyricsArchiveSettings() {
  const preferred = usePlayerStore(state => state.lyricsPreferredProvider);
  const karaoke = usePlayerStore(state => state.lyricsPrioritizeWords);
  const enabled = usePlayerStore(state => state.lyricsGithubEnabled);
  const repo = usePlayerStore(state => state.lyricsGithubRepo);
  const setSettings = usePlayerStore(state => state.setLyricsSettings);
  const pushToast = useUIStore(state => state.pushToast);
  const [repoInput, setRepoInput] = useState(repo);
  const [busy, setBusy] = useState(false);
  useEffect(() => setRepoInput(repo), [repo]);
  const normalized = normalizeLyricsGithubRepo(repoInput);

  async function transfer(operation: 'import' | 'export') {
    setBusy(true);
    try {
      const { lyrics } = window.electronAPI;
      const result = await (operation === 'import' ? lyrics.importArchive() : lyrics.exportArchive());
      if (result.canceled) return;
      if (result.error) {
        pushToast(result.error, 'error');
        return;
      }
      const action = operation === 'import' ? 'Imported' : 'Exported';
      pushToast(`${action} ${result.count ?? 0} lyrics records`, 'success');
    } catch {
      pushToast('Could not access the lyrics database', 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl bg-surface-container-high p-3 text-on-surface">
      <label className="flex flex-wrap items-center justify-between gap-2 text-sm font-bold">
        Lyrics priority
        <select className={buttonClass} value={karaoke ? 'words' : 'pin'}
          onChange={event => setSettings({ lyricsPrioritizeWords: event.target.value === 'words' })}>
          <option value="pin">Pin preferred provider</option>
          <option value="words">Best word-synced regardless of source</option>
        </select>
      </label>
      <label className="flex items-center justify-between gap-2 text-sm">
        {karaoke ? 'Preferred provider for ties' : 'Preferred provider'}
        <select className={buttonClass} value={preferred}
          onChange={event => setSettings({ lyricsPreferredProvider: event.target.value as LyricsProvider })}>
          {lyricsProviders.map(name => <option key={name} value={name}>{name === 'Lyrics Archive' ? 'Lyrics Archive (local / GitHub)' : name}</option>)}
        </select>
      </label>
      <p className="text-xs text-on-surface-variant">
        {karaoke ? 'Keep the preferred match if no word timing is available.' : 'Try other sources only if the preferred provider has no match.'}
      </p>
      <label className="flex items-center justify-between gap-3 text-sm font-bold">
        GitHub lyrics provider
        <input
          type="checkbox"
          checked={enabled}
          onChange={event => setSettings({ lyricsGithubEnabled: event.target.checked })}
          className="size-4 accent-primary"
        />
      </label>
      <form className="space-y-1" onSubmit={event => {
        event.preventDefault();
        if (normalized) {
          setSettings({ lyricsGithubRepo: normalized });
          setRepoInput(normalized);
        }
      }}>
        <label htmlFor="lyrics-github-repo" className="text-xs text-on-surface-variant">Public GitHub repository</label>
        <div className="flex flex-wrap gap-2">
          <input
            id="lyrics-github-repo"
            className="min-w-40 flex-1 rounded-lg bg-surface-container px-3 py-2 text-xs outline-primary"
            value={repoInput}
            onChange={event => setRepoInput(event.target.value)}
            placeholder="owner/repository"
            aria-invalid={!normalized}
          />
          <button type="submit" className={buttonClass} disabled={!normalized || repoInput === repo}>Save Repository</button>
        </div>
      </form>
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-auto text-xs font-semibold">Local lyrics database</span>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void transfer('import')}>Import JSON or JSONL</button>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void transfer('export')}>Export Database</button>
      </div>
    </div>
  );
}
