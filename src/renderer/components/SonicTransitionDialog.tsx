import React, { useEffect, useRef, useState } from 'react';
import SmartDjBackgroundSetting from './SmartDjBackgroundSetting';
import StyledSelect from './StyledSelect';
import { X } from 'lucide-react';
import type { Track } from '../types/electron';
import { usePlayerStore } from '../store';
import { usePlayer } from '../lib/usePlayer';

type Choice = Pick<Track, 'id' | 'title' | 'artist'>;

export default function SonicTransitionDialog({ close }: { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [choices, setChoices] = useState<Choice[]>();
  const [start, setStart] = useState('');
  const [end, setEnd] = useState('');
  const [minutes, setMinutes] = useState(30);
  const [route, setRoute] = useState<Track[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { playFromQueue } = usePlayer();

  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    window.electronAPI.sonic.list().then(rows => {
      if (!active) return;
      const current = usePlayerStore.getState().currentTrack?.id;
      const first = rows.find(row => row.id === current) ?? rows[0];
      setStart(first?.id ?? '');
      setEnd(rows.find(row => row !== first)?.id ?? '');
      setChoices(rows);
    }).catch(() => setError('Could not read the music library.'));
    return () => { active = false; };
  }, []);

  async function preview() {
    setBusy(true);
    setError('');
    try {
      setRoute(await window.electronAPI.sonic.plan(start, end, minutes));
    } catch {
      setError('Could not build this mix. Check that both tracks are still available.');
    } finally {
      setBusy(false);
    }
  }

  function play() {
    usePlayerStore.setState({ shuffle: false, repeat: 'none' });
    void playFromQueue(route);
    close();
  }

  const seconds = Math.round(route.reduce((sum, track) => sum + track.duration, 0));
  const select = 'block w-full p-2 rounded-lg bg-surface-container-high text-on-surface cursor-pointer';
  return (
    <dialog ref={dialog} onClose={close} aria-labelledby="sonic-title"
      className="m-auto w-[28rem] max-w-[94vw] rounded-2xl bg-surface-container text-on-surface p-5 text-sm backdrop:bg-black/60">
      <header className="flex items-center justify-between mb-3">
        <h2 id="sonic-title" className="font-bold text-lg">Sonic DJ transition</h2>
        <button aria-label="Close" onClick={close}><X size={18} /></button>
      </header>
      {!choices && !error && <p>Checking available tracks…</p>}
      {choices && choices.length < 2 && <p>Add or download at least two tracks to build a mix.</p>}
      {choices && choices.length >= 2 && <>
        <p className="text-on-surface-variant mb-4">Choose local or cached tracks. Both count toward the mix length.</p>
        <details className="mb-3 text-xs">
          <summary className="cursor-pointer text-primary">Improve matches with background analysis</summary>
          <SmartDjBackgroundSetting />
        </details>
        <fieldset disabled={busy} className="space-y-3 min-w-0" onChange={() => setRoute([])}>
          {['From', 'To'].map((label, i) => (
            <label key={label} className="block">{label}
              <StyledSelect wrapperClassName="block w-full mt-1" className={select} value={i ? end : start}
                onChange={event => (i ? setEnd : setStart)(event.target.value)}>
                {choices.map(row => <option key={row.id} value={row.id}>{row.title} — {row.artist}</option>)}
              </StyledSelect>
            </label>
          ))}
          <label className="block">Mix length
            <StyledSelect wrapperClassName="block w-full mt-1" className={select} value={minutes} onChange={event => setMinutes(Number(event.target.value))}>
              {[15, 30, 45, 60].map(n => <option key={n} value={n}>{n} minutes</option>)}
            </StyledSelect>
          </label>
        </fieldset>
        {start === end && <p className="mt-3">Choose a different destination.</p>}
        {route.length > 0 && <section className="mt-4">
          <strong>{route.length} tracks · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} before fades</strong>
          <ol className="my-2 max-h-40 overflow-auto list-decimal pl-6">
            {route.map(track => <li key={track.id}>{track.title} — {track.artist}</li>)}
          </ol>
          <p className="text-xs text-on-surface-variant">Replaces the queue and turns off shuffle and repeat.</p>
        </section>}
        <button disabled={busy || start === end} onClick={route.length ? play : preview}
          className="mt-4 rounded-full w-full py-2 bg-primary text-on-primary font-semibold disabled:opacity-50">
          {route.length ? 'Play mix' : busy ? 'Building mix…' : 'Preview mix'}
        </button>
      </>}
      {error && <p role="alert" className="mt-3">{error}</p>}
    </dialog>
  );
}
