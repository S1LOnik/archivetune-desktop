import React, { useEffect, useState } from 'react';
import { Activity, RefreshCw } from 'lucide-react';
import type { HealthTrack, LibraryHealthReport } from '../../shared/libraryHealth';
import type { SmartDjBackgroundStatus } from '../../shared/localAudioAnalysis';

export default function LibraryHealth({ tracks }: { tracks: HealthTrack[] }) {
  const [open, setOpen] = useState(false);
  const [revision, refresh] = React.useReducer(n => n + 1, 0);
  const [report, setReport] = useState<LibraryHealthReport>();
  const [starting, setStarting] = useState(false);
  const [job, setJob] = useState<SmartDjBackgroundStatus>();
  const [error, setError] = useState('');
  const queue = window.electronAPI?.smartDjBackground;

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError('');
    setReport(undefined);
    const healthApi = window.electronAPI?.library?.health;
    if (!healthApi) {
      setError('Library health scanner unavailable.');
      return;
    }
    const metadata = (tracks ?? []).filter(Boolean).map(({ id, source, title, artist, duration, isrc, spotifyUri }) =>
      ({ id, source, title, artist, duration, isrc, spotifyUri }));
    healthApi(metadata).then(result => {
      if (active) setReport(result);
    }).catch(() => { if (active) setError('Could not scan this library.'); });
    return () => { active = false; };
  }, [open, tracks, revision]);

  useEffect(() => {
    if (!job || !queue) return;
    let active = true;
    const timer = setInterval(async () => {
      try {
        const status = await queue.status();
        if (!active) return;
        if (status.phase === 'complete' || status.phase === 'off') {
          setJob(undefined);
          refresh();
        } else setJob(status);
      } catch {
        setError('Could not read Smart DJ progress.');
        setJob(undefined);
      }
    }, 1500);
    return () => { active = false; clearInterval(timer); };
  }, [job, queue]);

  const start = async () => {
    if (!report || starting || job || !queue) return;
    setStarting(true);
    setError('');
    try {
      setJob(await queue.preAnalyze(report.eligible));
    } catch {
      setError('Could not start Smart DJ analysis.');
    } finally {
      setStarting(false);
    }
  };

  return (
    <details className="rounded-2xl bg-surface-container px-4 py-3 text-xs text-on-surface-variant"
      onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-semibold text-on-surface">
        <Activity className="inline mx-2 text-primary" size={16}/> Library Health
      </summary>
      {open && <div className="mt-4 space-y-3">
        <div className="flex items-center justify-between">
          <span>{report ? report.total + ' loaded and downloaded tracks' : !error && 'Scanning local caches…'}</span>
          <button onClick={refresh} aria-label="Refresh library health"><RefreshCw size={15}/></button>
        </div>
        {error && <p role="alert">{error}</p>}
        {report && <>
          <div className="grid gap-3 sm:grid-cols-3 tabular-nums">
            <div><h3 className="font-bold text-on-surface">Smart DJ</h3>{report.analyzed} analyzed · {report.pending} pending</div>
            <div><h3 className="font-bold text-on-surface">Lyrics</h3>{report.cached} cached · {report.missing} missing</div>
            <div><h3 className="font-bold text-on-surface">Cross-platform duplicates</h3>{report.duplicates.length} groups</div>
          </div>
          <div className="flex flex-wrap gap-3 items-center">
            <button disabled={starting || !!job || !report.eligible.length} onClick={start}
              className="rounded-full bg-primary text-on-primary px-3 py-2 font-bold disabled:opacity-50">
              Pre-analyze missing ({report.eligible.length})
            </button>
            <span role="status">{job?.manuallyPaused ? 'Paused · Resume in Settings' : job ? 'Smart DJ ' + job.phase + ' · ' + job.total + ' checked'
              : 'Uses local, downloaded and cached audio only.'}</span>
          </div>
          {!!report.duplicates.length && <details>
            <summary className="cursor-pointer text-primary">Review matches</summary>
            <ul className="mt-2 max-h-48 overflow-auto space-y-2">
              {report.duplicates.map(group => <li key={(group[0]?.source || 'local') + ':' + (group[0]?.id || '0')}>
                <strong>{group[0]?.artist || 'Unknown Artist'} — {group[0]?.title || 'Unknown Title'}</strong> · {group.map(t => {
                  const src = t?.source || 'local';
                  return src === 'youtube' ? 'YouTube Music' : src === 'soundcloud' ? 'SoundCloud'
                    : src[0].toUpperCase() + src.slice(1);
                }).join(' / ')}
              </li>)}
            </ul>
          </details>}
        </>}
      </div>}
    </details>
  );
}
