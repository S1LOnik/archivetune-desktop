import React, { useCallback, useEffect, useState } from 'react';
import { Download, HardDrive, Play, RefreshCw, Trash2 } from 'lucide-react';
import { usePlayerStore, useUIStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import type { Track } from '../types/electron';
import { acousticAuditCategory, acousticAuditFilters, matchesAcousticAuditFilter, type AcousticAuditFilter, type AcousticAuditVerdict } from '../../shared/acousticAudit';
import OfflineAudit from './OfflineAudit';

type Entry = { track: Track; filePath: string; bytes: number; savedAt: number; acousticVerdict?: AcousticAuditVerdict };
export default function OfflineLibrary({ query }: { query: string }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<AcousticAuditFilter>('All');
  const { playTrack } = usePlayer();
  const load = useCallback(async () => {
    try {
      const listFn = window.electronAPI?.offline?.list;
      setEntries(listFn ? await listFn() : []);
      setError('');
    }
    catch { setError('Failed to open saved music'); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const visible = entries.filter(e => matchesAcousticAuditFilter(filter, e?.acousticVerdict)
    && `${e?.track?.title ?? ''} ${e?.track?.artist ?? ''}`.toLowerCase().includes((query || '').toLowerCase()));
  const local = (e: Entry): Track => ({ ...e.track, source: 'local', path: e.filePath });
  const play = (index: number) => {
    const tracks = visible.map(local);
    usePlayerStore.getState().setQueue(tracks, index);
    void playTrack(tracks[index]);
  };
  const remove = async (entry: Entry) => {
    const removeFn = window.electronAPI?.offline?.remove;
    if (!removeFn || !entry?.track?.id) return;
    setBusy(entry.track.id);
    try {
      const result = await removeFn(entry.track.id);
      if (!result?.ok) throw new Error(result?.error || 'Failed to remove track');
      await load();
    } catch (error: any) { useUIStore.getState().pushToast(error?.message || 'Remove failed', 'error'); }
    finally { setBusy(null); }
  };
  return <section className="space-y-5">
    <div className="flex items-center justify-between gap-4 p-5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)]">
      <div><h2 className="font-bold flex items-center gap-2"><HardDrive size={18} /> Saved on Device</h2>
        <p className="text-xs text-on-surface-variant mt-2">{entries.length} {entries.length === 1 ? 'track' : 'tracks'} · {(entries.reduce((sum, e) => sum + e.bytes, 0) / 1024 / 1024).toFixed(1)} MB · available offline</p>
      </div>
      <button onClick={() => void load()} aria-label="Refresh saved tracks" className="p-3 rounded-full hover:bg-surface-container-high"><RefreshCw size={17} /></button>
    </div>
    <div className="space-y-3">
      <OfflineAudit entries={entries} reload={load} />
      <div className="flex flex-wrap gap-2" role="group" aria-label="Acoustic audit filters">
        {acousticAuditFilters.map(chip => <button key={chip} aria-pressed={filter === chip}
          onClick={() => setFilter(chip)}
          className={`rounded-full px-3 py-1.5 text-xs font-semibold ${filter === chip ? 'bg-primary/15 text-primary' : 'bg-surface-container text-on-surface-variant'}`}>
          {chip}
        </button>)}
      </div>
    </div>
    {error && <p role="alert" className="text-error text-sm">{error}</p>}
    {visible.length > 0 ? <div className="space-y-1">{visible.map((entry, i) => <div key={entry.track.id} className="flex items-center gap-3 p-3 rounded-2xl hover:bg-surface-container">
      <button onClick={() => play(i)} aria-label={`Play ${entry.track.title}`} className="w-12 h-12 shrink-0 overflow-hidden rounded-xl bg-primary/15 text-primary flex items-center justify-center">{entry.track.thumbnail ? <img src={entry.track.thumbnail} alt="" className="w-full h-full object-cover" /> : <Play size={16} />}</button>
      <button onClick={() => play(i)} className="flex-1 text-left min-w-0"><p className="text-sm font-semibold truncate">{entry.track.title}</p><p className="text-xs text-on-surface-variant truncate">{entry.track.artist}</p></button>
      <span className="text-xs text-on-surface-variant">{acousticAuditCategory(entry.acousticVerdict) ?? (entry.acousticVerdict ? 'Inconclusive' : '')}</span>
      <span className="text-xs text-on-surface-variant">{(entry.bytes / 1024 / 1024).toFixed(1)} MB</span>
      <button onClick={() => void remove(entry)} disabled={busy === entry.track.id} aria-label={`Remove offline copy of ${entry.track.title}`} className="p-3 rounded-full hover:bg-error/15 text-on-surface-variant disabled:opacity-40"><Trash2 size={16} /></button>
    </div>)}</div> : <div className="py-16 text-center text-on-surface-variant"><Download size={32} className="mx-auto mb-4 opacity-50" /><p className="font-semibold">{entries.length || query ? 'No matching saved tracks' : 'No saved tracks'}</p>{entries.length === 0 && <p className="text-sm mt-2">Select "Save Offline" from the track menu.</p>}</div>}
  </section>;
}
