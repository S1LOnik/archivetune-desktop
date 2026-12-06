import React, { useState, useMemo, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Flame,
  Globe2,
  Music,
  Sparkles,
  Coffee,
  Radio,
  Play,
  RefreshCw,
  History,
  Heart,
  Disc3,
  Shuffle,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  Zap,
  Layers,
} from 'lucide-react';
import TrackRow from '../components/TrackRow';
import { Track, useLibraryStore, useUIStore, usePlayerStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import { useConnectStore } from '../store/connectStore';
import { ensureWasmLoaded } from '../lib/wasmVisualizer';
import {
  generateMixesForYouPages,
  generateSpeedDialPages,
  type WeightedDiscoveryTrack,
} from '../lib/wasmHomeEngine';

const CATEGORIES = [
  { id: 'trending', label: 'Trending Now', icon: Flame },
  { id: 'mixes', label: 'Top Mixes', icon: Radio },
  { id: 'hindi', label: 'Bollywood & Chill', icon: Music },
  { id: 'global_top', label: 'Global Top 50', icon: Globe2 },
  { id: 'pop', label: 'Pop Hits', icon: Sparkles },
  { id: 'lofi', label: 'Chill Lo-Fi', icon: Coffee },
  { id: 'romantic', label: 'Love & Romance', icon: Heart },
  { id: 'hiphop', label: 'Hip-Hop / Rap', icon: Disc3 },
];

const MIXES_PAGE_LABELS = ['Last 30', 'Last 60', 'Last 90'] as const;

interface SquareTileGridProps {
  tracks: Track[];
  keyPrefix: string;
  onPlayTile: (track: Track, index: number) => void;
}

function SquareTileGrid({ tracks, keyPrefix, onPlayTile }: SquareTileGridProps) {
  return (
    <div className="grid grid-cols-3 gap-3">
      {tracks.slice(0, 9).map((track, i) => (
        <div
          key={`${keyPrefix}-${track.source}-${track.id}-${i}`}
          onClick={() => onPlayTile(track, i)}
          className="group relative rounded-2xl bg-surface-container hover:bg-surface-container-high transition-all duration-200 cursor-pointer overflow-hidden border border-outline-variant/15 shadow-sm hover:shadow-md"
        >
          <div className="relative aspect-square w-full bg-surface-container-highest overflow-hidden">
            {track.thumbnail ? (
              <img
                src={track.thumbnail}
                alt=""
                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-2xl text-primary">♪</div>
            )}
            <span
              className={`absolute top-2 right-2 text-[9px] font-bold px-1.5 py-0.5 rounded-md uppercase backdrop-blur-md ${
                track.source === 'spotify'
                  ? 'bg-[#1DB954]/85 text-black'
                  : 'bg-red-500/85 text-white'
              }`}
            >
              {track.source === 'spotify' ? 'SP' : 'YT'}
            </span>
            <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
              <div className="w-10 h-10 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-lg transform scale-90 group-hover:scale-100 transition-transform">
                <Play size={17} fill="currentColor" />
              </div>
            </div>
          </div>
          <div className="p-2.5 min-w-0">
            <p className="text-xs font-bold text-on-surface truncate">{track.title}</p>
            <p className="text-[11px] text-on-surface-variant truncate mt-0.5">{track.artist}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function HomePage() {
  const queryClient = useQueryClient();
  const [selectedCategory, setSelectedCategory] = useState('trending');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [mixesSeed, setMixesSeed] = useState(1);
  const [mixesPage, setMixesPage] = useState(0);
  const [speedDialSeed, setSpeedDialSeed] = useState(1);
  const [speedDialPage, setSpeedDialPage] = useState(0);
  const [showBlendControls, setShowBlendControls] = useState(false);
  const [wasmReady, setWasmReady] = useState(false);
  const { playTrack } = usePlayer();
  const { setQueue, history } = usePlayerStore();
  const savedTracks = useLibraryStore((s) => s.savedTracks);
  const statsSummary = useConnectStore((s) => s.statsSummary);
  const {
    spotifyRatio,
    setSpotifyRatio,
    showMixesForYou,
    setShowMixesForYou,
    showSpeedDial,
    setShowSpeedDial,
  } = useUIStore();

  useEffect(() => {
    ensureWasmLoaded().then((exp) => {
      if (exp) setWasmReady(true);
    });
  }, []);

  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }, []);

  const { data: spotifyStatus } = useQuery<{ connected: boolean }>({
    queryKey: ['spotifyStatus'],
    queryFn: () => window.electronAPI?.spotify.getStatus() ?? Promise.resolve({ connected: false }),
    staleTime: 60_000,
  });

  const { data: spotifyLiked = [] } = useQuery<Track[]>({
    queryKey: ['spotifyLiked'],
    queryFn: () => window.electronAPI?.spotify.getLikedSongs(100) ?? Promise.resolve([]),
    enabled: Boolean(spotifyStatus?.connected),
    staleTime: 5 * 60_000,
  });

  const { data: spotifyPlaylistTracks = [] } = useQuery<Track[]>({
    queryKey: ['spotifySpeedDialPlaylists'],
    queryFn: async () => {
      const playlists = await window.electronAPI?.spotify.getPlaylists(6);
      if (!Array.isArray(playlists) || playlists.length === 0) return [];
      const sample = playlists.slice(0, 3);
      const lists = await Promise.all(
        sample.map((pl: any) =>
          window.electronAPI?.spotify.getPlaylistTracks(pl.id).catch(() => [])
        )
      );
      return lists.flat().filter((t: any) => t && t.id) as Track[];
    },
    enabled: Boolean(spotifyStatus?.connected),
    staleTime: 10 * 60_000,
  });

  const { data: ytmMixes = [] } = useQuery<Track[]>({
    queryKey: ['ytmSpeedDialMixes'],
    queryFn: async () => {
      const res = await window.electronAPI?.ytmusic.getCategory('mixes', false);
      return (res || []).map((t: any) => ({ ...t, source: 'youtube' as const }));
    },
    staleTime: 10 * 60_000,
  });

  const { data: tracks = [], isLoading, isFetching } = useQuery<Track[]>({
    queryKey: ['liveCategory', selectedCategory],
    queryFn: async () => {
      const res = await window.electronAPI?.ytmusic.getCategory(selectedCategory, false);
      return (res || []).map((t: any) => ({
        ...t,
        source: 'youtube' as const,
      }));
    },
    staleTime: 5 * 60 * 1000,
  });

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      const res = await window.electronAPI?.ytmusic.getCategory(selectedCategory, true);
      const freshTracks = (res || []).map((t: any) => ({
        ...t,
        source: 'youtube' as const,
      }));
      queryClient.setQueryData(['liveCategory', selectedCategory], freshTracks);
    } catch (err) {
      console.error('Refresh error', err);
    } finally {
      setIsRefreshing(false);
    }
  };

  const quickPicks = tracks.slice(0, 6);
  const featured = tracks.slice(0, 5);

  const historySeedPool = useMemo<Track[]>(() => {
    const statsRecent: Track[] = (statsSummary?.recentEvents || []).map((ev) => ({
      id: ev.songId,
      title: ev.songMeta?.title || 'Unknown Title',
      artist: ev.songMeta?.artist || 'Unknown Artist',
      album: ev.songMeta?.album ?? undefined,
      thumbnail: ev.songMeta?.thumbnailUrl ?? undefined,
      duration: Math.round((ev.songMeta?.durationMs || 0) / 1000),
      source: ev.songMeta?.source || 'youtube',
      lastPlayed: ev.timestampMs,
    }));
    const seen = new Set<string>();
    const combined: Track[] = [];
    for (const t of [...history, ...statsRecent, ...savedTracks]) {
      if (t && t.id && !seen.has(t.id)) {
        seen.add(t.id);
        combined.push(t);
      }
    }
    return combined;
  }, [history, savedTracks, statsSummary?.recentEvents]);

  // Section 1: "Mixes for you" (History 30 / 60 / 90, 3 pages x 9 tiles)
  const mixesResult = useMemo(() => {
    void wasmReady;
    return generateMixesForYouPages({
      historyPool: historySeedPool,
      spotifyRatio,
      seed: mixesSeed,
    });
  }, [historySeedPool, spotifyRatio, mixesSeed, wasmReady]);

  // Section 2: "Speed dial" (YTM + Spotify semi-random discovery, 3 pages x 9 tiles)
  const speedDialResult = useMemo(() => {
    void wasmReady;
    const ytPool: WeightedDiscoveryTrack<Track>[] = [
      ...ytmMixes.map((track) => ({ track, weight: 1.35 })),
      ...tracks.map((track) => ({ track, weight: 1.1 })),
      ...historySeedPool
        .filter((t) => t.source !== 'spotify')
        .map((track) => ({ track, weight: 0.8 })),
    ];
    const spPool: WeightedDiscoveryTrack<Track>[] = [
      ...spotifyLiked.map((track) => ({ track, weight: 1.25 })),
      ...spotifyPlaylistTracks.map((track) => ({ track, weight: 1.15 })),
      ...savedTracks
        .filter((t) => t.source === 'spotify')
        .map((track) => ({ track, weight: 1.0 })),
      ...historySeedPool
        .filter((t) => t.source === 'spotify')
        .map((track) => ({ track, weight: 0.8 })),
    ];
    return generateSpeedDialPages({
      youtubeDiscoveryPool: ytPool,
      spotifyDiscoveryPool: spPool,
      spotifyRatio,
      seed: speedDialSeed,
    });
  }, [
    ytmMixes,
    tracks,
    historySeedPool,
    spotifyLiked,
    spotifyPlaylistTracks,
    savedTracks,
    spotifyRatio,
    speedDialSeed,
    wasmReady,
  ]);

  const activeMixPageTracks = mixesResult.pages[mixesPage] || [];
  const activeSpeedDialTracks = speedDialResult.pages[speedDialPage] || [];

  const handlePlayTrack = (track: Track, index: number) => {
    setQueue(tracks, index);
    playTrack(track);
  };

  return (
    <div className="p-6 space-y-8 pb-24">
      {/* Dynamic Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-black text-on-surface tracking-tight mb-1">
            {greeting} 🌸
          </h1>
          <p className="text-sm text-on-surface-variant font-medium">
            Live dynamic charts & curated playlists from YouTube Music
          </p>
        </div>
        <button
          onClick={handleRefresh}
          disabled={isRefreshing || isFetching}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-surface-container hover:bg-surface-container-high text-xs font-semibold text-on-surface transition-all active:scale-95 disabled:opacity-50 border border-outline-variant/20 shadow-sm"
        >
          <RefreshCw size={14} className={isRefreshing || isFetching ? 'animate-spin text-primary' : ''} />
          <span>{isRefreshing ? 'Fetching...' : 'Refresh Live'}</span>
        </button>
      </div>

      {/* Home Sections & Blend Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => setShowMixesForYou(!showMixesForYou)}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all border ${
              showMixesForYou
                ? 'bg-primary text-on-primary border-primary shadow-sm shadow-primary/20'
                : 'bg-surface-container text-on-surface-variant border-outline-variant/20 hover:text-on-surface'
            }`}
          >
            <Layers size={13} />
            <span>Mixes for you</span>
          </button>
          <button
            onClick={() => setShowSpeedDial(!showSpeedDial)}
            className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-all border ${
              showSpeedDial
                ? 'bg-primary text-on-primary border-primary shadow-sm shadow-primary/20'
                : 'bg-surface-container text-on-surface-variant border-outline-variant/20 hover:text-on-surface'
            }`}
          >
            <Zap size={13} />
            <span>Speed dial</span>
          </button>
        </div>

        <button
          onClick={() => setShowBlendControls((v) => !v)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors border ${
            showBlendControls
              ? 'bg-primary/15 text-primary border-primary/40'
              : 'bg-surface-container text-on-surface-variant border-outline-variant/20 hover:text-on-surface'
          }`}
          title="Adjust Spotify / YouTube blend"
        >
          <SlidersHorizontal size={13} />
          <span>Spotify {spotifyRatio}% / YT {100 - spotifyRatio}%</span>
        </button>
      </div>

      {/* Spotify <-> YouTube Blend Slider Popover */}
      {showBlendControls && (
        <div className="bg-surface-container rounded-2xl p-4 border border-outline-variant/30 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-[#1DB954]">Spotify {spotifyRatio}%</span>
            <span className="text-on-surface-variant">Source Blend Ratio</span>
            <span className="font-semibold text-red-400">YouTube {100 - spotifyRatio}%</span>
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={spotifyRatio}
            onChange={(e) => setSpotifyRatio(Number(e.target.value))}
            className="w-full accent-primary cursor-pointer"
          />
          <div className="flex items-center gap-2 flex-wrap">
            {[
              { label: '100% Spotify', val: 100 },
              { label: '70 / 30', val: 70 },
              { label: '50 / 50', val: 50 },
              { label: '30 / 70', val: 30 },
              { label: '100% YouTube', val: 0 },
            ].map((preset) => (
              <button
                key={preset.val}
                onClick={() => setSpotifyRatio(preset.val)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                  spotifyRatio === preset.val
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Section 1: Mixes for you (History 30 / 60 / 90, 3x3 Grid, 3 Pages) */}
      {showMixesForYou && (
        <section className="bg-surface-container/60 border border-outline-variant/25 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Layers size={18} className="text-primary" />
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-on-surface tracking-tight">Mixes for you</h2>
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/15 text-primary">
                    {MIXES_PAGE_LABELS[mixesPage]}
                  </span>
                </div>
                <p className="text-[11px] text-on-surface-variant">
                  3×3 picks from your listening history (30 / 60 / 90)
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 bg-surface-container-high p-1 rounded-xl">
                {(['30', '60', '90'] as const).map((label, idx) => (
                  <button
                    key={label}
                    onClick={() => setMixesPage(idx)}
                    className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-colors ${
                      mixesPage === idx
                        ? 'bg-primary text-on-primary shadow-sm'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                onClick={() => setMixesSeed((s) => s + 1)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-xs font-semibold text-on-surface transition-colors"
                title="Shuffle Mixes for you"
              >
                <Shuffle size={13} />
                <span>Refresh</span>
              </button>

              {activeMixPageTracks.length > 0 && (
                <button
                  onClick={() => {
                    setQueue(activeMixPageTracks, 0);
                    playTrack(activeMixPageTracks[0]);
                  }}
                  className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-bold hover:opacity-90 transition-opacity"
                >
                  <Play size={12} fill="currentColor" />
                  Play
                </button>
              )}
            </div>
          </div>

          {activeMixPageTracks.length > 0 ? (
            <SquareTileGrid
              tracks={activeMixPageTracks}
              keyPrefix={`mixes-p${mixesPage}`}
              onPlayTile={(track, i) => {
                setQueue(activeMixPageTracks, i);
                playTrack(track);
              }}
            />
          ) : (
            <p className="text-xs text-on-surface-variant py-6 text-center">
              Play a few songs to populate your 30 / 60 / 90 history mixes!
            </p>
          )}
        </section>
      )}

      {/* Section 2: Speed dial (YouTube Music-style semi-random discovery, 3x3 Grid, 3 Pages) */}
      {showSpeedDial && (
        <section className="bg-surface-container/60 border border-outline-variant/25 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Zap size={18} className="text-primary" />
              <div>
                <h2 className="text-lg font-bold text-on-surface tracking-tight">Speed dial</h2>
                <p className="text-[11px] text-on-surface-variant">
                  Semi-random YouTube Music &amp; Spotify discovery
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <button
                onClick={() => setSpeedDialPage((p) => (p + 2) % 3)}
                className="p-1.5 rounded-lg bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors"
                aria-label="Previous Speed dial page"
              >
                <ChevronLeft size={14} />
              </button>

              <div className="flex items-center gap-1.5 px-1" role="tablist" aria-label="Speed dial pages">
                {[0, 1, 2].map((idx) => (
                  <button
                    key={idx}
                    onClick={() => setSpeedDialPage(idx)}
                    aria-label={`Speed dial page ${idx + 1}`}
                    className={`h-2 rounded-full transition-all ${
                      speedDialPage === idx
                        ? 'w-5 bg-primary'
                        : 'w-2 bg-on-surface-variant/40 hover:bg-on-surface-variant/70'
                    }`}
                  />
                ))}
              </div>

              <button
                onClick={() => setSpeedDialPage((p) => (p + 1) % 3)}
                className="p-1.5 rounded-lg bg-surface-container-high text-on-surface-variant hover:text-on-surface transition-colors"
                aria-label="Next Speed dial page"
              >
                <ChevronRight size={14} />
              </button>

              <button
                onClick={() => setSpeedDialSeed((s) => s + 1)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-xs font-semibold text-on-surface transition-colors"
                title="Re-roll Speed dial"
              >
                <Shuffle size={13} />
                <span>Re-roll</span>
              </button>
            </div>
          </div>

          {activeSpeedDialTracks.length > 0 ? (
            <SquareTileGrid
              tracks={activeSpeedDialTracks}
              keyPrefix={`sd-p${speedDialPage}`}
              onPlayTile={(track, i) => {
                setQueue(activeSpeedDialTracks, i);
                playTrack(track);
              }}
            />
          ) : (
            <p className="text-xs text-on-surface-variant py-6 text-center">
              Loading YouTube Music &amp; Spotify discovery picks...
            </p>
          )}
        </section>
      )}

      {/* Category Pills */}
      <div className="flex items-center gap-2 overflow-x-auto pb-1 scrollbar-none">
        {CATEGORIES.map(({ id, label, icon: Icon }) => {
          const active = selectedCategory === id;
          return (
            <button
              key={id}
              onClick={() => setSelectedCategory(id)}
              className={`flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all duration-200 ${
                active
                  ? 'bg-primary text-on-primary shadow-lg shadow-primary/20 scale-105'
                  : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface'
              }`}
            >
              <Icon size={14} />
              {label}
            </button>
          );
        })}
      </div>

      {/* Quick Picks 2-Column Grid (Spotify Style) */}
      {quickPicks.length > 0 && !isLoading && (
        <section className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {quickPicks.map((track, i) => (
              <div
                key={`quick-${track.id}-${i}`}
                onClick={() => handlePlayTrack(track, i)}
                className="group flex items-center gap-3 p-2 rounded-xl bg-surface-container/70 hover:bg-surface-container-high/90 transition-all duration-200 cursor-pointer shadow-sm overflow-hidden"
              >
                <div className="w-14 h-14 rounded-lg overflow-hidden bg-surface-container-highest shrink-0 shadow">
                  {track.thumbnail ? (
                    <img src={track.thumbnail} alt="" className="w-full h-full object-cover group-hover:scale-105 transition-transform" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-xl">🎵</div>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-on-surface truncate">{track.title}</p>
                  <p className="text-[11px] text-on-surface-variant truncate mt-0.5">{track.artist}</p>
                </div>
                <div className="mr-3 opacity-0 group-hover:opacity-100 transition-opacity">
                  <div className="w-8 h-8 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-md">
                    <Play size={14} fill="currentColor" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Recently Played */}
      {history.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <History size={18} className="text-primary" />
            <h2 className="text-lg font-bold text-on-surface tracking-tight">Recently Played</h2>
          </div>
          <div className="flex gap-3 overflow-x-auto pb-2 scrollbar-none">
            {history.map((track, i) => (
              <div
                key={`hist-${track.id}-${i}`}
                onClick={() => {
                  setQueue(history, i);
                  playTrack(track);
                }}
                className="group w-36 shrink-0 p-2.5 rounded-2xl bg-surface-container hover:bg-surface-container-high transition-all duration-200 cursor-pointer flex flex-col gap-2 shadow-sm"
              >
                <div className="relative aspect-square rounded-xl overflow-hidden bg-surface-container-highest">
                  {track.thumbnail ? (
                    <img src={track.thumbnail} alt="" className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-2xl">🎵</div>
                  )}
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <div className="w-9 h-9 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-lg">
                      <Play size={16} fill="currentColor" />
                    </div>
                  </div>
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-on-surface truncate">{track.title}</p>
                  <p className="text-[11px] text-on-surface-variant truncate">{track.artist}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Featured Top Picks Carousel/Grid */}
      {featured.length > 0 && !isLoading && (
        <section className="space-y-3">
          <h2 className="text-lg font-bold text-on-surface tracking-tight">Curated Highlights</h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
            {featured.map((track, i) => (
              <div
                key={`feat-${track.id}-${i}`}
                onClick={() => handlePlayTrack(track, i)}
                className="group relative p-3 rounded-2xl bg-surface-container hover:bg-surface-container-high transition-all duration-200 cursor-pointer flex flex-col gap-2.5 shadow-sm hover:shadow-lg"
              >
                <div className="relative aspect-square rounded-xl overflow-hidden bg-surface-container-highest">
                  {track.thumbnail ? (
                    <img src={track.thumbnail} alt="" className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105" />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-4xl">🎵</div>
                  )}
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <div className="w-11 h-11 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-lg transform translate-y-2 group-hover:translate-y-0 transition-transform">
                      <Play size={20} fill="currentColor" />
                    </div>
                  </div>
                </div>
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-on-surface truncate">{track.title}</p>
                  <p className="text-xs text-on-surface-variant truncate mt-0.5">{track.artist}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Full Songs List */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-on-surface tracking-tight">
            {CATEGORIES.find((c) => c.id === selectedCategory)?.label || 'Songs'} ({tracks.length})
          </h2>
          {tracks.length > 0 && (
            <button
              onClick={() => handlePlayTrack(tracks[0], 0)}
              className="text-xs font-semibold text-primary hover:underline flex items-center gap-1"
            >
              <Play size={12} fill="currentColor" /> Play All
            </button>
          )}
        </div>

        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 p-3 bg-surface-container rounded-xl animate-pulse">
                <div className="w-10 h-10 rounded-lg bg-surface-container-high shrink-0" />
                <div className="flex-1 space-y-1.5">
                  <div className="h-4 bg-surface-container-high rounded w-2/5" />
                  <div className="h-3 bg-surface-container-high rounded w-1/4" />
                </div>
              </div>
            ))}
          </div>
        ) : tracks.length > 0 ? (
          <div className="space-y-1">
            {tracks.map((track, i) => (
              <TrackRow key={`${track.id}-${i}`} track={track} index={i} showIndex queue={tracks} />
            ))}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-16 text-on-surface-variant gap-3">
            <Radio size={40} className="text-primary/50" />
            <p className="text-sm">Fetching live songs from YouTube Music...</p>
            <button
              onClick={handleRefresh}
              className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-semibold"
            >
              Try Again
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
