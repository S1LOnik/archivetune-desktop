/**
 * ArchiveTune Connect & Unified Listening Stats — Wire Protocol (v1)
 *
 * Shared TypeScript interfaces for Main (HTTP/WS Hub) and Renderer (UI/Player).
 * All timestamps, positions, and durations on the wire are strictly in milliseconds.
 */

export type TrackSource =
  | 'youtube'
  | 'spotify'
  | 'local'
  | 'soundcloud'
  | 'tidal'
  | 'qobuz'
  | 'deezer'
  | 'jiosaavn'
  | 'apple';
export type RepeatMode = 'off' | 'one' | 'all';
export type DevicePlatform = 'desktop' | 'android';

export interface ConnectInfoResponse {
  protocolVersion: 1;
  deviceId: string;
  deviceName: string;
  platform: 'desktop';
  port: number;
  autoTrustLocalNetwork: boolean;
  requiresPin: boolean;
}

export interface PairRequest {
  pin?: string | null;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
}

export interface PairResponse {
  authToken: string;
  serverDeviceId: string;
  serverDeviceName: string;
  protocolVersion: 1;
}

export interface ConnectTrack {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  thumbnailUrl?: string | null;
  durationMs: number;
  source: TrackSource;
}

export interface PlaybackState {
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  isActive: boolean;
  currentTrack: ConnectTrack | null;
  positionMs: number;
  updatedAtMs: number;
  isPlaying: boolean;
  queue: ConnectTrack[];
  currentIndex: number;
  volume: number;
  repeatMode: RepeatMode;
  shuffle: boolean;
}

export interface ConnectDeviceInfo {
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  isOnline: boolean;
  isActive: boolean;
  lastSeenAtMs: number;
}

export interface WsHelloMessage {
  type: 'hello';
  protocolVersion: 1;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  state: PlaybackState;
}

export interface WsWelcomeMessage {
  type: 'welcome';
  protocolVersion: 1;
  serverTimeMs: number;
  activeDeviceId: string | null;
  devices: ConnectDeviceInfo[];
  states: Record<string, PlaybackState>;
}

export interface WsPingMessage {
  type: 'ping';
  clientSentAtMs: number;
}

export interface WsPongMessage {
  type: 'pong';
  clientSentAtMs: number;
  serverTimeMs: number;
}

export interface WsStateUpdateMessage {
  type: 'state_update';
  state: PlaybackState;
}

export interface WsDevicesUpdateMessage {
  type: 'devices_update';
  activeDeviceId: string | null;
  devices: ConnectDeviceInfo[];
}

export type RemoteAction =
  | 'play'
  | 'pause'
  | 'toggle_play'
  | 'next'
  | 'previous'
  | 'seek'
  | 'set_volume'
  | 'set_repeat'
  | 'set_shuffle'
  | 'jump_to_index'
  | 'add_to_queue'
  | 'play_next';

export interface WsCommandMessage {
  type: 'command';
  commandId: string;
  fromDeviceId: string;
  targetDeviceId: string;
  action: RemoteAction;
  value?: number | boolean | string | null;
  track?: ConnectTrack | null;
}

export interface WsTransferRequestMessage {
  type: 'transfer_request' | 'handoff_to_device';
  transferId: string;
  fromDeviceId: string;
  targetDeviceId: string;
  snapshot?: PlaybackState | null;
  playImmediately: boolean;
}

export interface WsPauseForHandoffMessage {
  type: 'pause_for_handoff';
  transferId: string;
  newActiveDeviceId: string;
}

export interface WsAssumePlaybackMessage {
  type: 'assume_playback';
  transferId: string;
  sourceDeviceId: string;
  snapshot: PlaybackState;
  playImmediately: boolean;
}

export interface WsStatsSyncHintMessage {
  type: 'stats_sync_hint';
}

export type WsErrorCode =
  | 'DEVICE_OFFLINE'
  | 'LOCAL_TRACK_UNSUPPORTED'
  | 'TRANSFER_FAILED'
  | 'UNAUTHORIZED';

export interface WsErrorMessage {
  type: 'error';
  code: WsErrorCode;
  message: string;
  refId?: string | null;
}

export type WsWireMessage =
  | WsHelloMessage
  | WsWelcomeMessage
  | WsPingMessage
  | WsPongMessage
  | WsStateUpdateMessage
  | WsDevicesUpdateMessage
  | WsCommandMessage
  | WsTransferRequestMessage
  | WsPauseForHandoffMessage
  | WsAssumePlaybackMessage
  | WsStatsSyncHintMessage
  | WsErrorMessage;

export interface ConnectStatsSongMeta {
  title: string;
  artist: string;
  album?: string | null;
  thumbnailUrl?: string | null;
  durationMs: number;
  source: TrackSource;
}

export interface ConnectStatsEvent {
  eventUuid: string;
  sourceDeviceId: string;
  songId: string;
  timestampMs: number;
  playTimeMs: number;
  updatedAtMs: number;
  songMeta: ConnectStatsSongMeta;
}

export interface DesktopStatsFile {
  schemaVersion: 1;
  deviceId: string;
  events: ConnectStatsEvent[];
  peerCursors: Record<string, number>;
}

export interface StatsSyncRequest {
  deviceId: string;
  sinceServerCursorMs: number;
  limit?: number;
  events: ConnectStatsEvent[];
}

export interface StatsSyncResponse {
  acceptedCount: number;
  updatedCount: number;
  skippedCount: number;
  serverCursorMs: number;
  hasMore: boolean;
  events: ConnectStatsEvent[];
  totalUnifiedEvents: number;
}

export interface PairedDeviceRecord {
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  authToken: string;
  pairedAtMs: number;
  lastSeenAtMs?: number;
}

export interface ConnectServerStatus {
  enabled: boolean;
  running: boolean;
  deviceId: string;
  deviceName: string;
  port: number;
  pairingPin: string;
  autoTrustLocalNetwork: boolean;
  addresses: Array<{ iface: string; address: string; isTailscale: boolean }>;
  pairedDevices: Array<{
    deviceId: string;
    deviceName: string;
    platform: DevicePlatform;
    pairedAtMs: number;
  }>;
  devices: ConnectDeviceInfo[];
  activeDeviceId: string | null;
  states: Record<string, PlaybackState>;
  error?: string | null;
}

export interface StatsSummary {
  totalPlayTimeMs: number;
  totalEvents: number;
  desktopEvents: number;
  androidEvents: number;
  lastSyncAtMs: number | null;
  topTracks: Array<{
    songId: string;
    title: string;
    artist: string;
    album?: string | null;
    thumbnailUrl?: string | null;
    source: TrackSource;
    playCount: number;
    totalPlayTimeMs: number;
  }>;
  topArtists: Array<{
    artist: string;
    playCount: number;
    totalPlayTimeMs: number;
  }>;
  recentEvents: Array<
    ConnectStatsEvent & {
      deviceName?: string;
      platform?: DevicePlatform;
    }
  >;
}
