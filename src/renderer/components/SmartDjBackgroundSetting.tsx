import { profiles, type Profile } from '../../shared/autoSet';
import { usePlayer } from '../lib/usePlayer';
import { usePlayerStore } from '../store';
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
  const { playTrack } = usePlayer();
  const [message, setMessage] = useState('');
  const start = async (profile: Profile) => {
    setPending(true);
    try {
      const tracks = await window.electronAPI.smartDjBackground.autoSet(profile);
      if (tracks.length < 2) {
        setMessage('This set needs at least two analyzed tracks in its BPM range. Enable background analysis to scan your library.');
        return;
      }
      const store = usePlayerStore.getState();
      if (store.shuffle) store.toggleShuffle();
      store.setQueue(tracks);
      const queue = usePlayerStore.getState().queue;
      await playTrack(queue[0]);
      setMessage(profile + ' · ' + queue.length + ' tracks');
    } catch { setMessage('Unable to start the Auto-Set.'); }
    finally { setPending(false); }
  };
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
    <h3 className="mt-4 mb-2 text-xs font-bold">Smart DJ 2.0 · Auto-Sets</h3>
    <p className="text-[11px] text-on-surface-variant">Play up to 30 analyzed tracks in harmonic order. Starting a set replaces the queue and turns off shuffle.</p>
    <div className="mt-2 flex flex-wrap gap-2">
      {(Object.keys(profiles) as Profile[]).map(name => <button key={name} disabled={pending}
        className="rounded-full bg-primary/15 px-3 py-2 text-xs text-primary hover:bg-primary/25" onClick={() => void start(name)}>
        {name} · {profiles[name].join('–')} BPM
      </button>)}
    </div>
    {message && <p role="status" className="text-xs mt-2">{message}</p>}
    {error && <p className="mt-2 text-[11px] text-error" role="alert">Could not update background analysis.</p>}
  </div>;
}
