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
  | 'yandex'
  | 'vk'
  | 'zvuk'
  | 'apple';
export type RepeatMode = 'off' | 'one' | 'all';
export type DevicePlatform = 'desktop' | 'android' | 'rpi';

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
  videoId?: string;
  spotifyId?: string;
  isrc?: string;
  spotifyUri?: string;
  durationMs: number;
  source: TrackSource;
  resolvedSource?: TrackSource;
}

export interface PlaybackState {
  offlineReadyMinutes?: number | null;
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
  protocolVersion: 1 | 2;
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  state: PlaybackState;
  capabilities?: { liveSync?: boolean; transactionalHandoff?: boolean };
}

export interface LiveLyricsSync {
  trackId: string;
  offsetMs: number;
  tempoRatio: number;
  tempoMode: 'none' | 'level1' | 'level2' | 'manual';
}

export interface LivePlaybackPatch {
  queue?: { tracks: ConnectTrack[]; currentIndex: number };
  lyrics?: LiveLyricsSync;
  volume?: number;
}

export interface WsLiveSyncMessage {
  type: 'live_sync';
  sequence: number;
  patch: LivePlaybackPatch;
}

export interface WsLiveSyncUpdateMessage {
  type: 'live_sync_update';
  revision: number;
  originPeerId: string;
  patch: LivePlaybackPatch;
}

export interface WsWelcomeMessage {
  type: 'welcome';
  protocolVersion: 1 | 2;
  capabilities: ConnectCapabilities;
  serverTimeMs: number;
  activeDeviceId: string | null;
  devices: ConnectDeviceInfo[];
  states: Record<string, PlaybackState>;
  liveSync?: { revision: number; patch: LivePlaybackPatch };
}

export interface WsPingMessage {
  type: 'ping';
  clientSentAtMs: number;
}

export interface WsPongMessage {
  type: 'pong';
  clientSentAtMs: number;
  serverTimeMs: number;
  clockOffsetMs?: number;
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
  contentHash?: string | null;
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

export interface WsQueueOpMessage {
  type: 'queue_op';
  deviceId: string;
  opJson: string;
  materializedQueueJson?: string;
}

export interface WsQueueStateMessage {
  type: 'queue_state';
  deviceId: string;
  queueJson: string;
  clockOffsetMs?: number;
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

export interface WsHandoffMessage {
  type: 'handoff';
  phase: 'prepare' | 'ready' | 'commit' | 'started' | 'rollback';
  transferId: string;
  fromDeviceId: string;
  targetDeviceId: string;
  startAtMs: number;
  expiresAtMs: number;
  snapshot?: PlaybackState | null;
  contentHash?: string | null;
}

export interface WsOfflinePlan {
  type: 'offline_plan';
  version: number;
  targetMinutes: number;
  byteCap: number;
  durationMs?: number;
  readyMs?: number;
  bytes?: number;
  downloadBytes?: number;
  decisions: unknown[];
}

export type WsWireMessage =
  | WsHandoffMessage
  | WsOfflinePlan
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
  | WsQueueOpMessage
  | WsQueueStateMessage
  | WsLiveSyncMessage
  | WsLiveSyncUpdateMessage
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

export type ConnectPublicServerStatus = Omit<ConnectServerStatus, 'pairingPin'>;

export interface StatsSummary {
  totalPlayTimeMs: number;
  totalEvents: number;
  desktopEvents: number;
  androidEvents: number;
  remoteEvents?: number;
  spotifyEvents?: number;
  youtubeEvents?: number;
  lastSyncAtMs: number | null;
  topTracks: Array<{
    songId: string;
    title: string;
    artist: string;
    album?: string | null;
    thumbnailUrl?: string | null;
    source: TrackSource;
    sources?: Array<'local' | 'youtube' | 'spotify'>;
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
      historySource?: 'local' | 'youtube' | 'spotify';
      deviceKind?: 'desktop' | 'phone' | 'remote';
    }
  >;
}

export type ConnectEndpointKind = 'usb_adb' | 'lan' | 'tailscale' | 'relay';

export interface ConnectEndpoint {
  url: string;
  host: string;
  port: number;
  kind: ConnectEndpointKind;
  iface?: string | null;
  priority: number;
  latencyMs?: number | null;
}

export interface ConnectCapabilities {
  audioHandoff: boolean;
  queueCrdt: boolean;
  cacheTransfer: boolean;
  noiseTransport: boolean;
  spake2Pairing: boolean;
  crdtQueue: boolean;
  noisePairing: boolean;
  clipSync: boolean;
  scheduledHandoff: boolean;
  cacheServe: boolean;
  liveSync?: boolean;
  transactionalHandoff?: boolean;
}

export interface ConnectInfoV2Response {
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  protocolVersion: 2;
  appVersion: string;
  requiresPin: boolean;
  autoTrustLocalNetwork: boolean;
  endpoints: ConnectEndpoint[];
  capabilities: ConnectCapabilities;
  publicKeyHex?: string | null;
  publicKeyFingerprint?: string | null;
}

export interface PairV2StartRequest {
  deviceId: string;
  deviceName: string;
  platform: DevicePlatform;
  clientPublicKeyHex?: string;
}

export interface PairV2StartResponse {
  sessionId: string;
  serverDeviceId: string;
  serverPublicKeyHex: string;
  serverFingerprint: string;
  expiresAtMs: number;
}

export interface PairV2FinishRequest {
  sessionId: string;
  pin: string;
  proofHex?: string;
}

export interface PairV2FinishResponse {
  authToken: string;
  sessionKeyHex: string;
  serverDeviceId: string;
  serverDeviceName: string;
  serverPlatform: DevicePlatform;
  serverFingerprint: string;
}

export type LocalSnapshot = Omit<PlaybackState, 'deviceId' | 'deviceName' | 'platform' | 'isActive'>;
export type LocalUpdate = { revision: number } & (LocalSnapshot | Pick<LocalSnapshot, 'positionMs' | 'updatedAtMs'>);

export function computeEffectivePositionMs(
  state: PlaybackState | null | undefined,
  nowLocalMs = Date.now(),
  clockOffsetMs = 0
): number {
  if (!state) return 0;
  if (!state.isPlaying) return Math.max(0, state.positionMs);
  const nowInSenderClock = nowLocalMs + clockOffsetMs;
  const elapsed = Math.max(0, nowInSenderClock - state.updatedAtMs);
  const maxDur = state.currentTrack?.durationMs || Number.MAX_SAFE_INTEGER;
  return Math.min(maxDur, Math.max(0, state.positionMs + elapsed));
}
