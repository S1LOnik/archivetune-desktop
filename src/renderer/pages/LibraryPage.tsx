import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FolderOpen, RefreshCw, Music2, Play, Shuffle, ArrowUpDown, Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { useLibraryStore, usePlayerStore, Track } from '../store';
import TrackRow from '../components/TrackRow';
import { usePlayer } from '../lib/usePlayer';
import {
  mergeAndSortLibraryTracks,
  type LibrarySortMode,
  type LibrarySourceFilter,
} from '../../shared/libraryHelpers';

export default function LibraryPage() {
  const { tracks: localTracks, savedTracks, directories, isScanning, addDirectory, setTracks, setIsScanning } =
    useLibraryStore();
  const { history, setQueue } = usePlayerStore();
  const { playTrack } = usePlayer();

  const [sortMode, setSortMode] = useState<LibrarySortMode>('recent');
  const [sourceFilter, setSourceFilter] = useState<LibrarySourceFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const { data: spotifyStatus } = useQuery<{ connected: boolean }>({
    queryKey: ['spotifyStatus'],
    queryFn: () => window.electronAPI?.spotify.getStatus() ?? Promise.resolve({ connected: false }),
    staleTime: 60_000,
  });

  const { data: spotifyLiked = [], isFetching: spotifyLoading } = useQuery<Track[]>({
    queryKey: ['spotifyLiked'],
    queryFn: () => window.electronAPI?.spotify.getLikedSongs(50) ?? Promise.resolve([]),
    enabled: Boolean(spotifyStatus?.connected),
    staleTime: 5 * 60_000,
  });

  const scanDirectory = useCallback(
    async (dirPath: string) => {
      setIsScanning(true);
      try {
        const scanned = (await window.electronAPI?.library.scan(dirPath)) ?? [];
        const libTracks: Track[] = scanned.map((meta: any) => ({
          id: meta.path || meta.id,
          title: meta.title || 'Unknown Title',
          artist: meta.artist || 'Unknown Artist',
          album: meta.album,
          duration: meta.duration || 0,
          thumbnail: meta.thumbnail,
          source: 'local' as const,
          path: meta.path || meta.id,
        }));
        const existing = useLibraryStore.getState().tracks;
        const map = new Map<string, Track>();
        for (const t of [...existing, ...libTracks]) map.set(t.id, t);
        setTracks(Array.from(map.values()));
      } finally {
        setIsScanning(false);
      }
    },
    [setTracks, setIsScanning]
  );

  // Auto-scan persisted directories once if localTracks is empty
  useEffect(() => {
    if (directories.length > 0 && localTracks.length === 0 && !isScanning) {
      (async () => {
        for (const dir of directories) {
          await scanDirectory(dir);
        }
      })();
    }
  }, [directories.length]);

  const handleAddDirectory = useCallback(async () => {
    const dirPath = await window.electronAPI?.library.addDirectory();
    if (!dirPath) return;
    addDirectory(dirPath);
    await scanDirectory(dirPath);
  }, [addDirectory, scanDirectory]);

  const handleRescan = useCallback(async () => {
    setTracks([]);
    for (const dir of directories) {
      await scanDirectory(dir);
    }
  }, [directories, scanDirectory, setTracks]);

  const unifiedTracks = useMemo(() => {
    const combined: Track[] = [
      ...savedTracks,
      ...spotifyLiked,
      ...history,
      ...localTracks,
    ];
    let sorted = mergeAndSortLibraryTracks(combined, sortMode, sourceFilter);
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      sorted = sorted.filter(
        (t) =>
          (t.title || '').toLowerCase().includes(q) ||
          (t.artist || '').toLowerCase().includes(q) ||
          (t.album || '').toLowerCase().includes(q)
      );
    }
    return sorted;
  }, [savedTracks, spotifyLiked, history, localTracks, sortMode, sourceFilter, searchQuery]);

  const handlePlayAll = () => {
    if (unifiedTracks.length === 0) return;
    setQueue(unifiedTracks, 0);
    playTrack(unifiedTracks[0]);
  };

  const handleShufflePlay = () => {
    if (unifiedTracks.length === 0) return;
    const shuffled = [...unifiedTracks];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    setQueue(shuffled, 0);
    playTrack(shuffled[0]);
  };

  return (
    <div className="p-6 space-y-5 pb-24">
      <div className="flex items-center justify-between flex-wrap gap-4">
        <div>
          <h1 className="text-2xl font-bold text-on-surface">Unified Library</h1>
          <p className="text-sm text-on-surface-variant mt-1">
            {unifiedTracks.length} songs across Spotify, YouTube &amp; Local
            {directories.length > 0 ? ` (${directories.length} folder${directories.length > 1 ? 's' : ''})` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {unifiedTracks.length > 0 && (
            <>
              <button
                onClick={handlePlayAll}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-primary text-on-primary hover:opacity-90 transition-opacity text-sm font-medium"
              >
                <Play size={15} fill="currentColor" />
                Play All
              </button>
              <button
                onClick={handleShufflePlay}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-surface-container text-on-surface hover:bg-surface-container-high transition-colors text-sm font-medium"
              >
                <Shuffle size={15} />
                Shuffle
              </button>
            </>
          )}
          {directories.length > 0 && (
            <button
              onClick={handleRescan}
              disabled={isScanning}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-surface-container text-on-surface-variant hover:bg-surface-container-high transition-colors text-sm disabled:opacity-50"
            >
              <RefreshCw size={15} className={isScanning ? 'animate-spin' : ''} />
              Rescan
            </button>
          )}
          <button
            onClick={handleAddDirectory}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-surface-container text-on-surface hover:bg-surface-container-high transition-colors text-sm font-medium"
          >
            <FolderOpen size={15} />
            Add Folder
          </button>
        </div>
      </div>

      {/* Filter, Search & Sort Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5">
          {(['all', 'spotify', 'youtube', 'local'] as LibrarySourceFilter[]).map((src) => (
            <button
              key={src}
              onClick={() => setSourceFilter(src)}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold capitalize transition-colors ${
                sourceFilter === src
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high'
              }`}
            >
              {src === 'all' ? 'All Sources' : src === 'youtube' ? 'YouTube' : src === 'spotify' ? 'Spotify' : 'Local'}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="relative">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-on-surface-variant" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter library..."
              className="pl-8 pr-3 py-1.5 rounded-xl bg-surface-container text-xs text-on-surface placeholder:text-on-surface-variant/60 outline-none focus:ring-1 focus:ring-primary/50 w-44"
            />
          </div>

          <div className="flex items-center gap-1.5 bg-surface-container rounded-xl px-2.5 py-1">
            <ArrowUpDown size={13} className="text-on-surface-variant" />
            <select
              value={sortMode}
              onChange={(e) => setSortMode(e.target.value as LibrarySortMode)}
              className="bg-transparent text-xs font-medium text-on-surface outline-none cursor-pointer"
            >
              <option value="recent">Recent (Mixed)</option>
              <option value="title">Title (A–Z)</option>
              <option value="artist">Artist (A–Z)</option>
              <option value="source">By Source</option>
            </select>
          </div>
        </div>
      </div>

      {/* Loading state */}
      {(isScanning || spotifyLoading) && (
        <div className="flex items-center gap-3 text-on-surface-variant bg-surface-container rounded-xl p-3">
          <RefreshCw size={15} className="animate-spin text-primary" />
          <span className="text-xs">
            {isScanning ? 'Scanning local folders…' : 'Syncing Spotify library…'}
          </span>
        </div>
      )}

      {/* Tracks */}
      {unifiedTracks.length > 0 ? (
        <div className="space-y-1">
          {unifiedTracks.map((track, i) => (
            <TrackRow key={`${track.source}-${track.id}-${i}`} track={track} index={i} showIndex queue={unifiedTracks} />
          ))}
        </div>
      ) : !isScanning && !spotifyLoading ? (
        <div className="flex flex-col items-center justify-center py-24 text-on-surface-variant gap-4">
          <Music2 size={48} className="text-primary/40" />
          <div className="text-center">
            <p className="text-base font-medium">Your unified library is empty</p>
            <p className="text-sm mt-1">
              Like tracks from Home/Search, connect Spotify, or add a local music folder
            </p>
          </div>
          <button
            onClick={handleAddDirectory}
            className="flex items-center gap-2 px-6 py-3 rounded-xl bg-primary text-on-primary hover:opacity-90 transition-opacity text-sm font-medium"
          >
            <FolderOpen size={18} />
            Choose Music Folder
          </button>
        </div>
      ) : null}
    </div>
  );
}
