import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useNavigate } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowLeftRight,
  Disc3,
  Heart,
  ListMusic,
  Maximize2,
  Mic2,
  Music2,
  PanelRightClose,
  Radio,
  Sparkles,
} from 'lucide-react';
import {
  NOW_PLAYING_PANEL_WIDTH,
  computeCenteredScrollTop,
  resolveShellLayout,
} from '../../shared/desktopShellLayout';
import { resolvePlaybackDuration } from '../../shared/playerHelpers';
import { effectiveLyricPositionSec, findActiveLyricIndex } from '../../shared/lyricsTempoSync';
import { useInterfaceMotion } from '../lib/useInterfaceMotion';
import { SmartImage } from './SmartImage';
import { usePlayer } from '../lib/usePlayer';
import { useRemotePlayback } from '../lib/useRemotePlayback';
import { useSmoothPlaybackPosition } from '../lib/useSmoothPlaybackPosition';
import { useTrackLyrics } from '../lib/useTrackLyrics';
import { usePlayerStore, useSearchStore, useUIStore, type Track } from '../store';

type SidePanelTab = 'lyrics' | 'upnext' | 'details';

const PANEL_EASE = [0.22, 1, 0.36, 1] as const;

function formatTime(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

function formatSourceLabel(source?: string): string {
  switch (source) {
    case 'tidal':
      return 'TIDAL';
    case 'qobuz':
      return 'Qobuz';
    case 'deezer':
      return 'Deezer';
    case 'jiosaavn':
      return 'JioSaavn';
    case 'vk':
      return 'VK Music';
    case 'yandex':
      return 'Yandex Music';
    case 'zvuk':
      return 'Zvuk';
    case 'apple':
      return 'Apple Music';
    case 'youtube':
      return 'YouTube Music';
    case 'soundcloud':
      return 'SoundCloud';
    case 'spotify':
      return 'Spotify';
    case 'local':
      return 'Local File';
    default:
      return source ? source.toUpperCase() : 'Stream';
  }
}

export default function NowPlayingSidePanel() {
  const navigate = useNavigate();
  const { reducedMotion } = useInterfaceMotion();
  const { toggleLikeCurrent, seek, playFromQueue } = usePlayer();
  const { isRemoteControl, remoteState, remotePosSec, setRemotePosSec, activeDevice } =
    useRemotePlayback();

  const {
    currentTrack,
    isPlaying,
    loading,
    speed,
    position,
    duration,
    queue,
    queueIndex,
    automixPlan,
    smartDjAutomix,
    resolvedSourceBadge,
    isLosslessActive,
    lyricsOffset,
    lyricsWordByWord,
    lyricsRomanize,
    lyricsTranslate,
    isTrackLiked,
  } = usePlayerStore(
    useShallow((s) => ({
      currentTrack: s.currentTrack,
      isPlaying: s.isPlaying,
      loading: s.loading,
      speed: s.speed,
      position: s.position,
      duration: s.duration,
      queue: s.queue,
      queueIndex: s.queueIndex,
      automixPlan: s.automixPlan,
      smartDjAutomix: s.smartDjAutomix,
      resolvedSourceBadge: s.resolvedSourceBadge,
      isLosslessActive: s.isLosslessActive,
      lyricsOffset: s.lyricsOffset,
      lyricsWordByWord: s.lyricsWordByWord,
      lyricsRomanize: s.lyricsRomanize,
      lyricsTranslate: s.lyricsTranslate,
      isTrackLiked: s.isTrackLiked,
    }))
  );

  const {
    shellContainerWidth,
    sidebarCollapsed,
    sidebarAutoCollapsed,
    nowPlayingPanelIntent,
    shellHasActiveTrack,
    shellIsPlaying,
    queueDrawerOpen,
    closeNowPlayingPanel,
    setShowNowPlaying,
    setSourceSwitcherTrack,
    setQueueDrawerOpen,
  } = useUIStore(
    useShallow((s) => ({
      shellContainerWidth: s.shellContainerWidth,
      sidebarCollapsed: s.sidebarCollapsed,
      sidebarAutoCollapsed: s.sidebarAutoCollapsed,
      nowPlayingPanelIntent: s.nowPlayingPanelIntent,
      shellHasActiveTrack: s.shellHasActiveTrack,
      shellIsPlaying: s.shellIsPlaying,
      queueDrawerOpen: s.queueDrawerOpen,
      closeNowPlayingPanel: s.closeNowPlayingPanel,
      setShowNowPlaying: s.setShowNowPlaying,
      setSourceSwitcherTrack: s.setSourceSwitcherTrack,
      setQueueDrawerOpen: s.setQueueDrawerOpen,
    }))
  );

  const displayTrack: Track | null = useMemo(() => {
    if (isRemoteControl && remoteState?.currentTrack) {
      return {
        id: remoteState.currentTrack.id || 'remote',
        title: remoteState.currentTrack.title,
        artist: remoteState.currentTrack.artist || 'Unknown artist',
        album: remoteState.currentTrack.album ?? undefined,
        thumbnail: remoteState.currentTrack.thumbnailUrl ?? undefined,
        duration: Math.round((remoteState.currentTrack.durationMs || 0) / 1000),
        source: (remoteState.currentTrack.source as Track['source']) || 'youtube',
      };
    }
    return currentTrack;
  }, [isRemoteControl, remoteState, currentTrack]);

  const layout = resolveShellLayout({
    containerWidth: shellContainerWidth,
    sidebarCollapsedPref: sidebarCollapsed,
    sidebarAutoCollapsed,
    nowPlayingPanelIntent,
    hasActiveTrack: Boolean(displayTrack) || shellHasActiveTrack,
    isPlaying: shellIsPlaying,
    queueDrawerOpen,
  });

  const panelOpen = layout.nowPlayingPanelOpen && Boolean(displayTrack);
  const effectiveIsPlaying = isRemoteControl ? Boolean(remoteState?.isPlaying) : isPlaying;
  const effectivePosSec = isRemoteControl ? remotePosSec : position;
  const effectiveDuration = resolvePlaybackDuration(
    duration,
    currentTrack,
    remoteState?.currentTrack
  );

  const {
    synced,
    plain,
    source: lyricsSource,
    instrumental: lyricsInstrumental,
    loading: lyricsLoading,
  } = useTrackLyrics(displayTrack, panelOpen);

  const [manualTab, setManualTab] = useState<SidePanelTab | null>(null);
  const hasAnyLyrics = synced.length > 0 || plain.trim().length > 0;
  const autoTab: SidePanelTab = hasAnyLyrics || lyricsLoading ? 'lyrics' : 'upnext';
  const activeTab = manualTab ?? autoTab;

  const [brokenArtworkUrl, setBrokenArtworkUrl] = useState<string | null>(null);
  const showArtwork =
    Boolean(displayTrack?.thumbnail) && displayTrack?.thumbnail !== brokenArtworkUrl;

  const lyricsContainerRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const manualScrollUntilRef = useRef(0);
  const manualScrollTimerRef = useRef<number | null>(null);
  const [userScrolledLyrics, setUserScrolledLyrics] = useState(false);

  useEffect(() => {
    return () => {
      if (manualScrollTimerRef.current !== null) {
        window.clearTimeout(manualScrollTimerRef.current);
      }
    };
  }, []);

  const smoothPosSec = useSmoothPlaybackPosition({
    trackId: displayTrack?.id ?? null,
    positionSec: effectivePosSec,
    durationSec: effectiveDuration,
    isPlaying: effectiveIsPlaying,
    isBuffering: !isRemoteControl && loading,
    playbackSpeed: isRemoteControl ? 1 : speed,
    active: panelOpen && activeTab === 'lyrics' && synced.length > 0,
    minIntervalMs: lyricsWordByWord ? 50 : 120,
  });

  const adjustedPosSec = effectiveLyricPositionSec(smoothPosSec, lyricsOffset || 0);
  const activeLineIndex = useMemo(
    () => findActiveLyricIndex(synced, adjustedPosSec, 0.08),
    [synced, adjustedPosSec]
  );

  useEffect(() => {
    manualScrollUntilRef.current = 0;
    if (manualScrollTimerRef.current !== null) {
      window.clearTimeout(manualScrollTimerRef.current);
      manualScrollTimerRef.current = null;
    }
    setUserScrolledLyrics(false);
    if (lyricsContainerRef.current) {
      lyricsContainerRef.current.scrollTop = 0;
    }
  }, [displayTrack?.id]);

  const scrollLyricLineToCenter = (lineEl: HTMLElement | null, behavior: ScrollBehavior) => {
    const container = lyricsContainerRef.current;
    if (!container || !lineEl) return;
    const containerRect = container.getBoundingClientRect();
    const lineRect = lineEl.getBoundingClientRect();
    const targetTop = computeCenteredScrollTop({
      containerTop: containerRect.top,
      containerHeight: container.clientHeight || containerRect.height,
      containerScrollTop: container.scrollTop,
      containerScrollHeight: container.scrollHeight,
      itemTop: lineRect.top,
      itemHeight: lineRect.height,
    });
    container.scrollTo({ top: targetTop, behavior });
  };

  useEffect(() => {
    if (!panelOpen || activeTab !== 'lyrics' || activeLineIndex < 0) return;
    if (Date.now() < manualScrollUntilRef.current) return;
    if (userScrolledLyrics) setUserScrolledLyrics(false);
    const lineEl = lineRefs.current[activeLineIndex];
    if (!lineEl) return;
    scrollLyricLineToCenter(lineEl, reducedMotion ? 'auto' : 'smooth');
  }, [activeLineIndex, activeTab, panelOpen, reducedMotion, userScrolledLyrics]);

  const handleLyricsUserScroll = () => {
    manualScrollUntilRef.current = Date.now() + 4000;
    if (manualScrollTimerRef.current !== null) {
      window.clearTimeout(manualScrollTimerRef.current);
      manualScrollTimerRef.current = null;
    }
    if (synced.length > 0) {
      if (!userScrolledLyrics) setUserScrolledLyrics(true);
      manualScrollTimerRef.current = window.setTimeout(() => {
        manualScrollTimerRef.current = null;
        if (Date.now() >= manualScrollUntilRef.current) {
          setUserScrolledLyrics(false);
        }
      }, 4000);
    }
  };

  const handleResyncLyrics = () => {
    manualScrollUntilRef.current = 0;
    if (manualScrollTimerRef.current !== null) {
      window.clearTimeout(manualScrollTimerRef.current);
      manualScrollTimerRef.current = null;
    }
    setUserScrolledLyrics(false);
    if (activeLineIndex >= 0) {
      scrollLyricLineToCenter(
        lineRefs.current[activeLineIndex] ?? null,
        reducedMotion ? 'auto' : 'smooth'
      );
    }
  };

  const handleSeekToLine = (lineTimeSec: number, lineIndex?: number) => {
    manualScrollUntilRef.current = 0;
    setUserScrolledLyrics(false);
    if (typeof lineIndex === 'number') {
      scrollLyricLineToCenter(
        lineRefs.current[lineIndex] ?? null,
        reducedMotion ? 'auto' : 'smooth'
      );
    }
    const targetSec = Math.max(0, lineTimeSec + (lyricsOffset || 0) / 1000);
    if (isRemoteControl && activeDevice) {
      setRemotePosSec(targetSec);
      void window.electronAPI?.connect?.sendCommand(
        activeDevice.deviceId,
        'seek',
        Math.round(targetSec * 1000)
      );
      return;
    }
    seek(targetSec);
  };

  const handleArtistClick = () => {
    if (!displayTrack) return;
    if (displayTrack.artistId) {
      navigate(`/artist/${encodeURIComponent(displayTrack.artistId)}`);
      return;
    }
    if (displayTrack.artist.trim()) {
      useSearchStore.getState().setQuery(displayTrack.artist);
      navigate('/search');
    }
  };

  const handleAlbumClick = () => {
    if (!displayTrack?.albumId) return;
    navigate(`/album/${encodeURIComponent(displayTrack.albumId)}`);
  };

  const upcomingTracks = useMemo(() => {
    if (queue.length === 0) return [];
    const startIdx = queueIndex >= 0 ? queueIndex + 1 : 0;
    return queue.slice(startIdx).map((item, offset) => ({
      track: item,
      queueIdx: startIdx + offset,
    }));
  }, [queue, queueIndex]);

  const liked = displayTrack ? isTrackLiked(displayTrack) : false;
  const sourceBadgeLabel = isRemoteControl
    ? activeDevice?.deviceName || 'Remote device'
    : resolvedSourceBadge || displayTrack?.qualityBadge || formatSourceLabel(displayTrack?.source);

  const widthTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.32, ease: PANEL_EASE };
  const innerTransition = reducedMotion
    ? { duration: 0 }
    : { duration: 0.28, ease: PANEL_EASE };

  return (
    <AnimatePresence initial={false}>
      {panelOpen && displayTrack && (
        <motion.aside
          key="now-playing-side-panel"
          aria-label="Now Playing side panel"
          initial={reducedMotion ? false : { width: 0, opacity: 0 }}
          animate={{ width: NOW_PLAYING_PANEL_WIDTH, opacity: 1 }}
          exit={{ width: 0, opacity: 0 }}
          transition={widthTransition}
          className="now-playing-side-panel shrink-0 h-full overflow-clip select-none"
        >
          <motion.div
            initial={reducedMotion ? false : { x: 18, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={reducedMotion ? { opacity: 0 } : { x: 14, opacity: 0 }}
            transition={innerTransition}
            style={{ width: NOW_PLAYING_PANEL_WIDTH }}
            className="h-full flex flex-col"
          >
            {/* Panel Header */}
            <header className="px-4 pt-3.5 pb-2 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="w-6 h-6 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0">
                  <Disc3
                    size={13}
                    className={effectiveIsPlaying && !reducedMotion ? 'animate-spin' : ''}
                    style={{ animationDuration: '6s' }}
                    aria-hidden="true"
                  />
                </span>
                <span className="text-[11px] font-bold uppercase tracking-[0.12em] text-on-surface-variant truncate">
                  Now Playing
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  onClick={() => setShowNowPlaying(true)}
                  className="w-7 h-7 rounded-lg border border-transparent hover:border-[var(--glass-edge)] flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/80 transition-colors"
                  title="Open full-screen Now Playing"
                  aria-label="Open full-screen Now Playing"
                >
                  <Maximize2 size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={closeNowPlayingPanel}
                  className="w-7 h-7 rounded-lg border border-transparent hover:border-[var(--glass-edge)] flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/80 transition-colors"
                  title="Close Now Playing panel"
                  aria-label="Close Now Playing panel"
                >
                  <PanelRightClose size={15} aria-hidden="true" />
                </button>
              </div>
            </header>

            {/* Spinning Vinyl / CD Hero */}
            <div className="px-5 pt-2 pb-3 flex flex-col items-center shrink-0">
              <div className="relative w-44 h-44 flex items-center justify-center">
                {/* Ambient Album-Colored Glow */}
                <div
                  aria-hidden="true"
                  data-playing={effectiveIsPlaying ? 'true' : 'false'}
                  className={`now-playing-vinyl-glow ambient-breath absolute -inset-3 rounded-full pointer-events-none transition-opacity duration-500 ${
                    effectiveIsPlaying ? 'opacity-90' : 'opacity-45'
                  }`}
                />

                {/* Outer Dark Vinyl Rim */}
                <div className="relative w-44 h-44 rounded-full p-2.5 bg-gradient-to-br from-neutral-900 via-neutral-800 to-black ring-1 ring-white/15 shadow-[0_18px_38px_rgba(0,0,0,0.45)] flex items-center justify-center">
                  {/* Continuously mounted rotor: freezes smoothly at current angle when paused */}
                  <div
                    data-playing={effectiveIsPlaying ? 'true' : 'false'}
                    className="vinyl-disc-rotor relative w-full h-full rounded-full overflow-hidden bg-surface-container-highest ring-1 ring-white/10"
                  >
                    {showArtwork ? (
                      <SmartImage
                        src={displayTrack.thumbnail}
                        alt={`${displayTrack.title} album artwork`}
                        eager
                        sizeHint={384}
                        onError={() => setBrokenArtworkUrl(displayTrack.thumbnail || null)}
                        wrapperClassName="w-full h-full"
                        className="w-full h-full object-cover pointer-events-none"
                        fallback={
                          <div className="w-full h-full bg-gradient-to-br from-primary/35 via-surface-container-highest to-surface-container flex items-center justify-center text-primary/80">
                            <Music2 size={40} aria-hidden="true" />
                          </div>
                        }
                      />
                    ) : (
                      <div className="w-full h-full bg-gradient-to-br from-primary/35 via-surface-container-highest to-surface-container flex items-center justify-center text-primary/80">
                        <Music2 size={40} aria-hidden="true" />
                      </div>
                    )}
                    {/* Rotating concentric vinyl grooves + center label rim */}
                    <div
                      aria-hidden="true"
                      className="now-playing-vinyl-grooves absolute inset-0 rounded-full pointer-events-none"
                    />
                    <div
                      aria-hidden="true"
                      className="absolute inset-[34%] rounded-full border border-white/15 pointer-events-none"
                    />
                  </div>

                  {/* Fixed specular sheen highlight */}
                  <div
                    aria-hidden="true"
                    className="now-playing-vinyl-sheen absolute inset-2.5 rounded-full pointer-events-none"
                  />

                  {/* Center spindle ring & hole */}
                  <div
                    aria-hidden="true"
                    className="absolute w-9 h-9 rounded-full bg-black/55 backdrop-blur-sm border border-white/25 flex items-center justify-center shadow-inner pointer-events-none"
                  >
                    <span className="w-3.5 h-3.5 rounded-full bg-surface-container-low ring-1 ring-primary/60 shadow-inner" />
                  </div>
                </div>
              </div>
            </div>

            {/* Track Info & Quick Actions */}
            <div className="px-4 pb-3 shrink-0">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <h2
                    className="text-[15px] font-bold text-on-surface leading-snug truncate"
                    title={displayTrack.title}
                  >
                    {displayTrack.title}
                  </h2>
                  <button
                    type="button"
                    onClick={handleArtistClick}
                    className="mt-0.5 max-w-full text-xs font-medium text-on-surface-variant hover:text-primary transition-colors truncate block text-left"
                    title={`Open artist: ${displayTrack.artist}`}
                  >
                    {displayTrack.artist}
                  </button>
                </div>

                <div className="flex items-center gap-1 shrink-0 pt-0.5">
                  {currentTrack && !isRemoteControl && (
                    <button
                      type="button"
                      onClick={() => toggleLikeCurrent(currentTrack)}
                      aria-label={liked ? 'Remove from favorites' : 'Add to favorites'}
                      aria-pressed={liked}
                      title={liked ? 'Remove from favorites' : 'Add to favorites'}
                      className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors ${
                        liked
                          ? 'text-primary bg-primary/15 ring-1 ring-inset ring-primary/25 hover:bg-primary/25'
                          : 'text-on-surface-variant border border-transparent hover:border-[var(--glass-edge)] hover:text-on-surface hover:bg-surface-container-high/80'
                      }`}
                    >
                      <Heart size={15} className={liked ? 'fill-current' : ''} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowNowPlaying(true)}
                    aria-label="Open full-screen view"
                    title="Open full-screen view"
                    className="w-8 h-8 rounded-full border border-transparent hover:border-[var(--glass-edge)] flex items-center justify-center text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/80 transition-colors"
                  >
                    <Maximize2 size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Source / Quality Badge Row */}
              <div className="mt-2.5 flex items-center gap-1.5 flex-wrap">
                {isRemoteControl ? (
                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full border border-primary/30 bg-primary/15 text-primary text-[10px] font-semibold">
                    <Radio size={10} aria-hidden="true" />
                    <span className="truncate max-w-[160px]">{sourceBadgeLabel}</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => currentTrack && setSourceSwitcherTrack(currentTrack)}
                    title="Switch audio source"
                    aria-label={`Audio source: ${sourceBadgeLabel}`}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold transition hover:brightness-110 max-w-[210px] ${
                      isLosslessActive
                        ? 'bg-tertiary/15 text-tertiary border border-tertiary/30'
                        : 'bg-surface-container-high/[0.55] text-primary border border-[var(--glass-edge)]'
                    }`}
                  >
                    <ArrowLeftRight size={10} className="shrink-0" aria-hidden="true" />
                    <span className="truncate">{sourceBadgeLabel}</span>
                  </button>
                )}

                {isLosslessActive && (
                  <span className="px-2 py-0.5 rounded-full border border-tertiary/30 bg-tertiary/15 text-tertiary text-[10px] font-bold tracking-wide">
                    Lossless
                  </span>
                )}
              </div>
            </div>

            {/* Segmented Pill Switch: Lyrics | Up Next | Details */}
            <div className="px-4 pb-2.5 shrink-0">
              <div
                role="tablist"
                aria-label="Now Playing views"
                className="grid grid-cols-3 gap-1 p-1 rounded-[14px] bg-surface-container-high/[0.35] border border-[var(--glass-edge)]"
              >
                {(
                  [
                    { id: 'lyrics', label: 'Lyrics' },
                    { id: 'upnext', label: 'Up Next' },
                    { id: 'details', label: 'Details' },
                  ] as const
                ).map((tab) => {
                  const selected = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={selected}
                      onClick={() => setManualTab(tab.id)}
                      className={`py-1.5 px-2 rounded-[10px] text-[11px] font-semibold transition-all ${
                        selected
                          ? 'bg-primary/[0.18] text-primary shadow-sm ring-1 ring-inset ring-primary/25'
                          : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/40'
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Tab Content Area */}
            <div className="flex-1 min-h-0 flex flex-col px-4 pb-3">
              {activeTab === 'lyrics' && (
                <div className="relative flex-1 min-h-0 flex flex-col rounded-[14px] bg-surface-container/[0.28] border border-[var(--glass-edge)] overflow-clip">
                  {userScrolledLyrics && synced.length > 0 && (
                    <div className="absolute bottom-2.5 inset-x-0 flex justify-center z-10 pointer-events-none">
                      <button
                        type="button"
                        onClick={handleResyncLyrics}
                        className="pointer-events-auto px-2.5 py-1 rounded-full bg-surface-container-highest/95 text-primary border border-outline-variant/50 shadow-md text-[10px] font-semibold hover:brightness-110 transition"
                      >
                        Sync to current line
                      </button>
                    </div>
                  )}

                  <div
                    ref={lyricsContainerRef}
                    onWheel={handleLyricsUserScroll}
                    onTouchMove={handleLyricsUserScroll}
                    className="flex-1 overflow-y-auto px-3.5 py-3 space-y-2"
                  >
                    {lyricsLoading && !hasAnyLyrics ? (
                      <div className="h-full flex flex-col items-center justify-center py-10 text-center gap-2">
                        <div className="w-5 h-5 rounded-full border-2 border-primary/70 border-t-transparent animate-spin playback-spinner" />
                        <p className="text-xs text-on-surface-variant">Loading lyrics...</p>
                      </div>
                    ) : synced.length > 0 ? (
                      <>
                        {synced.map((line, index) => {
                          const isCurrent = index === activeLineIndex;
                          const isPast = activeLineIndex >= 0 && index < activeLineIndex;
                          const distance =
                            activeLineIndex >= 0 ? Math.abs(index - activeLineIndex) : 0;

                          let inactiveStateClass =
                            'blur-none opacity-80 text-on-surface-variant hover:opacity-100';
                          if (!isCurrent) {
                            if (userScrolledLyrics || activeLineIndex < 0) {
                              inactiveStateClass =
                                'blur-none opacity-90 text-on-surface-variant hover:text-on-surface hover:opacity-100';
                            } else if (distance === 1) {
                              inactiveStateClass =
                                'blur-[0.25px] opacity-85 text-on-surface-variant hover:blur-none hover:opacity-100 hover:text-on-surface';
                            } else if (distance === 2) {
                              inactiveStateClass =
                                'blur-[0.45px] opacity-75 text-on-surface-variant hover:blur-none hover:opacity-100 hover:text-on-surface';
                            } else {
                              inactiveStateClass =
                                'blur-[0.6px] opacity-65 text-on-surface-variant hover:blur-none hover:opacity-100 hover:text-on-surface';
                            }
                          }

                          const transitionClass = reducedMotion
                            ? ''
                            : 'transition-[opacity,filter,color,font-size,background-color] duration-300 ease-out';

                          return (
                            <button
                              key={`${index}-${line.time}`}
                              ref={(el) => {
                                lineRefs.current[index] = el;
                              }}
                              type="button"
                              onClick={() => handleSeekToLine(line.time, index)}
                              className={`w-full text-left rounded-xl px-2.5 py-2 block ${transitionClass} ${
                                isCurrent
                                  ? 'bg-primary/[0.12] text-on-surface blur-none opacity-100'
                                  : `hover:bg-surface-container-high/45 ${inactiveStateClass}`
                              }`}
                            >
                              <span
                                className={`block ${transitionClass} ${
                                  isCurrent
                                    ? 'text-[22px] leading-snug font-bold tracking-[-0.01em]'
                                    : 'text-[16.5px] leading-snug font-semibold'
                                }`}
                              >
                                {lyricsWordByWord && line.words && line.words.length > 0
                                  ? line.words.map((word, wIdx) => {
                                      const wordActive =
                                        isCurrent &&
                                        adjustedPosSec >= word.startTime &&
                                        adjustedPosSec <= word.endTime + 0.06;
                                      const wordPassed =
                                        isPast ||
                                        (isCurrent && adjustedPosSec > word.endTime + 0.06);
                                      return (
                                        <span
                                          key={`${wIdx}-${word.startTime}`}
                                          className={`transition-colors duration-150 ${
                                            wordActive
                                              ? 'text-primary font-extrabold'
                                              : wordPassed
                                                ? 'text-on-surface'
                                                : isCurrent
                                                  ? 'text-on-surface/70'
                                                  : 'text-on-surface-variant/80'
                                          }`}
                                        >
                                          {word.text}{' '}
                                        </span>
                                      );
                                    })
                                  : line.text || '♪'}
                              </span>
                              {lyricsRomanize && line.romanized && (
                                <span className="text-[11px] text-on-surface-variant/75 block mt-0.5 leading-snug">
                                  {line.romanized}
                                </span>
                              )}
                              {lyricsTranslate && line.translation && (
                                <span className="text-[11px] text-primary/85 block mt-0.5 leading-snug">
                                  {line.translation}
                                </span>
                              )}
                            </button>
                          );
                        })}
                        {lyricsSource && (
                          <p className="pt-2 pb-1 text-[10px] text-on-surface-variant/75 text-center">
                            Lyrics source: {lyricsSource}
                          </p>
                        )}
                      </>
                    ) : plain.trim().length > 0 ? (
                      <div className="space-y-2 py-1">
                        <p className="text-[10px] uppercase tracking-wider font-semibold text-on-surface-variant/80">
                          Unsynced lyrics
                        </p>
                        <pre className="whitespace-pre-wrap font-sans text-[14px] text-on-surface/90 leading-relaxed">
                          {plain.trim()}
                        </pre>
                        {lyricsSource && (
                          <p className="pt-2 text-[10px] text-on-surface-variant/75">
                            Source: {lyricsSource}
                          </p>
                        )}
                      </div>
                    ) : (
                      <div className="h-full flex flex-col items-center justify-center py-10 text-center px-3">
                        <Mic2 size={24} className="text-on-surface-variant/45 mb-2" aria-hidden="true" />
                        <p className="text-xs font-semibold text-on-surface">
                          {lyricsInstrumental ? 'Instrumental track' : 'No lyrics available'}
                        </p>
                        <p className="text-[11px] text-on-surface-variant mt-0.5">
                          {lyricsInstrumental
                            ? 'Marked as instrumental in Lyrics Archive.'
                            : "We couldn't find synced or plain lyrics for this track."}
                        </p>
                        <button
                          type="button"
                          onClick={() => setManualTab('upnext')}
                          className="mt-3 px-3 py-1.5 rounded-xl bg-surface-container-high/[0.55] hover:bg-surface-container-highest/[0.78] border border-[var(--glass-edge)] text-[11px] font-semibold text-primary transition"
                        >
                          View Up Next
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'upnext' && (
                <div className="flex-1 min-h-0 flex flex-col rounded-[14px] bg-surface-container/[0.28] border border-[var(--glass-edge)] overflow-clip">
                  <div className="px-3.5 py-2.5 border-b border-outline-variant/25 flex items-center justify-between shrink-0">
                    <span className="text-[11px] font-bold text-on-surface-variant uppercase tracking-wider">
                      Next in Queue ({upcomingTracks.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => setQueueDrawerOpen(true)}
                      className="text-[11px] font-semibold text-primary hover:underline"
                    >
                      Manage Queue
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-2 space-y-1">
                    {upcomingTracks.length === 0 ? (
                      <div className="h-full flex flex-col items-center justify-center py-10 text-center px-3">
                        <ListMusic
                          size={24}
                          className="text-on-surface-variant/45 mb-2"
                          aria-hidden="true"
                        />
                        <p className="text-xs font-semibold text-on-surface">Queue is empty</p>
                        <p className="text-[11px] text-on-surface-variant mt-0.5">
                          Add tracks from your library or search to queue them next.
                        </p>
                      </div>
                    ) : (
                      upcomingTracks.slice(0, 30).map(({ track: item, queueIdx }, offset) => {
                        const isNextAutoMix =
                          offset === 0 && Boolean(smartDjAutomix && automixPlan);
                        return (
                          <button
                            key={`${item.id}-${queueIdx}`}
                            type="button"
                            onClick={() => playFromQueue(queue, queueIdx)}
                            className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-surface-container-high/75 hover:ring-1 hover:ring-inset hover:ring-[var(--glass-edge)] transition-colors text-left group"
                          >
                            <span className="w-4 text-[10px] font-semibold text-on-surface-variant/70 text-center shrink-0 tabular-nums">
                              {offset + 1}
                            </span>
                            <div className="w-9 h-9 rounded-lg overflow-hidden bg-surface-container-highest shrink-0 flex items-center justify-center">
                              <SmartImage
                                src={item.thumbnail}
                                alt=""
                                sizeHint={96}
                                wrapperClassName="w-full h-full"
                                className="w-full h-full object-cover"
                                fallback={
                                  <Music2
                                    size={14}
                                    className="text-on-surface-variant/60"
                                    aria-hidden="true"
                                  />
                                }
                              />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <p className="text-xs font-semibold text-on-surface truncate group-hover:text-primary transition-colors">
                                  {item.title}
                                </p>
                                {isNextAutoMix && (
                                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-primary/15 text-primary text-[9px] font-bold shrink-0">
                                    <Sparkles size={8} aria-hidden="true" />
                                    Mix
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-on-surface-variant truncate">
                                {item.artist}
                              </p>
                            </div>
                            <span className="text-[10px] text-on-surface-variant/75 tabular-nums shrink-0">
                              {formatTime(item.duration)}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              {activeTab === 'details' && (
                <div className="flex-1 min-h-0 overflow-y-auto rounded-[14px] bg-surface-container/[0.28] border border-[var(--glass-edge)] p-3.5 space-y-3">
                  {displayTrack.album && (
                    <div>
                      <p className="text-[10px] uppercase tracking-wider font-semibold text-on-surface-variant/80">
                        Album
                      </p>
                      {displayTrack.albumId ? (
                        <button
                          type="button"
                          onClick={handleAlbumClick}
                          className="mt-0.5 text-xs font-semibold text-on-surface hover:text-primary transition-colors text-left"
                        >
                          {displayTrack.album}
                        </button>
                      ) : (
                        <p className="mt-0.5 text-xs font-semibold text-on-surface">
                          {displayTrack.album}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="p-2.5 rounded-xl bg-surface-container-high/[0.45]">
                      <p className="text-[10px] uppercase tracking-wider font-semibold text-on-surface-variant/80">
                        Duration
                      </p>
                      <p className="mt-0.5 text-xs font-bold text-on-surface tabular-nums">
                        {formatTime(effectiveDuration)}
                      </p>
                    </div>
                    <div className="p-2.5 rounded-xl bg-surface-container-high/[0.45]">
                      <p className="text-[10px] uppercase tracking-wider font-semibold text-on-surface-variant/80">
                        Source
                      </p>
                      <p className="mt-0.5 text-xs font-bold text-on-surface truncate">
                        {formatSourceLabel(displayTrack.source)}
                      </p>
                    </div>
                  </div>

                  {(displayTrack.codec ||
                    displayTrack.bitrate ||
                    displayTrack.sampleRate ||
                    displayTrack.bitDepth) && (
                    <div className="p-2.5 rounded-xl bg-surface-container-high/[0.45] space-y-1">
                      <p className="text-[10px] uppercase tracking-wider font-semibold text-on-surface-variant/80">
                        Audio Format
                      </p>
                      <p className="text-xs font-semibold text-on-surface">
                        {[
                          displayTrack.codec?.toUpperCase(),
                          displayTrack.bitDepth ? `${displayTrack.bitDepth}-bit` : null,
                          displayTrack.sampleRate
                            ? `${(displayTrack.sampleRate / 1000).toFixed(1)} kHz`
                            : null,
                          displayTrack.bitrate ? `${Math.round(displayTrack.bitrate)} kbps` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                  )}

                  {displayTrack.isrc && (
                    <div className="p-2.5 rounded-xl bg-surface-container-high/[0.45]">
                      <p className="text-[10px] uppercase tracking-wider font-semibold text-on-surface-variant/80">
                        ISRC
                      </p>
                      <p className="mt-0.5 text-xs font-mono text-on-surface">
                        {displayTrack.isrc}
                      </p>
                    </div>
                  )}

                  <div className="pt-1 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowNowPlaying(true)}
                      className="flex-1 py-2 px-3 rounded-xl bg-primary/15 hover:bg-primary/25 ring-1 ring-inset ring-primary/25 text-primary text-xs font-semibold transition"
                    >
                      Open Full-Screen
                    </button>
                    {currentTrack && !isRemoteControl && (
                      <button
                        type="button"
                        onClick={() => setSourceSwitcherTrack(currentTrack)}
                        className="py-2 px-3 rounded-xl bg-surface-container-high/[0.55] hover:bg-surface-container-highest/[0.78] border border-[var(--glass-edge)] text-on-surface text-xs font-semibold transition"
                      >
                        Switch Source
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </motion.div>
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
