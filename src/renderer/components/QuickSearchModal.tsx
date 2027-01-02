import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Search,
  Play,
  Pause,
  SkipForward,
  SkipBack,
  Heart,
  Shuffle,
  Repeat,
  Plus,
  HardDrive,
  History,
  ListMusic,
  Globe,
  X,
  Music,
  Home,
  Settings,
  BarChart3,
  Clock,
  Sliders,
  Shield,
  Terminal,
  type LucideIcon,
} from 'lucide-react';
import { Track, useLibraryStore, usePlayerStore, useUIStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import { useModalA11y } from '../lib/useModalA11y';
import { useInterfaceMotionReduced } from '../lib/useInterfaceMotion';
import { formatHotkey, mergeLocalHotkeys } from '../../shared/hotkeys';
import { SmartImage } from './SmartImage';

interface HybridResult {
  track: Track;
  origin: 'local' | 'history' | 'queue' | 'youtube';
}

interface CommandItem {
  id: string;
  label: string;
  subtitle: string;
  keywords: string;
  icon: LucideIcon;
  hotkey?: string;
  run: () => void;
}

type PaletteEntry =
  | { kind: 'command'; cmd: CommandItem }
  | { kind: 'track'; res: HybridResult };

function fuzzyScore(text: string, query: string): number {
  if (!query) return 1;
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const idx = hay.indexOf(needle);
  if (idx >= 0) return 100 - idx;
  let score = 0;
  let hi = 0;
  for (let ni = 0; ni < needle.length; ni++) {
    const found = hay.indexOf(needle[ni], hi);
    if (found < 0) return 0;
    score += found === hi ? 4 : 1;
    hi = found + 1;
  }
  return score;
}

export default function QuickSearchModal() {
  const navigate = useNavigate();
  const { showQuickSearch, setShowQuickSearch, toggleQueueDrawer } = useUIStore();
  const localTracks = useLibraryStore((s) => s.tracks);
  const history = usePlayerStore((s) => s.history);
  const queue = usePlayerStore((s) => s.queue);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const repeat = usePlayerStore((s) => s.repeat);
  const normalization = usePlayerStore((s) => s.normalization);
  const sponsorBlockEnabled = usePlayerStore((s) => s.sponsorBlockEnabled);
  const rawLocalHotkeys = usePlayerStore((s) => s.localHotkeys);
  const { setQueue, addToQueue, setSleepTimer, setDspOption, toggleLike, toggleShuffle, setRepeat } = usePlayerStore();
  const { playTrack, pause, resume, skipNext, skipPrev } = usePlayer();

  const localHotkeys = useMemo(() => mergeLocalHotkeys(rawLocalHotkeys), [rawLocalHotkeys]);

  const [query, setQuery] = useState('');
  const [ytResults, setYtResults] = useState<Track[]>([]);
  const [ytLoading, setYtLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const reducedMotion = useInterfaceMotionReduced();

  const trimmedQuery = query.trim();
  const commandsOnly = trimmedQuery.startsWith('>');
  const searchQuery = commandsOnly ? trimmedQuery.slice(1).trim() : trimmedQuery;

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

  // Debounced YouTube Music live search (skipped in commands-only `>` mode)
  useEffect(() => {
    if (!showQuickSearch || commandsOnly) {
      setYtResults([]);
      setYtLoading(false);
      return;
    }
    if (searchQuery.length < 2) {
      setYtResults([]);
      setYtLoading(false);
      return;
    }

    let cancelled = false;
    setYtLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await window.electronAPI?.ytmusic.search(searchQuery);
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
  }, [searchQuery, commandsOnly, showQuickSearch]);

  const commands = useMemo<CommandItem[]>(() => {
    const close = () => setShowQuickSearch(false);
    const all: CommandItem[] = [
      {
        id: 'nav-home',
        label: 'Go to Home',
        subtitle: 'Open home feed',
        keywords: 'home navigate page feed',
        icon: Home,
        run: () => { navigate('/'); close(); },
      },
      {
        id: 'nav-library',
        label: 'Go to Library',
        subtitle: 'Browse local tracks, playlists & liked songs',
        keywords: 'library music playlists albums artists local',
        icon: ListMusic,
        run: () => { navigate('/library'); close(); },
      },
      {
        id: 'nav-search',
        label: 'Go to Search',
        subtitle: 'Open full search page',
        keywords: 'search explore discover find',
        icon: Search,
        run: () => { navigate('/search'); close(); },
      },
      {
        id: 'nav-stats',
        label: 'Go to Stats',
        subtitle: 'View listening statistics',
        keywords: 'stats analytics history charts',
        icon: BarChart3,
        run: () => { navigate('/stats'); close(); },
      },
      {
        id: 'nav-settings',
        label: 'Go to Settings',
        subtitle: 'Configure audio, hotkeys & appearance',
        keywords: 'settings preferences config hotkeys replaygain',
        icon: Settings,
        run: () => { navigate('/settings'); close(); },
      },
      {
        id: 'play-pause',
        label: isPlaying ? 'Pause Playback' : 'Resume Playback',
        subtitle: currentTrack ? currentTrack.title : 'Toggle active deck',
        keywords: 'play pause toggle playback resume stop',
        icon: isPlaying ? Pause : Play,
        hotkey: formatHotkey(localHotkeys.playPause),
        run: () => { void (isPlaying ? pause() : resume()); close(); },
      },
      {
        id: 'next-track',
        label: 'Next Track',
        subtitle: 'Skip to next song in queue',
        keywords: 'next skip forward song',
        icon: SkipForward,
        hotkey: formatHotkey(localHotkeys.nextTrack),
        run: () => { void skipNext(); close(); },
      },
      {
        id: 'prev-track',
        label: 'Previous Track',
        subtitle: 'Go back to previous song',
        keywords: 'previous prev back song',
        icon: SkipBack,
        hotkey: formatHotkey(localHotkeys.prevTrack),
        run: () => { void skipPrev(); close(); },
      },
      {
        id: 'like-current',
        label: 'Like / Unlike Current Track',
        subtitle: currentTrack ? currentTrack.title : 'No active track',
        keywords: 'like favorite heart love current',
        icon: Heart,
        hotkey: formatHotkey(localHotkeys.likeCurrent),
        run: () => {
          if (currentTrack) toggleLike(currentTrack);
          close();
        },
      },
      {
        id: 'toggle-shuffle',
        label: shuffle ? 'Disable Shuffle' : 'Enable Shuffle',
        subtitle: 'Randomize upcoming queue order',
        keywords: 'shuffle random order queue',
        icon: Shuffle,
        hotkey: formatHotkey(localHotkeys.toggleShuffle),
        run: () => { toggleShuffle(); close(); },
      },
      {
        id: 'cycle-repeat',
        label: `Cycle Repeat Mode (${repeat})`,
        subtitle: 'Switch off / all / one',
        keywords: 'repeat loop mode one all off',
        icon: Repeat,
        hotkey: formatHotkey(localHotkeys.cycleRepeat),
        run: () => {
          const next = repeat === 'none' ? 'all' : repeat === 'all' ? 'one' : 'none';
          setRepeat(next);
          close();
        },
      },
      {
        id: 'toggle-queue',
        label: 'Toggle Queue Drawer',
        subtitle: 'Open or close Up Next panel',
        keywords: 'queue up next drawer panel',
        icon: ListMusic,
        hotkey: formatHotkey(localHotkeys.toggleQueue),
        run: () => { toggleQueueDrawer(); close(); },
      },
      {
        id: 'sleep-15',
        label: 'Sleep Timer: 15 min',
        subtitle: 'Stop playback in 15 minutes',
        keywords: 'sleep timer 15 minutes stop',
        icon: Clock,
        run: () => { setSleepTimer(15, false); close(); },
      },
      {
        id: 'sleep-30',
        label: 'Sleep Timer: 30 min',
        subtitle: 'Stop playback in 30 minutes',
        keywords: 'sleep timer 30 minutes stop',
        icon: Clock,
        run: () => { setSleepTimer(30, false); close(); },
      },
      {
        id: 'sleep-track',
        label: 'Sleep Timer: After Track',
        subtitle: 'Stop playback when current song ends',
        keywords: 'sleep timer after track end song',
        icon: Clock,
        run: () => { setSleepTimer(null, true); close(); },
      },
      {
        id: 'sleep-off',
        label: 'Sleep Timer: Off',
        subtitle: 'Cancel active sleep timer',
        keywords: 'sleep timer off cancel disable',
        icon: Clock,
        run: () => { setSleepTimer(null, false); close(); },
      },
      {
        id: 'toggle-normalization',
        label: normalization ? 'Disable Normalization' : 'Enable Normalization',
        subtitle: 'ReplayGain / loudness normalization',
        keywords: 'normalization replaygain loudness volume dsp audio',
        icon: Sliders,
        run: () => { setDspOption({ normalization: !normalization }); close(); },
      },
      {
        id: 'toggle-sponsorblock',
        label: sponsorBlockEnabled ? 'Disable SponsorBlock' : 'Enable SponsorBlock',
        subtitle: 'Skip non-music segments automatically',
        keywords: 'sponsorblock skip intro outro sponsor',
        icon: Shield,
        run: () => { setDspOption({ sponsorBlockEnabled: !sponsorBlockEnabled }); close(); },
      },
    ];

    if (!searchQuery) {
      return commandsOnly ? all : all.slice(0, 6);
    }

    return all
      .map((cmd) => ({
        cmd,
        score: Math.max(
          fuzzyScore(cmd.label, searchQuery),
          fuzzyScore(cmd.subtitle, searchQuery) * 0.7,
          fuzzyScore(cmd.keywords, searchQuery) * 0.8
        ),
      }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, commandsOnly ? 18 : 6)
      .map((x) => x.cmd);
  }, [
    commandsOnly,
    searchQuery,
    navigate,
    setShowQuickSearch,
    isPlaying,
    currentTrack,
    localHotkeys,
    pause,
    resume,
    skipNext,
    skipPrev,
    toggleLike,
    shuffle,
    toggleShuffle,
    repeat,
    setRepeat,
    toggleQueueDrawer,
    setSleepTimer,
    normalization,
    sponsorBlockEnabled,
    setDspOption,
  ]);

  const results = useMemo<HybridResult[]>(() => {
    if (commandsOnly) return [];
    const q = searchQuery.toLowerCase();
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
  }, [commandsOnly, searchQuery, localTracks, queue, history, ytResults]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const out: PaletteEntry[] = [];
    for (const cmd of commands) out.push({ kind: 'command', cmd });
    for (const res of results) out.push({ kind: 'track', res });
    return out;
  }, [commands, results]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [entries.length, query]);

  useEffect(() => {
    const el = listRef.current?.querySelector(`#quick-search-option-${selectedIndex}`);
    if (el instanceof HTMLElement) el.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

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
      setSelectedIndex((i) => Math.min(Math.max(0, entries.length - 1), i + 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(0, i - 1));
      return;
    }
    const current = entries[selectedIndex];
    if (e.key === 'Enter' && current) {
      e.preventDefault();
      if (current.kind === 'command') {
        current.cmd.run();
      } else if (e.shiftKey) {
        handleQueueAdd(current.res.track);
      } else {
        handlePlay(current.res.track);
      }
    }
  };

  const paletteBadge = formatHotkey(localHotkeys.commandPalette) || 'Ctrl+K';

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-sm flex items-start justify-center pt-20 px-4 pb-4"
      onClick={() => setShowQuickSearch(false)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette and quick search"
        className="glass-overlay flex flex-col w-full max-w-2xl max-h-full overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-outline-variant/30 transition-colors focus-within:border-primary/50 focus-within:bg-primary/[0.03]">
          {commandsOnly ? (
            <Terminal size={18} className="text-primary shrink-0" aria-hidden="true" />
          ) : (
            <Search size={18} className="text-primary shrink-0" aria-hidden="true" />
          )}
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded={entries.length > 0}
            aria-controls="quick-search-listbox"
            aria-activedescendant={entries.length > 0 ? `quick-search-option-${selectedIndex}` : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search tracks or type > for commands..."
            className="flex-1 bg-transparent text-sm text-on-surface placeholder:text-on-surface-variant/75 outline-none focus-visible:outline-none"
          />
          {ytLoading && (
            <div className={`w-4 h-4 border-2 border-primary border-t-transparent rounded-full shrink-0 ${reducedMotion ? '' : 'animate-spin'}`} />
          )}
          <button
            onClick={() => setShowQuickSearch(false)}
            className="p-1 rounded-lg hover:bg-surface-container-high text-on-surface-variant"
            title="Close (Esc)"
            aria-label="Close command palette"
          >
            <X size={16} />
          </button>
        </div>

        <div
          ref={listRef}
          id="quick-search-listbox"
          role={entries.length > 0 ? 'listbox' : undefined}
          className="max-h-96 overflow-y-auto divide-y divide-outline-variant/15"
        >
          {entries.length === 0 ? (
            <div className="py-10 text-center text-xs text-on-surface-variant">
              {commandsOnly
                ? 'No matching commands found'
                : searchQuery.length < 2
                ? 'Type to filter tracks or use > for commands...'
                : ytLoading
                ? 'Searching YouTube Music...'
                : 'No matching commands or tracks found'}
            </div>
          ) : (
            entries.map((entry, idx) => {
              const active = idx === selectedIndex;
              if (entry.kind === 'command') {
                const { cmd } = entry;
                const Icon = cmd.icon;
                return (
                  <div
                    id={`quick-search-option-${idx}`}
                    key={`cmd:${cmd.id}`}
                    role="option"
                    aria-selected={active}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => cmd.run()}
                    className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors ${
                      active ? 'bg-primary/15' : 'hover:bg-surface-container-high/60'
                    }`}
                  >
                    <div className="w-9 h-9 rounded-lg bg-primary/10 text-primary shrink-0 flex items-center justify-center">
                      <Icon size={16} aria-hidden="true" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-medium text-on-surface truncate">{cmd.label}</p>
                      <p className="text-xs text-on-surface-variant truncate">{cmd.subtitle}</p>
                    </div>
                    {cmd.hotkey && (
                      <kbd className="px-2 py-0.5 rounded bg-surface-container-highest text-primary font-mono text-[10px] font-bold border border-[var(--glass-edge)] shrink-0">
                        {cmd.hotkey}
                      </kbd>
                    )}
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-surface-container-highest text-on-surface-variant shrink-0">
                      Command
                    </span>
                  </div>
                );
              }

              const { track, origin } = entry.res;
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
                    <SmartImage
                      src={track.thumbnail}
                      alt=""
                      sizeHint={96}
                      wrapperClassName="w-full h-full"
                      className="w-full h-full object-cover"
                      fallback={<Music size={14} className="text-primary" aria-hidden="true" />}
                    />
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
          <span>↑↓ Navigate · Enter Run/Play · Shift+Enter Queue · &gt; Commands · Esc Close</span>
          <span className="font-mono text-primary">{paletteBadge}</span>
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
