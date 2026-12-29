import { formatCount, trackCount } from '../lib/interfaceText';
import React, { Fragment, useState, useMemo, useEffect, useCallback, useDeferredValue, useRef } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Flame,
  Sparkles,
  Loader2,
  Play,
  RefreshCw,
  History,
  Disc3,
  Compass,
  PlugZap,
  Users,
  ListMusic,
  Shuffle,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  Zap,
  Layers,
  Music,
  X,
} from 'lucide-react';
import TrackRow from '../components/TrackRow';
import FeaturedCarousel from '../components/FeaturedCarousel';
import HomeSectionNav from '../components/HomeSectionNav';
import HomeSectionsEditor from '../components/HomeSectionsEditor';
import { useInterfaceMotion } from '../lib/useInterfaceMotion';
import type { HomeSectionId } from '../lib/homeSections';
import { Track, useLibraryStore, useUIStore, usePlayerStore, useAccountsStore } from '../store';
import { openTrackContextMenu } from '../lib/trackContextMenu';
import { usePlayer } from '../lib/usePlayer';
import { useConnectStore } from '../store/connectStore';
import { useCardGlowStyle } from '../lib/color';
import { ensureWasmLoaded } from '../lib/wasmVisualizer';
import {
  generateMixesForYouPages,
  generateSpeedDialPages,
  type WeightedDiscoveryTrack,
} from '../lib/wasmHomeEngine';
import {
  buildQuickPicksFeed,
  createBalancedRecommendations,
  uniqueHistoryTracks,
} from '../../shared/recommendationEngine';
import { getHomeWidgetGridSize } from '../../shared/homeWidgetGrid';

const EMPTY_TRACKS: Track[] = [];
const AI_SLOP_REGEX = /\b(ai generated|suno ai|udio ai|10 hours)\b/i;

interface HomeChip {
  title: string;
  params: string;
}

interface HomeMixPage {
  id: string;
  title: string;
  subtitle: string;
  source: 'youtube' | 'spotify';
  tracks: Track[];
}

interface YtmShelfItem {
  id: string;
  title: string;
  subtitle: string;
  thumbnail: string;
  type: 'song' | 'playlist' | 'album' | 'artist';
  duration?: number;
  source: 'youtube';
}

interface YtmShelf {
  title: string;
  items: YtmShelfItem[];
}

const MIXES_PAGE_LABELS = ['Last 30', 'Last 60', 'Last 90'] as const;
const WIDGET_GRID_COLUMNS = { 3: 'grid-cols-3', 4: 'grid-cols-4', 6: 'grid-cols-6', 8: 'grid-cols-8' } as const;

interface DesktopWidgetGridProps {
  tracks: Track[];
  columns: keyof typeof WIDGET_GRID_COLUMNS;
  rows: number;
  keyPrefix: string;
  onPlayTile: (index: number) => void;
}

const DesktopWidgetTile = React.memo(function DesktopWidgetTile({
  track,
  index,
  onPlayTile,
}: {
  track: Track;
  index: number;
  onPlayTile: (index: number) => void;
}) {
  const glowStyle = useCardGlowStyle(track.thumbnail);
  const isSp = track.source === 'spotify' || track.id.startsWith('spotify:');

  return (
    <button
      type="button"
      onClick={() => onPlayTile(index)}
      onContextMenu={(event) => openTrackContextMenu(event, track)}
      title={`${track.title} — ${track.artist}`}
      style={glowStyle}
      data-has-glow={glowStyle ? 'true' : undefined}
      className="home-widget-tile group min-w-0 p-2 rounded-[14px] bg-surface-container/[0.42] hover:bg-surface-container-high/[0.68] transition-colors text-left border border-[var(--glass-edge)]"
    >
      <div className="home-widget-artwork relative aspect-square rounded-lg overflow-hidden bg-surface-container-highest">
        {track.thumbnail ? (
          <img
            loading="lazy"
            decoding="async"
            src={track.thumbnail}
            alt=""
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-2xl text-primary">♪</div>
        )}
        <span
          className={`absolute top-1.5 left-1.5 text-[9px] font-black px-1.5 py-0.5 rounded uppercase backdrop-blur-md border ${
            isSp
              ? 'bg-tertiary/85 text-surface border-tertiary/40'
              : 'bg-surface/80 text-secondary border-[var(--glass-edge)]'
          }`}
        >
          {isSp ? 'SP' : 'YT'}
        </span>
        <div className="absolute inset-0 bg-surface/45 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity flex items-center justify-center">
          <div className="w-9 h-9 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-lg">
            <Play size={16} fill="currentColor" />
          </div>
        </div>
      </div>
      <div className="home-widget-tile-label mt-1.5 min-w-0">
        <p className="text-xs font-semibold text-on-surface truncate">{track.title}</p>
        <p className="text-[11px] text-on-surface-variant truncate">{track.artist}</p>
      </div>
    </button>
  );
});

function DesktopWidgetGrid({ tracks, columns, rows, keyPrefix, onPlayTile }: DesktopWidgetGridProps) {
  return (
    <div
      className={`home-widget-grid overflow-visible grid w-full gap-2 sm:gap-3 ${WIDGET_GRID_COLUMNS[columns]}`}
      style={{ '--home-widget-rows': rows } as React.CSSProperties}
    >
      {tracks.map((track, i) => (
        <DesktopWidgetTile
          key={`${keyPrefix}-${track.source}-${track.id}-${i}`}
          track={track}
          index={i}
          onPlayTile={onPlayTile}
        />
      ))}
    </div>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const introRef = useRef<HTMLDivElement>(null);
  const listenDrag = useRef<{ startX: number; scrollLeft: number; moved: boolean } | null>(null);
  const listenDragged = useRef(false);
  const queryClient = useQueryClient();
  const [selectedChip, setSelectedChip] = useState<HomeChip | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadingShelfItem, setLoadingShelfItem] = useState<string | null>(null);
  const [mixesSeed, setMixesSeed] = useState(1);
  const [mixesPage, setMixesPage] = useState(0);
  const [speedDialSeed, setSpeedDialSeed] = useState(1);
  const [speedDialPage, setSpeedDialPage] = useState(0);
  const [{ columns: widgetColumns, rows: widgetRows, tileCount: widgetTileCount }, setWidgetGridSize] = useState(
    () => getHomeWidgetGridSize(window.innerWidth, window.innerHeight)
  );
  const widgetGridCaption = `${widgetColumns}×${widgetRows}`;
  const [showBlendControls, setShowBlendControls] = useState(false);
  const [wasmReady, setWasmReady] = useState(false);

  const { playTrack, startRadio } = usePlayer();
  const setQueue = usePlayerStore(state => state.setQueue);
  const history = usePlayerStore(state => state.history);
  const likedSongs = usePlayerStore(state => state.likedSongs);
  const playlists = usePlayerStore(state => state.playlists);
  const blockedArtists = usePlayerStore(state => state.blockedArtists);
  const aiContentFilter = usePlayerStore(state => state.aiContentFilter);
  const { spotifyConnected, spotifyUser, ytmConnected, scConnected } = useAccountsStore();
  const savedTracks = useLibraryStore((s) => s.savedTracks);
  const statsSummary = useConnectStore((s) => s.statsSummary);
  const {
    spotifyRatio,
    setSpotifyRatio,
    homeLayout,
  } = useUIStore();
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const { reducedMotion, panelTransition } = useInterfaceMotion();

  useEffect(() => {
    if (!customizeOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCustomizeOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [customizeOpen]);

  useEffect(() => {
    ensureWasmLoaded().then((exp) => {
      if (exp) setWasmReady(true);
    });
  }, []);

  useEffect(() => {
    const updateWidgetGridSize = () => setWidgetGridSize(getHomeWidgetGridSize(window.innerWidth, window.innerHeight));
    window.addEventListener('resize', updateWidgetGridSize);
    updateWidgetGridSize();
    return () => window.removeEventListener('resize', updateWidgetGridSize);
  }, []);

  const greeting = useMemo(() => {
    const hour = new Date().getHours();
    if (hour < 6) return 'Good night';
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }, []);

  const { data: spotifyLiked = [] } = useQuery<Track[]>({
    queryKey: ['spotifyLiked'],
    queryFn: () => window.electronAPI?.spotify.getLikedSongs(100) ?? Promise.resolve([]),
    enabled: Boolean(spotifyConnected),
    staleTime: 5 * 60_000,
  });

  const { data: spotifyPlaylistTracks = [] } = useQuery<Track[]>({
    queryKey: ['spotifySpeedDialPlaylists'],
    queryFn: async () => {
      const spPlaylists = await window.electronAPI?.spotify.getPlaylists(6);
      if (!Array.isArray(spPlaylists) || spPlaylists.length === 0) return [];
      const sample = spPlaylists.slice(0, 3);
      const lists = await Promise.all(
        sample.map((pl: any) =>
          window.electronAPI?.spotify.getPlaylistTracks(pl.id).catch(() => [])
        )
      );
      return lists.flat().filter((t: any) => t && t.id) as Track[];
    },
    enabled: Boolean(spotifyConnected),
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

  const { data: homeData, isLoading, isFetching } = useQuery<any>({
    queryKey: ['personalizedHome', selectedChip?.params || 'default', likedSongs.length, playlists.length],
    queryFn: async () => {
      const res = await window.electronAPI?.ytmusic?.getHome(selectedChip?.params, false);
      return res || {};
    },
    staleTime: 2 * 60 * 1000,
  });

  const spotifyHomeKey = ['spotifyPersonalizedHome', spotifyConnected, spotifyUser?.id] as const;
  const { data: spotifyHomeTracks = EMPTY_TRACKS } = useQuery<Track[]>({
    queryKey: spotifyHomeKey,
    queryFn: async () => (await window.electronAPI?.spotify?.getPersonalizedHome?.()) || EMPTY_TRACKS,
    enabled: spotifyConnected,
    staleTime: 10 * 60 * 1000,
  });

  const filterTracks = (list: Track[] = []): Track[] => {
    return list.filter((t) => {
      if (!t || !t.title) return false;
      if (blockedArtists.some((b) => t.artist?.toLowerCase().includes(b.toLowerCase()))) return false;
      if (aiContentFilter && (AI_SLOP_REGEX.test(t.title) || AI_SLOP_REGEX.test(t.artist || '')))
        return false;
      return true;
    });
  };

  const chips: HomeChip[] = homeData?.chips || [];
  const loadingTrackId = usePlayerStore((state) => state.loading ? state.currentTrack?.id : undefined);
  const rawQuickPicks = useMemo(() => filterTracks(homeData?.quickPicks || []), [homeData, blockedArtists, aiContentFilter]);

  const carouselTracks = useMemo(() => {
    const spTracks = spotifyConnected ? filterTracks(spotifyHomeTracks) : EMPTY_TRACKS;
    return createBalancedRecommendations(rawQuickPicks, spTracks.filter((_, i) => i % 3 !== 2), 60);
  }, [rawQuickPicks, spotifyHomeTracks, spotifyConnected, blockedArtists, aiContentFilter]);

  const quickPicks = useMemo(() => {
    const spTracks = spotifyConnected ? filterTracks(spotifyHomeTracks) : EMPTY_TRACKS;
    const recent = filterTracks(homeData?.recentYoutube?.length ? homeData.recentYoutube : history.filter(t => t.source === 'youtube'));
    return buildQuickPicksFeed({
      ytQuickPicks: rawQuickPicks,
      recentYoutube: recent,
      spotifyHomeTracks: spTracks,
      spotifyConnected,
      targetMax: 36,
    });
  }, [rawQuickPicks, homeData?.recentYoutube, history, spotifyHomeTracks, spotifyConnected, blockedArtists, aiContentFilter]);

  const quickPickSources = [
    quickPicks.some((track) => track.source !== 'spotify') ? 'YouTube Music Picks' : null,
    quickPicks.some((track) => track.source === 'spotify') ? 'Spotify Picks' : null,
  ].filter(Boolean).join(' · ');

  const mixPages: HomeMixPage[] = useMemo(() => homeData?.mixPages || [], [homeData]);
  const keepListening = useMemo(
    () => filterTracks(homeData?.keepListening?.length ? homeData.keepListening : history),
    [homeData, history, blockedArtists, aiContentFilter]
  );
  const forgottenFavorites = useMemo(
    () => filterTracks(homeData?.forgottenFavorites?.length ? homeData.forgottenFavorites : likedSongs.slice(0, 18)),
    [homeData, likedSongs, blockedArtists, aiContentFilter]
  );
  const spotifyPlaylists = useMemo(
    () =>
      homeData?.spotifyPlaylists?.length
        ? homeData.spotifyPlaylists
        : playlists.filter((p) => p.source === 'spotify').slice(0, 12),
    [homeData, playlists]
  );
  const spotifyTracks = useMemo(
    () => filterTracks(homeData?.spotifyTracks || []),
    [homeData, blockedArtists, aiContentFilter]
  );
  const deferredHomeData = useDeferredValue(homeData);
  const ytmShelves: YtmShelf[] = deferredHomeData?.ytmShelves || [];
  const playCarouselTrack = useCallback((index: number) => {
    const track = carouselTracks[index];
    if (track) void startRadio(track);
  }, [carouselTracks, startRadio]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      if (spotifyConnected) {
        void window.electronAPI.spotify.getPersonalizedHome(true)
          .then(tracks => queryClient.setQueryData(spotifyHomeKey, tracks))
          .catch(() => {});
      }
      const res = await window.electronAPI?.ytmusic?.getHome(selectedChip?.params, true);
      queryClient.setQueryData(
        ['personalizedHome', selectedChip?.params || 'default', likedSongs.length, playlists.length],
        res
      );
    } catch (err) {
      console.error('Home refresh error', err);
    } finally {
      setIsRefreshing(false);
    }
  };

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
    return uniqueHistoryTracks([...history, ...statsRecent], [...savedTracks, ...likedSongs]);
  }, [history, savedTracks, likedSongs, statsSummary?.recentEvents]);

  // Mixes for you draws from the 30 / 60 / 90 history windows.
  const mixesResult = useMemo(() => {
    void wasmReady;
    return generateMixesForYouPages({
      historyPool: historySeedPool,
      spotifyRatio,
      seed: mixesSeed,
      tileCount: widgetTileCount,
    });
  }, [historySeedPool, spotifyRatio, mixesSeed, widgetTileCount, wasmReady]);

  // Speed dial draws from YouTube Music and Spotify discovery pools.
  const speedDialResult = useMemo(() => {
    void wasmReady;
    const ytPool: WeightedDiscoveryTrack<Track>[] = [
      ...ytmMixes.map((track) => ({ track, weight: 1.35 })),
      ...rawQuickPicks.map((track) => ({ track, weight: 1.1 })),
      ...historySeedPool
        .filter((t) => t.source !== 'spotify')
        .map((track) => ({ track, weight: 0.8 })),
    ];
    const spPool: WeightedDiscoveryTrack<Track>[] = [
      ...spotifyLiked.map((track) => ({ track, weight: 1.25 })),
      ...spotifyHomeTracks.map((track) => ({ track, weight: 1.2 })),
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
      tileCount: widgetTileCount,
    });
  }, [
    ytmMixes,
    rawQuickPicks,
    historySeedPool,
    spotifyLiked,
    spotifyHomeTracks,
    spotifyPlaylistTracks,
    savedTracks,
    spotifyRatio,
    speedDialSeed,
    widgetTileCount,
    wasmReady,
  ]);

  const activeMixPageTracks = useMemo(() => {
    const page = mixesResult.pages[mixesPage] || [];
    if (mixesSeed !== 1) return page; // Preserve explicit Shuffle order.
    const selected = new Set(page.map(track => track.id));
    return historySeedPool.filter(track => selected.has(track.id));
  }, [mixesResult, mixesPage, mixesSeed, historySeedPool]);
  const activeSpeedDialTracks = speedDialResult.pages[speedDialPage] || [];

  const handlePlayQueue = (queueList: Track[], index: number) => {
    if (!queueList[index]) return;
    setQueue(queueList, index);
    void playTrack(queueList[index]);
  };

  const handleShelfItemClick = async (item: YtmShelfItem, shelfSongs: Track[]) => {
    if (item.type === 'song') {
      const songTrack: Track = {
        id: item.id,
        title: item.title,
        artist: item.subtitle,
        duration: item.duration || 0,
        thumbnail: item.thumbnail,
        source: 'youtube',
      };
      const queueToUse = shelfSongs.length > 0 ? shelfSongs : [songTrack];
      const idx = Math.max(0, queueToUse.findIndex((s) => s.id === item.id));
      setQueue(queueToUse, idx);
      void playTrack(songTrack);
      return;
    }

    setLoadingShelfItem(item.id);
    try {
      if (item.type === 'album') {
        const album = await window.electronAPI?.ytmusic?.getAlbum(item.id);
        if (album?.tracks?.length) {
          setQueue(album.tracks, 0);
          void playTrack(album.tracks[0]);
        }
      } else if (item.type === 'artist') {
        const artist = await window.electronAPI?.ytmusic?.getArtist(item.id);
        const top = (artist as any)?.topSongs || (artist as any)?.songs || [];
        if (top.length > 0) {
          setQueue(top, 0);
          void playTrack(top[0]);
        }
      } else {
        const pl = await window.electronAPI?.ytmusic?.getPlaylist(item.id);
        if (pl?.tracks?.length) {
          setQueue(pl.tracks, 0);
          void playTrack(pl.tracks[0]);
        }
      }
    } catch (err) {
      console.warn('Shelf item open failed:', err);
    } finally {
      setLoadingShelfItem(null);
    }
  };

  const handlePlaySpotifyPlaylist = async (pl: any) => {
    if (pl.tracks && pl.tracks.length > 0) {
      setQueue(pl.tracks, 0);
      void playTrack(pl.tracks[0]);
      return;
    }
    const cleanId = String(pl.externalId || pl.id).replace(/^sp_pl_/, '');
    setLoadingShelfItem(pl.id);
    try {
      const fetched = await window.electronAPI?.spotify?.getPlaylistTracks(cleanId);
      if (fetched && fetched.length > 0) {
        setQueue(fetched, 0);
        void playTrack(fetched[0]);
      } else {
        navigate('/library');
      }
    } finally {
      setLoadingShelfItem(null);
    }
  };

  const visibleSectionIds = homeLayout.order.filter((id) => !homeLayout.hidden.includes(id));

  const sectionNavMeta: Record<HomeSectionId, { id: string; label: string; hasContent: boolean }> = {
    mixesForYou: { id: 'home-mixes-for-you', label: 'Mixes for you', hasContent: true },
    speedDial: { id: 'home-speed-dial', label: 'Speed dial', hasContent: true },
    stations: { id: 'home-stations', label: 'Stations & Services', hasContent: true },
    moodChips: { id: 'home-mood-chips', label: 'Moods', hasContent: chips.length > 0 },
    quickPicks: { id: 'home-quick-picks', label: 'Quick picks', hasContent: quickPicks.length > 0 },
    ytmShelves: { id: 'home-youtube', label: 'YouTube Music', hasContent: ytmShelves.length > 0 },
    mixes: { id: 'home-mixes', label: 'Mixes', hasContent: mixPages.length > 0 },
    spotifyPlaylists: { id: 'home-spotify', label: 'Spotify: Playlists', hasContent: spotifyPlaylists.length > 0 },
    spotifyTracks: { id: 'home-spotify-tracks', label: 'Spotify: Tracks', hasContent: spotifyTracks.length > 0 },
    recent: { id: 'home-recent', label: 'Listen again', hasContent: keepListening.length > 0 },
    collection: { id: 'home-collection', label: 'From your library', hasContent: forgottenFavorites.length > 0 },
  };

  const sections = visibleSectionIds
    .map((id) => sectionNavMeta[id])
    .filter((item) => item && item.hasContent)
    .map(({ id, label }) => ({ id, label }));

  const renderSection: Record<HomeSectionId, () => React.ReactNode | null> = {
    mixesForYou: () => (
      <section className="home-shelf space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Layers size={18} className="text-primary" />
                <div>
                  <div className="flex items-center gap-2">
                    <h2 id="home-mixes-for-you" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">Mixes for you</h2>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/15 text-primary">
                      {MIXES_PAGE_LABELS[mixesPage]}
                    </span>
                  </div>
                  <p className="text-[11px] text-on-surface-variant">
                    {widgetGridCaption} · listening history mixes (30 / 60 / 90)
                  </p>
                </div>
              </div>

              <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                <div className="flex items-center gap-1 bg-surface-container-high/[0.48] border border-[var(--glass-edge)] p-1 rounded-xl">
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
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-container-high/[0.48] hover:bg-surface-container-highest/[0.72] border border-[var(--glass-edge)] text-xs font-semibold text-on-surface transition-colors"
                  title="Shuffle Mixes for you"
                >
                  <Shuffle size={13} />
                  <span>Refresh</span>
                </button>

                {activeMixPageTracks.length > 0 && (
                  <button
                    onClick={() => {
                      setQueue(activeMixPageTracks, 0);
                      void playTrack(activeMixPageTracks[0]);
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
              <DesktopWidgetGrid
                tracks={activeMixPageTracks}
                columns={widgetColumns}
                rows={widgetRows}
                keyPrefix={`mixes-p${mixesPage}`}
                onPlayTile={(i) => handlePlayQueue(activeMixPageTracks, i)}
              />
            ) : (
              <p className="text-xs text-on-surface-variant py-6 text-center">
                Listen to a few tracks to generate your 30 / 60 / 90 mixes!
              </p>
            )}
          </section>
    ),

    speedDial: () => (
      <section className="home-shelf space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <Zap size={18} className="text-primary" />
                <div>
                  <h2 id="home-speed-dial" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">Speed dial</h2>
                  <p className="text-[11px] text-on-surface-variant">
                    {widgetGridCaption} · YouTube Music &amp; Spotify picks
                  </p>
                </div>
              </div>

              <div className="ml-auto flex flex-wrap items-center justify-end gap-2.5">
                <button
                  onClick={() => setSpeedDialPage((p) => (p + 2) % 3)}
                  className="p-1.5 rounded-xl bg-surface-container-high/[0.48] hover:bg-surface-container-highest/[0.72] border border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface transition-colors"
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
                  className="p-1.5 rounded-xl bg-surface-container-high/[0.48] hover:bg-surface-container-highest/[0.72] border border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface transition-colors"
                  aria-label="Next Speed dial page"
                >
                  <ChevronRight size={14} />
                </button>

                <button
                  onClick={() => setSpeedDialSeed((s) => s + 1)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-container-high/[0.48] hover:bg-surface-container-highest/[0.72] border border-[var(--glass-edge)] text-xs font-semibold text-on-surface transition-colors"
                  title="Re-roll Speed dial"
                >
                  <Shuffle size={13} />
                  <span>Shuffle</span>
                </button>
              </div>
            </div>

            {activeSpeedDialTracks.length > 0 ? (
              <DesktopWidgetGrid
                tracks={activeSpeedDialTracks}
                columns={widgetColumns}
                rows={widgetRows}
                keyPrefix={`sd-p${speedDialPage}`}
                onPlayTile={(i) => handlePlayQueue(activeSpeedDialTracks, i)}
              />
            ) : (
              <p className="text-xs text-on-surface-variant py-6 text-center">
                Loading YouTube Music and Spotify recommendations...
              </p>
            )}
          </section>
    ),

    stations: () => (
      <section id="home-stations" tabIndex={-1} className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <button
            onClick={() => {
              if (likedSongs.length > 0) {
                const shuffled = [...likedSongs].sort(() => Math.random() - 0.5);
                setQueue(shuffled, 0);
                void playTrack(shuffled[0]);
              } else if (quickPicks[0]) {
                void startRadio(quickPicks[0]);
              }
            }}
            className="quick-tile glass-card group p-4 rounded-2xl bg-gradient-to-br from-primary/25 via-primary/10 to-surface-container/70 text-left flex items-center justify-between"
          >
            <div className="space-y-1">
              <p className="text-sm font-bold text-on-surface">
                {likedSongs.length > 0 ? 'Liked Songs' : 'Recommended Radio'}
              </p>
              {likedSongs.length > 0 && <p className="text-xs text-on-surface-variant">{trackCount(likedSongs.length)}</p>}
            </div>
            <div className="w-10 h-10 shrink-0 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-lg group-hover:scale-110 transition-transform">
              <Shuffle size={16} />
            </div>
          </button>

          <button
            onClick={() => navigate('/library')}
            className="quick-tile glass-card p-4 rounded-2xl text-left flex items-center justify-between hover:bg-surface-container-high/80"
          >
            <div className="space-y-1">
              <p className="text-sm font-bold text-on-surface">Library</p>
              <p className="text-xs text-on-surface-variant">
                {trackCount(likedSongs.length)} liked · {formatCount(playlists.length, 'playlist', 'playlists')}
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-surface-container-highest text-[11px] font-bold text-primary">
              Open
            </span>
          </button>

          <button
            onClick={() => navigate('/integrations')}
            className="quick-tile glass-card p-4 rounded-2xl text-left flex flex-wrap items-center justify-between gap-2 hover:bg-surface-container-high/80"
          >
            <div className="space-y-1">
              <div className="flex items-center gap-2 text-sm font-bold text-on-surface">
                <PlugZap size={15} className="text-primary" /> Connections
              </div>
              <p className="text-xs text-on-surface-variant">
                {[spotifyConnected && 'Spotify', ytmConnected && 'YouTube Music', scConnected && 'SoundCloud']
                  .filter(Boolean)
                  .join(' · ') || 'Connect a music service'}
              </p>
            </div>
            <span className="px-2.5 py-1 rounded-lg bg-surface-container-highest text-[11px] font-bold text-on-surface">
              Configure
            </span>
          </button>
        </section>
    ),

    moodChips: () =>
      chips.length > 0 ? (
        <div id="home-mood-chips" tabIndex={-1} className="flex items-center gap-2 overflow-x-auto pb-1 pr-6 scrollbar-none carousel-fade-x">
          <button
            onClick={() => setSelectedChip(null)}
            className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
              selectedChip === null
                ? 'bg-primary text-on-primary shadow-lg shadow-primary/20'
                : 'bg-surface-container/[0.45] border border-[var(--glass-edge)] text-on-surface-variant hover:bg-surface-container-high/[0.68] hover:text-on-surface'
            }`}
          >
            All recommendations
          </button>
          {chips.map((chip) => {
            const active = selectedChip?.params === chip.params;
            return (
              <button
                key={chip.title}
                onClick={() => setSelectedChip(active ? null : chip)}
                className={`px-4 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                  active
                    ? 'bg-primary text-on-primary shadow-lg shadow-primary/20'
                    : 'bg-surface-container/[0.45] border border-[var(--glass-edge)] text-on-surface-variant hover:bg-surface-container-high/[0.68] hover:text-on-surface'
                }`}
              >
                {chip.title}
              </button>
            );
          })}
        </div>
      ) : null,

    quickPicks: () =>
      quickPicks.length > 0 ? (
        <section className="home-shelf space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles size={18} className="text-primary" />
              <div>
                <h2 id="home-quick-picks" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">Quick picks</h2>
                <p className="text-[11px] text-on-surface-variant">
                  {quickPickSources}
                </p>
              </div>
            </div>
            <button
              onClick={() => handlePlayQueue(quickPicks, 0)}
              className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
            >
              <Play size={12} fill="currentColor" /> Play all ({quickPicks.length})
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {quickPicks.slice(0, 36).map((track, i) => {
              const isLoading = loadingTrackId === track.id;
              const isSp = track.source === 'spotify' || track.id.startsWith('spotify:');
              return (
                <button
                  type="button"
                  key={`qp-${track.id}-${i}`}
                  aria-busy={isLoading || undefined}
                  onClick={() => void startRadio(track)}
                  onContextMenu={(event) => openTrackContextMenu(event, track)}
                  className="quick-tile glass-card group text-left flex items-center gap-3 p-2.5 rounded-2xl cursor-pointer"
                >
                  <div className="relative w-12 h-12 rounded-lg overflow-hidden bg-surface-container-highest shrink-0 shadow">
                    {track.thumbnail ? (
                      <img loading="lazy" decoding="async"
                        src={track.thumbnail}
                        alt=""
                        className="w-12 h-12 object-cover group-hover:scale-105 transition-transform"
                      />
                    ) : (
                      <div className="w-12 h-12 flex items-center justify-center"><Music size={18} className="text-on-surface-variant" aria-hidden="true" /></div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase shrink-0 border ${
                          isSp
                            ? 'bg-tertiary/20 text-tertiary border-tertiary/30'
                            : 'bg-secondary/20 text-secondary border-secondary/30'
                        }`}
                      >
                        {isSp ? 'Spotify' : 'YouTube'}
                      </span>
                      <p className="text-xs font-bold text-on-surface truncate">{track.title}</p>
                    </div>
                    <p className="text-[11px] text-on-surface-variant truncate mt-0.5">{track.artist}</p>
                  </div>
                  <div className={`mr-2 transition-opacity ${isLoading ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'}`}>
                    <div className="w-8 h-8 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-md">
                      {isLoading ? <Loader2 size={15} className="animate-spin playback-spinner" /> : <Play size={13} fill="currentColor" />}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      ) : null,

    ytmShelves: () =>
      ytmShelves.length > 0 || (!isLoading && !homeData?.ytmShelves?.length && !quickPicks.length) ? (
        <>
          {ytmShelves.map((shelf, sIdx) => {
        const shelfSongs: Track[] = shelf.items
          .filter((x) => x.type === 'song')
          .map((x) => ({
            id: x.id,
            title: x.title,
            artist: x.subtitle,
            duration: x.duration || 0,
            thumbnail: x.thumbnail,
            source: 'youtube' as const,
          }));
        return (
          <section key={`ytm-shelf-${sIdx}`} className="home-shelf space-y-3">
            <div className="flex items-center justify-between">
              <h2 id={sIdx === 0 ? 'home-youtube' : undefined} tabIndex={sIdx === 0 ? -1 : undefined} className="text-lg font-bold text-on-surface tracking-tight">{shelf.title}</h2>
              {shelfSongs.length > 0 && (
                <button
                  onClick={() => handlePlayQueue(shelfSongs, 0)}
                  className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
                >
                  <Play size={12} fill="currentColor" /> Play all
                </button>
              )}
            </div>
            <div className="flex gap-3.5 overflow-x-auto pb-2 pr-6 scrollbar-none carousel-fade-x">
              {shelf.items.map((item, i) => (
                <div
                  key={`${item.id}-${i}`}
                  onClick={() => void handleShelfItemClick(item, shelfSongs)}
                  onContextMenu={(event) => {
                    if (item.type !== 'song') return;
                    const track = shelfSongs.find(song => song.id === item.id);
                    if (track) openTrackContextMenu(event, track);
                  }}
                  className="group w-40 shrink-0 p-3 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] hover:bg-surface-container-high/[0.78] transition-all cursor-pointer flex flex-col gap-2"
                >
                  <div className="relative aspect-square rounded-xl overflow-hidden bg-surface-container-highest">
                    {item.thumbnail ? (
                      <img loading="lazy" decoding="async"
                        src={item.thumbnail}
                        alt=""
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center"><Music size={24} className="text-on-surface-variant" aria-hidden="true" /></div>
                    )}
                    <span className="absolute top-1.5 left-1.5 text-[9px] font-black px-1.5 py-0.5 rounded bg-surface/80 text-secondary uppercase">
                      {item.type === 'song' ? 'YT' : item.type}
                    </span>
                    <div className="absolute inset-0 bg-surface/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                      <div className="w-9 h-9 rounded-full bg-primary text-on-primary flex items-center justify-center shadow-lg">
                        {loadingShelfItem === item.id ? (
                          <RefreshCw size={15} className="animate-spin" />
                        ) : (
                          <Play size={16} fill="currentColor" />
                        )}
                      </div>
                    </div>
                  </div>
                  <div className="min-w-0">
                    <p className="text-xs font-bold text-on-surface truncate">{item.title}</p>
                    <p className="text-[11px] text-on-surface-variant truncate">{item.subtitle}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}

      {!isLoading && !homeData?.ytmShelves?.length && !quickPicks.length && (
        <div className="p-5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] text-sm text-on-surface-variant">
          {ytmConnected ? 'Failed to load YouTube Music recommendations. Refresh or reconnect your account.' : 'Connect YouTube Music in Integrations to see your recommendations.'}
        </div>
      )}
        </>
      ) : null,

    mixes: () =>
      mixPages.length > 0 ? (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Disc3 size={18} className="text-primary" />
            <div>
              <h2 id="home-mixes" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">
                Personal mixes for you
              </h2>
              <p className="text-[11px] text-on-surface-variant">
                9 tracks per mix based on your YouTube Music and Spotify listening
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {mixPages.slice(0, 8).map((mix) => {
              const isSp = mix.source === 'spotify';
              const covers = mix.tracks.filter(track => track.thumbnail).slice(0, 4);
              return (
                <div
                  key={mix.id}
                  onClick={() => handlePlayQueue(mix.tracks, 0)}
                  className="group p-3.5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] hover:bg-surface-container-high/[0.78] transition-all cursor-pointer flex flex-col justify-between gap-3 shadow-sm"
                >
                  <div className="flex items-start gap-3">
                    {/* 2x2 Cover Collage */}
                    <div className="w-16 h-16 rounded-xl overflow-hidden bg-surface-container-highest grid grid-cols-2 grid-rows-2 shrink-0 shadow-md">
                      {covers.length >= 4 ? (
                        covers.map((track, idx) => (
                          <img loading="lazy" decoding="async" key={idx} src={track.thumbnail} alt="" onContextMenu={(event) => openTrackContextMenu(event, track)} className="w-full h-full object-cover" />
                        ))
                      ) : covers[0] ? (
                        <img loading="lazy" decoding="async" src={covers[0].thumbnail} alt="" onContextMenu={(event) => openTrackContextMenu(event, covers[0])} className="w-full h-full object-cover col-span-2 row-span-2" />
                      ) : (
                        <div className="col-span-2 row-span-2 flex items-center justify-center text-xl">💿</div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <span
                        className={`inline-block text-[9px] font-black px-2 py-0.5 rounded-full uppercase mb-1 ${
                          isSp
                            ? 'bg-tertiary/20 text-tertiary'
                            : 'bg-secondary/20 text-secondary'
                        }`}
                      >
                        {isSp ? 'Spotify Jam' : 'YouTube Mix'}
                      </span>
                      <h3 className="text-sm font-black text-on-surface truncate">{mix.title}</h3>
                      <p className="text-[11px] text-on-surface-variant line-clamp-2 mt-0.5">
                        {mix.subtitle}
                      </p>
                    </div>
                  </div>

                  {/* Mini tracklist preview */}
                  <div className="space-y-1 pt-1">
                    {mix.tracks.slice(0, 3).map((t, idx) => (
                      <div key={`${t.id}-${idx}`} className="flex items-center justify-between text-[11px] gap-2">
                        <span className="text-on-surface/90 font-medium truncate">
                          {idx + 1}. {t.title}
                        </span>
                        <span className="text-on-surface-variant truncate max-w-[90px] shrink-0">
                          {t.artist}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[10px] font-semibold text-on-surface-variant">
                      {trackCount(mix.tracks.length)}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs font-bold text-primary group-hover:translate-x-0.5 transition-transform">
                      <Play size={12} fill="currentColor" /> Play mix
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      ) : null,

    spotifyPlaylists: () =>
      spotifyPlaylists.length > 0 ? (
        <section className="home-shelf space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ListMusic size={18} className="text-tertiary" />
              <div>
                <h2 id="home-spotify" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">
                  Spotify: Your playlists &amp; mixes
                </h2>
                <p className="text-[11px] text-on-surface-variant">
                  Synced from your Spotify account
                </p>
              </div>
            </div>
            <button
              onClick={() => navigate('/library')}
              className="text-xs font-bold text-tertiary hover:underline"
            >
              All playlists ({spotifyPlaylists.length})
            </button>
          </div>

          <div className="flex gap-3.5 overflow-x-auto pb-2 pr-6 scrollbar-none carousel-fade-x">
            {spotifyPlaylists.map((pl: any) => (
              <div
                key={pl.id}
                onClick={() => void handlePlaySpotifyPlaylist(pl)}
                className="group w-40 shrink-0 p-3 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] hover:bg-surface-container-high/[0.78] transition-all cursor-pointer flex flex-col gap-2"
              >
                <div className="relative aspect-square rounded-xl overflow-hidden bg-surface-container-highest">
                  {pl.thumbnail ? (
                    <img loading="lazy" decoding="async"
                      src={pl.thumbnail}
                      alt=""
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-3xl">💚</div>
                  )}
                  <span className="absolute top-2 left-2 text-[9px] font-black px-1.5 py-0.5 rounded bg-surface/80 text-tertiary backdrop-blur-md border border-tertiary/30">
                    SPOTIFY
                  </span>
                  <div className="absolute inset-0 bg-surface/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <div className="w-10 h-10 rounded-full bg-tertiary text-surface flex items-center justify-center shadow-lg">
                      <Play size={18} fill="currentColor" />
                    </div>
                  </div>
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-bold text-on-surface truncate">{pl.name}</p>
                  <p className="text-[11px] text-on-surface-variant truncate">
                    {pl.trackCount ? trackCount(pl.trackCount) : pl.description || 'Spotify'}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null,

    spotifyTracks: () =>
      spotifyTracks.length > 0 ? (
        <section className="home-shelf space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Flame size={18} className="text-tertiary" />
              <h2 id="home-spotify-tracks" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">
                For your taste from Spotify
              </h2>
            </div>
            <button
              onClick={() => handlePlayQueue(spotifyTracks, 0)}
              className="text-xs font-bold text-tertiary hover:underline flex items-center gap-1"
            >
              <Play size={12} fill="currentColor" /> Play picks
            </button>
          </div>

          <div className="flex gap-3 overflow-x-auto pb-2 pr-6 scrollbar-none carousel-fade-x">
            {spotifyTracks.slice(0, 14).map((track, i) => (
              <div
                key={`sp-top-${track.id}-${i}`}
                onClick={() => handlePlayQueue(spotifyTracks, i)}
                  onContextMenu={(event) => openTrackContextMenu(event, track)}
                className="group w-36 shrink-0 p-2.5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] hover:bg-surface-container-high/[0.78] transition-all cursor-pointer flex flex-col gap-2"
              >
                <div className="relative aspect-square rounded-xl overflow-hidden bg-surface-container-highest">
                  {track.thumbnail ? (
                    <img loading="lazy" decoding="async"
                      src={track.thumbnail}
                      alt=""
                      className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center"><Music size={24} className="text-on-surface-variant" aria-hidden="true" /></div>
                  )}
                  <span className="absolute top-1.5 left-1.5 text-[9px] font-black px-1.5 py-0.5 rounded bg-surface/80 text-tertiary backdrop-blur-md border border-tertiary/30">
                    SP
                  </span>
                  <div className="absolute inset-0 bg-surface/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <div className="w-9 h-9 rounded-full bg-tertiary text-surface flex items-center justify-center shadow-lg">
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
      ) : null,

    recent: () =>
      keepListening.length > 0 ? (
        <section className="home-shelf space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <History size={18} className="text-primary" />
              <div>
                <h2 id="home-recent" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">
                  Listen again
                </h2>
                <p className="text-[11px] text-on-surface-variant">
                  Recently played in YouTube Music &amp; ArchiveTune
                </p>
              </div>
            </div>
            <button
              onClick={() => handlePlayQueue(keepListening, 0)}
              className="text-xs font-bold text-primary hover:underline flex items-center gap-1"
            >
              <Play size={12} fill="currentColor" /> Play all
            </button>
          </div>
          <div className="flex gap-3 overflow-x-auto pb-2 pr-6 scrollbar-none carousel-fade-x cursor-grab active:cursor-grabbing select-none"
            onPointerDown={(event) => { if (event.button === 0 && event.pointerType === 'mouse') { listenDragged.current = false; listenDrag.current = { startX: event.clientX, scrollLeft: event.currentTarget.scrollLeft, moved: false }; } }}
            onPointerMove={(event) => { const drag = listenDrag.current; if (!drag) return; const delta = event.clientX - drag.startX; if (Math.abs(delta) > 5) { drag.moved = true; listenDragged.current = true; event.currentTarget.setPointerCapture(event.pointerId); event.currentTarget.scrollLeft = drag.scrollLeft - delta; } }}
            onPointerUp={() => { listenDrag.current = null; }}
            onPointerCancel={() => { listenDrag.current = null; }}
            onClickCapture={(event) => { if (listenDragged.current) { event.preventDefault(); event.stopPropagation(); listenDragged.current = false; } }}
          >
            {keepListening.map((track, i) => (
              <div
                key={`keep-${track.id}-${i}`}
                onClick={() => handlePlayQueue(keepListening, i)}
                  onContextMenu={(event) => openTrackContextMenu(event, track)}
                className="group w-36 shrink-0 p-2.5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] hover:bg-surface-container-high/[0.78] transition-all duration-200 cursor-pointer flex flex-col gap-2 shadow-sm"
              >
                <div className="relative aspect-square rounded-xl overflow-hidden bg-surface-container-highest">
                  {track.thumbnail ? (
                    <img loading="lazy" decoding="async"
                      src={track.thumbnail}
                      alt=""
                      draggable={false}
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center"><Music size={24} className="text-on-surface-variant" aria-hidden="true" /></div>
                  )}
                  <div className="absolute inset-0 bg-surface/45 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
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
      ) : null,

    collection: () =>
      forgottenFavorites.length > 0 ? (
        <section className="home-shelf space-y-3">
          <div className="flex items-center justify-between">
            <h2 id="home-collection" tabIndex={-1} className="text-lg font-bold text-on-surface tracking-tight">
              From your library ({forgottenFavorites.length})
            </h2>
            <button
              onClick={() => handlePlayQueue(forgottenFavorites, 0)}
              className="text-xs font-semibold text-primary hover:underline flex items-center gap-1"
            >
              <Play size={12} fill="currentColor" /> Play all
            </button>
          </div>
          <div className="space-y-1">
            {forgottenFavorites.slice(0, 15).map((track, i) => (
              <TrackRow
                key={`fav-${track.id}-${i}`}
                track={track}
                index={i}
                showIndex
                queue={forgottenFavorites}
              />
            ))}
          </div>
        </section>
      ) : null,
  };

  return (
    <div className="screen home-page" data-density={homeLayout.density}>
      <div ref={introRef} className="home-intro">
        <header className="screen-header">
          <div>
            <h1 id="home-title" tabIndex={-1}>{greeting}</h1>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={() => navigate('/explore')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-container/[0.45] hover:bg-surface-container-high/[0.68] border border-[var(--glass-edge)] text-xs font-semibold text-on-surface transition-all"
            >
              <Compass size={14} className="text-primary" /> Explore
            </button>
            <button
              onClick={() => navigate('/together')}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-container/[0.45] hover:bg-surface-container-high/[0.68] border border-[var(--glass-edge)] text-xs font-semibold text-on-surface transition-all"
            >
              <Users size={14} className="text-primary" /> Together
            </button>
            <button
              onClick={handleRefresh}
              disabled={isRefreshing || isFetching}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary/15 hover:bg-primary/25 border border-primary/25 text-xs font-bold text-primary transition-all active:scale-95 disabled:opacity-50"
            >
              <RefreshCw size={14} className={isRefreshing || isFetching ? 'animate-spin' : ''} />
              <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
            </button>
          </div>
        </header>

        {/* Home Customize & Blend Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setCustomizeOpen(true)}
            className="btn-tonal inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold transition-colors"
          >
            <SlidersHorizontal size={14} />
            <span>Customize home</span>
          </button>

          <button
            onClick={() => setShowBlendControls((v) => !v)}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors border ${
              showBlendControls
                ? 'bg-primary/15 text-primary border-primary/40'
                : 'bg-surface-container/[0.45] text-on-surface-variant border-[var(--glass-edge)] hover:bg-surface-container-high/[0.68] hover:text-on-surface'
            }`}
            title="Adjust Spotify / YouTube blend"
          >
            <SlidersHorizontal size={13} />
            <span>Spotify {spotifyRatio}% / YT {100 - spotifyRatio}%</span>
          </button>
        </div>

        {/* Spotify <-> YouTube Blend Slider Popover */}
        {showBlendControls && (
          <div className="bg-surface-container/[0.55] rounded-[14px] p-4 border border-[var(--glass-edge)] space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-tertiary">Spotify {spotifyRatio}%</span>
              <span className="text-on-surface-variant">Source Blend Ratio</span>
              <span className="font-semibold text-secondary">YouTube {100 - spotifyRatio}%</span>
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
                      : 'bg-surface-container-high/[0.48] border border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>
        )}

        <FeaturedCarousel tracks={carouselTracks} onPlay={playCarouselTrack} source={homeData?.quickPicksSource || 'unavailable'} />
      </div>

      {sections.length > 0 && <HomeSectionNav introRef={introRef} sections={sections} />}

      {visibleSectionIds.length > 0 ? (
        visibleSectionIds.map((id) => <Fragment key={id}>{renderSection[id]()}</Fragment>)
      ) : (
        <div className="p-8 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] text-center space-y-3">
          <p className="text-base font-bold text-on-surface">All sections hidden</p>
          <p className="text-xs text-on-surface-variant">
            Enable the sections you want to customize your Home screen.
          </p>
          <button
            type="button"
            onClick={() => setCustomizeOpen(true)}
            className="btn-tonal inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold"
          >
            <SlidersHorizontal size={14} />
            <span>Customize home</span>
          </button>
        </div>
      )}

      {isLoading && quickPicks.length === 0 && (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 p-3 bg-surface-container rounded-xl animate-pulse">
              <div className="w-12 h-12 rounded-lg bg-surface-container-high shrink-0" />
              <div className="flex-1 space-y-1.5">
                <div className="h-4 bg-surface-container-high rounded w-2/5" />
                <div className="h-3 bg-surface-container-high rounded w-1/4" />
              </div>
            </div>
          ))}
        </div>
      )}

      <AnimatePresence>
        {customizeOpen && (
          <div className="fixed inset-0 z-50 flex justify-end">
            <motion.div
              key="home-customize-scrim"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: reducedMotion ? 0 : 0.16 }}
              onClick={() => setCustomizeOpen(false)}
              className="fixed inset-0 bg-surface/55"
              aria-hidden="true"
            />
            <motion.aside
              key="home-customize-drawer"
              role="dialog"
              aria-modal="true"
              aria-label="Customize home"
              initial={reducedMotion ? false : { opacity: 0, x: 32 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, x: 32 }}
              transition={{ ...panelTransition, opacity: { duration: reducedMotion ? 0 : 0.16 } }}
              style={{ width: 'min(380px, 92vw)', height: '100%' }}
              className="glass-overlay relative z-10 flex flex-col px-4 pb-4 pt-11"
            >
              <div className="flex items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--glass-edge)] flex-shrink-0">
                <div className="flex items-center gap-2 min-w-0">
                  <SlidersHorizontal size={17} className="text-primary flex-shrink-0" />
                  <h2 className="text-sm font-bold text-on-surface truncate">Customize home</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setCustomizeOpen(false)}
                  aria-label="Close"
                  className="p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors"
                >
                  <X size={16} />
                </button>
              </div>
              <HomeSectionsEditor
                className="flex-1 min-h-0"
                listClassName="flex-1 overflow-y-auto min-h-0"
              />
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
