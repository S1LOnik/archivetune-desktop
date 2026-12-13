import React, { useEffect, useState } from 'react';
import { HardDrive, Trash2 } from 'lucide-react';
type Summary = Awaited<ReturnType<Window['electronAPI']['playbackCache']['info']>>;
const formatSize = (bytes: number) => bytes >= 1024 ** 3
  ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;

export default function CacheSettings() {
  const [info, setInfo] = useState<Summary | null>(null);
  const [filling, setFilling] = useState(false);
  const [result, setResult] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cache = window.electronAPI?.playbackCache;
  useEffect(() => {
    cache?.info().then(setInfo).catch(() => setError('Cache unavailable'));
  }, [cache]);
  if (!cache) return null;
  const change = async (action: () => Promise<NonNullable<typeof info>>) => {
    setBusy(true); setError(''); setResult('');
    try { setInfo(await action()); } catch { setError('Failed to update cache'); } finally { setBusy(false); }
  };
  return <section className="bg-surface-container rounded-2xl p-5 space-y-4">
    <div className="flex items-center gap-3"><HardDrive size={22} className="text-primary" /><div><h2 className="font-bold">Playback Cache</h2><p className="text-xs text-on-surface-variant mt-1">Fast replays from device storage. Lower priority tracks are cleared first.</p></div></div>
    <div className="flex flex-wrap items-center gap-4">
      <label className="text-sm flex items-center gap-3">Listening time
        <select disabled={busy || !info} value={info?.minutes ?? 0}
          onChange={e => void change(() => cache.configure(info!.limitMB, Number(e.target.value) || null))}
          className="p-2 rounded-lg bg-surface-container-high text-on-surface">
          <option value={0} disabled={info?.limitMB === -1}>Storage only</option>
          {[60,180,360].map(n => <option key={n} value={n}>{n} min</option>)}
        </select>
      </label>
      <label className="text-sm flex items-center gap-3">Cache size
        <select disabled={busy || !info} value={info?.limitMB ?? 512} onChange={e => void change(() => cache.configure(Number(e.target.value), info?.minutes ?? null))} className="p-2 rounded-lg bg-surface-container-high text-on-surface">
          <option value={-1} disabled={!info?.minutes}>Time only</option>
          {[0,128,256,512,1024,2048,4096].map(n => <option key={n} value={n}>{n >= 1024 ? `${n / 1024} GB` : n ? `${n} MB` : 'Disabled'}</option>)}
        </select>
      </label>
      <span className="text-xs text-on-surface-variant">{info ? `${(info.bytes / 1024 / 1024).toFixed(1)} MB · ${info.count} ${info.count === 1 ? 'track' : 'tracks'}` : 'Loading…'}</span>
      <button disabled={busy || !info?.count} onClick={() => void change(() => cache.clear())} className="flex items-center gap-2 px-3 py-2 rounded-xl bg-surface-container-high text-sm disabled:opacity-40"><Trash2 size={15} /> Clear Cache</button>
    </div>
    <div className="space-y-2">
      <h3 className="font-semibold">Smart offline cache plan</h3>
      <p className="text-xs">Both limits apply when selected. The plan keeps cached tracks and fills free space from likes, upcoming songs, history and playlists.</p>
      {info && <p className="text-sm" aria-live="polite">Estimated · {info.preview.count} tracks · {(info.preview.seconds / 60).toFixed(1)} min · {formatSize(info.preview.bytes)}</p>}
      {filling ? <button onClick={() => void cache.cancel()} className="text-sm text-primary">Stop caching</button> :
        <button disabled={busy || !info?.preview.missing} className="rounded-xl bg-primary text-on-primary px-4 py-2 text-sm disabled:opacity-40"
          onClick={() => void change(async () => {
            setFilling(true);
            try {
              const next = await cache.fill();
              setResult(`Saved ${next.saved} tracks`);
              return next;
            } finally { setFilling(false); }
          })}>Cache {info?.preview.missing ?? 0} new tracks</button>}
      {result && <p role="status" className="text-sm">{result}</p>}
    </div>
    <p className="text-xs text-on-surface-variant">Cache downloads run in the background and use internet data. Tracks saved via "Save Offline" are stored separately.</p>
    {error && <p role="alert" className="text-error text-sm">{error}</p>}
  </section>;
}
