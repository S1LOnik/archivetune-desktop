import React, { useEffect, useState } from 'react';
import { Download, HardDrive, Play, RefreshCw, Trash2 } from 'lucide-react';
import { usePlayerStore, useUIStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import type { Track } from '../types/electron';
import { canUpgrade, acousticAuditFilters, matchesAcousticAuditFilter, type AcousticAuditFilter } from '../../shared/acousticAudit';
import type { DownloadAuditStatus } from '../../shared/localAudioAnalysis';

type Entry = Awaited<ReturnType<typeof window.electronAPI.offline.list>>[number];

export default function OfflineLibrary({ query }: { query: string }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<AcousticAuditFilter>('All');
  const [audit, setAudit] = useState<DownloadAuditStatus | null>(null);
  const [auditPending, setAuditPending] = useState(false);
  const { playTrack } = usePlayer();
  const load = async () => {
    try { setEntries(await window.electronAPI.offline.list()); setError(''); }
    catch { setError('Failed to open saved music'); }
  };
  useEffect(() => { void load(); }, []);
  const scanning = audit?.phase === 'running';
  useEffect(() => {
    if (auditPending) return;
    let active = true;
    const refresh = async () => {
      try {
        const status = await window.electronAPI.offline.auditStatus();
        if (!active) return;
        setAudit(status);
        if (scanning) await load();
      } catch {
        if (active) setError('Failed to check the acoustic scan');
      }
    };
    void refresh();
    const timer = scanning ? setInterval(() => void refresh(), 750) : undefined;
    return () => { active = false; clearInterval(timer); };
  }, [scanning, auditPending]);
  const updateAudit = async () => {
    setAuditPending(true);
    try {
      const { cancelAudit, startAudit } = window.electronAPI.offline;
      setAudit(await (scanning ? cancelAudit() : startAudit()));
      await load();
    } catch { setError('Failed to update the acoustic scan'); }
    finally { setAuditPending(false); }
  };
  const visible = entries.filter(e => matchesAcousticAuditFilter(filter, e.audit?.verdict)
    && `${e.track.title} ${e.track.artist}`.toLowerCase().includes(query.toLowerCase()));
  const eligible = visible.filter(e => canUpgrade(e.audit?.verdict));
  const [progress, setProgress] = useState('');
  const upgrade = async (items: Entry[]) => {
    let upgraded = 0, failed = 0;
    for (const [i, entry] of items.entries()) {
      setProgress(`Checking ${i + 1} of ${items.length} · ${entry.track.title}`);
      try {
        if (await window.electronAPI.offline.upgrade(entry.track.id)) upgraded++;
      } catch { failed++; }
    }
    await load();
    setProgress('');
    useUIStore.getState().pushToast(`${upgraded} upgraded · ${items.length - upgraded - failed} unchanged · ${failed} failed`, failed ? 'error' : 'info');
  };
  const local = (e: Entry): Track => ({ ...e.track, source: 'local', path: e.filePath });
  const play = (index: number) => {
    const tracks = visible.map(local);
    usePlayerStore.getState().setQueue(tracks, index);
    void playTrack(tracks[index]);
  };
  const remove = async (entry: Entry) => {
    setBusy(entry.track.id);
    try {
      const result = await window.electronAPI.offline.remove(entry.track.id);
      if (!result.ok) throw new Error(result.error);
      await load();
    } catch (error: any) { useUIStore.getState().pushToast(error.message, 'error'); }
    finally { setBusy(null); }
  };
  return <section className="space-y-5">
    <div className="flex items-center justify-between gap-4 p-5 rounded-3xl bg-surface-container">
      <div><h2 className="font-bold flex items-center gap-2"><HardDrive size={18} /> Saved on Device</h2>
        <p className="text-xs text-on-surface-variant mt-2">{entries.length} {entries.length === 1 ? 'track' : 'tracks'} · {(entries.reduce((sum, e) => sum + e.bytes, 0) / 1024 / 1024).toFixed(1)} MB · available offline</p>
      </div>
      <button onClick={() => void load()} aria-label="Refresh saved tracks" className="p-3 rounded-full hover:bg-surface-container-high"><RefreshCw size={17} /></button>
    </div>
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => void updateAudit()} disabled={!!progress || auditPending || (!scanning && entries.length === 0)}
          className="rounded-full bg-primary px-3 py-1.5 text-xs font-semibold text-on-primary disabled:opacity-40">
          {scanning ? 'Cancel Scan' : 'Audit Downloads'}
        </button>
        <button disabled={!!progress || scanning || auditPending || !eligible.length || !!busy}
          onClick={() => void upgrade(eligible)} title="Check visible downloads with an exact ISRC. Only verified Hi-Res FLAC replaces the original."
          className="rounded-full bg-primary/15 text-primary px-3 py-1.5 text-xs font-bold disabled:opacity-40">
          Upgrade Fake/Lossy to Hi-Res ({eligible.length})
        </button>
        {progress && <span role="status" className="text-xs">{progress}</span>}
        {audit && audit.phase !== 'idle' && <p role="status" className="text-sm text-on-surface-variant">
          {scanning && <progress className="mr-2 h-1 w-20 align-middle accent-primary" aria-label="Audit progress" value={audit.scanned} max={audit.total} />}
          {audit.phase === 'cancelled' ? 'Scan cancelled · ' : ''}
          {audit.total ? `${audit.scanned} of ${audit.total} scanned` : 'No new or changed downloads'}
          {audit.failed > 0 ? ` · ${audit.failed} failed` : ''}
        </p>}
      </div>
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
      {entry.audit && <span className="rounded-full bg-surface-container-high px-2 py-1 text-[11px] text-on-surface-variant"
        title={[`${entry.audit.sampleRate / 1000} kHz`, entry.audit.bitDepth && `${entry.audit.bitDepth}-bit`, `Cutoff ${entry.audit.cutoffHz} Hz`].filter(Boolean).join(' · ')}>
        {entry.audit.verdict}
      </span>}
      <span className="text-xs text-on-surface-variant">{(entry.bytes / 1024 / 1024).toFixed(1)} MB</span>
      {canUpgrade(entry.audit?.verdict) && <button disabled={!!progress || scanning || auditPending || !!busy || !entry.track.isrc}
        title={entry.track.isrc ? 'Check for verified Hi-Res FLAC' : 'Exact ISRC required'}
        onClick={() => void upgrade([entry])} className="text-xs font-bold text-primary disabled:opacity-40">Upgrade</button>}
      <button onClick={() => void remove(entry)} disabled={!!progress || busy === entry.track.id} aria-label={`Remove offline copy of ${entry.track.title}`} className="p-3 rounded-full hover:bg-error/15 text-on-surface-variant disabled:opacity-40"><Trash2 size={16} /></button>
    </div>)}</div> : <div className="py-16 text-center text-on-surface-variant"><Download size={32} className="mx-auto mb-4 opacity-50" /><p className="font-semibold">{entries.length || query ? 'No matching saved tracks' : 'No saved tracks'}</p>{entries.length === 0 && <p className="text-sm mt-2">Select "Save Offline" from the track menu.</p>}</div>}
  </section>;
}
