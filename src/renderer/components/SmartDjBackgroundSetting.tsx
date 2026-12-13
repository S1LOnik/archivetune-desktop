import { useEffect, useState } from 'react';
import type { SmartDjBackgroundStatus } from '../../shared/localAudioAnalysis';

const phaseLabel: Record<SmartDjBackgroundStatus['phase'], string> = {
  off: 'Off',
  waiting: 'Waiting',
  paused: 'Paused for other audio work',
  analyzing: 'Analyzing',
  complete: 'Up to date',
};

export default function SmartDjBackgroundSetting() {
  const [status, setStatus] = useState<SmartDjBackgroundStatus | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const activeJob = !!status && status.phase !== 'off';
  const enabled = activeJob && !status.oneShot;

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
    const timer = activeJob ? setInterval(() => void refresh(), 1200) : undefined;
    return () => { active = false; clearInterval(timer); };
  }, [activeJob, pending]);

  const update = async (action: 'toggle' | 'pause' | 'cancel') => {
    setPending(true);
    setError(false);
    try {
      const api = window.electronAPI.smartDjBackground;
      setStatus(await (action === 'toggle' ? api.setEnabled(action === 'toggle' && !enabled) : api.setPaused(!status?.manuallyPaused)));
    }
    catch { setError(true); }
    finally { setPending(false); }
  };

  return <div className="rounded-xl bg-surface-container-high p-3">
    <button type="button" role="switch" aria-checked={enabled} aria-label="Smart DJ background analysis"
      onClick={() => void update('toggle')} disabled={!status || pending}
      className="flex w-full items-center justify-between gap-3 text-left disabled:opacity-60">
      <div>
        <p className="text-xs font-bold text-on-surface">Smart DJ Background Analysis</p>
        <p className="text-[11px] text-on-surface-variant">Prepare BPM, musical key, and transition cues for local, saved and cached tracks</p>
      </div>
      <span className={`shrink-0 rounded-lg px-2.5 py-1 text-[11px] font-bold ${enabled ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
        {enabled ? 'On' : 'Off'}
      </span>
    </button>
    {status && activeJob && <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-on-surface-variant">
      <span role="status" className="rounded-full bg-surface-container-highest px-2 py-1">
        {status.oneShot && 'Library Health · '}
        {status.manuallyPaused ? 'Paused' : status.phase === 'complete' && status.failed ? 'Finished with failures' : phaseLabel[status.phase]}
        {' · '}{status.analyzed} analyzed{status.failed ? ` · ${status.failed} failed` : ''}
      </span>
      <button type="button" disabled={pending} className="font-bold text-primary" onClick={() => void update('pause')}>
        {status.manuallyPaused ? 'Resume' : 'Pause'}
      </button>
      <button type="button" disabled={pending} className="font-bold" onClick={() => void update('cancel')}>Cancel</button>
    </div>}
    {error && <p className="mt-2 text-[11px] text-error" role="alert">Could not update background analysis.</p>}
  </div>;
}
