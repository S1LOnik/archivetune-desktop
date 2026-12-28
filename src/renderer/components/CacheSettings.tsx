import React, { useEffect, useState } from 'react';
import { HardDrive, Trash2 } from 'lucide-react';
import StyledSelect from './StyledSelect';
export default function CacheSettings() {
  const [info, setInfo] = useState<{ bytes: number; count: number; limitMB: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cache = window.electronAPI?.playbackCache;
  useEffect(() => {
    cache?.info().then(setInfo).catch(() => setError('Cache unavailable'));
  }, [cache]);
  if (!cache) return null;
  const change = async (action: () => Promise<NonNullable<typeof info>>) => {
    setBusy(true); setError('');
    try { setInfo(await action()); } catch { setError('Failed to update cache'); } finally { setBusy(false); }
  };
  return <section className="bg-surface-container rounded-2xl p-5 space-y-4">
    <div className="flex items-center gap-3"><HardDrive size={22} className="text-primary" /><div><h2 className="font-bold">Playback Cache</h2><p className="text-xs text-on-surface-variant mt-1">Fast replays from device storage. Older entries are cleared automatically.</p></div></div>
    <div className="flex flex-wrap items-center gap-4">
      <label className="text-sm flex items-center gap-3">Cache size
        <StyledSelect disabled={busy || !info} value={info?.limitMB ?? 512} onChange={e => void change(() => cache.configure(Number(e.target.value)))} className="px-3 py-2 rounded-lg bg-surface-container-high text-on-surface cursor-pointer disabled:opacity-50">
          {[0,128,256,512,1024,2048].map(n => <option key={n} value={n}>{n ? `${n} MB` : 'Disabled'}</option>)}
        </StyledSelect>
      </label>
      <span className="text-xs text-on-surface-variant">{info ? `${(info.bytes / 1024 / 1024).toFixed(1)} MB · ${info.count} ${info.count === 1 ? 'track' : 'tracks'}` : 'Loading…'}</span>
      <button disabled={busy || !info?.count} onClick={() => void change(() => cache.clear())} className="flex items-center gap-2 px-3 py-2 rounded-xl bg-surface-container-high text-sm disabled:opacity-40"><Trash2 size={15} /> Clear Cache</button>
    </div>
    <p className="text-xs text-on-surface-variant">Cache downloads run in the background and use internet data. Tracks saved via "Save Offline" are stored separately.</p>
    {error && <p role="alert" className="text-error text-sm">{error}</p>}
  </section>;
}
