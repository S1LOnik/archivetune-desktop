/**
 * Pure helpers for resolving active Connect remote playback state and
 * deduplicating paired/online Connect device entries across Main, Renderer,
 * and unit tests.
 */

import type {
  ConnectDeviceInfo,
  ConnectServerStatus,
  ConnectTrack,
  PlaybackState,
  RepeatMode as ConnectRepeatMode,
  TrackSource,
} from './connectProtocol';

export type LocalRepeatMode = 'none' | 'one' | 'all';

export interface DisplayTrackLike {
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  duration: number;
  source: TrackSource;
  path?: string;
  spotifyUri?: string;
  isrc?: string;
}

export interface ResolveConnectPlaybackInput<TLocal extends DisplayTrackLike = DisplayTrackLike> {
  connectStatus: ConnectServerStatus | null | undefined;
  localTrack: TLocal | null;
  localIsPlaying: boolean;
  localDurationSec: number;
  localVolume?: number;
  localShuffle?: boolean;
  localRepeat?: LocalRepeatMode;
}

export interface ResolvedConnectPlayback<TLocal extends DisplayTrackLike = DisplayTrackLike> {
  isRemoteControl: boolean;
  localDeviceId: string | null;
  targetDeviceId: string | null;
  remoteDevice: ConnectDeviceInfo | null;
  remoteState: PlaybackState | null;
  displayTrack: TLocal | DisplayTrackLike | null;
  isPlaying: boolean;
  durationSec: number;
  volume: number;
  shuffle: boolean;
  repeat: LocalRepeatMode;
  queue: Array<TLocal | DisplayTrackLike>;
  currentIndex: number;
}

/** Normalize Connect wire RepeatMode ('off'|'one'|'all') into local player RepeatMode. */
export function connectRepeatToLocal(mode: ConnectRepeatMode | undefined): LocalRepeatMode {
  if (mode === 'one' || mode === 'all') return mode;
  return 'none';
}

/** Convert a wire ConnectTrack into the renderer's Track shape. */
export function formatConnectTrackToDisplay(track: ConnectTrack): DisplayTrackLike {
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album ?? undefined,
    thumbnail: track.thumbnailUrl ?? undefined,
    duration: Math.max(0, Math.round(track.durationMs / 1000)),
    source: track.source,
  };
}

function deviceRank(device: ConnectDeviceInfo, activeDeviceId?: string | null): number {
  const isActive = device.deviceId === activeDeviceId || device.isActive ? 1 : 0;
  const isOnline = device.isOnline ? 1 : 0;
  return isActive * 4 + isOnline * 2;
}

function pickPreferredDevice(
  a: ConnectDeviceInfo,
  b: ConnectDeviceInfo,
  activeDeviceId?: string | null
): ConnectDeviceInfo {
  const rankA = deviceRank(a, activeDeviceId);
  const rankB = deviceRank(b, activeDeviceId);
  if (rankA !== rankB) {
    return rankB > rankA ? b : a;
  }
  return (b.lastSeenAtMs ?? 0) > (a.lastSeenAtMs ?? 0) ? b : a;
}

/**
 * Deduplicate Connect devices by identity so stale offline entries with the
 * same platform and device name never clutter the device switcher when a newer
 * session (or online instance) exists.
 */
export function deduplicateConnectDevices(
  devices: readonly ConnectDeviceInfo[],
  activeDeviceId?: string | null
): ConnectDeviceInfo[] {
  const keyOrder: string[] = [];
  const chosenByKey = new Map<string, ConnectDeviceInfo>();
  const keyByDeviceId = new Map<string, string>();

  for (const device of devices) {
    const normalizedName = device.deviceName.trim().toLowerCase();
    const identityKey = normalizedName
      ? `${device.platform}:${normalizedName}`
      : `id:${device.deviceId}`;

    const existingKeyForId = keyByDeviceId.get(device.deviceId);
    const effectiveKey = existingKeyForId ?? identityKey;
    keyByDeviceId.set(device.deviceId, effectiveKey);

    const existing = chosenByKey.get(effectiveKey);
    if (!existing) {
      keyOrder.push(effectiveKey);
      chosenByKey.set(effectiveKey, device);
      continue;
    }

    chosenByKey.set(effectiveKey, pickPreferredDevice(existing, device, activeDeviceId));
  }

  return keyOrder
    .map((key) => chosenByKey.get(key))
    .filter((device): device is ConnectDeviceInfo => Boolean(device));
}

function findActivePlayingRemoteDevice(
  devices: readonly ConnectDeviceInfo[],
  states: Record<string, PlaybackState>,
  localDeviceId: string | null
): { device: ConnectDeviceInfo | null; state: PlaybackState } | null {
  const deviceById = new Map(devices.map((d) => [d.deviceId, d]));

  for (const device of devices) {
    if (device.deviceId === localDeviceId || !device.isOnline) continue;
    const state = states[device.deviceId];
    if (state?.isPlaying && state.currentTrack) {
      return { device, state };
    }
  }

  for (const state of Object.values(states)) {
    if (!state || state.deviceId === localDeviceId) continue;
    const dev = deviceById.get(state.deviceId);
    if (dev?.isOnline && state.isPlaying && state.currentTrack) {
      return { device: dev, state };
    }
  }

  return null;
}

/**
 * Resolve the single source-of-truth playback state displayed by both MiniPlayer
 * and expanded NowPlayingOverlay so expanding/minimizing never diverges.
 */
export function resolveConnectPlaybackDisplay<TLocal extends DisplayTrackLike>(
  input: ResolveConnectPlaybackInput<TLocal>
): ResolvedConnectPlayback<TLocal> {
  const {
    connectStatus,
    localTrack,
    localIsPlaying,
    localDurationSec,
    localVolume = 1,
    localShuffle = false,
    localRepeat = 'none',
  } = input;

  const localDeviceId = connectStatus?.deviceId ?? null;
  const activeDeviceId = connectStatus?.activeDeviceId ?? localDeviceId;
  const dedupedDevices = deduplicateConnectDevices(connectStatus?.devices ?? [], activeDeviceId);
  const states = connectStatus?.states ?? {};

  const isDesignatedRemoteActive = Boolean(
    activeDeviceId && localDeviceId && activeDeviceId !== localDeviceId
  );

  let targetDeviceId: string | null = null;
  let remoteDevice: ConnectDeviceInfo | null = null;
  let remoteState: PlaybackState | null = null;

  if (isDesignatedRemoteActive && activeDeviceId) {
    const matchedDevice = dedupedDevices.find((d) => d.deviceId === activeDeviceId) ?? null;
    const matchedState = states[activeDeviceId] ?? null;
    if (matchedDevice?.isOnline && matchedState?.currentTrack) {
      targetDeviceId = activeDeviceId;
      remoteDevice = matchedDevice;
      remoteState = matchedState;
    }
  }

  // If desktop is idle/paused while an online remote Connect device is actively
  // playing (for example during handoff race or before activeDeviceId settles),
  // mirror that remote playback consistently across bar & fullscreen views.
  if (!targetDeviceId && !localIsPlaying) {
    const playingRemote = findActivePlayingRemoteDevice(dedupedDevices, states, localDeviceId);
    if (playingRemote) {
      targetDeviceId = playingRemote.state.deviceId;
      remoteDevice = playingRemote.device;
      remoteState = playingRemote.state;
    }
  }

  const isRemoteControl = Boolean(targetDeviceId && remoteState);
  if (isRemoteControl && remoteState && remoteState.currentTrack) {
    const remoteQueue = (remoteState.queue ?? []).map(formatConnectTrackToDisplay);
    return {
      isRemoteControl: true,
      localDeviceId,
      targetDeviceId,
      remoteDevice,
      remoteState,
      displayTrack: formatConnectTrackToDisplay(remoteState.currentTrack),
      isPlaying: remoteState.isPlaying,
      durationSec: Math.max(0, remoteState.currentTrack.durationMs / 1000),
      volume: typeof remoteState.volume === 'number' ? remoteState.volume : localVolume,
      shuffle: Boolean(remoteState.shuffle),
      repeat: connectRepeatToLocal(remoteState.repeatMode),
      queue: remoteQueue,
      currentIndex: remoteState.currentIndex ?? 0,
    };
  }

  return {
    isRemoteControl,
    localDeviceId,
    targetDeviceId,
    remoteDevice,
    remoteState,
    displayTrack: localTrack,
    isPlaying: isRemoteControl && remoteState ? remoteState.isPlaying : localIsPlaying,
    durationSec: localDurationSec,
    volume: isRemoteControl && remoteState ? remoteState.volume : localVolume,
    shuffle: isRemoteControl && remoteState ? Boolean(remoteState.shuffle) : localShuffle,
    repeat: isRemoteControl && remoteState ? connectRepeatToLocal(remoteState.repeatMode) : localRepeat,
    queue: [],
    currentIndex: 0,
  };
}
