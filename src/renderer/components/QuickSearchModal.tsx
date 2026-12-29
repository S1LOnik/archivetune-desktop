import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Play, Plus, HardDrive, History, ListMusic, Globe, X, Music } from 'lucide-react';
import { Track, useLibraryStore, usePlayerStore, useUIStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import { useModalA11y } from '../lib/useModalA11y';
import { useInterfaceMotionReduced } from '../lib/useInterfaceMotion';

interface HybridResult {
  track: Track;
  origin: 'local' | 'history' | 'queue' | 'youtube';
}

export default function QuickSearchModal() {
  const { showQuickSearch, setShowQuickSearch } = useUIStore();
  const localTracks = useLibraryStore((s) => s.tracks);
  const history = usePlayerStore((s) => s.history);
  const queue = usePlayerStore((s) => s.queue);
  const { setQueue, addToQueue } = usePlayerStore();
  const { playTrack } = usePlayer();

  const [query, setQuery] = useState('');
  const [ytResults, setYtResults] = useState<Track[]>([]);
  const [ytLoading, setYtLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const reducedMotion = useInterfaceMotionReduced();

  useModalA11y(showQuickSearch, dialogRef, () => setShowQuickSearch(false), {
    initialFocusRef: inputRef,
  });

  useEffect(() => {
    if (showQuickSearch) {
      setQuery('');
      setYtResults([]);
      setSelectedIndex(0);
    }
  }, [showQuickSearch]);

  // Debounced YouTube Music live search
  useEffect(() => {
    if (!showQuickSearch) return;
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setYtResults([]);
      setYtLoading(false);
      return;
    }

    let cancelled = false;
    setYtLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await window.electronAPI?.ytmusic.search(trimmed);
        if (!cancelled) {
          setYtResults(Array.isArray(res) ? res.slice(0, 8) : []);
        }
      } catch {
        if (!cancelled) setYtResults([]);
      } finally {
        if (!cancelled) setYtLoading(false);
      }
    }, 280);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query, showQuickSearch]);

  const results = useMemo<HybridResult[]>(() => {
    const q = query.trim().toLowerCase();
    const seen = new Set<string>();
    const out: HybridResult[] = [];

    const pushUnique = (track: Track, origin: HybridResult['origin'], limit: number) => {
      if (out.length >= limit) return;
      const key = `${track.id}:${track.title.toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ track, origin });
    };

    const matches = (t: Track) =>
      !q ||
      t.title.toLowerCase().includes(q) ||
      t.artist.toLowerCase().includes(q) ||
      (t.album && t.album.toLowerCase().includes(q));

    for (const t of localTracks) {
      if (matches(t)) pushUnique(t, 'local', 8);
    }
    for (const t of queue) {
      if (matches(t)) pushUnique(t, 'queue', 12);
    }
    for (const t of history) {
      if (matches(t)) pushUnique(t, 'history', 16);
    }
    for (const t of ytResults) {
      pushUnique(t, 'youtube', 24);
    }

    return out;
  }, [query, localTracks, queue, history, ytResults]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [results.length]);

  if (!showQuickSearch) return null;

  const handlePlay = (track: Track) => {
    setQueue([track, ...queue.filter((t) => t.id !== track.id)], 0);
    playTrack(track);
    setShowQuickSearch(false);
  };

  const handleQueueAdd = (track: Track) => {
    addToQueue(track);
    setShowQuickSearch(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(results.length - 1, i + 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
      return;
    }
    if (e.key === 'Enter' && results[selectedIndex]) {
      e.preventDefault();
      if (e.shiftKey) handleQueueAdd(results[selectedIndex].track);
      else handlePlay(results[selectedIndex].track);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center pt-20 px-4 pb-4"
      onClick={() => setShowQuickSearch(false)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Quick search"
        className="glass-overlay flex flex-col w-full max-w-2xl max-h-full overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-outline-variant/30 transition-colors focus-within:border-primary/50 focus-within:bg-primary/[0.03]">
          <Search size={18} className="text-primary shrink-0" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls="quick-search-listbox"
            aria-activedescendant={results.length > 0 ? `quick-search-option-${selectedIndex}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Quick search local library, history, queue & YouTube Music..."
            className="flex-1 bg-transparent text-sm text-on-surface placeholder:text-on-surface-variant/75 outline-none focus-visible:outline-none"
          />
          {ytLoading && (
            <div className={`w-4 h-4 border-2 border-primary border-t-transparent rounded-full shrink-0 ${reducedMotion ? '' : 'animate-spin'}`} />
          )}
          <button
            onClick={() => setShowQuickSearch(false)}
            className="p-1 rounded-lg hover:bg-surface-container-high text-on-surface-variant"
            title="Close (Esc)"
            aria-label="Close quick search"
          >
            <X size={16} />
          </button>
        </div>

        <div
          id="quick-search-listbox"
          role={results.length > 0 ? 'listbox' : undefined}
          className="max-h-96 overflow-y-auto divide-y divide-outline-variant/15"
        >
          {results.length === 0 ? (
            <div className="py-10 text-center text-xs text-on-surface-variant">
              {query.trim().length < 2
                ? 'Type to filter local files, history, or search YouTube Music...'
                : ytLoading
                ? 'Searching YouTube Music...'
                : 'No matching tracks found'}
            </div>
          ) : (
            results.map(({ track, origin }, idx) => {
              const active = idx === selectedIndex;
              return (
                <div
                  id={`quick-search-option-${idx}`}
                  key={`${origin}:${track.id}:${idx}`}
                  role="option"
                  aria-selected={active}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => handlePlay(track)}
                  className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors ${
                    active ? 'bg-primary/15' : 'hover:bg-surface-container-high/60'
                  }`}
                >
                  <div className="w-9 h-9 rounded-lg bg-surface-container-high overflow-hidden shrink-0 flex items-center justify-center">
                    {track.thumbnail ? (
                      <img src={track.thumbnail} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <Music size={14} className="text-primary" aria-hidden="true" />
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-on-surface truncate">{track.title}</p>
                    <p className="text-xs text-on-surface-variant truncate">{track.artist}</p>
                  </div>
                  <OriginBadge origin={origin} />
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleQueueAdd(track);
                    }}
                    className="p-1.5 rounded-lg hover:bg-surface-container-highest text-on-surface-variant hover:text-primary"
                    title="Add to queue (Shift+Enter)"
                    aria-label="Add to queue"
                  >
                    <Plus size={14} />
                  </button>
                  <Play size={14} className={active ? 'text-primary' : 'text-on-surface-variant/60'} />
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-3 px-4 py-2.5 bg-surface-container-high/60 text-[11px] text-on-surface-variant border-t border-outline-variant/20">
          <span>↑↓ Navigate · Enter Play · Shift+Enter Queue · Esc Close</span>
          <span className="font-mono text-primary">Ctrl+K</span>
        </div>
      </div>
    </div>
  );
}

function OriginBadge({ origin }: { origin: HybridResult['origin'] }) {
  const cfg = {
    local: { label: 'Local', icon: HardDrive, cls: 'bg-emerald-500/15 text-emerald-400' },
    history: { label: 'History', icon: History, cls: 'bg-amber-500/15 text-amber-400' },
    queue: { label: 'Queue', icon: ListMusic, cls: 'bg-sky-500/15 text-sky-400' },
    youtube: { label: 'YT Music', icon: Globe, cls: 'bg-primary/15 text-primary' },
  }[origin];
  const Icon = cfg.icon;
  return (
    <span className={`flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium shrink-0 ${cfg.cls}`}>
      <Icon size={10} />
      {cfg.label}
    </span>
  );
}
