import { useState } from 'react';
import { Download, ArrowUpRight, RotateCcw } from 'lucide-react';
import { wrapped, type ListeningStats } from '../../shared/wrapped';
import { usePlayerStore } from '../store';

type Summary = ReturnType<typeof wrapped>;

function exportPoster(data: Summary) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createLinearGradient(0, 0, 1080, 1350);
  gradient.addColorStop(0, '#311450');
  gradient.addColorStop(0.55, '#942659');
  gradient.addColorStop(1, '#e44b49');
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 1080, 1350);
  ctx.strokeStyle = '#ffae8966';
  ctx.lineWidth = 19;
  for (let r = 65; r < 600; r += 43) {
    ctx.beginPath();
    ctx.arc(1040, 90, r, 0, 2 * Math.PI);
    ctx.stroke();
  }
  function line(text: string, y: number, size: number, color = '#fff6ee') {
    ctx.fillStyle = color;
    ctx.font = 'bold ' + size + 'px sans-serif';
    ctx.fillText(text, 80, y, 920);
  }
  line('ArchiveTune', 125, 53);
  line('Wrapped', 275, 148);
  line(data.hours.toFixed(1) + ' hours  /  ' + data.plays.toLocaleString('en-US') + ' plays', 400, 55);
  line('TOP ARTIST', 543, 32, '#ffdcc9');
  line(data.artists[0]?.[0] || '—', 638, 78);
  line('ON REPEAT', 753, 32, '#ffdcc9');
  data.tracks.slice(0, 5).forEach((t, i) => line('0' + (i + 1) + '    ' + t.title + '  ·  ' + t.artist, 837 + i * 75, 43));
  line('ALL TIME    /    LOCAL LISTENING', 1270, 29);
  const a = document.createElement('a');
  a.download = 'ArchiveTune-Wrapped.png';
  a.href = canvas.toDataURL('image/png');
  a.click();
}

const charts = {
  hourly: ['Hour', 'All-time plays by hour', 'plays'],
  days: ['Day', 'Listening minutes · Last 14 days', 'min'],
  months: ['Month', 'Listening minutes · Last 12 months', 'min'],
} as const;

export default function WrappedOverview({ data, onRestore }: { data: Summary; onRestore: (s: ListeningStats) => void }) {
  const [chart, setChart] = useState<keyof typeof charts>('hourly');
  const [status, setStatus] = useState('');
  const series = data[chart];
  const max = Math.max(1, ...series.map(b => b.value));
  const history = async (restore: boolean) => {
    setStatus('');
    try {
      if (restore) {
        const result = await window.electronAPI.db.restoreHistory();
        if (!result) return;
        usePlayerStore.setState({ history: result.history });
        onRestore(result.stats);
        setStatus('Local history restored.');
      } else if (await window.electronAPI.db.backupHistory()) setStatus('History backup saved.');
    } catch { setStatus(restore ? 'Could not restore this history file.' : 'Could not save your history.'); }
  };
  return <>
    <section className="relative isolate overflow-hidden rounded-[36px] p-7 text-white bg-gradient-to-br from-[#341953] via-[#972356] to-[#cd4244]">
      <div aria-hidden className="absolute -z-10 -right-36 -top-56 w-[640px] aspect-square rounded-full opacity-30"
        style={{background:'repeating-radial-gradient(circle,#ffc3a0 0 7px, transparent 8px 26px)'}} />
      <p className="text-xs font-bold tracking-[.22em]">LOCAL LISTENING · ALL TIME</p>
      <div className="mt-4 flex flex-wrap gap-x-12 gap-y-4 items-end">
        <h2 className="font-black text-6xl tracking-tighter">{data.hours.toFixed(1)} <span className="text-xl tracking-normal">hours</span></h2>
        <p className="font-black text-4xl">{data.plays.toLocaleString('en-US')} <span className="text-xl">plays</span></p>
      </div>
      <p className="mt-4 text-lg font-semibold truncate">{data.artists.length ? 'Top artist · ' + data.artists[0][0] : 'Listen for 10 seconds to start your Wrapped.'}</p>
      <button disabled={!data.plays} className="mt-6 inline-flex gap-2 items-center rounded-full bg-white px-5 py-3 text-xs font-bold text-[#521741] disabled:opacity-50"
        onClick={() => exportPoster(data)}><ArrowUpRight size={16}/>Export Poster (PNG)</button>
    </section>
    <div className="flex flex-wrap gap-4 text-xs font-semibold text-primary">
      <button className="flex items-center gap-2" onClick={() => void history(false)}><Download size={15}/>Backup History (JSON)</button>
      <button className="flex items-center gap-2" onClick={() => void history(true)}><RotateCcw size={15}/>Restore History (JSON)</button>
      <span role="status">{status}</span>
    </div>
    <section className="rounded-3xl bg-surface-container p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-bold">{charts[chart][1]}</h2>
        <div>{(Object.keys(charts) as (keyof typeof charts)[]).map(key =>
          <button key={key} aria-pressed={chart === key} onClick={() => setChart(key)}
            className={'rounded-full px-4 py-2 text-xs font-semibold ' + (key === chart ? 'bg-primary text-on-primary' : '')}>{charts[key][0]}</button>)}</div>
      </div>
      <div className="mt-5 flex h-32 items-end gap-1">
        {series.map(({label, value}) => {
          const hint = label + ' · ' + Number(value.toFixed(1)) + ' ' + charts[chart][2];
          return <div key={label} title={hint} aria-label={hint} role="img"
            className={'flex-1 rounded-full hover:opacity-70 ' + (value ? 'bg-gradient-to-t from-primary/60 to-primary' : 'bg-on-surface/15')}
            style={{height: Math.max(2, value / max * 100) + '%'}} />;
        })}
      </div>
      <div className="mt-3 flex justify-between text-xs text-on-surface-variant">
        <span>{series[0].label}</span><span>Peak · {Number(Math.max(...series.map(b => b.value)).toFixed(1))} {charts[chart][2]}</span><span>{series.at(-1)?.label}</span>
      </div>
    </section>
  </>;
}
