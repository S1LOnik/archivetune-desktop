import type { LyricsFetchResult } from '../types/electron';
import { LYRICS_ARCHIVE_SOURCE } from '../../shared/lyricsArchiveConfig';
import { shouldInvalidateLyricsCacheEntry } from '../../shared/lyricsCachePolicy';
import { downloadAudioLabel, type DownloadFormat } from '../../shared/downloadAudio';
import { resolveEffectiveThemeColor } from '../../shared/themeColorSource';
import StyledSelect from './StyledSelect';
import React, { Suspense, lazy, useEffect, useState, useRef } from 'react';
import {
  X,
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Repeat,
  Shuffle,
  List,
  Moon,
  Download,
  Gauge,
  Sliders,
  ChevronUp,
  ChevronDown,
  Trash2,
  RotateCcw,
  Check,
  Music2,
  Sparkles,
  Heart,
  Share2,
  Film,
  Languages,
  Layers,
  Disc3,
  Activity,
  ArrowLeftRight,
  Repeat1,
  Rewind,
  FastForward,
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { REPEAT_LABELS } from '../lib/interfaceText';
import PlaybackPulse from './PlaybackPulse';
import SeekBar from './SeekBar';
import { useInterfaceMotion } from '../lib/useInterfaceMotion';
import { useModalA11y } from '../lib/useModalA11y';
import { PLAYER_STYLES } from '../../shared/playerStyles';
import { usePlayerStore, useUIStore, generateMaterialYouScheme, hexToRgb } from '../store';
import type { RemoteAction } from '../../shared/connectProtocol';
import { resolvePlaybackDuration } from '../../shared/playerHelpers';
import { effectiveLyricPositionSec, findActiveLyricIndex } from '../../shared/lyricsTempoSync';
import { useRemotePlayback } from '../lib/useRemotePlayback';
import { fromConnectTrack, usePlayer } from '../lib/usePlayer';
import { useSpotifyLyricsId } from '../lib/useSpotifyLyricsId';
import { useSmoothPlaybackPosition } from '../lib/useSmoothPlaybackPosition';
import ConnectDevicePopover from './ConnectDevicePopover';

const AudioVisualizer = lazy(() => import('./AudioVisualizer'));

interface LyricWord {
  text: string;
  startTime: number;
  endTime: number;
}

interface LyricLine {
  time: number;
  endTime?: number;
  text: string;
  words?: LyricWord[];
  romanized?: string;
  translation?: string;
}

function formatTime(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function formatTimecode(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '00:00.00';
  const m = Math.floor(seconds / 60)
    .toString()
    .padStart(2, '0');
  const s = (seconds % 60).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
}

const SPEED_OPTIONS = [0.5, 0.75, 1.0, 1.25, 1.5, 2.0];
const SLEEP_TIMER_OPTIONS: Array<{ label: string; value: number | 'track' | null }> = [
  { label: 'Off', value: null },
  { label: '15 min', value: 15 },
  { label: '30 min', value: 30 },
  { label: '45 min', value: 45 },
  { label: '60 min', value: 60 },
  { label: 'End of track', value: 'track' },
];

const EQ_LABELS = ['31', '62', '125', '250', '500', '1k', '2k', '4k', '8k', '16k'];
const EQ_PRESET_MAP: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass Boost': [6, 5, 4, 2, 0, 0, 0, 1, 2, 2],
  'Harman Target': [4, 3.5, 2, 0, -1, 0, 2, 3.5, 3, 2],
  Vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  Electronic: [5, 4, 1, 0, -2, 1, 1, 3, 4, 5],
  Acoustic: [3, 3, 2, 1, 2, 2, 3, 3, 2, 2],
  'Night Mode': [-4, -3, -1, 1, 2, 2, 1, -1, -2, -3],
};

export default function NowPlayingOverlay() {
  const { reducedMotion, panelTransition, controlTransition, press } = useInterfaceMotion();
  const {
    currentTrack: localCurrentTrack,
    isPlaying: localIsPlaying,
    loading: localLoading,
    loadingStage,
    playbackError: localPlaybackError,
    automixing,
    position: localPosition,
    duration: localDuration,
    resolvedSourceBadge: localResolvedSourceBadge,
    repeat,
    shuffle,
    speed,
    normalization,
    smartDjAutomix,
    eqEnabled,
    eqPreset,
    eqBands,
    canvasEnabled,
    sleepTimerRemainingSec,
    sleepAfterTrack,
    abLoopA,
    abLoopB,
    pitchSemitones,
    bassBoost,
    stereoWidener,
    silenceSkip,
    audioCompressor,
    lyricsOffset,
    lyricsFontSize,
    lyricsWordByWord,
    lyricsRomanize,
    lyricsTranslate,
    queue,
    queueIndex,
    setRepeat,
    toggleShuffle,
    setSmartDjAutomix,
    setEqualizerState,
    setSleepTimer,
    setAbLoop,
    setDspOption,
    setLyricsSettings,
    isTrackLiked,
  } = usePlayerStore();

  const {
    ambientBackgroundBlur,
    playerStyle,
    setPlayerStyle,
    setShowNowPlaying,
    setSourceSwitcherTrack,
    setAuditTarget,
    seedColor,
    themeColorSource,
    activeArtColor,
    activeArtGradientColors,
    wallpaperColor,
    wallpaperGradientColors,
    theme,
  } = useUIStore();

  const setLyricsOffset = (val: number) => setLyricsSettings({ lyricsOffset: val });
  const setLyricsFontSize = (val: 'small' | 'medium' | 'large') =>
    setLyricsSettings({ lyricsFontSize: val });
  const setLyricsWordByWord = (val: boolean) => setLyricsSettings({ lyricsWordByWord: val });
  const setLyricsRomanize = (val: boolean) => setLyricsSettings({ lyricsRomanize: val });
  const setLyricsTranslate = (val: boolean) => setLyricsSettings({ lyricsTranslate: val });
  const {
    pause: localPause,
    resume: localResume,
    retryCurrentTrack,
    playFromQueue,
    seek: localSeek,
    skipNext: localSkipNext,
    skipPrev: localSkipPrev,
    changeSpeed,
    toggleNormalization,
    toggleLikeCurrent,
  } = usePlayer();

  const { remoteState, remotePosSec, setRemotePosSec } = useRemotePlayback();
  const remoteTrack = remoteState?.currentTrack;
  const currentTrack = React.useMemo(
    () => remoteTrack ? fromConnectTrack(remoteTrack) : localCurrentTrack,
    [remoteTrack, localCurrentTrack],
  );
  const duration = resolvePlaybackDuration(localDuration, localCurrentTrack, remoteTrack);
  const position = remoteState ? remotePosSec : localPosition;
  const isPlaying = remoteState?.isPlaying ?? localIsPlaying;
  const loading = !remoteState && localLoading;
  const playbackError = remoteState ? null : localPlaybackError;
  const resolvedSourceBadge = remoteState ? null : localResolvedSourceBadge;

  const sendCommand = (action: RemoteAction, value?: number) =>
    remoteState && window.electronAPI?.connect?.sendCommand(remoteState.deviceId, action, value);
  const pause = remoteState ? () => sendCommand('pause') : localPause;
  const resume = remoteState ? () => sendCommand('play') : localResume;
  const skipPrev = remoteState ? () => sendCommand('previous') : localSkipPrev;
  const skipNext = remoteState ? () => sendCommand('next') : localSkipNext;
  const seek = async (seconds: number) => {
    if (!remoteState) return localSeek(seconds);
    setRemotePosSec(seconds);
    await sendCommand('seek', Math.round(seconds * 1000));
  };

  const [lyrics, setLyrics] = useState<LyricLine[]>([]);
  const [plainLyrics, setPlainLyrics] = useState('');
  const [lyricsSource, setLyricsSource] = useState('');
  const [lyricsVersionKey, setLyricsVersionKey] = useState<string | undefined>(undefined);
  const [isInstrumental, setIsInstrumental] = useState(false);
  const [lyricsRefreshTick, setLyricsRefreshTick] = useState(0);
  const [hasWordSync, setHasWordSync] = useState(false);
  const [tempoRatio, setTempoRatio] = useState(1);
  const [trackOffsetMs, setTrackOffsetMs] = useState(0);
  const [alignmentSource, setAlignmentSource] = useState<'none' | 'level1' | 'level2' | 'manual'>('none');
  const [alignmentConfidence, setAlignmentConfidence] = useState<number | undefined>(undefined);
  const [isTempoVariant, setIsTempoVariant] = useState(false);
  const [isRealigning, setIsRealigning] = useState(false);
  const lyricsAudioAlignEnabled = usePlayerStore((s) => s.lyricsAudioAlignEnabled);
  const [canvasData, setCanvasData] = useState<{ videoUrl: string; source: string } | null>(null);

  const [showQueue, setShowQueue] = useState(false);

  useEffect(() => {
    window.electronAPI?.lyrics?.setOverlayOpen?.(!showQueue);
    return () => {
      window.electronAPI?.lyrics?.setOverlayOpen?.(false);
    };
  }, [showQueue]);

  useEffect(() => {
    const trackId = currentTrack?.id;
    const subscribeAlign = window.electronAPI?.lyrics?.onAlignmentUpdated;
    if (showQueue || !trackId || !subscribeAlign) return;
    return subscribeAlign((payload) => {
      if (payload.trackId !== trackId) return;
      window.electronAPI?.desktop?.updateLyrics?.(trackId, payload.synced, {
        tempoRatio: payload.tempoRatio,
        offsetMs: payload.offsetMs,
        source: payload.alignmentSource,
      });
      setLyrics(payload.synced || []);
      setTempoRatio(typeof payload.tempoRatio === 'number' ? payload.tempoRatio : 1);
      setTrackOffsetMs(typeof payload.offsetMs === 'number' ? payload.offsetMs : 0);
      setAlignmentSource(payload.alignmentSource || 'none');
      setAlignmentConfidence(payload.alignmentConfidence);
      setIsTempoVariant(Boolean(payload.isTempoVariant));
      setIsRealigning(false);
    });
  }, [currentTrack?.id, showQueue]);
  const [showDspModal, setShowDspModal] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [selectedShareLines, setSelectedShareLines] = useState<number[]>([]);
  const [showSleepMenu, setShowSleepMenu] = useState(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [downloadFormat, setDownloadFormat] = useState<DownloadFormat>(() => useUIStore.getState().downloadFormat);
  const [downloadState, setDownloadState] = useState<'idle' | 'downloading' | 'done' | 'error'>(
    'idle'
  );
  const [downloadMsg, setDownloadMsg] = useState('');
  const [scrubPosition, setScrubPosition] = useState<number | null>(null);
  const [arrowPulse, setArrowPulse] = useState<'prev' | 'next' | null>(null);

  const activeLyricRef = useRef<HTMLButtonElement>(null);
  const lyricsContainerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const shareModalRef = useRef<HTMLDivElement | null>(null);

  const smoothPosition = useSmoothPlaybackPosition({
    trackId: currentTrack?.id ?? null,
    positionSec: position,
    durationSec: duration,
    isPlaying,
    isBuffering: loading,
    playbackSpeed: remoteState ? 1 : speed,
    active: !showQueue && scrubPosition === null && lyrics.length > 0,
    minIntervalMs: lyricsWordByWord ? 50 : 120,
  });

  const displayPosition = scrubPosition ?? smoothPosition;
  const effectivePosition = effectiveLyricPositionSec(displayPosition, lyricsOffset);
  const activeIndex = showQueue ? -1 : findActiveLyricIndex(lyrics, effectivePosition);

  const lyricsPolicy = usePlayerStore(s => JSON.stringify([s.lyricsPreferredProvider, s.lyricsPrioritizeWords, s.lyricsGithubEnabled, s.lyricsGithubRepo]));
  const spotifyLyricsId = useSpotifyLyricsId(showQueue ? null : currentTrack);

  useEffect(() => {
    const subscribeUpdated = window.electronAPI?.lyrics?.onUpdated;
    if (!subscribeUpdated || !currentTrack?.id) return;
    return subscribeUpdated((payload) => {
      if (
        shouldInvalidateLyricsCacheEntry(
          {
            trackId: currentTrack.id,
            source: lyricsSource,
            lyricsVersionKey,
          },
          payload,
        )
      ) {
        setLyricsRefreshTick((tick) => tick + 1);
      }
    });
  }, [currentTrack?.id, lyricsSource, lyricsVersionKey]);

  useEffect(() => {
    if (!currentTrack || showQueue) return;
    let cancelled = false;
    setLyrics([]);
    setSelectedShareLines([]);
    setPlainLyrics('');
    setLyricsSource('Searching 10+ providers...');
    setLyricsVersionKey(undefined);
    setIsInstrumental(false);
    setHasWordSync(false);

    setTempoRatio(1);
    setTrackOffsetMs(0);
    setAlignmentSource('none');
    setAlignmentConfidence(undefined);
    setIsTempoVariant(false);
    setIsRealigning(false);
    const display = (res: LyricsFetchResult) => {
      if (cancelled) return;
      window.electronAPI?.desktop?.updateLyrics?.(currentTrack.id, res.synced, {
        tempoRatio: res.tempoRatio,
        offsetMs: res.offsetMs,
        source: res.alignmentSource,
      });
      setLyrics(res.synced || []);
      setPlainLyrics(res.plain || '');
      setLyricsSource(res.source || 'none');
      setLyricsVersionKey(res.lyricsVersionKey);
      setIsInstrumental(Boolean(res.instrumental));
      setHasWordSync(Boolean(res.hasWordSync));
      setTempoRatio(typeof res.tempoRatio === 'number' ? res.tempoRatio : 1);
      setTrackOffsetMs(typeof res.offsetMs === 'number' ? res.offsetMs : 0);
      setAlignmentSource(res.alignmentSource || 'none');
      setAlignmentConfidence(res.alignmentConfidence);
      setIsTempoVariant(Boolean(res.isTempoVariant));
      if (res.synced && res.synced.length > 0) {
        setSelectedShareLines([0, Math.min(1, res.synced.length - 1)]);
      }
    };
    const getLyrics = window.electronAPI?.lyrics?.get;
    if (!getLyrics) {
      setLyricsSource('none');
      return;
    }
    getLyrics(currentTrack.title, currentTrack.artist, currentTrack.duration, currentTrack.id, spotifyLyricsId, currentTrack.isrc, display)
      .then(display)
      .catch(() => {
        if (!cancelled) setLyricsSource('none');
      });
    return () => { cancelled = true; };
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.duration, currentTrack?.isrc, spotifyLyricsId, lyricsPolicy, lyricsTranslate, lyricsRomanize, showQueue, lyricsRefreshTick]);

  useEffect(() => {
    if (!currentTrack || !canvasEnabled || reducedMotion) {
      setCanvasData(null);
      return;
    }
    let cancelled = false;
    setCanvasData(null);
    const getCanvas = window.electronAPI?.canvas?.get;
    if (!getCanvas) return;
    getCanvas({
      id: currentTrack.id,
      title: currentTrack.title,
      artist: currentTrack.artist,
    })
      .then((res) => {
        if (!cancelled && res?.videoUrl) {
          setCanvasData({ videoUrl: res.videoUrl, source: res.source });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, canvasEnabled, reducedMotion]);

  useEffect(() => {
    const container = lyricsContainerRef.current;
    const el = activeLyricRef.current;
    if (container && el) {
      const targetTop = el.offsetTop - container.clientHeight / 2 + el.clientHeight / 2;
      container.scrollTo({ top: Math.max(0, targetTop), behavior: reducedMotion ? 'auto' : 'smooth' });
    }
  }, [activeIndex, playerStyle, reducedMotion]);

  useModalA11y(!showShareModal, overlayRef, () => {
    if (showDspModal) setShowDspModal(false);
    else if (showQueue) setShowQueue(false);
    else setShowNowPlaying(false);
  });
  useModalA11y(showShareModal, shareModalRef, () => setShowShareModal(false));

  if (!currentTrack) return null;

  const liked = isTrackLiked(currentTrack);
  const coverCompressed = !isPlaying || scrubPosition !== null;
  const isTransientSourceBadge =
    !resolvedSourceBadge || /^finding audio|^connecting /i.test(resolvedSourceBadge);
  const sourceLabel = (
    loading && isTransientSourceBadge
      ? currentTrack.source || 'UNKNOWN'
      : resolvedSourceBadge || currentTrack.source || 'UNKNOWN'
  ).toUpperCase();

  const handleInstantPrev = () => {
    setArrowPulse('prev');
    setTimeout(() => setArrowPulse(null), 220);
    void skipPrev();
  };

  const handleInstantNext = () => {
    setArrowPulse('next');
    setTimeout(() => setArrowPulse(null), 220);
    void skipNext();
  };

  const nextRepeat = () => {
    const modes: Array<'none' | 'one' | 'all'> = ['none', 'all', 'one'];
    const idx = modes.indexOf(repeat);
    setRepeat(modes[(idx + 1) % modes.length]);
  };

  const handleDownload = async () => {
    if (downloadState === 'downloading' || !currentTrack) return;
    setDownloadState('downloading');
    setDownloadMsg('Saving audio…');
    try {
      const { embedMetadataAndLyrics } = useUIStore.getState();
      let lrcContent: string | undefined;
      if (embedMetadataAndLyrics) {
        if (lyrics && lyrics.length > 0) {
          lrcContent = lyrics
            .map((l) => {
              const m = Math.floor(l.time / 60);
              const s = Math.floor(l.time % 60);
              const cs = Math.floor((l.time % 1) * 100);
              return `[${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}]${l.text}`;
            })
            .join('\n');
        } else if (plainLyrics) {
          lrcContent = plainLyrics;
        }
      }

      const res = await window.electronAPI.player.downloadTrack({ ...currentTrack, format: downloadFormat, lrc: lrcContent });
      if (res?.ok) {
        setDownloadState('done');
        setDownloadMsg([res.attribution && downloadAudioLabel(res.attribution), res.filePath ? `Saved: ${res.filePath}` : 'File saved', res.warning].filter(Boolean).join(' · '));
        setTimeout(() => setDownloadState('idle'), 5000);
      } else {
        const errMsg = res?.error || 'Failed to download track';
        setDownloadState('error');
        setDownloadMsg(errMsg);
        useUIStore.getState().pushToast(errMsg, 'error');
        setTimeout(() => setDownloadState('idle'), 5000);
      }
    } catch (err: any) {
      const errMsg = err?.message || 'Failed to download track';
      setDownloadState('error');
      setDownloadMsg(errMsg);
      useUIStore.getState().pushToast(errMsg, 'error');
      setTimeout(() => setDownloadState('idle'), 5000);
    }
  };

  const exportLyricsShareCardPng = () => {
    const canvas = document.createElement('canvas');
    canvas.width = 1080;
    canvas.height = 1350;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const { color: activeColor, gradients: activeGradients } = resolveEffectiveThemeColor({
      themeColorSource,
      seedColor,
      activeArtColor,
      activeArtGradientColors,
      wallpaperColor,
      wallpaperGradientColors,
    });
    const activeRgb = hexToRgb(activeColor);
    const backdrop = generateMaterialYouScheme(activeColor, theme, activeGradients);
    const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
    grad.addColorStop(0, backdrop.backdropTop);
    grad.addColorStop(0.5, backdrop.backdropMid);
    grad.addColorStop(1, backdrop.backdropBottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1080, 1350);

    const radial = ctx.createRadialGradient(850, 250, 40, 850, 250, 520);
    radial.addColorStop(0, `rgba(${activeRgb.r}, ${activeRgb.g}, ${activeRgb.b}, 0.35)`);
    radial.addColorStop(1, `rgba(${activeRgb.r}, ${activeRgb.g}, ${activeRgb.b}, 0)`);
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, 1080, 1350);

    const onSurfaceColor =
      getComputedStyle(document.documentElement).getPropertyValue('--md-on-surface').trim() ||
      '#e8e0e8';
    ctx.fillStyle = onSurfaceColor;
    ctx.font = 'bold 46px sans-serif';
    ctx.fillText(currentTrack.title.slice(0, 34), 90, 150);

    ctx.fillStyle = activeColor;
    ctx.font = '600 32px sans-serif';
    ctx.fillText(currentTrack.artist.slice(0, 42), 90, 205);

    const chosenLines =
      selectedShareLines.length > 0
        ? selectedShareLines
            .sort((a, b) => a - b)
            .map((idx) => lyrics[idx]?.text)
            .filter(Boolean)
        : lyrics.slice(Math.max(0, activeIndex), Math.max(0, activeIndex) + 3).map((l) => l.text);

    ctx.fillStyle = onSurfaceColor;
    ctx.font = 'bold 52px sans-serif';
    let y = 360;
    for (const line of chosenLines.slice(0, 5)) {
      const words = (line || '').split(' ');
      let currentLine = '';
      for (const word of words) {
        const testLine = currentLine ? `${currentLine} ${word}` : word;
        if (ctx.measureText(testLine).width > 880) {
          ctx.fillText(currentLine, 90, y);
          currentLine = word;
          y += 72;
        } else {
          currentLine = testLine;
        }
      }
      if (currentLine) {
        ctx.fillText(currentLine, 90, y);
        y += 92;
      }
    }

    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.font = '600 26px sans-serif';
    ctx.fillText('ArchiveTune Extended Edition', 90, 1260);

    const dataUrl = canvas.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `ArchiveTune-Lyrics-${currentTrack.title.replace(/[^a-z0-9]/gi, '_')}.png`;
    a.click();
    setShowShareModal(false);
  };

  const fontSizes = {
    small: 'text-xs md:text-sm leading-relaxed',
    medium: 'text-sm md:text-base leading-relaxed',
    large: 'text-lg md:text-xl leading-relaxed',
  };

  const activeFontSizes = {
    small: 'text-base md:text-lg font-bold',
    medium: 'text-xl md:text-2xl font-black',
    large: 'text-2xl md:text-4xl font-black',
  };

  const appleBlurInactiveFontSizes = {
    small: 'text-sm md:text-base font-semibold text-on-surface/40',
    medium: 'text-lg md:text-xl font-extrabold text-on-surface/40',
    large: 'text-2xl md:text-3xl font-black text-on-surface/45',
  };

  const appleBlurActiveFontSizes = {
    small: 'text-xl md:text-2xl font-black text-on-surface scale-[1.02] origin-left drop-shadow-[0_0_16px_color-mix(in_srgb,var(--md-on-surface)_35%,transparent)]',
    medium: 'text-2xl md:text-3xl font-black text-on-surface scale-[1.03] origin-left drop-shadow-[0_0_24px_color-mix(in_srgb,var(--md-on-surface)_35%,transparent)]',
    large: 'text-4xl md:text-5xl font-black text-on-surface scale-[1.04] origin-left drop-shadow-[0_0_36px_color-mix(in_srgb,var(--md-on-surface)_45%,transparent)]',
  };

  const fullscreenCanvas = ambientBackgroundBlur && playerStyle === 'v8_immersive' && canvasEnabled
    ? canvasData?.videoUrl
    : undefined;

  const renderArtworkMedia = (className = 'w-full h-full object-cover', staticOnly = false) => {
    if (!staticOnly && canvasEnabled && canvasData?.videoUrl && !fullscreenCanvas) {
      return (
        <video
          key={`cover-${canvasData.videoUrl}`}
          src={canvasData.videoUrl}
          autoPlay
          loop
          muted
          playsInline
          className={className}
        />
      );
    }
    if (currentTrack.thumbnail) {
      return (
        <motion.img
          key={currentTrack.id}
          src={currentTrack.thumbnail}
          alt={currentTrack.title}
          initial={reducedMotion ? false : { opacity: 0, scale: 1.06 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ ...panelTransition, opacity: { duration: reducedMotion ? 0 : 0.18 } }}
          className={className}
        />
      );
    }
    return (
      <div className="w-full h-full bg-surface-container-high flex items-center justify-center">
        <Music2 size={56} className="text-on-surface-variant" aria-hidden="true" />
      </div>
    );
  };

  const renderSeekSlider = (className = 'text-primary') => (
    <div className="w-full space-y-1.5">
      <SeekBar
        key={currentTrack?.id}
        duration={duration}
        position={displayPosition}
        onPreview={setScrubPosition}
        onSeek={seek}
        className={className}
      />
      <div className="flex justify-between text-xs text-on-surface-variant font-semibold tabular-nums">
        <span>{formatTime(displayPosition)}</span>
        <span>{duration ? formatTime(duration) : '--:--'}</span>
      </div>
    </div>
  );

  const renderSecondaryPills = () => (
    <div className="flex items-center flex-wrap justify-center gap-2 pt-1 relative">
      {/* Speed selector */}
      <div className="relative">
        <button
          onClick={() => {
            setShowSpeedMenu((v) => !v);
            setShowSleepMenu(false);
          }}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
            speed !== 1.0
              ? 'bg-primary text-on-primary'
              : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
          }`}
        >
          <Gauge size={13} />
          <span>{speed}x</span>
        </button>
        {showSpeedMenu && (
          <div className="glass-overlay absolute bottom-10 left-0 p-1.5 z-30 flex flex-col min-w-[90px]">
            {SPEED_OPTIONS.map((s) => (
              <button
                key={s}
                onClick={() => {
                  void changeSpeed(s);
                  setShowSpeedMenu(false);
                }}
                className={`px-3 py-1.5 text-xs rounded-lg text-left flex items-center justify-between ${
                  speed === s
                    ? 'bg-primary/20 text-primary font-bold'
                    : 'text-on-surface hover:bg-surface-container-high'
                }`}
              >
                <span>{s}x</span>
                {speed === s && <Check size={12} />}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Normalization toggle */}
      <button
        onClick={() => void toggleNormalization()}
        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
          normalization
            ? 'bg-primary text-on-primary'
            : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
        }`}
      >
        <Sparkles size={13} />
        <span>Normalization</span>
      </button>

      {/* Sleep Timer */}
      <div className="relative">
        <button
          onClick={() => {
            setShowSleepMenu((v) => !v);
            setShowSpeedMenu(false);
          }}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
            sleepTimerRemainingSec !== null || sleepAfterTrack
              ? 'bg-primary text-on-primary'
              : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
          }`}
        >
          <Moon size={13} />
          <span>
            {sleepAfterTrack
              ? 'End of track'
              : sleepTimerRemainingSec !== null
                ? `${Math.ceil(sleepTimerRemainingSec / 60)} min`
                : 'Sleep timer'}
          </span>
        </button>
        {showSleepMenu && (
          <div className="glass-overlay absolute bottom-10 left-0 p-1.5 z-30 flex flex-col min-w-[130px]">
            {SLEEP_TIMER_OPTIONS.map((opt) => {
              const active =
                (opt.value === null && sleepTimerRemainingSec === null && !sleepAfterTrack) ||
                (opt.value === 'track' && sleepAfterTrack) ||
                (typeof opt.value === 'number' &&
                  sleepTimerRemainingSec !== null &&
                  Math.ceil(sleepTimerRemainingSec / 60) === opt.value);
              return (
                <button
                  key={String(opt.value)}
                  onClick={() => {
                    if (opt.value === null) setSleepTimer(null, false);
                    else if (opt.value === 'track') setSleepTimer(null, true);
                    else setSleepTimer(opt.value, false);
                    setShowSleepMenu(false);
                  }}
                  className={`px-3 py-1.5 text-xs rounded-lg text-left flex items-center justify-between ${
                    active
                      ? 'bg-primary/20 text-primary font-bold'
                      : 'text-on-surface hover:bg-surface-container-high'
                  }`}
                >
                  <span>{opt.label}</span>
                  {active && <Check size={12} />}
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* A-B Looper */}
      <button
        onClick={() => {
          if (abLoopA === null) {
            setAbLoop(position, null);
          } else if (abLoopB === null) {
            if (position > abLoopA + 0.5) setAbLoop(abLoopA, position);
            else setAbLoop(null, null);
          } else {
            setAbLoop(null, null);
          }
        }}
        className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium transition-colors ${
          abLoopA !== null
            ? 'bg-primary text-on-primary'
            : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
        }`}
        title="A-B repeat. Click to set start, end, and reset"
      >
        <Repeat1 size={13} />
        <span>
          {abLoopA === null
            ? 'A-B'
            : abLoopB === null
              ? `A: ${formatTime(abLoopA)}`
              : `${formatTime(abLoopA)}–${formatTime(abLoopB)}`}
        </span>
      </button>

      {/* Offline Download with Format Selector */}
      {currentTrack.source !== 'local' && (
        <div className="flex items-center bg-surface-container-high rounded-full p-0.5">
          <StyledSelect
            value={downloadFormat}
            aria-label="Download format"
            onChange={(e) => setDownloadFormat(e.target.value as DownloadFormat)}
            className="bg-transparent text-[11px] font-bold text-primary pl-2.5 pr-6 py-1 outline-none cursor-pointer"
            chevronSize={12}
            chevronClassName="right-1.5 text-primary"
          >
            <option value="original" className="bg-surface text-on-surface">
              Original
            </option>
            <option value="mp3" className="bg-surface text-on-surface">
              MP3 320
            </option>
            <option value="flac" className="bg-surface text-on-surface">
              FLAC
            </option>
            <option value="opus" className="bg-surface text-on-surface">
              OPUS
            </option>
          </StyledSelect>
          <button
            type="button"
            onClick={handleDownload}
            disabled={downloadState === 'downloading'}
            title={downloadMsg || undefined}
            className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold transition-colors ${
              downloadState === 'done'
                ? 'bg-tertiary/20 text-tertiary'
                : downloadState === 'error'
                  ? 'bg-error/15 text-error'
                  : 'text-on-surface hover:bg-surface-container-highest'
            }`}
          >
            <Download
              size={13}
              className={downloadState === 'downloading' ? 'animate-bounce' : ''}
            />
            <span>
              {downloadState === 'downloading'
                ? 'Downloading…'
                : downloadState === 'done'
                  ? 'Downloaded'
                  : downloadState === 'error'
                    ? 'Failed'
                    : 'Download'}
            </span>
          </button>
        </div>
      )}
    </div>
  );

  const renderTransportControls = (playSize = 'w-16 h-16', playColor = 'bg-primary text-on-primary') => (
    <div className="flex items-center gap-6">
      <button
        type="button"
        onClick={toggleShuffle}
        className={`p-2 rounded-full transition-colors ${
          shuffle ? 'text-primary bg-primary/15' : 'text-on-surface-variant hover:text-on-surface'
        }`}
        title="Shuffle"
        aria-label="Shuffle"
        aria-pressed={shuffle}
      >
        <Shuffle size={19} aria-hidden="true" />
      </button>

      <motion.button
        type="button"
        animate={!reducedMotion && arrowPulse === 'prev' ? { scale: 0.78, x: -8 } : { scale: 1, x: 0 }}
        transition={controlTransition}
        onClick={handleInstantPrev}
        className="p-2.5 text-on-surface hover:text-primary transition-colors"
        title="Previous track"
        aria-label="Previous track"
      >
        <SkipBack size={28} aria-hidden="true" />
      </motion.button>

      <motion.button
        type="button"
        whileTap={loading ? undefined : press}
        animate={{ borderRadius: isPlaying ? '22px' : '36px' }}
        transition={controlTransition}
        onClick={() => {
          if (loading) return;
          if (playbackError) void retryCurrentTrack();
          else void (isPlaying ? pause() : resume());
        }}
        aria-disabled={loading}
        aria-busy={loading}
        aria-label={loading ? 'Starting track…' : playbackError ? 'Retry playback' : isPlaying ? 'Pause' : 'Play'}
        className={`playback-trigger ${playSize} ${playColor} flex items-center justify-center shadow-xl shadow-primary/30 hover:opacity-95 ${loading ? 'opacity-85 cursor-wait' : ''}`}
      >
        <PlaybackPulse />
        <motion.div
          key={loading ? 'loading' : playbackError ? 'retry' : isPlaying ? 'pause-icon' : 'play-icon'}
          initial={reducedMotion ? false : { scale: 0.6, rotate: -20, opacity: 0 }}
          animate={{ scale: 1, rotate: 0, opacity: 1 }}
          transition={controlTransition}
        >
          {loading ? <span className="block w-6 h-6 rounded-full border-2 border-current border-t-transparent animate-spin playback-spinner" />
            : playbackError ? <RotateCcw size={26} aria-hidden="true" />
            : isPlaying ? <Pause size={28} aria-hidden="true" /> : <Play size={28} className="translate-x-0.5" aria-hidden="true" />}
        </motion.div>
      </motion.button>

      <motion.button
        type="button"
        animate={!reducedMotion && arrowPulse === 'next' ? { scale: 0.78, x: 8 } : { scale: 1, x: 0 }}
        transition={controlTransition}
        onClick={handleInstantNext}
        className="p-2.5 text-on-surface hover:text-primary transition-colors"
        title="Next track"
        aria-label="Next track"
      >
        <SkipForward size={28} aria-hidden="true" />
      </motion.button>

      <button
        type="button"
        onClick={nextRepeat}
        className={`p-2 rounded-full transition-colors relative ${
          repeat !== 'none'
            ? 'text-primary bg-primary/15'
            : 'text-on-surface-variant hover:text-on-surface'
        }`}
        title={`Repeat · ${REPEAT_LABELS[repeat]}`}
        aria-label={`Repeat: ${REPEAT_LABELS[repeat]}`}
        aria-pressed={repeat !== 'none'}
      >
        <Repeat size={19} aria-hidden="true" />
        {repeat === 'one' && (
          <span className="absolute -top-0.5 -right-0.5 text-[9px] bg-primary text-on-primary rounded-full w-3.5 h-3.5 flex items-center justify-center font-bold">
            1
          </span>
        )}
      </button>
    </div>
  );

  const renderRightDrawerOrLyrics = (variant: 'apple_blur' | 'timecode' | 'spatial_3d' | 'card' | 'default' = 'default') => {
    if (showDspModal) {
      return (
        <div className="flex flex-col h-full space-y-5 overflow-y-auto pr-1">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-bold text-on-surface flex items-center gap-2">
                <Sliders size={18} className="text-primary" />
                <span>Equalizer &amp; Transitions</span>
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setShowDspModal(false)}
              className="text-xs px-3 py-1 rounded-lg bg-surface-container-high border border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              Back to lyrics
            </button>
          </div>

          <div className="flex items-center justify-between gap-3 p-4 rounded-2xl bg-surface-container-high/80 border border-[var(--glass-edge)]">
            <div>
              <p className="text-sm font-bold text-on-surface">
                AutoMix
              </p>
              <p className="text-xs text-on-surface-variant mt-0.5">
                Beat-matches transitions between tracks and removes silence gaps
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={smartDjAutomix}
              aria-label="Toggle AutoMix"
              onClick={() => setSmartDjAutomix(!smartDjAutomix)}
              className={`px-4 py-2 rounded-xl text-xs font-bold shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                smartDjAutomix
                  ? 'bg-primary text-on-primary shadow-md'
                  : 'bg-surface-container-highest text-on-surface-variant hover:text-on-surface'
              }`}
            >
              {smartDjAutomix ? 'On' : 'Off'}
            </button>
          </div>

          <div className="p-4 rounded-2xl bg-surface-container-high/80 border border-[var(--glass-edge)] space-y-4">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-3">
                <span className="text-sm font-bold text-on-surface">
                  10-Band Equalizer
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={eqEnabled}
                  aria-label="Toggle 10-band equalizer"
                  onClick={() => setEqualizerState(!eqEnabled, eqBands, eqPreset)}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    eqEnabled
                      ? 'bg-primary text-on-primary'
                      : 'bg-surface-container-highest text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {eqEnabled ? 'On' : 'Off'}
                </button>
              </div>

              <div className="flex items-center gap-1.5 flex-wrap">
                {Object.keys(EQ_PRESET_MAP).map((presetName) => {
                  const isActivePreset = eqPreset === presetName && eqEnabled;
                  return (
                    <button
                      key={presetName}
                      type="button"
                      aria-pressed={isActivePreset}
                      onClick={() => setEqualizerState(true, EQ_PRESET_MAP[presetName], presetName)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                        isActivePreset
                          ? 'bg-primary text-on-primary border-primary/50'
                          : 'bg-surface-container-highest border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {presetName}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className={`grid grid-cols-5 sm:grid-cols-10 gap-2 pt-2 min-h-[11rem] items-center transition-opacity ${eqEnabled ? '' : 'opacity-65'}`}>
              {EQ_LABELS.map((label, idx) => {
                const val = eqBands[idx] ?? 0;
                return (
                  <div key={label} className="flex flex-col items-center h-full justify-between gap-1">
                    <span className="text-[10px] font-bold text-primary tabular-nums">
                      {val > 0 ? `+${val}` : val}dB
                    </span>
                    <input
                      type="range"
                      aria-label={`Equalizer ${label} gain`}
                      min={-12}
                      max={12}
                      step={0.5}
                      value={val}
                      onChange={(e) => {
                        const nextBands = [...eqBands];
                        nextBands[idx] = parseFloat(e.target.value);
                        setEqualizerState(true, nextBands, 'Custom');
                      }}
                      className="h-24 accent-primary cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      style={{ writingMode: 'vertical-lr', direction: 'rtl' }}
                    />
                    <span className="text-[10px] text-on-surface-variant font-medium">{label}</span>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="p-4 rounded-2xl bg-surface-container-high/80 border border-[var(--glass-edge)] space-y-3 text-xs">
            <div className="font-bold text-on-surface text-sm">Effects</div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <label className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-on-surface-variant">Pitch</span>
                  <span className="font-bold text-primary tabular-nums">
                    {pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} st
                  </span>
                </div>
                <input
                  type="range"
                  aria-label="Pitch shift"
                  min={-12}
                  max={12}
                  step={1}
                  value={pitchSemitones}
                  onChange={(e) => setDspOption({ pitchSemitones: Number(e.target.value) })}
                  className="w-full accent-primary rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
              <label className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-on-surface-variant">Bass boost</span>
                  <span className="font-bold text-primary tabular-nums">+{bassBoost} dB</span>
                </div>
                <input
                  type="range"
                  aria-label="Bass boost"
                  min={0}
                  max={12}
                  step={0.5}
                  value={bassBoost}
                  onChange={(e) => setDspOption({ bassBoost: Number(e.target.value) })}
                  className="w-full accent-primary rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
              <label className="space-y-1">
                <div className="flex justify-between">
                  <span className="text-on-surface-variant">Stereo width</span>
                  <span className="font-bold text-primary tabular-nums">{Math.round(stereoWidener * 100)}%</span>
                </div>
                <input
                  type="range"
                  aria-label="Stereo width"
                  min={0}
                  max={1}
                  step={0.05}
                  value={stereoWidener}
                  onChange={(e) => setDspOption({ stereoWidener: Number(e.target.value) })}
                  className="w-full accent-primary rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
            </div>
            <div className="flex items-center gap-2 pt-1 flex-wrap">
              <button
                type="button"
                aria-pressed={silenceSkip}
                onClick={() => setDspOption({ silenceSkip: !silenceSkip })}
                className={`px-3 py-1.5 rounded-xl font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  silenceSkip
                    ? 'bg-primary text-on-primary border-primary/50'
                    : 'bg-surface-container border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface'
                }`}
              >
                Skip silence
              </button>
              <button
                type="button"
                aria-pressed={audioCompressor}
                onClick={() => setDspOption({ audioCompressor: !audioCompressor })}
                className={`px-3 py-1.5 rounded-xl font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                  audioCompressor
                    ? 'bg-primary text-on-primary border-primary/50'
                    : 'bg-surface-container border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface'
                }`}
              >
                Compressor
              </button>
            </div>
          </div>
        </div>
      );
    }

    if (showQueue) {
      return (
        <div className="flex flex-col h-full overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-on-surface uppercase tracking-wider">
              Up Next ({queue.length} tracks)
            </h3>
            {queue.length > 0 && (
              <button
                onClick={() => usePlayerStore.getState().clearQueue()}
                className="text-xs text-error hover:opacity-90 flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-error/10"
              >
                <Trash2 size={12} />
                Clear queue
              </button>
            )}
          </div>
          <div className="flex-1 overflow-y-auto space-y-1.5 pr-2">
            {queue.map((track, idx) => {
              const isCurrent = idx === queueIndex;
              return (
                <div
                  key={`${track.id}-${idx}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => void playFromQueue(queue, idx)}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      void playFromQueue(queue, idx);
                    }
                  }}
                  className={`group flex items-center gap-3 p-2.5 rounded-xl transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                    isCurrent
                      ? 'bg-primary/20  '
                      : 'bg-surface-container/60 hover:bg-surface-container-high'
                  }`}
                >
                  <span className="text-xs font-mono text-on-surface-variant w-6 text-center">
                    {isCurrent ? '▶' : idx + 1}
                  </span>
                  <div className="w-10 h-10 rounded-lg overflow-hidden bg-surface-container-high flex-shrink-0">
                    {track.thumbnail ? (
                      <img src={track.thumbnail} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <Music2 size={16} className="text-on-surface-variant" />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p
                      className={`text-sm font-semibold truncate ${
                        isCurrent ? 'text-primary' : 'text-on-surface'
                      }`}
                    >
                      {track.title}
                    </p>
                    <p className="text-xs text-on-surface-variant truncate">{track.artist}</p>
                  </div>
                  <div
                    className="flex items-center gap-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      aria-label="Move up"
                      disabled={idx === 0}
                      onClick={() => usePlayerStore.getState().reorderQueue(idx, idx - 1)}
                      className="p-1.5 rounded-lg hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-colors disabled:opacity-30"
                    >
                      <ChevronUp size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label="Move down"
                      disabled={idx === queue.length - 1}
                      onClick={() => usePlayerStore.getState().reorderQueue(idx, idx + 1)}
                      className="p-1.5 rounded-lg hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-colors disabled:opacity-30"
                    >
                      <ChevronDown size={14} />
                    </button>
                    <button
                      type="button"
                      aria-label="Remove from queue"
                      onClick={() => usePlayerStore.getState().removeFromQueue(idx)}
                      className="p-1.5 rounded-lg hover:bg-error/20 text-on-surface-variant hover:text-error transition-colors"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-col h-full overflow-hidden">
        <div className="flex items-center justify-between pb-3 mb-2   flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-bold text-on-surface uppercase tracking-wider">
              Lyrics
            </span>
            {lyricsSource && lyricsSource !== 'none' && lyricsSource !== 'Searching 10+ providers...' && (
              <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-primary/15 text-primary">
                {lyricsSource}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {hasWordSync && (
              <button
                type="button"
                aria-pressed={lyricsWordByWord}
                onClick={() => setLyricsWordByWord(!lyricsWordByWord)}
                className={`min-h-[28px] px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                  lyricsWordByWord
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface-variant'
                }`}
              >
                Word-by-word
              </button>
            )}
            <button
              type="button"
              aria-pressed={lyricsRomanize}
              onClick={() => setLyricsRomanize(!lyricsRomanize)}
              className={`min-h-[28px] px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                lyricsRomanize
                  ? 'bg-primary/20 text-primary  '
                  : 'bg-surface-container-high text-on-surface-variant'
              }`}
            >
              Romanize
            </button>
            <button
              type="button"
              aria-pressed={lyricsTranslate}
              onClick={() => setLyricsTranslate(!lyricsTranslate)}
              className={`min-h-[28px] flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                lyricsTranslate
                  ? 'bg-primary text-on-primary'
                  : 'bg-surface-container-high text-on-surface-variant'
              }`}
            >
              <Languages size={12} />
              <span>Translate</span>
            </button>
            <div className="min-h-[30px] flex items-center gap-1 bg-surface-container-high rounded-lg px-2 py-0.5 text-[11px]">
              <button
                type="button"
                aria-label="Shift lyrics earlier by 0.25s"
                onClick={() => {
                  if (currentTrack?.id && window.electronAPI?.lyrics?.updateAlignment && (lyrics.length > 0 || alignmentSource !== 'none' || isTempoVariant)) {
                    void window.electronAPI.lyrics.updateAlignment(currentTrack.id, { offsetMs: trackOffsetMs - 250 });
                  } else {
                    setLyricsOffset(lyricsOffset - 250);
                  }
                }}
                className="min-h-[28px] hover:text-primary font-bold px-1"
              >
                -0.25s
              </button>
              <span className="text-primary font-mono">
                {trackOffsetMs + lyricsOffset >= 0 ? `+${trackOffsetMs + lyricsOffset}` : trackOffsetMs + lyricsOffset}ms
              </span>
              <button
                type="button"
                aria-label="Shift lyrics later by 0.25s"
                onClick={() => {
                  if (currentTrack?.id && window.electronAPI?.lyrics?.updateAlignment && (lyrics.length > 0 || alignmentSource !== 'none' || isTempoVariant)) {
                    void window.electronAPI.lyrics.updateAlignment(currentTrack.id, { offsetMs: trackOffsetMs + 250 });
                  } else {
                    setLyricsOffset(lyricsOffset + 250);
                  }
                }}
                className="min-h-[28px] hover:text-primary font-bold px-1"
              >
                +0.25s
              </button>
              {(trackOffsetMs !== 0 || lyricsOffset !== 0) && (
                <button
                  type="button"
                  aria-label="Reset lyrics timing offset"
                  onClick={() => {
                    if (lyricsOffset !== 0) setLyricsOffset(0);
                    if (trackOffsetMs !== 0 && currentTrack?.id && window.electronAPI?.lyrics?.updateAlignment) {
                      void window.electronAPI.lyrics.updateAlignment(currentTrack.id, { offsetMs: 0 });
                    }
                  }}
                  title="Reset lyrics timing offset"
                  className="min-h-[28px] min-w-[24px] flex items-center justify-center text-on-surface-variant hover:text-on-surface ml-0.5"
                >
                  <RotateCcw size={10} />
                </button>
              )}
            </div>
            <div className="min-h-[30px] flex items-center gap-1 bg-surface-container-high rounded-lg px-2 py-0.5 text-[11px]">
              <button
                type="button"
                aria-label="Decrease lyrics tempo by 0.02x"
                onClick={() => {
                  if (!currentTrack?.id || !window.electronAPI?.lyrics?.updateAlignment) return;
                  const next = Math.max(0.65, Number((tempoRatio - 0.02).toFixed(2)));
                  void window.electronAPI.lyrics.updateAlignment(currentTrack.id, { tempoRatio: next });
                }}
                title="Decrease lyrics tempo (-0.02x)"
                className="min-h-[28px] hover:text-primary font-bold px-1"
              >
                -0.02x
              </button>
              <span
                className="text-primary font-mono font-bold"
                title={
                  alignmentSource === 'level2' && alignmentConfidence !== undefined
                    ? `Rust vocal-envelope alignment (${Math.round(alignmentConfidence * 100)}% confidence)`
                    : alignmentSource === 'level1'
                      ? 'Auto duration/metadata tempo scale'
                      : alignmentSource === 'manual'
                        ? 'Manual per-track alignment'
                        : 'Normal 1.00x lyrics tempo'
                }
              >
                {alignmentSource === 'level1'
                  ? `Auto ${tempoRatio.toFixed(2)}x`
                  : alignmentSource === 'level2'
                    ? `AI ${tempoRatio.toFixed(2)}x`
                    : `${tempoRatio.toFixed(2)}x`}
              </span>
              <button
                type="button"
                aria-label="Increase lyrics tempo by 0.02x"
                onClick={() => {
                  if (!currentTrack?.id || !window.electronAPI?.lyrics?.updateAlignment) return;
                  const next = Math.min(1.60, Number((tempoRatio + 0.02).toFixed(2)));
                  void window.electronAPI.lyrics.updateAlignment(currentTrack.id, { tempoRatio: next });
                }}
                title="Increase lyrics tempo (+0.02x)"
                className="min-h-[28px] hover:text-primary font-bold px-1"
              >
                +0.02x
              </button>
              {(alignmentSource === 'manual' || alignmentSource === 'level2' || Math.abs(tempoRatio - 1) > 0.005) && (
                <button
                  type="button"
                  aria-label="Reset track tempo and alignment"
                  onClick={() => {
                    if (!currentTrack?.id || !window.electronAPI?.lyrics?.resetAlignment) return;
                    void window.electronAPI.lyrics.resetAlignment(currentTrack.id);
                  }}
                  title="Reset track tempo & alignment"
                  className="min-h-[28px] min-w-[24px] flex items-center justify-center text-on-surface-variant hover:text-on-surface ml-0.5"
                >
                  <RotateCcw size={10} />
                </button>
              )}
              {lyricsSource !== LYRICS_ARCHIVE_SOURCE && (lyricsAudioAlignEnabled || isTempoVariant) && lyrics.length > 0 && (
                <button
                  type="button"
                  aria-label="Re-align lyrics to vocals"
                  onClick={() => {
                    if (!currentTrack?.id || isRealigning || !window.electronAPI?.lyrics?.realign) return;
                    setIsRealigning(true);
                    void window.electronAPI.lyrics.realign(currentTrack.id, true).finally(() => setIsRealigning(false));
                  }}
                  disabled={isRealigning}
                  title="Re-align lyrics to vocals (Rust)"
                  className="min-h-[28px] ml-0.5 px-1.5 py-0.5 rounded bg-primary/15 text-primary hover:bg-primary/25 disabled:opacity-50 font-bold"
                >
                  {isRealigning ? '...' : 'Align'}
                </button>
              )}
            </div>
            <div className="min-h-[30px] flex items-center gap-0.5 bg-surface-container-high rounded-lg p-0.5  ">
              {(['small', 'medium', 'large'] as const).map((sz) => (
                <button
                  type="button"
                  key={sz}
                  aria-pressed={lyricsFontSize === sz}
                  aria-label={sz === 'small' ? 'Small font' : sz === 'medium' ? 'Medium font' : 'Large font'}
                  onClick={() => setLyricsFontSize(sz)}
                  title={sz === 'small' ? 'Small font' : sz === 'medium' ? 'Medium font' : 'Large font'}
                  className={`min-h-[28px] min-w-[28px] px-2 py-0.5 rounded text-[11px] font-black uppercase transition-all ${
                    lyricsFontSize === sz
                      ? 'bg-primary text-on-primary shadow-sm scale-105'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {sz[0]}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div
          ref={lyricsContainerRef}
          className="flex-1 min-h-0 overflow-y-auto space-y-4 py-10 pr-3 scrollbar-thin relative"
        >
          {lyrics.length > 0 ? (
            lyrics.map((line, i) => {
              const isActive = i === activeIndex;
              const isPast = i < activeIndex;
              const dist = Math.abs(i - activeIndex);

              const variantClasses =
                variant === 'apple_blur'
                  ? isActive
                    ? `${appleBlurActiveFontSizes[lyricsFontSize]}`
                    : `${appleBlurInactiveFontSizes[lyricsFontSize]} ${
                        dist > 2 ? 'blur-[1.5px]' : 'blur-[0.5px]'
                      } hover:blur-none hover:text-on-surface/80`
                  : variant === 'timecode'
                    ? isActive
                      ? `${activeFontSizes[lyricsFontSize]} bg-primary/15 text-primary`
                      : `${fontSizes[lyricsFontSize]} text-on-surface-variant/80 hover:bg-surface-container-high/50 hover:text-on-surface`
                    : variant === 'card'
                      ? isActive
                        ? `${activeFontSizes[lyricsFontSize]} bg-tertiary/20 text-tertiary shadow-lg`
                        : `${fontSizes[lyricsFontSize]} bg-surface/40 text-on-surface-variant/80 hover:text-on-surface`
                      : isActive
                        ? `${activeFontSizes[lyricsFontSize]} text-on-surface bg-surface-container-high/50 shadow-sm scale-[1.02] origin-left`
                        : isPast
                          ? `${fontSizes[lyricsFontSize]} text-on-surface-variant/60 hover:text-on-surface-variant/90`
                          : `${fontSizes[lyricsFontSize]} text-on-surface-variant/75 hover:text-on-surface`;

              return (
                <button
                  type="button"
                  key={i}
                  ref={isActive ? activeLyricRef : undefined}
                  aria-current={isActive ? "true" : undefined}
                  onClick={() => void seek(Math.max(0, line.time + lyricsOffset / 1000))}
                  style={
                    variant === 'spatial_3d'
                      ? {
                          transform: isActive
                            ? 'perspective(700px) translateZ(26px) rotateX(0deg)'
                            : `perspective(700px) translateZ(-${Math.min(dist * 10, 40)}px)`,
                        }
                      : undefined
                  }
                  className={`block w-full text-left cursor-pointer focus-visible:outline focus-visible:outline-primary transition-all duration-300 rounded-2xl px-4 py-2.5 ${variantClasses}`}
                >
                  <span className="flex items-baseline gap-3">
                    {variant === 'timecode' && (
                      <span className="text-[11px] font-mono text-primary/80 shrink-0">
                        [{formatTimecode(line.time)}]
                      </span>
                    )}
                    <span className="flex-1">
                      {isActive && lyricsWordByWord && line.words && line.words.length > 0 ? (
                        <span className="flex flex-wrap gap-x-1.5 gap-y-1">
                          {line.words.map((w, wIdx) => {
                            const wordActive =
                              effectivePosition >= w.startTime && effectivePosition <= w.endTime;
                            const wordDone = effectivePosition > w.endTime;
                            return (
                              <span
                                key={wIdx}
                                className={`inline-block transition-all duration-150 ${
                                  wordActive
                                    ? 'text-primary -translate-y-0.5 drop-shadow-[0_0_12px_var(--md-primary)]'
                                    : wordDone
                                      ? 'text-primary/95'
                                      : 'text-on-surface/45'
                                }`}
                              >
                                {w.text}
                              </span>
                            );
                          })}
                        </span>
                      ) : (
                        <span className={isActive && variant === 'default' ? 'text-primary' : ''}>
                          {line.text}
                        </span>
                      )}

                      {lyricsRomanize && line.romanized && (
                        <span className="block text-xs font-medium text-primary/75 mt-1 tracking-wide">
                          {line.romanized}
                        </span>
                      )}
                      {lyricsTranslate && line.translation && (
                        <span className="block text-sm font-semibold text-on-surface/80 mt-1 italic">
                          {line.translation}
                        </span>
                      )}
                    </span>
                  </span>
                </button>
              );
            })
          ) : plainLyrics ? (
            <pre className="whitespace-pre-wrap font-sans text-base text-on-surface-variant leading-relaxed px-4">
              {plainLyrics}
            </pre>
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-on-surface-variant gap-3">
              <Layers size={42} className="text-primary/35" />
              <p className="text-sm font-medium">
                {lyricsSource === 'Searching 10+ providers...'
                  ? 'Searching for lyrics…'
                  : isInstrumental
                    ? 'Instrumental track'
                    : 'No lyrics found for this track'}
              </p>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
      <motion.div
        ref={overlayRef}
        role="dialog"
        aria-modal="true"
        aria-label="Now Playing"
        key="now-playing"
        initial={reducedMotion ? false : { opacity: 0, y: 28, scale: 0.986 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: 28, scale: 0.986 }}
        transition={{ ...panelTransition, opacity: { duration: reducedMotion ? 0 : 0.20 } }}
        className="fixed top-9 left-0 right-0 bottom-0 z-40 flex flex-col overflow-hidden select-none"
        style={{ backgroundColor: 'color-mix(in srgb, var(--md-surface) var(--overlay-opacity, 72%), transparent)' }}
      >
        {/* Dynamic Background Layer */}
        {ambientBackgroundBlur && (fullscreenCanvas ? (
          <video
            key={fullscreenCanvas}
            src={fullscreenCanvas}
            autoPlay
            loop
            muted
            playsInline
            className="absolute inset-0 w-full h-full object-cover pointer-events-none opacity-85"
          />
        ) : (
          <AnimatePresence initial={false}>
            {currentTrack.thumbnail && (
              <motion.div
                key={currentTrack.thumbnail}
                initial={{ opacity: 0 }}
                animate={{ opacity: playerStyle === 'v8_immersive' ? 0.75 : playerStyle === 'flamingo' ? 0.45 : 0.25 }}
                exit={{ opacity: 0 }}
                transition={{ duration: reducedMotion ? 0 : 0.65, ease: 'easeInOut' }}
                className={`absolute inset-0 bg-cover bg-center pointer-events-none ${
                  playerStyle === 'v8_immersive' ? 'scale-105 blur-md'
                    : playerStyle === 'flamingo' ? 'scale-125 blur-3xl saturate-200' : 'scale-125 blur-3xl'
                }`}
                style={{ backgroundImage: `url(${currentTrack.thumbnail})` }}
              />
            )}
          </AnimatePresence>
        ))}
        <div
          className={`absolute inset-0 pointer-events-none ${
            playerStyle === 'v8_immersive'
              ? 'bg-gradient-to-b from-surface/25 via-surface/50 to-surface/75'
              : playerStyle === 'bitchord'
                ? 'bg-surface/75'
                : ambientBackgroundBlur ? 'bg-gradient-to-b from-surface/25 via-surface/40 to-surface/70'
                  : 'bg-gradient-to-b from-surface/50 via-surface/65 to-surface/75'
          }`}
        />
        {ambientBackgroundBlur && playerStyle !== 'bitchord' && (
          <div className="player-ambient ambient-breath" data-playing={isPlaying} aria-hidden="true" />
        )}

        {/* Top Header Bar: ONLY ONE Collapse Button on Left + 8 Style Switcher in Center + Tools on Right */}
        <div className="relative z-20 flex-shrink-0 flex items-center justify-between px-6 pt-3 pb-2 gap-3 flex-wrap border-b border-[var(--glass-edge)] bg-surface-container/[0.68] backdrop-blur-md">
          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={() => setShowNowPlaying(false)}
              className="px-3.5 py-1.5 rounded-full bg-surface-container-highest border border-[var(--glass-edge)] hover:bg-primary hover:border-primary/40 hover:text-on-primary text-on-surface text-xs font-bold transition inline-flex items-center gap-1.5 shadow-sm"
              title="Minimize fullscreen player (Esc)"
            >
              <ChevronDown size={15} />
              <span>Minimize (Esc)</span>
            </button>
            <button
              type="button"
              onClick={() => setSourceSwitcherTrack(currentTrack)}
              className="text-[11px] font-bold text-primary uppercase tracking-widest px-2.5 py-1 rounded-full bg-primary/15 border border-primary/25 hover:bg-primary/25 transition inline-flex items-center gap-1.5"
              title="Select audio source"
            >
              <ArrowLeftRight size={11} aria-hidden="true" />
              {sourceLabel}
            </button>
            {loading && (
              <span
                role={loadingStage === 'slow' ? 'status' : undefined}
                className={`text-[11px] font-semibold px-2.5 py-1 rounded-full inline-flex items-center gap-1.5 ${
                  loadingStage === 'slow'
                    ? 'bg-tertiary/20 text-tertiary'
                    : 'bg-primary/15 text-primary'
                }`}
              >
                <span className="w-3 h-3 rounded-full border-2 border-current border-t-transparent animate-spin motion-reduce:animate-none playback-spinner" aria-hidden="true" />
                <span>
                  {loadingStage === 'slow'
                    ? 'Waiting on source…'
                    : loadingStage === 'buffering'
                      ? 'Starting audio…'
                      : 'Finding audio stream…'}
                </span>
                {loadingStage === 'slow' && (
                  <button
                    type="button"
                    onClick={() => setSourceSwitcherTrack(currentTrack)}
                    className="ml-1 px-2 py-0.5 rounded-full bg-tertiary/30 hover:bg-tertiary/45 text-on-surface font-bold transition"
                  >
                    Switch source
                  </button>
                )}
              </span>
            )}
            {playbackError && !loading && (
              <span
                role="alert"
                className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-error/20 text-error inline-flex items-center gap-2 max-w-full"
              >
                <span className="truncate max-w-[240px]" title={playbackError}>{playbackError}</span>
                <button
                  type="button"
                  onClick={() => void retryCurrentTrack()}
                  className="px-2 py-0.5 rounded-full bg-error/35 hover:bg-error/50 text-on-surface font-bold inline-flex items-center gap-1 transition flex-shrink-0"
                >
                  <RotateCcw size={11} aria-hidden="true" />
                  Retry
                </button>
                <button
                  type="button"
                  onClick={() => setSourceSwitcherTrack(currentTrack)}
                  className="px-2 py-0.5 rounded-full bg-surface-container-highest hover:brightness-110 text-on-surface font-semibold transition flex-shrink-0"
                >
                  Source
                </button>
              </span>
            )}
            <button
              type="button"
              onClick={() => setAuditTarget({ track: currentTrack, urlOrPath: currentTrack.path })}
              className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-surface-container-high/80 border border-[var(--glass-edge)] text-on-surface-variant hover:text-primary hover:bg-surface-container-highest transition inline-flex items-center gap-1"
              title="Audio spectrum"
            >
              <Activity size={11} />
              Spectrum
            </button>

            {automixing && (
              <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-tertiary/20 text-tertiary animate-pulse motion-reduce:animate-none flex items-center gap-1">
                <Disc3 size={12} className="animate-spin motion-reduce:animate-none" />
                Crossfading tracks
              </span>
            )}

            {canvasData && (
              <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-secondary/20 text-secondary flex items-center gap-1">
                <Film size={12} />
                {canvasData.source}
              </span>
            )}
          </div>

          {/* 8 Player Styles Selector Pill */}
          <div className="flex items-center gap-1 bg-surface-container/80 border border-[var(--glass-edge)] backdrop-blur-md p-1 rounded-full overflow-x-auto scrollbar-none max-w-full">
            {PLAYER_STYLES.map((st) => {
              const active = playerStyle === st.id;
              return (
                <button
                  type="button"
                  key={st.id}
                  aria-pressed={active}
                  onClick={() => setPlayerStyle(st.id)}
                  className={`px-3 py-1 rounded-full text-xs font-semibold transition-all whitespace-nowrap ${
                    active
                      ? 'bg-primary text-on-primary shadow-sm'
                      : 'text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/60'
                  }`}
                  title={`${st.label} (${st.badge})`}
                >
                  {st.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5">
            <ConnectDevicePopover placement="bottom" />

            <button
              type="button"
              onClick={() => setShowDspModal((v) => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors ${
                showDspModal || eqEnabled || smartDjAutomix
                  ? 'bg-primary/20 text-primary border-primary/25 ring-1 ring-inset ring-primary/20'
                  : 'bg-surface-container-high border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest'
              }`}
              title="Equalizer & transitions"
            >
              <Sliders size={14} />
              <span>Audio</span>
            </button>

            {lyrics.length > 0 && (
              <button
                type="button"
                onClick={() => setShowShareModal(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-[var(--glass-edge)] text-xs font-semibold bg-surface-container-high text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest transition-colors"
                title="Create lyrics card"
              >
                <Share2 size={14} />
                <span>Share</span>
              </button>
            )}

            <button
              type="button"
              aria-expanded={showQueue}
              onClick={() => setShowQueue((v) => !v)}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-semibold transition-colors ${
                showQueue
                  ? 'bg-primary border-primary/30 text-on-primary'
                  : 'bg-surface-container-high border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest'
              }`}
            >
              <List size={14} />
              <span>Queue ({queue.length})</span>
            </button>
          </div>
        </div>

        {/* ====================================================================
            8 DISTINCT PLAYER DESIGNS (ported from S1LOnik/ArchiveTune)
           ==================================================================== */}

        {/* STYLE 1: V8/V9 IMMERSIVE (Full-Bleed Cinema Backdrop + Floating Lyrics + Bottom Glass Deck) */}
        {playerStyle === 'v8_immersive' && (
          <div className="relative z-10 flex-1 min-h-0 flex flex-col justify-between px-10 py-6 overflow-hidden">
            {/* Upper Cinema Stage: Floating Centered Karaoke Lyrics */}
            <div className="flex-1 min-h-0 flex flex-col items-center justify-center text-center px-6">
              {showDspModal || showQueue ? (
                <div className="w-full max-w-3xl h-full bg-surface-container/[0.72] backdrop-blur-xl border border-[var(--glass-edge)] rounded-[14px] p-5 overflow-hidden">
                  {renderRightDrawerOrLyrics()}
                </div>
              ) : lyrics.length > 0 ? (
                <div className="max-w-4xl space-y-4">
                  <p className="text-base md:text-lg font-bold text-on-surface/45 transition-all">
                    {activeIndex > 0 ? lyrics[activeIndex - 1]?.text : ' '}
                  </p>
                  <motion.p
                    key={activeIndex}
                    initial={reducedMotion ? false : { opacity: 0, y: 12, scale: 0.96 }}
                    transition={controlTransition}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    className="text-3xl md:text-5xl font-black text-on-surface drop-shadow-[0_4px_30px_rgba(0,0,0,0.75)] leading-tight"
                  >
                    {lyrics[activeIndex]?.text || currentTrack.title}
                  </motion.p>
                  {lyricsTranslate && lyrics[activeIndex]?.translation && (
                    <p className="text-lg font-semibold text-primary drop-shadow">
                      {lyrics[activeIndex]?.translation}
                    </p>
                  )}
                  <p className="text-base md:text-lg font-bold text-on-surface/55 transition-all">
                    {activeIndex + 1 < lyrics.length ? lyrics[activeIndex + 1]?.text : ' '}
                  </p>
                </div>
              ) : (
                <div className="flex flex-col items-center gap-4">
                  <div className="w-52 h-52 rounded-[14px] overflow-hidden shadow-2xl">
                    {renderArtworkMedia()}
                  </div>
                </div>
              )}
            </div>

            {/* Bottom Glassmorphic Cinema Control Deck */}
            <div className="w-full max-w-4xl mx-auto rounded-[14px] bg-surface-container/[0.72] backdrop-blur-xl border border-[var(--glass-edge)] p-5 shadow-2xl space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-16 h-16 rounded-2xl overflow-hidden shrink-0 shadow-lg">
                    {renderArtworkMedia('w-full h-full object-cover', true)}
                  </div>
                  <div className="min-w-0">
                    <span className="text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded bg-primary/25 text-primary">
                      V9 IMMERSIVE STAGE
                    </span>
                    <h2 className="text-2xl font-black text-on-surface truncate mt-0.5">
                      {currentTrack.title}
                    </h2>
                    <p className="text-sm text-on-surface-variant truncate">
                      {currentTrack.artist}
                      {currentTrack.album ? ` • ${currentTrack.album}` : ''}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-4">
                  {renderTransportControls('w-14 h-14')}
                  <button
                    onClick={() => toggleLikeCurrent(currentTrack)}
                    className={`p-3 rounded-full ${
                      liked ? 'bg-primary/25 text-primary' : 'bg-surface-container-highest text-on-surface-variant'
                    }`}
                  >
                    <Heart size={20} fill={liked ? 'currentColor' : 'none'} />
                  </button>
                </div>
              </div>
              {renderSeekSlider('text-primary')}
              <div className="flex items-center justify-between flex-wrap gap-2">
                {renderSecondaryPills()}
                <Suspense fallback={null}>
                  <AudioVisualizer height={28} className="w-48 opacity-85" />
                </Suspense>
              </div>
            </div>
          </div>
        )}

        {/* STYLE 2: V10 EXPRESSIVE (Material 3 Expressive Squircle Hero + Pill Controls) */}
        {playerStyle === 'v10_expressive' && (
          <div className="relative z-10 flex-1 min-h-0 flex items-start justify-center px-8 py-4 overflow-y-auto">
            <div className="w-full max-w-2xl my-auto flex flex-col items-center gap-4 bg-surface-container/[0.72] backdrop-blur-xl border border-[var(--glass-edge)] rounded-[14px] p-7 shadow-2xl">
              <div className="flex items-center gap-2 text-[11px] font-black uppercase tracking-widest px-3 py-1 rounded-full bg-primary/20 text-primary">
                <Sparkles size={12} /> Material 3 Expressive • V10
              </div>

              <motion.div
                animate={{
                  scale: !reducedMotion && coverCompressed ? 0.9 : 1,
                  borderRadius: isPlaying ? '22px' : '28px',
                }}
                transition={panelTransition}
                className="w-64 h-64 overflow-hidden shadow-2xl ring-4 ring-primary/35 relative"
              >
                {renderArtworkMedia()}
              </motion.div>

              <div className="text-center max-w-lg">
                <h2 className="text-2xl font-black text-on-surface truncate">
                  {currentTrack.title}
                </h2>
                <p className="text-sm text-primary font-semibold truncate mt-0.5">
                  {currentTrack.artist}
                </p>
              </div>

              {/* Expressive Live Lyrics Pill */}
              {lyrics.length > 0 && (
                <div
                  onClick={() => setPlayerStyle('flamingo')}
                  className="w-full rounded-[14px] bg-primary/10 px-5 py-3 text-center cursor-pointer hover:bg-primary/15 transition"
                  title="Click for full lyrics"
                >
                  <p className="text-base font-extrabold text-on-surface truncate">
                    ♪ {lyrics[activeIndex]?.text || lyrics[0]?.text}
                  </p>
                  {activeIndex + 1 < lyrics.length && (
                    <p className="text-xs text-on-surface-variant truncate mt-0.5">
                      {lyrics[activeIndex + 1]?.text}
                    </p>
                  )}
                </div>
              )}

              <div className="w-full">{renderSeekSlider('text-primary seek-bar-wide')}</div>

              {/* Expressive Oversized Pill Buttons */}
              <div className="flex items-center gap-3">
                <button
                  onClick={toggleShuffle}
                  className={`p-3.5 rounded-2xl ${
                    shuffle ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface'
                  }`}
                >
                  <Shuffle size={18} />
                </button>
                <button
                  onClick={handleInstantPrev}
                  className="px-6 py-4 rounded-[14px] bg-surface-container-highest hover:bg-primary/20 text-on-surface font-bold"
                >
                  <SkipBack size={24} />
                </button>
                <button
                  onClick={() => (isPlaying ? pause() : resume())}
                  disabled={loading}
                  aria-busy={loading}
                  className="playback-trigger px-10 py-4 rounded-[14px] bg-primary text-on-primary font-black text-sm flex items-center gap-2 shadow-xl shadow-primary/30"
                >
                  <PlaybackPulse />
                  {loading ? <span className="w-6 h-6 rounded-full border-2 border-current border-t-transparent animate-spin playback-spinner" />
                    : isPlaying ? <Pause size={26} /> : <Play size={26} fill="currentColor" />}
                  <span>{loading ? 'Starting…' : isPlaying ? 'Pause' : 'Play'}</span>
                </button>
                <button
                  onClick={handleInstantNext}
                  className="px-6 py-4 rounded-[14px] bg-surface-container-highest hover:bg-primary/20 text-on-surface font-bold"
                >
                  <SkipForward size={24} />
                </button>
                <button
                  onClick={() => toggleLikeCurrent(currentTrack)}
                  className={`p-3.5 rounded-2xl ${
                    liked ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface'
                  }`}
                >
                  <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
                </button>
              </div>

              {renderSecondaryPills()}
            </div>
          </div>
        )}

        {/* STYLE 3: BITCHORD (Studio Monitor & Telemetry Deck + Timecode Lyrics) */}
        {playerStyle === 'bitchord' && (
          <div className="relative z-10 flex-1 min-h-0 flex flex-col px-8 py-4 gap-4 overflow-hidden font-mono">
            {/* Top Technical Telemetry Bar */}
            <div className="flex items-center justify-between px-4 py-2 rounded-xl bg-primary/15 text-[11px] text-primary">
              <div className="flex items-center gap-4">
                <span className="font-bold text-primary">● BITCHORD STUDIO DECK</span>
                <span>SRC: {sourceLabel}</span>
                <span>DSP: {eqEnabled ? `EQ (${eqPreset})` : 'FLAT 24-BIT'}</span>
                <span>PITCH: {pitchSemitones >= 0 ? `+${pitchSemitones}` : pitchSemitones} ST</span>
              </div>
              <div className="flex items-center gap-3">
                <span>POS: {formatTimecode(displayPosition)}</span>
                <span>DUR: {duration ? formatTimecode(duration) : '--:--'}</span>
              </div>
            </div>

            <div className="flex-1 min-h-0 grid grid-cols-12 gap-6 overflow-hidden">
              {/* Left Studio Deck */}
              <div className="col-span-5 flex flex-col justify-between bg-surface-container/[0.72] border border-[var(--glass-edge)] rounded-[14px] p-6 shadow-2xl">
                <div className="flex items-center gap-5">
                  <div className="relative w-36 h-36 rounded-2xl overflow-hidden shrink-0 shadow-lg">
                    {renderArtworkMedia()}
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <span className="text-[10px] px-2 py-0.5 rounded bg-primary/20 text-primary font-bold">
                      MASTER MONITOR
                    </span>
                    <h2 className="text-lg font-black text-on-surface truncate font-sans">
                      {currentTrack.title}
                    </h2>
                    <p className="text-xs text-primary/80 truncate font-sans">
                      {currentTrack.artist}
                    </p>
                    <Suspense fallback={null}>
                      <AudioVisualizer height={30} className="pt-1" />
                    </Suspense>
                  </div>
                </div>

                {/* Tactile Step-Seek & Studio Loop Controls */}
                <div className="grid grid-cols-4 gap-2 my-2">
                  <button
                    onClick={() => void seek(Math.max(0, position - 10))}
                    className="py-2 rounded-xl bg-surface-container-high hover:bg-primary/20 text-primary text-xs font-bold flex items-center justify-center gap-1"
                  >
                    <Rewind size={13} /> -10s
                  </button>
                  <button
                    onClick={() => void seek(Math.min(duration, position + 10))}
                    className="py-2 rounded-xl bg-surface-container-high hover:bg-primary/20 text-primary text-xs font-bold flex items-center justify-center gap-1"
                  >
                    +10s <FastForward size={13} />
                  </button>
                  <button
                    onClick={() => setDspOption({ pitchSemitones: Math.max(-12, pitchSemitones - 1) })}
                    className="py-2 rounded-xl bg-surface-container-high hover:bg-primary/20 text-primary text-xs font-bold"
                  >
                    Pitch -1
                  </button>
                  <button
                    onClick={() => setDspOption({ pitchSemitones: Math.min(12, pitchSemitones + 1) })}
                    className="py-2 rounded-xl bg-surface-container-high hover:bg-primary/20 text-primary text-xs font-bold"
                  >
                    Pitch +1
                  </button>
                </div>

                {renderSeekSlider('text-primary')}
                <div className="flex justify-center">
                  {renderTransportControls('w-14 h-14', 'bg-primary text-on-primary')}
                </div>
                {renderSecondaryPills()}
              </div>

              {/* Right Studio Timecode Lyrics Monitor */}
              <div className="col-span-7 min-h-0 flex flex-col overflow-hidden bg-surface-container/[0.72] border border-[var(--glass-edge)] rounded-[14px] p-5">
                {renderRightDrawerOrLyrics('timecode')}
              </div>
            </div>
          </div>
        )}

        {/* STYLE 4: SIMPMUSIC (Dual Elevated Dark Cards with Tertiary Accent) */}
        {playerStyle === 'simpmusic' && (
          <div className="relative z-10 flex-1 min-h-0 flex items-center justify-center px-8 py-4 overflow-hidden">
            <div className="w-full max-w-6xl h-full grid grid-cols-12 gap-6 overflow-hidden">
              {/* SimpMusic Left Elevated Card */}
              <div className="col-span-5 bg-surface-container/[0.72] border border-[var(--glass-edge)] rounded-[14px] p-6 shadow-2xl flex flex-col justify-between">
                <div className="relative aspect-square max-h-72 mx-auto w-full rounded-2xl overflow-hidden shadow-xl">
                  {renderArtworkMedia()}
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-surface/95 via-surface/55 to-transparent p-4 flex items-end justify-between">
                    <div className="min-w-0 pr-2">
                      <span className="text-[10px] font-black uppercase px-2 py-0.5 rounded bg-tertiary/25 text-tertiary">
                        SIMPMUSIC CARD
                      </span>
                      <h2 className="text-lg font-black text-on-surface truncate mt-1">
                        {currentTrack.title}
                      </h2>
                      <p className="text-xs text-on-surface-variant truncate">{currentTrack.artist}</p>
                    </div>
                    <button
                      onClick={() => toggleLikeCurrent(currentTrack)}
                      className={`p-2.5 rounded-full ${
                        liked ? 'bg-tertiary text-surface' : 'bg-surface-container-highest text-on-surface'
                      }`}
                    >
                      <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
                    </button>
                  </div>
                </div>

                <div className="space-y-3 pt-2">
                  {renderSeekSlider('text-tertiary')}
                  <div className="flex justify-center">
                    {renderTransportControls('w-14 h-14', 'bg-tertiary text-surface')}
                  </div>
                  {renderSecondaryPills()}
                </div>
              </div>

              {/* SimpMusic Right Tinted Lyrics Card */}
              <div className="col-span-7 min-h-0 flex flex-col overflow-hidden bg-surface-container/[0.72] backdrop-blur-xl border border-[var(--glass-edge)] rounded-[14px] p-6 shadow-2xl">
                {renderRightDrawerOrLyrics('card')}
              </div>
            </div>
          </div>
        )}

        {/* STYLE 5: SPATIALFLOW (3D Perspective Floating Artwork + Z-Space Lyrics) */}
        {playerStyle === 'spatialflow' && (
          <div className="relative z-10 flex-1 min-h-0 flex items-center px-10 py-4 gap-10 overflow-hidden">
            {/* Left 3D Perspective Floating Stage */}
            <div className="flex-1 max-w-[460px] flex flex-col items-center justify-center gap-6">
              <div style={{ perspective: '1100px' }} className="relative py-2">
                <motion.div
                  animate={{
                    rotateY: reducedMotion ? 0 : isPlaying ? 16 : 6,
                    rotateX: !reducedMotion && isPlaying ? -6 : 0,
                    scale: reducedMotion ? 1 : coverCompressed ? 0.88 : 1.02,
                  }}
                  transition={panelTransition}
                  className="w-72 h-72 rounded-[14px] overflow-hidden shadow-[0_30px_70px_rgba(0,0,0,0.75)] relative"
                >
                  {renderArtworkMedia()}
                </motion.div>
              </div>

              <div className="w-full bg-surface-container/[0.72] backdrop-blur-xl border border-[var(--glass-edge)] rounded-[14px] p-5 space-y-3 shadow-2xl">
                <div className="flex items-center justify-between">
                  <div className="min-w-0">
                    <span className="text-[10px] font-black uppercase tracking-widest text-primary">
                      SPATIAL 3D DEPTH STAGE
                    </span>
                    <h2 className="text-xl font-black text-on-surface truncate">
                      {currentTrack.title}
                    </h2>
                    <p className="text-xs text-on-surface-variant truncate">{currentTrack.artist}</p>
                  </div>
                  <button
                    onClick={() => toggleLikeCurrent(currentTrack)}
                    className={`p-2.5 rounded-full ${
                      liked ? 'bg-primary/20 text-primary' : 'bg-surface-container-highest text-on-surface'
                    }`}
                  >
                    <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
                  </button>
                </div>
                {renderSeekSlider()}
                <div className="flex justify-center">{renderTransportControls('w-14 h-14')}</div>
              </div>
            </div>

            {/* Right 3D Tilted Plane Lyrics */}
            <div
              style={{ perspective: '1200px' }}
              className="flex-1 h-full min-h-0 flex flex-col overflow-hidden"
            >
              <div
                style={{ transform: 'rotateY(-8deg)' }}
                className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface-container/[0.64] backdrop-blur-xl border border-[var(--glass-edge)] rounded-[14px] p-6 shadow-2xl"
              >
                {renderRightDrawerOrLyrics('spatial_3d')}
              </div>
            </div>
          </div>
        )}

        {/* STYLE 6: TIKTOK RAIL (Vertical 9:16 Feed Frame + Right Action Rail) */}
        {playerStyle === 'tiktok' && (
          <div className="relative z-10 flex-1 min-h-0 flex items-center justify-center gap-6 px-6 py-3 overflow-hidden">
            {/* Vertical 9:16 Cinema Card */}
            <div className="relative w-[390px] h-full max-h-[760px] rounded-[14px] overflow-hidden shadow-2xl bg-surface border border-[var(--glass-edge)] flex flex-col justify-between">
              <div className="absolute inset-0">{renderArtworkMedia()}</div>
              <div className="absolute inset-0 bg-gradient-to-b from-surface/40 via-surface/25 to-surface/90" />

              {/* Top pill inside TikTok frame */}
              <div className="relative z-10 flex items-center justify-between p-4">
                <span className="text-[11px] font-black uppercase tracking-wider px-3 py-1 rounded-full bg-surface/75 backdrop-blur-md text-on-surface">
                  For You • Audio Feed
                </span>
                <span className="text-[11px] font-bold px-2.5 py-1 rounded-full bg-primary/80 text-on-primary">
                  {sourceLabel}
                </span>
              </div>

              {/* Center-Lower Live Karaoke Caption Overlay */}
              <div className="relative z-10 px-5 my-auto text-center space-y-2">
                {lyrics.length > 0 && (
                  <div className="bg-surface/70 backdrop-blur-md rounded-[14px] border border-[var(--glass-edge)] p-4">
                    <p className="text-lg font-black text-on-surface drop-shadow">
                      {lyrics[activeIndex]?.text || currentTrack.title}
                    </p>
                    {activeIndex + 1 < lyrics.length && (
                      <p className="text-xs font-semibold text-on-surface-variant mt-1">
                        {lyrics[activeIndex + 1]?.text}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {/* Bottom Track Handle + Transport */}
              <div className="relative z-10 p-5 space-y-3">
                <div>
                  <p className="text-sm font-black text-on-surface">@{currentTrack.artist}</p>
                  <h2 className="text-lg font-bold text-on-surface truncate">{currentTrack.title}</h2>
                </div>
                {renderSeekSlider('text-primary seek-bar-compact')}
                <div className="flex justify-center">
                  {renderTransportControls('w-12 h-12', 'bg-primary text-on-primary')}
                </div>
              </div>
            </div>

            {/* Right Action Rail (TikTok Style Buttons) */}
            <div className="flex flex-col items-center gap-4 bg-surface-container/70 backdrop-blur-xl p-3 rounded-full">
              <button
                onClick={() => toggleLikeCurrent(currentTrack)}
                className={`w-12 h-12 rounded-full flex flex-col items-center justify-center transition ${
                  liked ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface'
                }`}
                title="Add to liked songs"
              >
                <Heart size={20} fill={liked ? 'currentColor' : 'none'} />
              </button>
              <button
                onClick={() => setSourceSwitcherTrack(currentTrack)}
                className="w-12 h-12 rounded-full bg-surface-container-highest hover:bg-primary hover:text-on-primary flex items-center justify-center"
                title="Select audio source"
              >
                <ArrowLeftRight size={18} />
              </button>
              <button
                onClick={() => setShowShareModal(true)}
                className="w-12 h-12 rounded-full bg-surface-container-highest hover:bg-primary hover:text-on-primary flex items-center justify-center"
                title="Create lyrics card"
              >
                <Share2 size={18} />
              </button>
              <button
                onClick={handleDownload}
                className="w-12 h-12 rounded-full bg-surface-container-highest hover:bg-primary hover:text-on-primary flex items-center justify-center"
                title="Download for offline listening"
              >
                <Download size={18} />
              </button>
              <div
                className={`w-12 h-12 rounded-full overflow-hidden   ${
                  isPlaying ? 'animate-spin' : ''
                }`}
                style={{ animationDuration: '6s' }}
              >
                {renderArtworkMedia()}
              </div>
            </div>
          </div>
        )}

        {/* STYLE 7 & 8: FLAMINGO (Apple Music Blurred Waterfall) & CLASSIC (Hi-Fi Vinyl Split) */}
        {(playerStyle === 'flamingo' || playerStyle === 'classic') && (
          <div className="relative z-10 flex flex-1 min-h-0 overflow-hidden px-8 py-3 gap-8">
            <div className="flex flex-col items-center justify-center gap-5 flex-1 min-w-[300px] max-w-[460px]">
              {/* Cover Art (+ Spinning Vinyl Disc behind sleeve in Classic mode) */}
              <div className="relative flex items-center justify-center">
                {playerStyle === 'classic' && (
                  <div
                    className={`w-64 h-64 rounded-full bg-gradient-to-tr from-zinc-950 via-zinc-800 to-zinc-900   shadow-2xl absolute -right-14 flex items-center justify-center ${
                      isPlaying ? 'animate-spin' : ''
                    }`}
                    style={{ animationDuration: '5s' }}
                  >
                    <div className="w-20 h-20 rounded-full overflow-hidden  ">
                      {renderArtworkMedia('w-full h-full object-cover', true)}
                    </div>
                  </div>
                )}

                <motion.div
                  animate={{
                    scale: !reducedMotion && coverCompressed ? 0.85 : 1,
                    borderRadius: coverCompressed ? '36px' : '24px',
                  }}
                  transition={panelTransition}
                  className="relative z-10 w-72 h-72 overflow-hidden shadow-2xl  "
                >
                  {renderArtworkMedia()}
                  <div className="absolute inset-0 bg-gradient-to-tr from-black/25 via-transparent to-white/10 pointer-events-none" />
                </motion.div>
              </div>

              <div className="w-full flex items-center justify-between gap-3 px-2">
                <div className="min-w-0 flex-1">
                  <h2 className="text-xl font-black text-on-surface truncate">
                    {currentTrack.title}
                  </h2>
                  <p className="text-sm text-on-surface-variant font-medium truncate mt-0.5">
                    {currentTrack.artist}
                    {currentTrack.album ? ` • ${currentTrack.album}` : ''}
                  </p>
                </div>
                <motion.button
                  whileTap={press}
                  transition={controlTransition}
                  onClick={() => toggleLikeCurrent(currentTrack)}
                  className={`p-2.5 rounded-full transition-colors ${
                    liked
                      ? 'bg-primary/20 text-primary'
                      : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  <Heart size={20} fill={liked ? 'currentColor' : 'none'} />
                </motion.button>
              </div>

              <div className="w-full px-1">{renderSeekSlider()}</div>
              {renderTransportControls()}
              {renderSecondaryPills()}

              {downloadMsg && downloadState !== 'idle' && (
                <p
                  className={`text-[11px] font-medium truncate max-w-md ${
                    downloadState === 'error' ? 'text-error' : 'text-primary/90'
                  }`}
                  title={downloadMsg}
                >
                  {downloadMsg}
                </p>
              )}

              <Suspense fallback={null}>
                <AudioVisualizer height={38} className="mt-1 opacity-85" />
              </Suspense>
            </div>

            <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-surface-container/[0.64] backdrop-blur-xl border border-[var(--glass-edge)] rounded-[14px] p-5">
              {renderRightDrawerOrLyrics(playerStyle === 'flamingo' ? 'apple_blur' : 'default')}
            </div>
          </div>
        )}

        {/* Lyrics share card dialog */}
        {showShareModal && (
          <div
            onClick={() => setShowShareModal(false)}
            className="fixed inset-0 z-50 bg-surface/75 backdrop-blur-md flex items-center justify-center p-6"
          >
            <div
              ref={shareModalRef}
              role="dialog"
              aria-modal="true"
              aria-label="Lyrics Card"
              onClick={(e) => e.stopPropagation()}
              className="glass-overlay max-w-lg w-full p-6 space-y-5"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-on-surface">Lyrics Card</h3>
                  <p className="text-xs text-on-surface-variant">
                    Select up to 4 lines for your card.
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setShowShareModal(false)}
                  className="p-1.5 rounded-full hover:bg-surface-container-highest"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="max-h-64 overflow-y-auto space-y-1.5 pr-1">
                {lyrics.map((l, idx) => {
                  const selected = selectedShareLines.includes(idx);
                  return (
                    <button
                      key={idx}
                      onClick={() => {
                        if (selected) {
                          setSelectedShareLines(selectedShareLines.filter((i) => i !== idx));
                        } else if (selectedShareLines.length < 4) {
                          setSelectedShareLines([...selectedShareLines, idx]);
                        }
                      }}
                      className={`w-full text-left px-3.5 py-2 rounded-xl text-sm font-medium transition-all ${
                        selected
                          ? 'bg-primary text-on-primary font-bold'
                          : 'bg-surface-container text-on-surface-variant hover:text-on-surface'
                      }`}
                    >
                      {l.text}
                    </button>
                  );
                })}
              </div>

              <div className="flex justify-end gap-2">
                <button
                  onClick={() => setShowShareModal(false)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-surface-container text-on-surface-variant"
                >
                  Cancel
                </button>
                <button
                  onClick={exportLyricsShareCardPng}
                  className="px-5 py-2 rounded-xl text-xs font-bold bg-primary text-on-primary shadow-lg shadow-primary/25"
                >
                  Download PNG
                </button>
              </div>
            </div>
          </div>
        )}
      </motion.div>

  );
}
