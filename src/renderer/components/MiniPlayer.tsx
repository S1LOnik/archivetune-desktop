import React, { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { useInterfaceMotion } from '../lib/useInterfaceMotion';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
  Repeat,
  Shuffle,
  ChevronUp,
  Moon,
  Gauge,
  Heart,
  Disc3,
  ArrowLeftRight,
  ListMusic,
  Activity,
  RotateCcw,
  AlertCircle,
  Smartphone,
  PanelRight,
  Music,
} from 'lucide-react';
import { resolveShellLayout } from '../../shared/desktopShellLayout';
import { usePlayerStore, useUIStore } from '../store';
import { useRemotePlayback } from '../lib/useRemotePlayback';
import { createTrailingDebounce, resolvePlaybackDuration } from '../../shared/playerHelpers';
import { REPEAT_LABELS } from '../lib/interfaceText';
import PlaybackPulse from './PlaybackPulse';
import SeekBar from './SeekBar';
import { usePlayer } from '../lib/usePlayer';
import ConnectDevicePopover from './ConnectDevicePopover';

const VisualizerCanvas = lazy(() => import('./VisualizerCanvas'));

function formatTime(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function MiniPlayer() {
  const { reducedMotion, hover, press, controlTransition } = useInterfaceMotion();
  const {
    currentTrack,
    isPlaying,
    automixing,
    resolvedSourceBadge,
    isLosslessActive,
    position,
    duration,
    volume,
    repeat,
    shuffle,
    loading,
    loadingStage,
    playbackError,
    speed,
    sleepTimerRemainingSec,
    sleepAfterTrack,
    setVolume,
    setRepeat,
    toggleShuffle,
    isTrackLiked,
  } = usePlayerStore();
  const { localDeviceId, activeDeviceId, activeDevice, isRemoteControl, remoteState, remotePosSec, setRemotePosSec } =
    useRemotePlayback();

  const {
    showNowPlaying,
    setShowNowPlaying,
    setSourceSwitcherTrack,
    setAuditTarget,
    toggleQueueDrawer,
    queueDrawerOpen,
    sidebarCollapsed,
    sidebarAutoCollapsed,
    nowPlayingPanelIntent,
    shellContainerWidth,
    shellHasActiveTrack,
    shellIsPlaying,
    toggleNowPlayingPanel,
    pushToast,
  } = useUIStore();

  const { nowPlayingPanelOpen } = resolveShellLayout({
    containerWidth: shellContainerWidth,
    sidebarCollapsedPref: sidebarCollapsed,
    sidebarAutoCollapsed,
    nowPlayingPanelIntent,
    hasActiveTrack: shellHasActiveTrack || Boolean(currentTrack || remoteState?.currentTrack),
    isPlaying: shellIsPlaying,
    queueDrawerOpen,
  });

  const handleToggleNowPlayingPanel = () => {
    const res = toggleNowPlayingPanel();
    if (res.outcome === 'insufficient-width') {
      pushToast('Widen the window to open the Now Playing panel', 'info');
    }
  };
  const { pause, resume, retryCurrentTrack, seek, skipNext, skipPrev, toggleLikeCurrent } = usePlayer();
  const [scrubPosition, setScrubPosition] = useState<number | null>(null);
  const [draggingVolume, setDraggingVolume] = useState<number | null>(null);
  const [isTransferring, setIsTransferring] = useState(false);

  const debouncedRemoteSeekRef = useRef(
    createTrailingDebounce(150, (deviceId: string, sec: number) => {
      window.electronAPI?.connect?.sendCommand(deviceId, 'seek', Math.round(sec * 1000));
    })
  );

  const debouncedRemoteVolumeRef = useRef(
    createTrailingDebounce(120, (deviceId: string, vol: number) => {
      window.electronAPI?.connect?.sendCommand(deviceId, 'set_volume', vol);
    })
  );

  useEffect(() => {
    const seekDebouncer = debouncedRemoteSeekRef.current;
    const volDebouncer = debouncedRemoteVolumeRef.current;
    return () => {
      seekDebouncer.cancel();
      volDebouncer.cancel();
    };
  }, []);

  const handleSeekPreview = useCallback(
    (sec: number | null) => {
      setScrubPosition(sec);
      if (sec !== null && isRemoteControl && activeDeviceId) {
        setRemotePosSec(sec);
        debouncedRemoteSeekRef.current.call(activeDeviceId, sec);
      }
    },
    [isRemoteControl, activeDeviceId]
  );

  const commitSeek = useCallback(
    async (sec: number): Promise<void> => {
      setScrubPosition(null);
      if (isRemoteControl && activeDeviceId) {
        debouncedRemoteSeekRef.current.cancel();
        setRemotePosSec(sec);
        await window.electronAPI?.connect?.sendCommand(activeDeviceId, 'seek', Math.round(sec * 1000));
        return;
      }
      await seek(sec);
    },
    [seek, isRemoteControl, activeDeviceId]
  );

  const handleVolumeChange = useCallback(
    (vol: number) => {
      setDraggingVolume(vol);
      if (isRemoteControl && activeDeviceId) {
        debouncedRemoteVolumeRef.current.call(activeDeviceId, vol);
        return;
      }
      setVolume(vol);
      void window.electronAPI?.player.setVolume(vol);
    },
    [isRemoteControl, activeDeviceId, setVolume]
  );

  const commitVolume = useCallback(
    (vol: number) => {
      setDraggingVolume(null);
      if (isRemoteControl && activeDeviceId) {
        debouncedRemoteVolumeRef.current.cancel();
        void window.electronAPI?.connect?.sendCommand(activeDeviceId, 'set_volume', vol);
        return;
      }
      setVolume(vol);
      void window.electronAPI?.player.setVolume(vol);
    },
    [isRemoteControl, activeDeviceId, setVolume]
  );

  const handleTogglePlay = useCallback(() => {
    if (isRemoteControl && activeDeviceId) {
      void window.electronAPI?.connect?.sendCommand(activeDeviceId, 'toggle_play');
      return;
    }
    if (loading) return;
    if (playbackError) void retryCurrentTrack();
    else void (isPlaying ? pause() : resume());
  }, [isRemoteControl, activeDeviceId, loading, playbackError, retryCurrentTrack, isPlaying, pause, resume]);

  const handleSkipPrev = useCallback(() => {
    if (isRemoteControl && activeDeviceId) {
      void window.electronAPI?.connect?.sendCommand(activeDeviceId, 'previous');
      return;
    }
    void skipPrev();
  }, [isRemoteControl, activeDeviceId, skipPrev]);

  const handleSkipNext = useCallback(() => {
    if (isRemoteControl && activeDeviceId) {
      void window.electronAPI?.connect?.sendCommand(activeDeviceId, 'next');
      return;
    }
    void skipNext();
  }, [isRemoteControl, activeDeviceId, skipNext]);

  const handleTransferToPc = useCallback(async () => {
    if (!localDeviceId || isTransferring) return;
    setIsTransferring(true);
    try {
      const result = await window.electronAPI?.connect?.transferPlayback(localDeviceId, true);
      if (result?.ok === false) {
        pushToast(result.error || 'Failed to transfer playback to PC', 'error');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to transfer playback to PC';
      pushToast(message || 'Failed to transfer playback to PC', 'error');
    } finally {
      setIsTransferring(false);
    }
  }, [localDeviceId, isTransferring, pushToast]);

  const effectiveTrack =
    isRemoteControl && remoteState?.currentTrack
      ? {
          id: remoteState.currentTrack.id,
          title: remoteState.currentTrack.title,
          artist: remoteState.currentTrack.artist,
          thumbnail: remoteState.currentTrack.thumbnailUrl ?? undefined,
          duration: Math.round(remoteState.currentTrack.durationMs / 1000),
          source: remoteState.currentTrack.source as any,
        }
      : currentTrack;

  if (!effectiveTrack) return null;

  const effectiveIsPlaying = isRemoteControl && remoteState ? remoteState.isPlaying : isPlaying;
  const effectiveDuration = resolvePlaybackDuration(duration, currentTrack, remoteState?.currentTrack);
  const displayPosition = scrubPosition ?? (isRemoteControl && remoteState ? remotePosSec : position);
  const effectiveVolume = draggingVolume ?? (isRemoteControl && remoteState ? remoteState.volume : volume);
  const liked = currentTrack ? isTrackLiked(currentTrack) : false;
  const loadingLabel =
    loadingStage === 'slow'
      ? 'Slow source response…'
      : loadingStage === 'buffering'
        ? 'Buffering audio…'
        : 'Starting…';

  const nextRepeat = () => {
    const modes: Array<'none' | 'one' | 'all'> = ['none', 'all', 'one'];
    const idx = modes.indexOf(repeat);
    setRepeat(modes[(idx + 1) % modes.length]);
  };

  return (
    <div className="player-bar flex flex-col gap-1.5 flex-shrink-0 select-none">
      {/* Remote Control Mode banner */}
      {isRemoteControl && activeDevice && (
        <div className="flex items-center justify-between px-3 py-1 rounded-[14px] bg-tertiary/15 border border-tertiary/30 text-xs">
          <div className="flex items-center gap-2 text-tertiary font-medium">
            <Smartphone size={13} />
            <span>Playing on {activeDevice.deviceName}</span>
          </div>
          <button
            type="button"
            onClick={() => void handleTransferToPc()}
            disabled={isTransferring}
            className="px-2.5 py-0.5 rounded-full bg-tertiary text-surface text-[11px] font-semibold hover:brightness-110 transition-all disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {isTransferring ? 'Transferring…' : 'Transfer to PC'}
          </button>
        </div>
      )}

      <SeekBar
        key={effectiveTrack.id}
        duration={effectiveDuration}
        position={displayPosition}
        onPreview={handleSeekPreview}
        onSeek={commitSeek}
        className={`seek-bar-compact ${isRemoteControl ? 'text-tertiary' : 'text-primary'}`}
      />

      <div className="flex items-center justify-between gap-2 sm:gap-4 min-w-0">
        {/* Track Info */}
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1">
          <motion.button
            type="button"
            aria-label="Open player"
            whileHover={hover}
            whileTap={press}
            transition={controlTransition}
            onClick={() => setShowNowPlaying(true)}
            className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl overflow-hidden bg-surface-container-high flex-shrink-0 cursor-pointer relative group shadow-sm"
          >
            {effectiveTrack.thumbnail ? (
              <img
                src={effectiveTrack.thumbnail}
                alt={effectiveTrack.title}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-primary">
                <Music size={20} aria-hidden="true" />
              </div>
            )}
            <div className="absolute inset-0 bg-surface/55 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity rounded-2xl">
              <ChevronUp size={20} className="text-on-surface" />
            </div>
          </motion.button>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <button
                type="button"
                onClick={() => setShowNowPlaying(true)}
                className="text-sm font-bold text-on-surface truncate hover:text-primary transition-colors cursor-pointer leading-snug text-left"
              >
                {effectiveTrack.title}
              </button>
              {automixing && !isRemoteControl && (
                <span className="text-[9px] font-black px-1.5 py-0.5 rounded-full bg-tertiary/20 text-tertiary flex items-center gap-1 flex-shrink-0">
                  <Disc3 size={10} className="animate-spin playback-spinner" />
                  MIX
                </span>
              )}
            </div>
            <div className="flex items-center gap-1.5 sm:gap-2 text-xs text-on-surface-variant mt-0.5 min-w-0 flex-wrap">
              <span className="truncate max-w-[140px] sm:max-w-[200px]">{effectiveTrack.artist}</span>
              {!isRemoteControl && playbackError ? (
                <span role="alert" title={playbackError} className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-error/15 text-error max-w-full">
                  <AlertCircle size={10} className="flex-shrink-0" aria-hidden="true" />
                  <span className="truncate max-w-[120px] sm:max-w-[180px]">
                    {playbackError}
                  </span>
                  <button
                    type="button"
                    onClick={() => void retryCurrentTrack()}
                    className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-error/25 hover:bg-error/40 text-on-surface font-bold transition flex-shrink-0"
                    aria-label="Retry track playback"
                  >
                    <RotateCcw size={9} aria-hidden="true" />
                    Retry
                  </button>
                  {currentTrack && (
                    <button
                      type="button"
                      onClick={() => setSourceSwitcherTrack(currentTrack)}
                      className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-surface-container-highest hover:brightness-110 text-on-surface font-semibold transition flex-shrink-0"
                      aria-label="Choose another source"
                    >
                      <ArrowLeftRight size={9} aria-hidden="true" />
                      Source
                    </button>
                  )}
                </span>
              ) : !isRemoteControl && loading ? (
                <span
                  role={loadingStage === 'slow' ? 'status' : undefined}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                    loadingStage === 'slow'
                      ? 'bg-tertiary/15 text-tertiary'
                      : 'bg-primary/15 text-primary'
                  }`}
                >
                  <span className="w-2.5 h-2.5 rounded-full border-[1.5px] border-current border-t-transparent animate-spin playback-spinner flex-shrink-0" aria-hidden="true" />
                  <span className="truncate max-w-[130px] sm:max-w-[200px]">{loadingLabel}</span>
                  {loadingStage === 'slow' && currentTrack && (
                    <button
                      type="button"
                      onClick={() => setSourceSwitcherTrack(currentTrack)}
                      className="px-1.5 py-0.5 rounded-full bg-tertiary/25 hover:bg-tertiary/40 text-on-surface font-bold transition flex-shrink-0"
                    >
                      Source
                    </button>
                  )}
                </span>
              ) : !isRemoteControl && resolvedSourceBadge && currentTrack ? (
                <button
                  type="button"
                  onClick={() => setSourceSwitcherTrack(currentTrack)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold transition hover:brightness-110 shadow-sm max-w-[140px] sm:max-w-[220px] ${
                    isLosslessActive
                      ? 'bg-tertiary/20 text-tertiary border-tertiary/30'
                      : 'bg-surface-container-highest text-primary border-[var(--glass-edge)]'
                  }`}
                  title="Select audio source"
                  aria-label={`Audio source: ${resolvedSourceBadge}`}
                >
                  <ArrowLeftRight size={9} className="flex-shrink-0" aria-hidden="true" />
                  <span className="truncate">{resolvedSourceBadge}</span>
                </button>
              ) : null}
            </div>
          </div>

          {currentTrack && (
          <button
            type="button"
            onClick={() => toggleLikeCurrent(currentTrack)}
            className={`p-2 rounded-full transition-colors flex-shrink-0 hover:bg-surface-container-high ${
              liked ? 'text-primary bg-primary/[0.12]' : 'text-on-surface-variant hover:text-on-surface'
            }`}
            title={liked ? 'Remove from Liked' : 'Add to Liked'}
            aria-label={liked ? 'Remove from Liked' : 'Add to Liked'}
            aria-pressed={liked}
          >
            <Heart size={16} fill={liked ? 'currentColor' : 'none'} aria-hidden="true" />
          </button>
          )}
        </div>

        {/* Playback Controls */}
        <div className="flex items-center gap-1 sm:gap-2 flex-shrink-0">
          <button
            type="button"
            onClick={toggleShuffle}
            className={`hidden sm:inline-flex p-2 rounded-full transition-colors hover:bg-surface-container-high ${
              shuffle ? 'text-primary bg-primary/15 ring-1 ring-inset ring-primary/25' : 'text-on-surface-variant hover:text-on-surface'
            }`}
            title="Shuffle"
            aria-label="Shuffle"
            aria-pressed={shuffle}
          >
            <Shuffle size={16} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={handleSkipPrev}
            className="p-2 rounded-full text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors"
            title="Previous track"
            aria-label="Previous track"
          >
            <SkipBack size={19} aria-hidden="true" />
          </button>

          <motion.button
            type="button"
            onClick={handleTogglePlay}
            whileHover={!isRemoteControl && loading ? undefined : hover}
            whileTap={!isRemoteControl && loading ? undefined : press}
            transition={controlTransition}
            aria-disabled={!isRemoteControl && loading}
            className={`playback-trigger w-10 h-10 rounded-2xl flex items-center justify-center shadow-md ${
              isRemoteControl ? 'bg-tertiary text-surface shadow-tertiary/25' : 'bg-primary text-on-primary shadow-primary/25'
            } ${!isRemoteControl && loading ? 'opacity-85 cursor-wait' : ''}`}
            title={!isRemoteControl && loading ? loadingLabel : !isRemoteControl && playbackError ? 'Retry playback' : effectiveIsPlaying ? 'Pause' : 'Play'}
            aria-label={!isRemoteControl && loading ? loadingLabel : !isRemoteControl && playbackError ? 'Retry playback' : effectiveIsPlaying ? 'Pause' : 'Play'}
            aria-busy={!isRemoteControl && loading}
          >
            <PlaybackPulse />
            {!isRemoteControl && loading ? (
              <div className="w-4 h-4 rounded-full border-2 border-current border-t-transparent animate-spin playback-spinner" />
            ) : !isRemoteControl && playbackError ? (
              <RotateCcw size={17} aria-hidden="true" />
            ) : (
              <motion.span
                key={effectiveIsPlaying ? 'pause' : 'play'}
                initial={reducedMotion ? false : { scale: 0.72, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={controlTransition}
              >
                {effectiveIsPlaying ? <Pause size={18} aria-hidden="true" /> : <Play size={18} className="translate-x-0.5" aria-hidden="true" />}
              </motion.span>
            )}
          </motion.button>

          <button
            type="button"
            onClick={handleSkipNext}
            className="p-2 rounded-full text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors"
            title="Next track"
            aria-label="Next track"
          >
            <SkipForward size={19} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={nextRepeat}
            className={`hidden sm:inline-flex p-2 rounded-full transition-colors relative hover:bg-surface-container-high ${
              repeat !== 'none' ? 'text-primary bg-primary/15 ring-1 ring-inset ring-primary/25' : 'text-on-surface-variant hover:text-on-surface'
            }`}
            title={`Repeat · ${REPEAT_LABELS[repeat]}`}
            aria-label={`Repeat: ${REPEAT_LABELS[repeat]}`}
          >
            <Repeat size={16} aria-hidden="true" />
            {repeat === 'one' && (
              <span className="absolute top-1 right-1 text-[8px] bg-primary text-on-primary rounded-full w-3 h-3 flex items-center justify-center font-bold">
                1
              </span>
            )}
          </button>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 flex-1 justify-end min-w-0">
          {speed !== 1.0 && (
            <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/15 text-primary text-[10px] font-bold">
              <Gauge size={10} />
              {speed}x
            </span>
          )}
          {(sleepTimerRemainingSec !== null || sleepAfterTrack) && (
            <span className="hidden md:inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/15 text-primary text-[10px] font-bold">
              <Moon size={10} />
              {sleepAfterTrack
                ? 'End of track'
                : `${Math.ceil((sleepTimerRemainingSec || 0) / 60)}m`}
            </span>
          )}

          {currentTrack && (
          <button
            type="button"
            onClick={() => setAuditTarget({ track: currentTrack, urlOrPath: currentTrack.path })}
            className="hidden md:inline-flex p-2 rounded-full text-on-surface-variant hover:text-primary hover:bg-surface-container-high transition"
            title="Audio Spectrum"
            aria-label="Audio Spectrum"
          >
            <Activity size={16} aria-hidden="true" />
          </button>
          )}

          <button
            type="button"
            onClick={handleToggleNowPlayingPanel}
            className={`p-2 rounded-full transition hover:bg-surface-container-high ${
              nowPlayingPanelOpen
                ? 'text-primary bg-primary/15 ring-1 ring-inset ring-primary/25'
                : 'text-on-surface-variant hover:text-on-surface'
            }`}
            title={nowPlayingPanelOpen ? 'Hide Now Playing panel' : 'Show Now Playing panel'}
            aria-label={nowPlayingPanelOpen ? 'Hide Now Playing panel' : 'Show Now Playing panel'}
            aria-expanded={nowPlayingPanelOpen}
          >
            <PanelRight size={16} aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={toggleQueueDrawer}
            className={`p-2 rounded-full transition hover:bg-surface-container-high ${
              queueDrawerOpen ? 'text-primary bg-primary/15 ring-1 ring-inset ring-primary/25' : 'text-on-surface-variant hover:text-on-surface'
            }`}
            title="Queue"
            aria-label="Queue"
            aria-expanded={queueDrawerOpen}
          >
            <ListMusic size={16} aria-hidden="true" />
          </button>

          {/* Compact Rust WASM Spectrum */}
          <div className="hidden xl:flex items-center shrink-0">
            {!showNowPlaying && (
              <Suspense fallback={null}>
                <VisualizerCanvas variant="mini" className="w-16 h-6 opacity-85" />
              </Suspense>
            )}
          </div>

          <span className="text-xs text-on-surface-variant hidden lg:block tabular-nums font-mono">
            {formatTime(displayPosition)} / {formatTime(effectiveDuration)}
          </span>

          {/* Connect Device Picker */}
          <ConnectDevicePopover placement="top" />

          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={() => {
                const next = effectiveVolume > 0 ? 0 : 0.85;
                commitVolume(next);
              }}
              aria-label={effectiveVolume === 0 ? 'Unmute' : 'Mute'}
              className="text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high p-2 rounded-full transition-colors"
            >
              {effectiveVolume === 0 ? <VolumeX size={17} aria-hidden="true" /> : <Volume2 size={17} aria-hidden="true" />}
            </button>
            <input
              type="range"
              aria-label="Volume"
              min={0}
              max={1}
              step={0.02}
              value={effectiveVolume}
              onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              onMouseUp={(e) => commitVolume(parseFloat((e.target as HTMLInputElement).value))}
              onTouchEnd={(e) => commitVolume(parseFloat((e.target as HTMLInputElement).value))}
              className="hidden sm:block w-16 md:w-20 accent-primary cursor-pointer h-1.5 rounded-full"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
