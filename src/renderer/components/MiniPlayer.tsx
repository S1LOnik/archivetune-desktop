import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  ChevronUp,
  Moon,
  Gauge,
  Download,
  Check,
  Sparkles,
  Smartphone,
} from 'lucide-react';
import { usePlayerStore, useUIStore } from '../store';
import { useConnectStore, computeEffectivePositionMs } from '../store/connectStore';
import { createTrailingDebounce } from '../../shared/playerHelpers';
import { usePlayer } from '../lib/usePlayer';
import VisualizerCanvas from './VisualizerCanvas';
import ConnectDevicePopover from './ConnectDevicePopover';

function formatTime(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function MiniPlayer() {
  const {
    currentTrack,
    isPlaying,
    position,
    duration,
    volume,
    sleepTimer,
    speed,
    normalization,
  } = usePlayerStore();

  const { pause, resume, seek, skipNext, skipPrev, downloadCurrentTrack } = usePlayer();
  const { setShowNowPlaying } = useUIStore();
  const connectStatus = useConnectStore((s) => s.status);
  const [downloading, setDownloading] = useState(false);
  const [downloadDone, setDownloadDone] = useState(false);
  const [remotePosSec, setRemotePosSec] = useState(0);
  const [draggingSeek, setDraggingSeek] = useState<number | null>(null);
  const [draggingVolume, setDraggingVolume] = useState<number | null>(null);

  const localDeviceId = connectStatus?.deviceId ?? null;
  const activeDeviceId = connectStatus?.activeDeviceId ?? localDeviceId;
  const activeDevice = connectStatus?.devices.find((d) => d.deviceId === activeDeviceId);
  const isRemoteControl = Boolean(
    activeDeviceId && localDeviceId && activeDeviceId !== localDeviceId && activeDevice?.isOnline
  );
  const remoteState = isRemoteControl && activeDeviceId ? connectStatus?.states?.[activeDeviceId] : undefined;

  useEffect(() => {
    if (!isRemoteControl || !remoteState) return;
    const update = () => {
      setRemotePosSec(computeEffectivePositionMs(remoteState) / 1000);
    };
    update();
    if (!remoteState.isPlaying) return;
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [isRemoteControl, remoteState]);

  const effectiveTrack = isRemoteControl && remoteState?.currentTrack
    ? {
        id: remoteState.currentTrack.id,
        title: remoteState.currentTrack.title,
        artist: remoteState.currentTrack.artist,
        thumbnail: remoteState.currentTrack.thumbnailUrl ?? undefined,
      }
    : currentTrack;

  const effectiveIsPlaying = isRemoteControl && remoteState ? remoteState.isPlaying : isPlaying;
  const effectivePosition = draggingSeek ?? (isRemoteControl && remoteState ? remotePosSec : position);
  const effectiveDuration =
    isRemoteControl && remoteState?.currentTrack
      ? remoteState.currentTrack.durationMs / 1000
      : duration;
  const effectiveVolume = draggingVolume ?? (isRemoteControl && remoteState ? remoteState.volume : volume);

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

  const commitSeek = useCallback(
    (sec: number) => {
      setDraggingSeek(null);
      if (isRemoteControl && activeDeviceId) {
        debouncedRemoteSeekRef.current.cancel();
        setRemotePosSec(sec);
        window.electronAPI?.connect?.sendCommand(activeDeviceId, 'seek', Math.round(sec * 1000));
        return;
      }
      seek(sec);
    },
    [seek, isRemoteControl, activeDeviceId]
  );

  const handleSeek = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const sec = parseFloat(e.target.value);
      setDraggingSeek(sec);
      if (isRemoteControl && activeDeviceId) {
        setRemotePosSec(sec);
        debouncedRemoteSeekRef.current.call(activeDeviceId, sec);
        return;
      }
      seek(sec);
    },
    [seek, isRemoteControl, activeDeviceId]
  );

  const commitVolume = useCallback(
    async (vol: number) => {
      setDraggingVolume(null);
      if (isRemoteControl && activeDeviceId) {
        debouncedRemoteVolumeRef.current.cancel();
        await window.electronAPI?.connect?.sendCommand(activeDeviceId, 'set_volume', vol);
        return;
      }
      usePlayerStore.getState().setVolume(vol);
      await window.electronAPI?.player.setVolume(vol);
    },
    [isRemoteControl, activeDeviceId]
  );

  const handleVolume = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const vol = parseFloat(e.target.value);
      setDraggingVolume(vol);
      if (isRemoteControl && activeDeviceId) {
        debouncedRemoteVolumeRef.current.call(activeDeviceId, vol);
        return;
      }
      usePlayerStore.getState().setVolume(vol);
      await window.electronAPI?.player.setVolume(vol);
    },
    [isRemoteControl, activeDeviceId]
  );

  const handleTogglePlay = useCallback(() => {
    if (isRemoteControl && activeDeviceId) {
      window.electronAPI?.connect?.sendCommand(activeDeviceId, 'toggle_play');
      return;
    }
    if (isPlaying) pause();
    else resume();
  }, [isRemoteControl, activeDeviceId, isPlaying, pause, resume]);

  const handleSkipPrev = useCallback(() => {
    if (isRemoteControl && activeDeviceId) {
      window.electronAPI?.connect?.sendCommand(activeDeviceId, 'previous');
      return;
    }
    skipPrev();
  }, [isRemoteControl, activeDeviceId, skipPrev]);

  const handleSkipNext = useCallback(() => {
    if (isRemoteControl && activeDeviceId) {
      window.electronAPI?.connect?.sendCommand(activeDeviceId, 'next');
      return;
    }
    skipNext();
  }, [isRemoteControl, activeDeviceId, skipNext]);

  const handleTransferToPc = useCallback(() => {
    if (!localDeviceId) return;
    window.electronAPI?.connect?.transferPlayback(localDeviceId, true);
  }, [localDeviceId]);

  const handleQuickDownload = async () => {
    if (downloading || !currentTrack) return;
    setDownloading(true);
    const res = await downloadCurrentTrack();
    setDownloading(false);
    if (res?.ok) {
      setDownloadDone(true);
      setTimeout(() => setDownloadDone(false), 3000);
    }
  };

  if (!effectiveTrack) return null;

  const progress = effectiveDuration > 0 ? (effectivePosition / effectiveDuration) * 100 : 0;

  return (
    <div className="shrink-0 bg-surface-container border-t border-outline-variant select-none">
      {/* Remote Control Mode banner */}
      {isRemoteControl && activeDevice && (
        <div className="flex items-center justify-between px-4 py-1 bg-[#1DB954]/15 border-b border-[#1DB954]/30 text-xs">
          <div className="flex items-center gap-2 text-[#1DB954] font-medium">
            <Smartphone size={13} />
            <span>Воспроизводится на {activeDevice.deviceName}</span>
          </div>
          <button
            onClick={handleTransferToPc}
            className="px-2.5 py-0.5 rounded-full bg-[#1DB954] text-black text-[11px] font-semibold hover:brightness-110 transition-all"
          >
            Перенести на ПК
          </button>
        </div>
      )}

      {/* Progress bar (thin, at top) */}
      <div className="relative h-1 bg-surface-container-high group cursor-pointer">
        <div
          className={`h-full transition-all duration-300 ${isRemoteControl ? 'bg-[#1DB954]' : 'bg-primary'}`}
          style={{ width: `${progress}%` }}
        />
        <input
          type="range"
          min={0}
          max={effectiveDuration || 1}
          step={0.5}
          value={effectivePosition}
          onChange={handleSeek}
          onMouseUp={(e) => commitSeek(parseFloat((e.target as HTMLInputElement).value))}
          onTouchEnd={(e) => commitSeek(parseFloat((e.target as HTMLInputElement).value))}
          className="absolute inset-0 opacity-0 w-full cursor-pointer"
        />
      </div>

      <div className="flex items-center gap-4 px-4 h-16">
        {/* Thumbnail + info */}
        <button
          onClick={() => setShowNowPlaying(true)}
          className="flex items-center gap-3 flex-1 min-w-0 hover:opacity-85 transition-opacity text-left"
        >
          <div className="w-10 h-10 rounded-lg bg-surface-container-high overflow-hidden shrink-0 relative">
            {effectiveTrack.thumbnail ? (
              <img src={effectiveTrack.thumbnail} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-primary">♪</div>
            )}
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-on-surface truncate">{effectiveTrack.title}</p>
            <p className="text-xs text-on-surface-variant truncate">{effectiveTrack.artist}</p>
          </div>
          <ChevronUp size={16} className="text-on-surface-variant shrink-0 ml-1 opacity-70" />
        </button>

        {/* Compact Rust WASM Spectrum */}
        <div className="hidden lg:flex items-center shrink-0">
          <VisualizerCanvas variant="mini" className="w-20 h-7 opacity-85" />
        </div>

        {/* Feature Badges (Sleep Timer, Speed, Normalization) */}
        <div className="hidden md:flex items-center gap-1.5 shrink-0 text-[11px]">
          {sleepTimer !== null && (
            <span
              onClick={() => setShowNowPlaying(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/20 text-primary font-medium cursor-pointer"
              title="Sleep timer active"
            >
              <Moon size={11} />
              {sleepTimer === 'track' ? 'End' : `${sleepTimer}m`}
            </span>
          )}

          {speed !== 1.0 && (
            <span
              onClick={() => setShowNowPlaying(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/20 text-primary font-medium cursor-pointer"
              title="Playback speed"
            >
              <Gauge size={11} />
              {speed}x
            </span>
          )}

          {normalization && (
            <span
              onClick={() => setShowNowPlaying(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/20 text-primary font-medium cursor-pointer"
              title="Normalization active"
            >
              <Sparkles size={11} />
              Norm
            </span>
          )}

          <button
            onClick={handleQuickDownload}
            disabled={downloading}
            className={`p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors ${
              downloadDone ? 'text-[#1DB954]' : ''
            }`}
            title="Download track to ~/Music"
          >
            {downloading ? (
              <div className="w-3.5 h-3.5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            ) : downloadDone ? (
              <Check size={14} />
            ) : (
              <Download size={14} />
            )}
          </button>
        </div>

        {/* Controls */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={handleSkipPrev}
            className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-surface-container-high text-on-surface-variant transition-colors"
          >
            <SkipBack size={18} />
          </button>

          <button
            onClick={handleTogglePlay}
            className={`w-10 h-10 flex items-center justify-center rounded-full hover:opacity-90 shadow-md transition-opacity ${
              isRemoteControl ? 'bg-[#1DB954] text-black' : 'bg-primary text-on-primary'
            }`}
          >
            {effectiveIsPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
          </button>

          <button
            onClick={handleSkipNext}
            className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-surface-container-high text-on-surface-variant transition-colors"
          >
            <SkipForward size={18} />
          </button>
        </div>

        {/* Time */}
        <div className="text-xs text-on-surface-variant shrink-0 w-20 text-right tabular-nums">
          {formatTime(effectivePosition)} / {formatTime(effectiveDuration)}
        </div>

        {/* Connect Device Picker */}
        <ConnectDevicePopover placement="top" />

        {/* Volume */}
        <div className="flex items-center gap-2 shrink-0">
          <Volume2 size={14} className="text-on-surface-variant" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={effectiveVolume}
            onChange={handleVolume}
            onMouseUp={(e) => commitVolume(parseFloat((e.target as HTMLInputElement).value))}
            onTouchEnd={(e) => commitVolume(parseFloat((e.target as HTMLInputElement).value))}
            className="w-20 accent-primary cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}
