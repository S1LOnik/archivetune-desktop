import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createTrailingDebounce } from '../../shared/playerHelpers';
import {
  LocalRepeatMode,
  resolveConnectPlaybackDisplay,
} from '../../shared/connectDisplay';
import { RepeatMode as ConnectRepeatMode } from '../../shared/connectProtocol';
import { Track, usePlayerStore } from '../store';
import { computeEffectivePositionMs, useConnectStore } from '../store/connectStore';
import { usePlayer } from './usePlayer';

function localRepeatToConnect(mode: LocalRepeatMode): ConnectRepeatMode {
  if (mode === 'one' || mode === 'all') return mode;
  return 'off';
}

/**
 * Single source of truth for playback display, live Connect remote position
 * interpolation, and transport/seek/volume/queue routing across MiniPlayer and
 * NowPlayingOverlay.
 */
export function useEffectivePlayback() {
  const playerStore = usePlayerStore();
  const connectStatus = useConnectStore((s) => s.status);
  const {
    pause,
    resume,
    retryCurrentTrack,
    seek,
    skipNext,
    skipPrev,
  } = usePlayer();

  const resolved = useMemo(
    () =>
      resolveConnectPlaybackDisplay({
        connectStatus,
        localTrack: playerStore.currentTrack,
        localIsPlaying: playerStore.isPlaying,
        localDurationSec: playerStore.duration,
        localVolume: playerStore.volume,
        localShuffle: playerStore.shuffle,
        localRepeat: playerStore.repeat,
      }),
    [
      connectStatus,
      playerStore.currentTrack,
      playerStore.isPlaying,
      playerStore.duration,
      playerStore.volume,
      playerStore.shuffle,
      playerStore.repeat,
    ]
  );

  const { isRemoteControl, localDeviceId, targetDeviceId, remoteDevice, remoteState } = resolved;

  const [remotePosSec, setRemotePosSec] = useState(0);
  const [scrubPosition, setScrubPosition] = useState<number | null>(null);
  const [draggingVolume, setDraggingVolume] = useState<number | null>(null);

  useEffect(() => {
    if (!isRemoteControl || !remoteState) {
      setScrubPosition(null);
      setDraggingVolume(null);
      return;
    }
    const update = () => {
      setRemotePosSec(computeEffectivePositionMs(remoteState) / 1000);
    };
    update();
    if (!remoteState.isPlaying) return;
    const timer = setInterval(update, 250);
    return () => clearInterval(timer);
  }, [isRemoteControl, remoteState]);

  const debouncedRemoteSeekRef = useRef(
    createTrailingDebounce(150, (deviceId: string, sec: number) => {
      void window.electronAPI?.connect?.sendCommand(deviceId, 'seek', Math.round(sec * 1000));
    })
  );

  const debouncedRemoteVolumeRef = useRef(
    createTrailingDebounce(120, (deviceId: string, vol: number) => {
      void window.electronAPI?.connect?.sendCommand(deviceId, 'set_volume', vol);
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

  const previewSeek = useCallback(
    (sec: number | null) => {
      setScrubPosition(sec);
      if (sec !== null && isRemoteControl && targetDeviceId) {
        setRemotePosSec(sec);
        debouncedRemoteSeekRef.current.call(targetDeviceId, sec);
      }
    },
    [isRemoteControl, targetDeviceId]
  );

  const commitSeek = useCallback(
    async (sec: number): Promise<void> => {
      setScrubPosition(null);
      if (isRemoteControl && targetDeviceId) {
        debouncedRemoteSeekRef.current.cancel();
        setRemotePosSec(sec);
        await window.electronAPI?.connect?.sendCommand(targetDeviceId, 'seek', Math.round(sec * 1000));
        return;
      }
      await seek(sec);
    },
    [seek, isRemoteControl, targetDeviceId]
  );

  const handleVolumeChange = useCallback(
    (vol: number) => {
      setDraggingVolume(vol);
      if (isRemoteControl && targetDeviceId) {
        debouncedRemoteVolumeRef.current.call(targetDeviceId, vol);
        return;
      }
      playerStore.setVolume(vol);
      void window.electronAPI?.player.setVolume(vol);
    },
    [isRemoteControl, targetDeviceId, playerStore]
  );

  const commitVolume = useCallback(
    (vol: number) => {
      setDraggingVolume(null);
      if (isRemoteControl && targetDeviceId) {
        debouncedRemoteVolumeRef.current.cancel();
        void window.electronAPI?.connect?.sendCommand(targetDeviceId, 'set_volume', vol);
        return;
      }
      playerStore.setVolume(vol);
      void window.electronAPI?.player.setVolume(vol);
    },
    [isRemoteControl, targetDeviceId, playerStore]
  );

  const togglePlay = useCallback(() => {
    if (isRemoteControl && targetDeviceId) {
      void window.electronAPI?.connect?.sendCommand(targetDeviceId, 'toggle_play');
      return;
    }
    if (playerStore.loading) return;
    if (playerStore.playbackError) void retryCurrentTrack();
    else void (playerStore.isPlaying ? pause() : resume());
  }, [
    isRemoteControl,
    targetDeviceId,
    playerStore.loading,
    playerStore.playbackError,
    playerStore.isPlaying,
    retryCurrentTrack,
    pause,
    resume,
  ]);

  const handleSkipPrev = useCallback(() => {
    if (isRemoteControl && targetDeviceId) {
      void window.electronAPI?.connect?.sendCommand(targetDeviceId, 'previous');
      return;
    }
    void skipPrev();
  }, [isRemoteControl, targetDeviceId, skipPrev]);

  const handleSkipNext = useCallback(() => {
    if (isRemoteControl && targetDeviceId) {
      void window.electronAPI?.connect?.sendCommand(targetDeviceId, 'next');
      return;
    }
    void skipNext();
  }, [isRemoteControl, targetDeviceId, skipNext]);

  const handleToggleShuffle = useCallback(() => {
    if (isRemoteControl && targetDeviceId) {
      void window.electronAPI?.connect?.sendCommand(targetDeviceId, 'set_shuffle', !resolved.shuffle);
      return;
    }
    playerStore.toggleShuffle();
  }, [isRemoteControl, targetDeviceId, resolved.shuffle, playerStore]);

  const cycleRepeat = useCallback(() => {
    const modes: LocalRepeatMode[] = ['none', 'all', 'one'];
    const idx = modes.indexOf(resolved.repeat);
    const nextMode = modes[(idx + 1) % modes.length];
    if (isRemoteControl && targetDeviceId) {
      void window.electronAPI?.connect?.sendCommand(
        targetDeviceId,
        'set_repeat',
        localRepeatToConnect(nextMode)
      );
      return;
    }
    playerStore.setRepeat(nextMode);
  }, [isRemoteControl, targetDeviceId, resolved.repeat, playerStore]);

  const jumpToQueueIndex = useCallback(
    (idx: number) => {
      if (isRemoteControl && targetDeviceId) {
        void window.electronAPI?.connect?.sendCommand(targetDeviceId, 'jump_to_index', idx);
        return;
      }
      const track = playerStore.queue[idx];
      if (!track) return;
      usePlayerStore.setState({ queueIndex: idx });
      void usePlayerStore.getState().setCurrentTrack(track);
    },
    [isRemoteControl, targetDeviceId, playerStore.queue]
  );

  const transferToPc = useCallback(() => {
    if (!localDeviceId) return;
    void window.electronAPI?.connect?.transferPlayback(localDeviceId, true);
  }, [localDeviceId]);

  const effectiveTrack = (resolved.displayTrack as Track | null) ?? null;
  const effectiveIsPlaying = resolved.isPlaying;
  const effectiveDuration = resolved.durationSec;
  const displayPosition = scrubPosition ?? (isRemoteControl && remoteState ? remotePosSec : playerStore.position);
  const effectiveVolume = draggingVolume ?? resolved.volume;
  const effectiveQueue = (isRemoteControl ? resolved.queue : playerStore.queue) as Track[];
  const effectiveQueueIndex = isRemoteControl ? resolved.currentIndex : playerStore.queueIndex;

  return {
    connectStatus,
    isRemoteControl,
    localDeviceId,
    targetDeviceId,
    remoteDevice,
    remoteState,
    effectiveTrack,
    effectiveIsPlaying,
    effectiveDuration,
    displayPosition,
    effectiveVolume,
    effectiveShuffle: resolved.shuffle,
    effectiveRepeat: resolved.repeat,
    effectiveQueue,
    effectiveQueueIndex,
    scrubPosition,
    previewSeek,
    commitSeek,
    handleVolumeChange,
    commitVolume,
    togglePlay,
    skipPrev: handleSkipPrev,
    skipNext: handleSkipNext,
    toggleShuffle: handleToggleShuffle,
    cycleRepeat,
    jumpToQueueIndex,
    transferToPc,
  };
}
