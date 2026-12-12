import { useEffect, useState } from 'react';
import { mirrorOrigin, tierNames, type NetworkStatus, type StreamPreferences, type QualityMode } from '../../shared/streamPolicy';

function useNetworkStatus() {
  const [status, setStatus] = useState<NetworkStatus>();
  useEffect(() => {
    let active = true;
    const poll = () => window.electronAPI?.providers?.networkStatus?.().then(s => {
      if (active) setStatus(s);
    }).catch(() => {});
    poll();
    const timer = setInterval(poll, 2500);
    return () => { active = false; clearInterval(timer); };
  }, []);
  return [status, setStatus] as const;
}

function Badge({ status }: { status?: NetworkStatus }) {
  if (status?.qualityMode !== 'auto') return null;
  return <span className="inline-block rounded-xl bg-primary/15 px-2 py-1 text-[11px] font-semibold tabular-nums text-primary">
    Auto · {tierNames[status.tier]} · {status.mbps == null ? 'Measuring…' :
      `${status.mbps.toFixed(1)} Mbps · ${Math.round(status.rtt ?? 0)} ms`}
  </span>;
}

export function AutoBadge() {
  const [status] = useNetworkStatus();
  return <Badge status={status} />;
}

export default function StreamSettings() {
  const [status, setStatus] = useNetworkStatus();
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState('');
  if (!status) return null;
  const url = draft ?? status.mirrorUrl;
  async function change(patch: Partial<StreamPreferences>) {
    try {
      await window.electronAPI.db.updateSettings(patch);
      setStatus(previous => previous && { ...previous, ...patch });
      setError('');
    } catch { setError('Could not save audio settings.'); }
  }
  return <section className="col-span-full min-w-0 space-y-3 rounded-2xl bg-surface-container-high p-4 text-xs">
    <label className="flex items-center justify-between flex-wrap gap-2 font-bold">Streaming quality
      <select className="rounded-xl bg-surface-container-highest p-2" value={status.qualityMode}
        onChange={event => change({ qualityMode: event.target.value as QualityMode })}>
        <option value="provider">Provider settings</option>
        <option value="auto">Auto Quality</option>
        <option value="max">Max Quality · Hi-Res / Lossless</option>
      </select>
    </label>
    <Badge status={status} />
    <p className="text-on-surface-variant leading-relaxed">Auto targets 24-bit or 16-bit FLAC, 320k Vorbis or 128–160k Opus depending on the connection and available sources. It samples up to 96 KiB every 15 seconds during streaming, using Cloudflare for indirect streams. Manual upgrades remain available.</p>
    <label className="flex gap-2 items-center font-bold">
      <input type="checkbox" checked={status.mirrorEnabled} onChange={event => change({ mirrorEnabled: event.target.checked })} />
      LAN Mirror
    </label>
    <p className="text-on-surface-variant">Check a trusted NAS first and upload downloaded FLAC and the local lyrics database. HTTP is unencrypted.</p>
    <div className="flex gap-2">
      <input aria-label="LAN Mirror base URL" value={url} onChange={event => setDraft(event.target.value)}
        className="flex-1 min-w-0 rounded-xl bg-surface-container p-2" />
      <button disabled={!mirrorOrigin(url) || url === status.mirrorUrl} className="text-primary font-bold disabled:opacity-50"
        onClick={() => change({ mirrorUrl: url })}>Apply URL</button>
    </div>
    {!mirrorOrigin(url) && <p>Enter an HTTP or HTTPS private IPv4 address with an optional port.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
