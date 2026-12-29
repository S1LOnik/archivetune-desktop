import fs from 'node:fs';
import path from 'node:path';
import type { AcousticAuditResult } from '../shared/acousticAudit';
import {
  alignLyricsToAudioFallback,
  clampTempoRatio,
  type LyricsAlignIntervalMs,
  type LyricsAlignResult,
} from '../shared/lyricsTempoSync';

export interface NoiseKeypair {
  publicKeyHex: string;
  privateKeyHex: string;
  fingerprint: string;
}

export interface QueueCrdtHandleLike {
  localInsert(itemId: string, afterItemId: string | null | undefined, trackJson: string): string;
  localMove(itemId: string, afterItemId: string | null | undefined): string;
  localRemove(itemId: string): string;
  applyOpJson(opJson: string): boolean;
  materializeJson(): string;
}

export interface ClockSyncHandleLike {
  recordWsPong(clientSentAtMs: number, serverTimeMs: number, clientRecvAtMs: number): number;
  estimatedOffsetMs(): number;
  scheduleHandoffJson(nowLocalMs: number, minLeadMs: number): string;
}

export interface CacheStoreHandleLike {
  mergeStatsJson(eventsJson: string): string;
  eventsSinceJson(sinceMs: number, limit: number): string;
  upsertCacheObjectJson(recordJson: string): void;
  evictLru(maxBytes: number): number;
}

export interface NativeSpectrogram {
  width: number;
  height: number;
  minFreqHz: number;
  maxFreqHz: number;
  minDb: number;
  maxDb: number;
  durationMs: bigint;
  layout: string;
  pixels: Buffer;
}

interface AtNapiAddon {
  coreVersion(): string;
  normalizeTrackTitle(title: string): string;
  scoreTrackMatch(
    queryTitle: string,
    queryArtist: string,
    candidateTitle: string,
    candidateArtist: string,
    wantedDurationMs?: number | null,
    candidateDurationMs?: number | null,
  ): number;
  romanizeText(text: string): string;
  exportConnectTsTypes(): string;
  parsePairingUri(rawInput: string): string | null;
  computeEffectivePosition(playbackStateJson: string, nowLocalMs: number, clockOffsetMs: number): number;
  rankConnectEndpoints(endpointsJson: string): string;
  generateNoiseKeypair(): NoiseKeypair;
  spake2RoundtripDeriveKey(pin: string, initiatorId: string, responderId: string): string;
  QueueCrdtHandle: new (peerId: string) => QueueCrdtHandleLike;
  ClockSyncHandle: new () => ClockSyncHandleLike;
  CacheStoreHandle: {
    open(dbPath: string): CacheStoreHandleLike;
    openInMemory(): CacheStoreHandleLike;
  };
  mergeRemoteHistoryJson(youtubeItemsJson: string, spotifyItemsJson: string): string;
  aggregateUnifiedStatsJson(
    localEventsJson: string,
    remoteItemsJson: string,
    windowStartMs: number,
    windowEndMs: number,
  ): string;
  normalizeHistoryTrackKey(title: string, artist: string): string;
  alignLyricsToAudio(
    samples: Float32Array,
    sampleRate: number,
    intervals: LyricsAlignIntervalMs[],
    trackDurationMs: number,
    initialTempoRatio?: number | null,
  ): LyricsAlignResult;
  auditFilesBatch?(paths: string[], maxParallel: number): {
    results: Array<{ path: string; report?: AcousticAuditResult; error?: string }>;
  };
  auditAudioFile?(filePath: string): AcousticAuditResult;
  generateSpectrogram?(filePath: string, width: number, height: number, range: 'Full'): NativeSpectrogram;
  generateSpectrogramFromPcm?(
    samples: Float32Array, sampleRate: number, width: number, height: number, range: 'Full',
  ): NativeSpectrogram;
}

export type HistorySource = 'local' | 'youtube' | 'spotify';
export type DeviceKind = 'desktop' | 'phone' | 'remote';

export interface HistoryPlayEvent {
  id: string;
  title: string;
  artist: string;
  album?: string | null;
  thumbnailUrl?: string | null;
  durationMs: number;
  playedAtMs: number;
  source: HistorySource;
  deviceName?: string | null;
  deviceKind: DeviceKind;
  sourceId: string;
}

export interface TopTrackStat {
  canonicalKey: string;
  title: string;
  artist: string;
  album?: string | null;
  thumbnailUrl?: string | null;
  playCount: number;
  totalListeningMs: number;
  lastPlayedAtMs: number;
  sources: HistorySource[];
}

export interface TopArtistStat {
  canonicalArtist: string;
  artist: string;
  playCount: number;
  totalListeningMs: number;
  lastPlayedAtMs: number;
}

export interface UnifiedStats {
  totalListeningMs: number;
  totalPlays: number;
  desktopPlays: number;
  phonePlays: number;
  remotePlays: number;
  spotifyPlays: number;
  youtubePlays: number;
  topTracks: TopTrackStat[];
  topArtists: TopArtistStat[];
  recentPlays: HistoryPlayEvent[];
}

let cachedAddon: AtNapiAddon | null | undefined;
let loadWarned = false;

function resolveAddonCandidates(): string[] {
  const appRoot = path.resolve(__dirname, '../..');
  if (path.basename(appRoot) === 'app.asar') {
    return [path.join(path.dirname(appRoot), 'native', 'at_napi.node')];
  }
  return [
    path.join(appRoot, 'native', '.core-resources', 'at_napi.node'),
    path.resolve(__dirname, 'at_napi.node'),
    path.resolve(__dirname, '../../native/at_napi.node'),
    path.resolve(__dirname, '../native/at_napi.node'),
    path.resolve(process.cwd(), 'native/at_napi.node'),
  ];
}

const requiredExports: (keyof AtNapiAddon)[] = [
  'coreVersion', 'normalizeTrackTitle', 'scoreTrackMatch', 'romanizeText', 'exportConnectTsTypes',
  'parsePairingUri', 'computeEffectivePosition', 'rankConnectEndpoints', 'generateNoiseKeypair',
  'spake2RoundtripDeriveKey', 'QueueCrdtHandle', 'ClockSyncHandle', 'mergeRemoteHistoryJson',
  'aggregateUnifiedStatsJson', 'normalizeHistoryTrackKey', 'alignLyricsToAudio',
];

export function loadAtNapi(): AtNapiAddon | null {
  if (process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE === '1') {
    return null;
  }
  if (cachedAddon !== undefined) {
    return cachedAddon;
  }

  const candidates = resolveAddonCandidates();
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const loaded = require(candidate) as AtNapiAddon;
      if (loaded && requiredExports.every(key => typeof loaded[key] === 'function') &&
          typeof loaded.CacheStoreHandle?.open === 'function' &&
          typeof loaded.CacheStoreHandle?.openInMemory === 'function') {
        cachedAddon = loaded;
        return cachedAddon;
      }
      throw new Error('Required native exports are missing');
    } catch (err) {
      if (!loadWarned) {
        loadWarned = true;
        console.warn(`[archivetuneCore] Failed to load native addon at ${candidate}:`, err);
      }
    }
  }

  if (!loadWarned) {
    loadWarned = true;
    console.warn(`[archivetuneCore] at_napi.node not found; using TypeScript fallbacks. Checked: ${candidates.join(', ')}`);
  }
  cachedAddon = null;
  return null;
}

export function isNativeCoreLoaded(): boolean {
  return loadAtNapi() !== null;
}

export function getCoreVersion(): string | null {
  const addon = loadAtNapi();
  return addon ? addon.coreVersion() : null;
}

export function normalizeTrackTitleNative(title: string): string | null {
  const addon = loadAtNapi();
  return addon ? addon.normalizeTrackTitle(title) : null;
}

export function scoreTrackMatchNative(
  queryTitle: string,
  queryArtist: string,
  candidateTitle: string,
  candidateArtist: string,
  wantedDurationMs?: number,
  candidateDurationMs?: number,
): number | null {
  const addon = loadAtNapi();
  if (!addon) return null;
  return addon.scoreTrackMatch(
    queryTitle,
    queryArtist,
    candidateTitle,
    candidateArtist,
    wantedDurationMs ?? null,
    candidateDurationMs ?? null,
  );
}

export function romanizeTextNative(text: string): string | null {
  const addon = loadAtNapi();
  return addon ? addon.romanizeText(text) : null;
}

export function exportConnectTsTypesNative(): string | null {
  const addon = loadAtNapi();
  return addon ? addon.exportConnectTsTypes() : null;
}

export function parsePairingUriNative(rawInput: string): Record<string, unknown> | null {
  const addon = loadAtNapi();
  if (!addon) return null;
  const raw = addon.parsePairingUri(rawInput);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function computeEffectivePositionNative(
  playbackStateJson: string,
  nowLocalMs: number,
  clockOffsetMs: number,
): number | null {
  const addon = loadAtNapi();
  return addon ? addon.computeEffectivePosition(playbackStateJson, nowLocalMs, clockOffsetMs) : null;
}

export function rankConnectEndpointsNative<T extends { kind: string; priority?: number; latencyMs?: number | null }>(
  endpoints: T[],
): T[] {
  const addon = loadAtNapi();
  if (addon) {
    try {
      const rankedJson = addon.rankConnectEndpoints(JSON.stringify(endpoints));
      const parsed = JSON.parse(rankedJson) as T[];
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fallback to JS ranking below
    }
  }
  const kindRank: Record<string, number> = { usb_adb: 0, lan: 1, tailscale: 2, relay: 3 };
  return [...endpoints].sort((a, b) => {
    const ka = kindRank[a.kind] ?? 99;
    const kb = kindRank[b.kind] ?? 99;
    if (ka !== kb) return ka - kb;
    const la = a.latencyMs ?? Number.MAX_SAFE_INTEGER;
    const lb = b.latencyMs ?? Number.MAX_SAFE_INTEGER;
    return la - lb;
  });
}

export function generateNoiseKeypairNative(): NoiseKeypair | null {
  const addon = loadAtNapi();
  return addon ? addon.generateNoiseKeypair() : null;
}

export function spake2RoundtripDeriveKeyNative(
  pin: string,
  initiatorId: string,
  responderId: string,
): string | null {
  const addon = loadAtNapi();
  return addon ? addon.spake2RoundtripDeriveKey(pin, initiatorId, responderId) : null;
}

export function createQueueCrdt(peerId: string): QueueCrdtHandleLike | null {
  const addon = loadAtNapi();
  return addon ? new addon.QueueCrdtHandle(peerId) : null;
}

export function createClockSync(): ClockSyncHandleLike | null {
  const addon = loadAtNapi();
  return addon ? new addon.ClockSyncHandle() : null;
}

export function openCacheStore(dbPath?: string): CacheStoreHandleLike | null {
  const addon = loadAtNapi();
  if (!addon) return null;
  if (!dbPath || dbPath === ':memory:') {
    return addon.CacheStoreHandle.openInMemory();
  }
  return addon.CacheStoreHandle.open(dbPath);
}

export function normalizeHistoryTrackKeyNative(title: string, artist: string): string {
  const addon = loadAtNapi();
  if (addon?.normalizeHistoryTrackKey) {
    try {
      return addon.normalizeHistoryTrackKey(title, artist);
    } catch {
      // Fallback below
    }
  }
  return `${title.trim().toLowerCase()}::${artist.trim().toLowerCase()}`;
}

export function mergeRemoteHistoryNative(
  youtubeItems: HistoryPlayEvent[],
  spotifyItems: HistoryPlayEvent[],
): HistoryPlayEvent[] {
  const addon = loadAtNapi();
  if (addon?.mergeRemoteHistoryJson) {
    try {
      const json = addon.mergeRemoteHistoryJson(
        JSON.stringify(youtubeItems),
        JSON.stringify(spotifyItems),
      );
      const parsed = JSON.parse(json) as HistoryPlayEvent[];
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fallback below
    }
  }
  return [...youtubeItems, ...spotifyItems].sort((a, b) => b.playedAtMs - a.playedAtMs);
}

export function aggregateUnifiedStatsNative(
  localEvents: HistoryPlayEvent[],
  remoteItems: HistoryPlayEvent[],
  windowStartMs = 0,
  windowEndMs = Number.MAX_SAFE_INTEGER,
): UnifiedStats {
  const addon = loadAtNapi();
  if (addon?.aggregateUnifiedStatsJson) {
    try {
      const json = addon.aggregateUnifiedStatsJson(
        JSON.stringify(localEvents),
        JSON.stringify(remoteItems),
        windowStartMs,
        windowEndMs,
      );
      const parsed = JSON.parse(json) as UnifiedStats;
      if (parsed && Array.isArray(parsed.recentPlays)) return parsed;
    } catch {
      // Fallback below
    }
  }
  const combined = [...localEvents, ...remoteItems]
    .filter((e) => e.playedAtMs >= windowStartMs && e.playedAtMs <= windowEndMs)
    .sort((a, b) => b.playedAtMs - a.playedAtMs);
  return {
    totalListeningMs: combined.reduce((acc, e) => acc + Math.max(0, e.durationMs || 0), 0),
    totalPlays: combined.length,
    desktopPlays: combined.filter((e) => e.source === 'local' && e.deviceKind === 'desktop').length,
    phonePlays: combined.filter((e) => e.source === 'local' && e.deviceKind === 'phone').length,
    remotePlays: combined.filter((e) => e.source !== 'local').length,
    spotifyPlays: combined.filter((e) => e.source === 'spotify').length,
    youtubePlays: combined.filter((e) => e.source === 'youtube').length,
    topTracks: [],
    topArtists: [],
    recentPlays: combined.slice(0, 100),
  };
}

/**
 * Level 2 vocal-envelope lyrics alignment using native Rust (`at_napi.node`)
 * with pure-TypeScript fallback when the native addon is unavailable.
 */
export function alignLyricsToAudioNative(
  samples: Float32Array,
  sampleRate: number,
  intervals: readonly LyricsAlignIntervalMs[],
  trackDurationMs: number,
  initialTempoRatio?: number | null,
): { result: LyricsAlignResult; engine: 'rust-native' | 'ts-fallback' } {
  const addon = loadAtNapi();
  if (addon?.alignLyricsToAudio && samples.length > 0 && intervals.length > 0) {
    try {
      const ivs = intervals.map((iv) => ({
        startMs: Math.max(0, Math.round(iv.startMs)),
        endMs: Math.max(0, Math.round(iv.endMs)),
      }));
      const res = addon.alignLyricsToAudio(
        samples,
        Math.round(sampleRate),
        ivs,
        Math.max(0, Math.round(trackDurationMs)),
        typeof initialTempoRatio === 'number' && Number.isFinite(initialTempoRatio)
          ? initialTempoRatio
          : null,
      );
      if (res && Number.isFinite(res.tempoRatio) && Number.isFinite(res.offsetMs)) {
        return {
          result: {
            tempoRatio: clampTempoRatio(res.tempoRatio),
            offsetMs: Math.round(res.offsetMs),
            confidence: Number.isFinite(res.confidence) ? res.confidence : 0,
          },
          engine: 'rust-native',
        };
      }
    } catch (err) {
      console.warn('[at-napi] alignLyricsToAudio failed, using TS fallback:', err);
    }
  }
  return {
    result: alignLyricsToAudioFallback(
      samples,
      sampleRate,
      intervals,
      trackDurationMs,
      initialTempoRatio ?? undefined,
    ),
    engine: 'ts-fallback',
  };
}
