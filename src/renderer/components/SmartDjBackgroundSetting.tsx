import { useEffect, useState } from 'react';
import type { SmartDjBackgroundStatus } from '../../shared/localAudioAnalysis';

const phaseLabel: Record<SmartDjBackgroundStatus['phase'], string> = {
  off: 'Off',
  waiting: 'Waiting',
  paused: 'Paused for playback or audit',
  analyzing: 'Analyzing',
  complete: 'Up to date',
};

export default function SmartDjBackgroundSetting() {
  const [status, setStatus] = useState<SmartDjBackgroundStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const enabled = !!status && status.phase !== 'off';

  useEffect(() => {
    if (pending) return;
    let active = true;
    const refresh = async () => {
      try {
        const next = await window.electronAPI.smartDjBackground.status();
        if (active) setStatus(next);
      } catch {
        if (active) setError(true);
      }
    };
    void refresh();
    const timer = enabled ? setInterval(() => void refresh(), 1200) : undefined;
    return () => { active = false; clearInterval(timer); };
  }, [enabled, pending]);

  const toggle = async () => {
    setPending(true);
    setError(false);
    try { setStatus(await window.electronAPI.smartDjBackground.setEnabled(!enabled)); }
    catch { setError(true); }
    finally { setPending(false); }
  };

  return <div className="rounded-xl bg-surface-container-high p-3">
    <button type="button" role="switch" aria-checked={enabled} aria-label="Smart DJ background analysis"
      onClick={() => void toggle()} disabled={!status || pending}
      className="flex w-full items-center justify-between gap-3 text-left disabled:opacity-60">
      <div>
        <p className="text-xs font-bold text-on-surface">Smart DJ Background Analysis</p>
        <p className="text-[11px] text-on-surface-variant">Analyze BPM, Camelot key, and phrase cues for downloads and local music while idle.</p>
      </div>
      <span className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold ${enabled ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
        {enabled ? 'On' : 'Off'}
      </span>
    </button>
    {status && enabled && <p className="mt-2 text-[11px] text-on-surface-variant" role="status">
      {status.phase === 'complete' && status.failed ? 'Finished with failures' : phaseLabel[status.phase]} · {status.analyzed} of {status.total} tracks analyzed
      {status.failed ? ` · ${status.failed} failed` : ''}
    </p>}
    {error && <p className="mt-2 text-[11px] text-error" role="alert">Could not update background analysis.</p>}
  </div>;
}
