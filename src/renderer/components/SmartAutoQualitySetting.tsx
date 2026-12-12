import React, { useEffect, useState } from 'react';
import type { QualityMode, QualityStatus } from '../../shared/smartAutoQuality';

export default function SmartAutoQualitySetting() {
  const [status, setStatus] = useState<QualityStatus>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      try {
        const { quality } = await window.electronAPI.player.getStatus();
        if (active) setStatus(quality);
      } catch {
        if (active) setStatus(undefined);
      }
    };
    void refresh();
    const timer = setInterval(refresh, 1000);
    return () => { active = false; clearInterval(timer); };
  }, []);

  const change = async (mode: QualityMode) => {
    setError(false);
    try {
      await window.electronAPI.db.updateSettings({ audioQualityMode: mode });
      setStatus((await window.electronAPI.player.getStatus()).quality);
    } catch {
      setError(true);
    }
  };
  const rate = status?.kbps;
  const speed = rate == null ? 'Speed unavailable' : rate >= 1000
    ? (rate / 1000).toFixed(2) + ' Mbps' : Math.round(rate) + ' kbps';
  return (
    <div className="space-y-2 text-xs text-on-surface-variant">
      <label htmlFor="audio-quality" className="block font-semibold">Streaming quality</label>
      <select id="audio-quality" disabled={!status} value={status?.mode ?? 'manual'}
        onChange={event => void change(event.target.value as QualityMode)}
        className="w-full bg-surface-container-high rounded-xl px-3.5 py-2.5 font-semibold text-on-surface">
        <option value="manual">Manual · provider preferences</option>
        <option value="auto">Smart Auto · adapt to connection</option>
        <option value="max">Max · highest available</option>
      </select>
      {status && <p>Next stream tier: <strong>{status.tier}</strong> · {speed} · Stalls: {status.stalls} · {status.reason}</p>}
      {error && <p role="alert">Could not update streaming quality.</p>}
    </div>
  );
}
