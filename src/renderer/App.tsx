import type { LyricsFetchResult } from './types/electron';
import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { HashRouter, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { useShallow } from 'zustand/react/shallow';
import { motion, AnimatePresence } from 'framer-motion';
import { useInterfaceMotion } from './lib/useInterfaceMotion';
import { useSpotifyLyricsId } from './lib/useSpotifyLyricsId';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Sidebar from './components/Sidebar';
import TitleBar from './components/TitleBar';
import MiniPlayer from './components/MiniPlayer';
import ToastContainer from './components/ToastContainer';
import HomePage from './pages/HomePage';
import ModalErrorBoundary from './components/ModalErrorBoundary';
import RouteErrorBoundary from './components/RouteErrorBoundary';
import {
  useUIStore,
  usePlayerStore,
  hydrateStoresFromDatabase,
  extractArtworkColors,
} from './store';
import { useConnectStore } from './store/connectStore';
import { usePlayerEvents } from './lib/usePlayer';
import { matchesHotkey, mergeLocalHotkeys } from '../shared/hotkeys';

// Lazy-loaded secondary routes (kept out of the initial boot chunk)
const ExplorePage = lazy(() => import('./pages/ExplorePage'));
const AlbumPage = lazy(() => import('./pages/AlbumPage'));
const ArtistPage = lazy(() => import('./pages/ArtistPage'));
const PlaylistDetailPage = lazy(() => import('./pages/PlaylistDetailPage'));
const SearchPage = lazy(() => import('./pages/SearchPage'));
const IntegrationsPage = lazy(() => import('./pages/IntegrationsPage'));
const LibraryPage = lazy(() => import('./pages/LibraryPage'));
const TogetherPage = lazy(() => import('./pages/TogetherPage'));
const StatsPage = lazy(() => import('./pages/StatsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

// Lazy-loaded heavy overlays, drawers, and secondary modals
const NowPlayingOverlay = lazy(() => import('./components/NowPlayingOverlay'));
const QuickSearchModal = lazy(() => import('./components/QuickSearchModal'));
const QueueDrawer = lazy(() => import('./components/QueueDrawer'));
const NowPlayingSidePanel = lazy(() => import('./components/NowPlayingSidePanel'));
const TrackContextMenu = lazy(() => import('./components/TrackContextMenu'));
const SourceSwitcherModal = lazy(() => import('./components/SourceSwitcherModal'));
const AcousticAuditModal = lazy(() => import('./components/AcousticAuditModal'));
const TagEditorModal = lazy(() => import('./components/TagEditorModal'));

function useLazyMount(active: boolean): boolean {
  const [mounted, setMounted] = useState(active);
  useEffect(() => {
    if (active) setMounted(true);
  }, [active]);
  return mounted || active;
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 5 * 60 * 1000, retry: 1 },
  },
});



function AppAmbientLight() {
  const playing = usePlayerStore((state) => state.isPlaying);
  const enabled = useUIStore((state) => state.ambientBackgroundBlur);
  if (!enabled) return null;
  return <div className="app-ambient ambient-breath" data-playing={playing} aria-hidden="true" />;
}

function AppContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const { reducedMotion, panelTransition } = useInterfaceMotion();
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => { if (mainRef.current) mainRef.current.scrollTop = 0; }, [location.pathname]);
  usePlayerEvents();
  const showNowPlaying = useUIStore((s) => s.showNowPlaying);
  const showQuickSearch = useUIStore((s) => s.showQuickSearch);
  const queueDrawerOpen = useUIStore((s) => s.queueDrawerOpen);
  const nowPlayingPanelIntent = useUIStore((s) => s.nowPlayingPanelIntent);
  const contextMenuOpen = useUIStore((s) => s.contextMenu !== null);
  const sourceSwitcherOpen = useUIStore((s) => s.sourceSwitcherTrack !== null);
  const auditModalOpen = useUIStore((s) => s.auditTarget !== null);
  const tagEditorOpen = useUIStore((s) => s.tagEditorTrack !== null);
  const setShowQuickSearch = useUIStore((s) => s.setShowQuickSearch);
  const syncShellMetrics = useUIStore((s) => s.syncShellMetrics);
  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const localIsPlaying = usePlayerStore((s) => s.isPlaying);
  const connectStatus = useConnectStore((s) => s.status);
  const remoteActiveState =
    connectStatus?.activeDeviceId && connectStatus.activeDeviceId !== connectStatus.deviceId
      ? connectStatus.states?.[connectStatus.activeDeviceId]
      : undefined;
  const remoteActiveTrack = remoteActiveState?.currentTrack;
  const showMiniPlayer = Boolean(currentTrack || remoteActiveTrack);
  const mountQuickSearch = useLazyMount(showQuickSearch);
  const mountQueueDrawer = useLazyMount(queueDrawerOpen);
  const mountSidePanel = useLazyMount(showMiniPlayer && nowPlayingPanelIntent !== 'closed');
  const mountContextMenu = useLazyMount(contextMenuOpen);
  const mountSourceSwitcher = useLazyMount(sourceSwitcherOpen);
  const mountAuditModal = useLazyMount(auditModalOpen);
  const mountTagEditor = useLazyMount(tagEditorOpen);
  const effectiveShellPlaying = Boolean(
    remoteActiveTrack ? remoteActiveState?.isPlaying : localIsPlaying
  );
  const shellBodyRef = useRef<HTMLDivElement>(null);
  const latestShellPlaybackRef = useRef({
    hasActiveTrack: showMiniPlayer,
    isPlaying: effectiveShellPlaying,
  });
  latestShellPlaybackRef.current = {
    hasActiveTrack: showMiniPlayer,
    isPlaying: effectiveShellPlaying,
  };

  useEffect(() => {
    syncShellMetrics({
      hasActiveTrack: showMiniPlayer,
      isPlaying: effectiveShellPlaying,
    });
  }, [showMiniPlayer, effectiveShellPlaying, syncShellMetrics]);

  useEffect(() => {
    const el = shellBodyRef.current;
    if (!el) return;
    const measure = (width?: number) => {
      const nextWidth = Math.round(width ?? el.getBoundingClientRect().width);
      if (nextWidth > 0) {
        syncShellMetrics({
          containerWidth: nextWidth,
          hasActiveTrack: latestShellPlaybackRef.current.hasActiveTrack,
          isPlaying: latestShellPlaybackRef.current.isPlaying,
        });
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        const width = entries[0]?.contentRect?.width;
        measure(width);
      });
      observer.observe(el);
      return () => observer.disconnect();
    }
    const onResize = () => measure();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [syncShellMetrics]);
  const [waybarLyricsActive, setWaybarLyricsActive] = useState(false);
  const lyricsPolicy = usePlayerStore(s => JSON.stringify([s.lyricsPreferredProvider, s.lyricsPrioritizeWords, s.lyricsGithubEnabled, s.lyricsGithubRepo]));
  const spotifyLyricsId = useSpotifyLyricsId(waybarLyricsActive ? currentTrack : null);

  useEffect(() => {
    const desktop = window.electronAPI?.desktop;
    if (!desktop) return;
    let cancelled = false;
    let receivedUpdate = false;
    const unsubscribe = desktop.onLyricsDemand(active => {
      receivedUpdate = true;
      setWaybarLyricsActive(active);
    });
    void desktop.getLyricsDemand().then(active => {
      if (!cancelled && !receivedUpdate) setWaybarLyricsActive(active);
    }).catch(() => {});
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const store = usePlayerStore.getState();
      if (!store.keyboardShortcutsEnabled) return;
      const hotkeys = mergeLocalHotkeys(store.localHotkeys);
      if (matchesHotkey(e, hotkeys.commandPalette)) {
        e.preventDefault();
        setShowQuickSearch(!useUIStore.getState().showQuickSearch);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setShowQuickSearch]);

  useEffect(() => {
    const syncVisibility = () => {
      document.documentElement.toggleAttribute('data-window-hidden', document.hidden);
    };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility);
      document.documentElement.removeAttribute('data-window-hidden');
    };
  }, []);

  useEffect(() => {
    void hydrateStoresFromDatabase();
  }, []);

  const { themeColorSource, seedColor, setActiveArtColor, setWallpaperPalette } = useUIStore(useShallow(
    ({ themeColorSource, seedColor, setActiveArtColor, setWallpaperPalette }) => ({
      themeColorSource,
      seedColor,
      setActiveArtColor,
      setWallpaperPalette,
    }),
  ));
  const thumbnail = currentTrack?.thumbnail;

  useEffect(() => {
    if (!waybarLyricsActive || !currentTrack || !window.electronAPI?.lyrics) return;
    let cancelled = false;
    const track = currentTrack;
    const unsubscribeAlign = window.electronAPI.lyrics.onAlignmentUpdated?.((payload) => {
      if (!cancelled && payload.trackId === track.id && usePlayerStore.getState().currentTrack?.id === track.id) {
        window.electronAPI.desktop.updateLyrics(payload.trackId, payload.synced || [], {
          tempoRatio: payload.tempoRatio,
          offsetMs: payload.offsetMs,
          source: payload.alignmentSource,
          confidence: payload.alignmentConfidence,
          isTempoVariant: payload.isTempoVariant,
        });
      }
    });
    const display = (result: LyricsFetchResult) => {
      if (!cancelled && usePlayerStore.getState().currentTrack?.id === track.id) {
        window.electronAPI.desktop.updateLyrics(track.id, result.synced || [], {
          tempoRatio: result.tempoRatio,
          offsetMs: result.offsetMs,
          source: result.alignmentSource,
          confidence: result.alignmentConfidence,
          isTempoVariant: result.isTempoVariant,
        });
      }
    };
    void window.electronAPI.lyrics.get(track.title, track.artist, track.duration, track.id, spotifyLyricsId, track.isrc, display).then(display).catch(() => {});
    return () => {
      cancelled = true;
      unsubscribeAlign?.();
    };
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.duration, currentTrack?.isrc, spotifyLyricsId, lyricsPolicy, waybarLyricsActive]);

  useEffect(() => {
    const desktopApi = window.electronAPI?.desktop;
    if (!desktopApi?.onWallpaperThemeChanged) return;
    return desktopApi.onWallpaperThemeChanged((palette) => {
      setWallpaperPalette(palette);
    });
  }, [setWallpaperPalette]);

  useEffect(() => {
    if (themeColorSource !== 'wallpaper') return;
    const desktopApi = window.electronAPI?.desktop;
    if (!desktopApi?.getWallpaperTheme) return;
    let cancelled = false;
    void desktopApi.getWallpaperTheme().then((palette) => {
      if (!cancelled) setWallpaperPalette(palette);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [themeColorSource, setWallpaperPalette]);

  useEffect(() => {
    if (themeColorSource !== 'song') return;
    if (!thumbnail) {
      setActiveArtColor(null);
      return;
    }
    let cancelled = false;
    void extractArtworkColors(thumbnail, seedColor).then(({ color, gradients }) => {
      if (!cancelled) setActiveArtColor(color, gradients);
    }).catch(() => {
      if (!cancelled) setActiveArtColor(null);
    });
    return () => { cancelled = true; };
  }, [thumbnail, seedColor, themeColorSource, setActiveArtColor]);

  return (
    <div className="app-shell relative isolate flex flex-col h-full text-on-surface overflow-hidden select-none">
      {/* Custom Titlebar */}
      <TitleBar />

      <div ref={shellBodyRef} className="app-panes flex flex-1 overflow-hidden">
        {/* Left Sidebar */}
        <Sidebar />

        {/* Main Content Area */}
        <div className="app-content-wrap relative flex-1 min-w-0 overflow-hidden">
          <AppAmbientLight />
          <main ref={mainRef} className="app-content w-full h-full overflow-y-auto overflow-x-hidden relative">
          <motion.div
            key={location.pathname}
            initial={reducedMotion ? false : { opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ ...panelTransition, opacity: { duration: reducedMotion ? 0 : 0.14 } }}
          >
            <RouteErrorBoundary resetKey={location.pathname} onGoHome={() => navigate('/')}>
            <Suspense fallback={null}>
            <Routes location={location}>
              <Route path="/" element={<HomePage />} />
              <Route path="/home" element={<HomePage />} />
              <Route path="/explore" element={<ExplorePage />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/library" element={<LibraryPage />} />
              <Route path="/integrations" element={<IntegrationsPage />} />
              <Route path="/spotify" element={<IntegrationsPage />} />
              <Route path="/together" element={<TogetherPage />} />
              <Route path="/stats" element={<StatsPage />} />
              <Route path="/album/:id" element={<AlbumPage />} />
              <Route path="/artist/:id" element={<ArtistPage />} />
              <Route path="/playlist/:id" element={<PlaylistDetailPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            </Suspense>
            </RouteErrorBoundary>
          </motion.div>
          </main>
        </div>

        {/* Right Now Playing Side Panel */}
        {mountSidePanel && (
          <Suspense fallback={null}>
            <NowPlayingSidePanel />
          </Suspense>
        )}

        {/* Right Queue Drawer */}
        {mountQueueDrawer && (
          <Suspense fallback={null}>
            <QueueDrawer />
          </Suspense>
        )}
      </div>

      {/* Playback bar */}
      {showMiniPlayer && <MiniPlayer />}

      {/* Full Now Playing Overlay */}
      <ModalErrorBoundary
        label="NowPlayingOverlay"
        resetKey={showNowPlaying}
        onReset={() => {
          const ui = useUIStore.getState();
          ui.setShowNowPlaying(false);
          ui.pushToast('Could not open Now Playing view', 'error');
        }}
      >
        <Suspense fallback={null}>
          <AnimatePresence>
            {showNowPlaying && <NowPlayingOverlay key="now-playing-overlay" />}
          </AnimatePresence>
        </Suspense>
      </ModalErrorBoundary>

      {/* Global Ctrl+K Hybrid Quick Search, Context Menu, Modals & Smart Switch Toasts */}
      {mountQuickSearch && (
        <ModalErrorBoundary label="QuickSearchModal" onReset={() => useUIStore.getState().setShowQuickSearch(false)}>
          <Suspense fallback={null}>
            <QuickSearchModal />
          </Suspense>
        </ModalErrorBoundary>
      )}
      {mountContextMenu && (
        <ModalErrorBoundary label="TrackContextMenu" onReset={() => useUIStore.getState().setContextMenu(null)}>
          <Suspense fallback={null}>
            <TrackContextMenu />
          </Suspense>
        </ModalErrorBoundary>
      )}
      {mountSourceSwitcher && (
        <ModalErrorBoundary label="SourceSwitcherModal" onReset={() => useUIStore.getState().setSourceSwitcherTrack(null)}>
          <Suspense fallback={null}>
            <SourceSwitcherModal />
          </Suspense>
        </ModalErrorBoundary>
      )}
      {mountAuditModal && (
        <ModalErrorBoundary label="AcousticAuditModal" onReset={() => useUIStore.getState().setAuditTarget(null)}>
          <Suspense fallback={null}>
            <AcousticAuditModal />
          </Suspense>
        </ModalErrorBoundary>
      )}
      {mountTagEditor && (
        <ModalErrorBoundary label="TagEditorModal" onReset={() => useUIStore.getState().setTagEditorTrack(null)}>
          <Suspense fallback={null}>
            <TagEditorModal />
          </Suspense>
        </ModalErrorBoundary>
      )}
      <ToastContainer
        hasMiniPlayer={showMiniPlayer}
        hasRemoteBanner={Boolean(remoteActiveTrack)}
      />
    </div>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <AppContent />
      </HashRouter>
    </QueryClientProvider>
  );
}
