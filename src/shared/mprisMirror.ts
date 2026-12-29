import {
  computeEffectivePositionMs,
  type ConnectDeviceInfo,
  type PlaybackState,
  type RemoteAction,
  type RepeatMode,
} from './connectProtocol';

export type MprisLoopStatus = 'None' | 'Track' | 'Playlist';

export function repeatToMprisLoopStatus(repeat: string | null | undefined): MprisLoopStatus {
  if (repeat === 'one') return 'Track';
  if (repeat === 'all') return 'Playlist';
  return 'None';
}

export function mprisLoopStatusToRepeat(loopStatus: MprisLoopStatus): RepeatMode {
  if (loopStatus === 'Track') return 'one';
  if (loopStatus === 'Playlist') return 'all';
  return 'off';
}

export function deriveMprisQueueCapabilities(
  queueLength: number,
  queueIndex: number,
  repeat: string | null | undefined
): { canGoNext: boolean; canGoPrevious: boolean } {
  if (!Number.isFinite(queueLength) || queueLength <= 0) {
    return { canGoNext: false, canGoPrevious: false };
  }
  if (repeat === 'all') {
    return { canGoNext: true, canGoPrevious: true };
  }
  return {
    canGoNext: queueIndex < queueLength - 1,
    canGoPrevious: queueIndex > 0,
  };
}

export interface MprisTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  duration: number;
}

export interface MprisPlaybackState {
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
}

export interface MprisMirrorState {
  mode: 'remote' | 'local';
  activeDeviceId: string | null;
  track: MprisTrack | null;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  remoteState?: PlaybackState;
}

export interface MprisMirrorSnapshot {
  mode: 'remote' | 'local';
  track: MprisTrack | null;
  isPlaying: boolean;
  positionSec: number;
  durationSec: number;
  nowMs: number;
}

export interface MprisMirrorTarget {
  updateTrack: (track: MprisTrack | null, isPlaying: boolean, positionSec: number) => void;
  updatePlayback: (isPlaying: boolean, positionSec: number, durationSec?: number) => void;
  emitSeeked: (positionSec: number) => void;
}

export interface ResolveMprisMirrorInput {
  localDeviceId: string | null | undefined;
  activeDeviceId: string | null | undefined;
  remoteStates: Record<string, PlaybackState> | Map<string, PlaybackState> | null | undefined;
  devices?: ConnectDeviceInfo[] | null;
  localTrack: MprisTrack | null;
  localPlayback: MprisPlaybackState;
  nowMs?: number;
}

export type MprisControlCommand =
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'playPause' }
  | { type: 'stop' }
  | { type: 'next' }
  | { type: 'previous' }
  | { type: 'seekRelative'; offsetSeconds: number }
  | { type: 'setPosition'; positionSeconds: number }
  | { type: 'setVolume'; volume: number }
  | { type: 'setLoopStatus'; loopStatus: MprisLoopStatus }
  | { type: 'setShuffle'; shuffle: boolean };

export type MprisControlDispatch =
  | { target: 'local'; command: string; value?: unknown }
  | { target: 'remote'; deviceId: string; action: RemoteAction; value?: number | boolean | string };

const SEEK_JUMP_THRESHOLD_SEC = 2.0;

function lookupRemoteState(
  remoteStates: Record<string, PlaybackState> | Map<string, PlaybackState> | null | undefined,
  deviceId: string
): PlaybackState | undefined {
  if (!remoteStates) return undefined;
  if (remoteStates instanceof Map) {
    return remoteStates.get(deviceId);
  }
  return remoteStates[deviceId];
}

function isDeviceOnline(devices: ConnectDeviceInfo[] | null | undefined, deviceId: string): boolean {
  if (!devices || devices.length === 0) return true;
  const match = devices.find((d) => d.deviceId === deviceId);
  return match ? match.isOnline : false;
}

function tracksEqual(a: MprisTrack | null, b: MprisTrack | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.artist === b.artist &&
    (a.album ?? '') === (b.album ?? '') &&
    (a.thumbnail ?? '') === (b.thumbnail ?? '')
  );
}

/**
 * Resolves the effective MPRIS track and playback state from Connect + local player state.
 */
export function resolveMprisMirrorState(input: ResolveMprisMirrorInput): MprisMirrorState {
  const {
    localDeviceId,
    activeDeviceId,
    remoteStates,
    devices,
    localTrack,
    localPlayback,
    nowMs = Date.now(),
  } = input;

  if (
    activeDeviceId &&
    localDeviceId &&
    activeDeviceId !== localDeviceId &&
    isDeviceOnline(devices, activeDeviceId)
  ) {
    const remoteState = lookupRemoteState(remoteStates, activeDeviceId);
    const remoteTrack = remoteState?.currentTrack;
    if (remoteState && remoteTrack && (remoteTrack.title || remoteTrack.id)) {
      const durationSec = Math.max(0, (remoteTrack.durationMs || 0) / 1000);
      const track: MprisTrack = {
        id: remoteTrack.id || 'unknown',
        title: remoteTrack.title || 'Unknown Title',
        artist: remoteTrack.artist || 'Unknown Artist',
        album: remoteTrack.album ?? undefined,
        thumbnail: remoteTrack.thumbnailUrl ?? undefined,
        duration: durationSec,
      };
      const positionSec = computeEffectivePositionMs(remoteState, nowMs) / 1000;
      return {
        mode: 'remote',
        activeDeviceId,
        track,
        isPlaying: Boolean(remoteState.isPlaying),
        positionSec,
        durationSec,
        remoteState,
      };
    }
  }

  return {
    mode: 'local',
    activeDeviceId: localDeviceId ?? null,
    track: localTrack,
    isPlaying: localPlayback.isPlaying,
    positionSec: localPlayback.positionSec,
    durationSec: localPlayback.durationSec,
  };
}

/**
 * Applies resolved MPRIS state to an MprisService instance, emitting track,
 * playback status, and Seeked updates only when needed.
 */
export function applyMprisMirrorState(
  mpris: MprisMirrorTarget | null | undefined,
  prev: MprisMirrorSnapshot | null,
  next: MprisMirrorState,
  nowMs = Date.now()
): MprisMirrorSnapshot {
  const trackChanged = !prev || !tracksEqual(prev.track, next.track);

  if (trackChanged) {
    mpris?.updateTrack(next.track, next.isPlaying, next.positionSec);
    mpris?.updatePlayback(next.isPlaying, next.positionSec, next.durationSec);
  } else {
    const elapsedSec = prev.isPlaying ? Math.max(0, (nowMs - prev.nowMs) / 1000) : 0;
    const expectedPosSec = prev.positionSec + elapsedSec;
    const jumped = Math.abs(next.positionSec - expectedPosSec) > SEEK_JUMP_THRESHOLD_SEC;
    const statusChanged = prev.isPlaying !== next.isPlaying;
    const durationChanged = Math.abs(prev.durationSec - next.durationSec) > 0.01;
    const positionChanged = Math.abs(prev.positionSec - next.positionSec) > 0.05;

    if (statusChanged || durationChanged || positionChanged || jumped) {
      mpris?.updatePlayback(next.isPlaying, next.positionSec, next.durationSec);
    }
    if (jumped) {
      mpris?.emitSeeked(next.positionSec);
    }
  }

  return {
    mode: next.mode,
    track: next.track,
    isPlaying: next.isPlaying,
    positionSec: next.positionSec,
    durationSec: next.durationSec,
    nowMs,
  };
}

/**
 * Routes an incoming MPRIS player control command to either the active remote
 * Connect device or the local player.
 */
export function resolveMprisControlDispatch(
  state: MprisMirrorState,
  command: MprisControlCommand,
  nowMs = Date.now()
): MprisControlDispatch {
  if (state.mode === 'remote' && state.activeDeviceId && state.remoteState) {
    const deviceId = state.activeDeviceId;
    const durationMs = state.remoteState.currentTrack?.durationMs || 0;
    const clampMs = (ms: number) =>
      durationMs > 0 ? Math.max(0, Math.min(durationMs, ms)) : Math.max(0, ms);

    switch (command.type) {
      case 'play':
        return { target: 'remote', deviceId, action: 'play' };
      case 'pause':
      case 'stop':
        return { target: 'remote', deviceId, action: 'pause' };
      case 'playPause':
        return { target: 'remote', deviceId, action: 'toggle_play' };
      case 'next':
        return { target: 'remote', deviceId, action: 'next' };
      case 'previous':
        return { target: 'remote', deviceId, action: 'previous' };
      case 'seekRelative': {
        const currentMs = computeEffectivePositionMs(state.remoteState, nowMs);
        const targetMs = clampMs(Math.round(currentMs + command.offsetSeconds * 1000));
        return { target: 'remote', deviceId, action: 'seek', value: targetMs };
      }
      case 'setPosition': {
        const targetMs = clampMs(Math.round(command.positionSeconds * 1000));
        return { target: 'remote', deviceId, action: 'seek', value: targetMs };
      }
      case 'setVolume':
        return {
          target: 'remote',
          deviceId,
          action: 'set_volume',
          value: Math.max(0, Math.min(1, command.volume)),
        };
      case 'setLoopStatus':
        return {
          target: 'remote',
          deviceId,
          action: 'set_repeat',
          value: mprisLoopStatusToRepeat(command.loopStatus),
        };
      case 'setShuffle':
        return {
          target: 'remote',
          deviceId,
          action: 'set_shuffle',
          value: command.shuffle,
        };
    }
  }

  switch (command.type) {
    case 'play':
    case 'pause':
    case 'playPause':
    case 'stop':
    case 'next':
    case 'previous':
      return { target: 'local', command: command.type };
    case 'seekRelative':
      return { target: 'local', command: 'seekRelative', value: command.offsetSeconds };
    case 'setPosition':
      return { target: 'local', command: 'setPosition', value: command.positionSeconds };
    case 'setVolume':
      return { target: 'local', command: 'setVolume', value: command.volume };
    case 'setLoopStatus':
      return { target: 'local', command: 'setRepeat', value: mprisLoopStatusToRepeat(command.loopStatus) };
    case 'setShuffle':
      return { target: 'local', command: 'setShuffle', value: command.shuffle };
  }
}
