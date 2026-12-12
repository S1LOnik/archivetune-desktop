import { useEffect, useRef, useState } from 'react';
import { nudge, retime, type EditAction, type EditorLine } from '../../shared/lrcEditor';

export function GlowLine({ line, position, words }: { line: EditorLine; position: number; words: boolean }) {
  if (!words || !line.words?.length) return <span className="lyric-lit">{line.text}</span>;
  return <span>{line.words.map(({ startTime, endTime, text }, i) => {
    const progress = Math.max(0, Math.min(1, (position - startTime) / Math.max(.001, endTime - startTime)));
    return <span key={i} className={progress > 0 && progress < 1 ? 'lyric-word lyric-lit' : 'lyric-word'}
      style={{ '--sung': progress * 100 + '%' } as React.CSSProperties}>{text} </span>;
  })}</span>;
}

type Props = {
  track: Parameters<typeof window.electronAPI.lyrics.edit>[0];
  initial: EditorLine[];
  plain: string;
  close: (saved: boolean) => void;
};

export default function VisualLrcEditor({ track, initial, plain, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [lines, setLines] = useState<EditorLine[]>(() => initial.length ? initial :
    plain.split(/\r?\n/).filter(text => text.trim()).map(text => ({ time: 0, text })));
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  async function submit(action: EditAction) {
    setBusy(true);
    setNotice('');
    try {
      const result = await window.electronAPI.lyrics.edit(track, lines, action);
      if (result.ok && action === 'save') close(true);
      else if (!result.canceled) setNotice(result.error || 'Lyrics exported.');
    } catch { setNotice('Could not write lyrics.'); }
    finally { setBusy(false); }
  }
  function adjust(index?: number) {
    return [-100, 100].map(ms => <button key={ms} onClick={() => setLines(nudge(lines, ms, index))}
      title={index == null ? 'Shift all lines' : 'Shift this line'}>{ms > 0 ? '+' : ''}{ms}ms</button>);
  }
  function replace(index: number, line: EditorLine) {
    setLines(lines.map((old, i) => i === index ? line : old));
  }
  return <dialog ref={dialog} aria-labelledby="editor-heading" className="lrc-editor m-auto rounded-3xl bg-surface-container text-on-surface shadow-2xl"
    onKeyDown={event => event.stopPropagation()} onCancel={event => { event.preventDefault(); if (!busy) close(false); }}>
    <fieldset disabled={busy} className="flex flex-col gap-3 p-5 min-w-0">
      <div className="flex justify-between gap-3 items-center">
        <h2 id="editor-heading" className="text-lg font-bold truncate">Visual LRC Editor · {track.title}</h2>
        <button onClick={() => close(false)}>Close</button>
      </div>
      <div className="flex gap-2 flex-wrap items-center">All lines {adjust()}
        <span className="ml-auto">Timestamps in seconds</span>
      </div>
      <div className="space-y-2 overflow-auto max-h-[52vh]">
        {lines.map((line, i) => <div key={i} className="flex gap-1 items-center flex-wrap">
          <input type="number" step=".001" min="0" aria-label={`Time for line ${i + 1}`} className="w-24 tabular-nums"
            value={line.time} onChange={event => replace(i, retime(line, Number(event.target.value)))} />
          <input className="flex-1 min-w-32" aria-label={`Line ${i + 1}`} value={line.text}
            onChange={event => replace(i, { time: line.time, text: event.target.value })} />
          {adjust(i)}
          <button aria-label={`Insert after line ${i + 1}`} onClick={() => setLines([...lines.slice(0, i + 1), { time: line.time, text: '' }, ...lines.slice(i + 1)])}>+</button>
          <button aria-label={`Remove line ${i + 1}`} onClick={() => setLines(lines.filter((_, n) => n !== i))}>×</button>
        </div>)}
      </div>
      <div className="flex gap-2 flex-wrap">
        <button onClick={() => setLines([...lines, { time: lines.at(-1)?.time ?? 0, text: '' }])}>Add line</button>
        <button onClick={() => submit('lrc')}>Export .lrc</button>
        <button onClick={() => submit('jsonl')}>Export .jsonl</button>
        <button className="ml-auto text-primary" disabled={!lines.length} onClick={() => submit('save')}>Save to Local Lyrics DB</button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </fieldset>
  </dialog>;
}
