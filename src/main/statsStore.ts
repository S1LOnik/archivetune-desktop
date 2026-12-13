/**
 * statsStore.ts — Zero-dep persistent unified listening stats store
 *
 * Persists to <userData>/connect_stats.json with atomic writes (tmp + rename),
 * debounced 1s + synchronous flush on quit.
 * Implements idempotent max-merge by eventUuid and cursor-based incremental sync.
 */

import fs from 'fs';
import path from 'path';
import {
  aggregateUnifiedStatsNative,
  normalizeHistoryTrackKeyNative,
  openCacheStore,
  type CacheStoreHandleLike,
  type HistoryPlayEvent,
} from './archivetuneCore';
import type {
  ConnectStatsEvent,
  ConnectStatsSongMeta,
  DesktopStatsFile,
  DevicePlatform,
  StatsSummary,
  StatsSyncRequest,
  StatsSyncResponse,
  TrackSource,
} from '../shared/connectProtocol';

export class StatsStore {
  private filePath: string;
  private deviceId: string;
  private eventsMap = new Map<string, ConnectStatsEvent>();
  private peerCursors: Record<string, number> = {};
  private currentWatermark = 0;
  private lastSyncAtMs: number | null = null;
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  private sqliteCache: CacheStoreHandleLike | null = null;

  constructor(userDataDir: string, deviceId: string) {
    this.filePath = path.join(userDataDir, 'connect_stats.json');
    this.deviceId = deviceId;
    this.load();
    try {
      this.sqliteCache = openCacheStore(path.join(userDataDir, 'connect_cache.sqlite'));
    } catch {
      this.sqliteCache = null;
    }
  }

  public setDeviceId(deviceId: string) {
    this.deviceId = deviceId;
  }

  private nextWatermark(): number {
    const now = Date.now();
    this.currentWatermark = Math.max(now, this.currentWatermark + 1);
    return this.currentWatermark;
  }

  private load() {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<DesktopStatsFile>;
      if (Array.isArray(parsed.events)) {
        for (const ev of parsed.events) {
          if (ev && typeof ev.eventUuid === 'string' && typeof ev.songId === 'string') {
            const existing = this.eventsMap.get(ev.eventUuid);
            if (existing) {
              existing.playTimeMs = Math.max(existing.playTimeMs, ev.playTimeMs);
              existing.updatedAtMs = Math.max(existing.updatedAtMs, ev.updatedAtMs);
            } else {
              this.eventsMap.set(ev.eventUuid, ev);
            }
          }
        }
        // Legacy files can contain ties, but the sync cursor is exclusive.
        const events = [...this.eventsMap.values()].sort((a, b) => a.updatedAtMs - b.updatedAtMs);
        for (const event of events) {
          const updated = Number.isSafeInteger(event.updatedAtMs) ? event.updatedAtMs : 0;
          this.currentWatermark = Math.max(updated, this.currentWatermark + 1);
          event.updatedAtMs = this.currentWatermark;
        }
      }
      if (parsed.peerCursors && typeof parsed.peerCursors === 'object') {
        this.peerCursors = { ...parsed.peerCursors };
      }
    } catch (err) {
      console.error('[StatsStore] Failed to load connect_stats.json:', err);
    }
  }

  private scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 1000);
  }

  public flush() {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty) return;
    this.dirty = false;

    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const payload: DesktopStatsFile = {
        schemaVersion: 1,
        deviceId: this.deviceId,
        events: Array.from(this.eventsMap.values()),
        peerCursors: this.peerCursors,
      };
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('[StatsStore] Failed to flush connect_stats.json:', err);
      this.dirty = true;
    }
  }

  public upsertEvents(
    incoming: ConnectStatsEvent[],
    peerDeviceId?: string
  ): { acceptedCount: number; updatedCount: number; skippedCount: number } {
    let acceptedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    let maxPeerUpdatedAt = peerDeviceId ? this.peerCursors[peerDeviceId] ?? 0 : 0;
    const mergedForSqlite: ConnectStatsEvent[] = [];

    for (const ev of incoming) {
      if (!ev || typeof ev.eventUuid !== 'string' || !ev.eventUuid || typeof ev.songId !== 'string') {
        skippedCount++;
        continue;
      }

      const playTimeMs = Math.max(0, Math.round(Number(ev.playTimeMs) || 0));
      const timestampMs = Number.isFinite(ev.timestampMs) ? Math.round(ev.timestampMs) : Date.now();
      const incomingUpdatedAt = Math.round(Number(ev.updatedAtMs) || timestampMs);
      if (incomingUpdatedAt > maxPeerUpdatedAt) {
        maxPeerUpdatedAt = incomingUpdatedAt;
      }

      const existing = this.eventsMap.get(ev.eventUuid);
      if (!existing) {
        const watermark = this.nextWatermark();
        const stored: ConnectStatsEvent = {
          eventUuid: ev.eventUuid,
          sourceDeviceId: ev.sourceDeviceId || peerDeviceId || 'unknown',
          songId: ev.songId,
          timestampMs,
          playTimeMs,
          updatedAtMs: watermark,
          songMeta: cleanTrackMetadata(ev.songMeta),
        };
        this.eventsMap.set(ev.eventUuid, stored);
        mergedForSqlite.push(stored);
        acceptedCount++;
      } else if (playTimeMs > existing.playTimeMs) {
        const watermark = this.nextWatermark();
        existing.playTimeMs = playTimeMs;
        existing.updatedAtMs = watermark;
        if (ev.songMeta) {
          existing.songMeta = cleanTrackMetadata(ev.songMeta);
        }
        mergedForSqlite.push(existing);
        updatedCount++;
      } else {
        skippedCount++;
      }
    }

    if (peerDeviceId) {
      this.peerCursors[peerDeviceId] = maxPeerUpdatedAt;
    }

    if (acceptedCount > 0 || updatedCount > 0 || peerDeviceId) {
      this.scheduleSave();
    }

    if (mergedForSqlite.length > 0) {
      this.mergeSqliteStats(mergedForSqlite);
    }

    return { acceptedCount, updatedCount, skippedCount };
  }

  public mergeSqliteStats(
    events: ConnectStatsEvent[]
  ): { inserted: number; updated: number; skipped: number } | null {
    if (!this.sqliteCache || events.length === 0) return null;
    try {
      const raw = this.sqliteCache.mergeStatsJson(JSON.stringify(events));
      return JSON.parse(raw) as { inserted: number; updated: number; skipped: number };
    } catch {
      return null;
    }
  }

  public getSqliteCacheEventsSince(sinceMs: number, limit = 500): ConnectStatsEvent[] {
    if (!this.sqliteCache) return [];
    try {
      const raw = this.sqliteCache.eventsSinceJson(sinceMs, limit);
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as ConnectStatsEvent[]) : [];
    } catch {
      return [];
    }
  }

  public recordLocalEvent(input: {
    eventUuid: string;
    songId: string;
    timestampMs: number;
    playTimeMs: number;
    songMeta: ConnectStatsSongMeta;
  }): { accepted: boolean; updated: boolean } {
    if (input.playTimeMs < 10_000) {
      return { accepted: false, updated: false };
    }
    const res = this.upsertEvents([
      {
        eventUuid: input.eventUuid,
        sourceDeviceId: this.deviceId,
        songId: input.songId,
        timestampMs: input.timestampMs,
        playTimeMs: input.playTimeMs,
        updatedAtMs: Date.now(),
        songMeta: input.songMeta,
      },
    ]);
    return {
      accepted: res.acceptedCount > 0,
      updated: res.updatedCount > 0,
    };
  }

  public sync(req: StatsSyncRequest): StatsSyncResponse {
    const limit = Math.min(1000, Math.max(1, Number(req.limit) || 500));
    const sinceCursor = Math.max(0, Number(req.sinceServerCursorMs) || 0);
    const incoming = Array.isArray(req.events) ? req.events : [];

    const justPushedUuids = new Set<string>();
    const stalePeerUuids = new Set<string>();
    for (const ev of incoming) {
      if (ev && typeof ev.eventUuid === 'string' && ev.eventUuid) {
        const incomingPlayTime = Math.max(0, Math.round(Number(ev.playTimeMs) || 0));
        const existing = this.eventsMap.get(ev.eventUuid);
        if (!existing || incomingPlayTime >= existing.playTimeMs) {
          justPushedUuids.add(ev.eventUuid);
        } else {
          // Desktop holds strictly larger playTimeMs: do not suppress, ensure peer receives it
          stalePeerUuids.add(ev.eventUuid);
        }
      }
    }

    const { acceptedCount, updatedCount, skippedCount } = this.upsertEvents(
      incoming,
      req.deviceId
    );

    const matching: ConnectStatsEvent[] = [];
    for (const ev of this.eventsMap.values()) {
      if (
        stalePeerUuids.has(ev.eventUuid) ||
        (ev.updatedAtMs > sinceCursor && !justPushedUuids.has(ev.eventUuid))
      ) {
        matching.push(ev);
      }
    }
    matching.sort((a, b) => a.updatedAtMs - b.updatedAtMs);

    const hasMore = matching.length > limit;
    const page = matching.slice(0, limit);

    let serverCursorMs: number;
    if (hasMore && page.length > 0) {
      serverCursorMs = page[page.length - 1].updatedAtMs;
    } else if (page.length > 0) {
      serverCursorMs = Math.max(page[page.length - 1].updatedAtMs, this.currentWatermark);
    } else {
      serverCursorMs = Math.max(sinceCursor, this.currentWatermark);
    }

    this.lastSyncAtMs = Date.now();

    return {
      acceptedCount,
      updatedCount,
      skippedCount,
      serverCursorMs,
      hasMore,
      events: page,
      totalUnifiedEvents: this.eventsMap.size,
    };
  }

  public getLastSyncAtMs(): number | null {
    return this.lastSyncAtMs;
  }

  public getTotalEvents(): number {
    return this.eventsMap.size;
  }

  public getSummary(
    deviceLookup?: Map<string, { deviceName: string; platform: DevicePlatform }>
  ): StatsSummary {
    let totalPlayTimeMs = 0;
    let desktopEvents = 0;
    let androidEvents = 0;

    const trackAgg = new Map<
      string,
      {
        songId: string;
        title: string;
        artist: string;
        album?: string | null;
        thumbnailUrl?: string | null;
        source: ConnectStatsSongMeta['source'];
        playCount: number;
        totalPlayTimeMs: number;
      }
    >();

    const artistAgg = new Map<string, { artist: string; playCount: number; totalPlayTimeMs: number }>();

    const allEvents = Array.from(this.eventsMap.values());

    for (const ev of allEvents) {
      totalPlayTimeMs += ev.playTimeMs;

      const devInfo = deviceLookup?.get(ev.sourceDeviceId);
      if (ev.sourceDeviceId === this.deviceId || devInfo?.platform === 'desktop') {
        desktopEvents++;
      } else {
        androidEvents++;
      }

      const cleanMeta = cleanTrackMetadata(ev.songMeta);
      const existingTrack = trackAgg.get(ev.songId);
      if (existingTrack) {
        existingTrack.playCount++;
        existingTrack.totalPlayTimeMs += ev.playTimeMs;
        if (existingTrack.title === 'Unknown Title' && cleanMeta.title !== 'Unknown Title') {
          existingTrack.title = cleanMeta.title;
        }
        if (existingTrack.artist === 'Unknown Artist' && cleanMeta.artist !== 'Unknown Artist') {
          existingTrack.artist = cleanMeta.artist;
        }
        if (!existingTrack.album && cleanMeta.album) {
          existingTrack.album = cleanMeta.album;
        }
        if (!existingTrack.thumbnailUrl && cleanMeta.thumbnailUrl) {
          existingTrack.thumbnailUrl = cleanMeta.thumbnailUrl;
        }
      } else {
        trackAgg.set(ev.songId, {
          songId: ev.songId,
          title: cleanMeta.title,
          artist: cleanMeta.artist,
          album: cleanMeta.album ?? null,
          thumbnailUrl: cleanMeta.thumbnailUrl ?? null,
          source: cleanMeta.source,
          playCount: 1,
          totalPlayTimeMs: ev.playTimeMs,
        });
      }

      const uniqueArtists = splitArtists(cleanMeta.artist);
      for (const artistName of uniqueArtists) {
        const key = normalizeArtistKey(artistName);
        if (!key) continue;
        const existingArtist = artistAgg.get(key);
        if (existingArtist) {
          existingArtist.playCount++;
          existingArtist.totalPlayTimeMs += ev.playTimeMs;
          existingArtist.artist = preferDisplayCase(existingArtist.artist, artistName);
        } else {
          artistAgg.set(key, {
            artist: artistName,
            playCount: 1,
            totalPlayTimeMs: ev.playTimeMs,
          });
        }
      }
    }

    const topTracks = Array.from(trackAgg.values())
      .sort((a, b) => b.totalPlayTimeMs - a.totalPlayTimeMs || b.playCount - a.playCount)
      .slice(0, 50);

    const topArtists = Array.from(artistAgg.values())
      .sort((a, b) => b.totalPlayTimeMs - a.totalPlayTimeMs || b.playCount - a.playCount)
      .slice(0, 30);

    const recentEvents = allEvents
      .slice()
      .sort((a, b) => b.timestampMs - a.timestampMs)
      .slice(0, 50)
      .map((ev) => {
        const dev = deviceLookup?.get(ev.sourceDeviceId);
        return {
          ...ev,
          songMeta: cleanTrackMetadata(ev.songMeta),
          deviceName:
            dev?.deviceName ?? (ev.sourceDeviceId === this.deviceId ? 'This PC' : ev.sourceDeviceId),
          platform:
            dev?.platform ?? (ev.sourceDeviceId === this.deviceId ? 'desktop' : 'android'),
        };
      });

    return {
      totalPlayTimeMs,
      totalEvents: allEvents.length,
      desktopEvents,
      androidEvents,
      lastSyncAtMs: this.lastSyncAtMs,
      topTracks,
      topArtists,
      recentEvents,
    };
  }

  getUnifiedSummary(
    deviceLookup?: Map<string, { deviceName: string; platform: DevicePlatform }>,
    remoteItems: HistoryPlayEvent[] = [],
  ): StatsSummary {
    const allEvents = Array.from(this.eventsMap.values());
    const localHistoryEvents: HistoryPlayEvent[] = [];
    const trackLookupByCanonical = new Map<string, { songId: string; source: TrackSource }>();
    const localMetaById = new Map<string, { source: TrackSource; sourceDeviceId: string }>();

    for (const ev of allEvents) {
      const cleanMeta = cleanTrackMetadata(ev.songMeta);
      const dev = deviceLookup?.get(ev.sourceDeviceId);
      const isDesktop =
        ev.sourceDeviceId === this.deviceId || dev?.platform === 'desktop';
      const deviceName =
        dev?.deviceName ?? (ev.sourceDeviceId === this.deviceId ? 'This PC' : ev.sourceDeviceId);
      const deviceKind = isDesktop ? 'desktop' : 'phone';

      localMetaById.set(ev.songId, {
        source: cleanMeta.source,
        sourceDeviceId: ev.sourceDeviceId,
      });

      const canonicalKey = normalizeHistoryTrackKeyNative(cleanMeta.title, cleanMeta.artist);
      if (!trackLookupByCanonical.has(canonicalKey)) {
        trackLookupByCanonical.set(canonicalKey, {
          songId: ev.songId,
          source: cleanMeta.source,
        });
      }

      localHistoryEvents.push({
        id: ev.songId,
        title: cleanMeta.title,
        artist: cleanMeta.artist,
        album: cleanMeta.album ?? null,
        thumbnailUrl: cleanMeta.thumbnailUrl ?? null,
        durationMs: ev.playTimeMs > 0 ? ev.playTimeMs : (cleanMeta.durationMs || 0),
        playedAtMs: ev.timestampMs,
        source: 'local',
        deviceName,
        deviceKind,
        sourceId: ev.songId,
      });
    }

    for (const item of remoteItems) {
      const canonicalKey = normalizeHistoryTrackKeyNative(item.title, item.artist);
      const existing = trackLookupByCanonical.get(canonicalKey);
      if (!existing || (existing.source !== 'spotify' && item.source === 'spotify')) {
        trackLookupByCanonical.set(canonicalKey, {
          songId: item.id,
          source: item.source === 'spotify' ? 'spotify' : 'youtube',
        });
      }
    }

    const unified = aggregateUnifiedStatsNative(
      localHistoryEvents,
      remoteItems,
      0,
      Number.MAX_SAFE_INTEGER,
    );

    return {
      totalPlayTimeMs: unified.totalListeningMs,
      totalEvents: unified.totalPlays,
      desktopEvents: unified.desktopPlays,
      androidEvents: unified.phonePlays,
      remoteEvents: unified.remotePlays,
      spotifyEvents: unified.spotifyPlays,
      youtubeEvents: unified.youtubePlays,
      lastSyncAtMs: this.lastSyncAtMs,
      topTracks: unified.topTracks.map((t) => {
        const lookup = trackLookupByCanonical.get(t.canonicalKey);
        const preferredSource =
          lookup?.source ??
          (t.sources.includes('spotify')
            ? 'spotify'
            : t.sources.includes('youtube')
              ? 'youtube'
              : 'youtube');
        return {
          songId: lookup?.songId ?? t.canonicalKey,
          title: t.title,
          artist: t.artist,
          album: t.album ?? null,
          thumbnailUrl: t.thumbnailUrl ?? null,
          source: preferredSource,
          sources: t.sources,
          playCount: t.playCount,
          totalPlayTimeMs: t.totalListeningMs,
        };
      }),
      topArtists: unified.topArtists.map((a) => ({
        artist: a.artist,
        playCount: a.playCount,
        totalPlayTimeMs: a.totalListeningMs,
      })),
      recentEvents: unified.recentPlays.map((ev) => {
        const localMeta = localMetaById.get(ev.id);
        const trackSource =
          ev.source === 'spotify'
            ? 'spotify'
            : ev.source === 'youtube'
              ? 'youtube'
              : (localMeta?.source ?? 'youtube');
        return {
          eventUuid: `${ev.source}:${ev.sourceId}:${ev.playedAtMs}`,
          songId: ev.id,
          timestampMs: ev.playedAtMs,
          updatedAtMs: ev.playedAtMs,
          playTimeMs: ev.durationMs,
          sourceDeviceId: localMeta?.sourceDeviceId ?? ev.source,
          songMeta: {
            title: ev.title,
            artist: ev.artist,
            album: ev.album ?? null,
            thumbnailUrl: ev.thumbnailUrl ?? null,
            durationMs: ev.durationMs,
            source: trackSource,
          },
          deviceName:
            ev.deviceName ??
            (ev.source === 'spotify'
              ? 'Spotify'
              : ev.source === 'youtube'
                ? 'YouTube'
                : 'This PC'),
          platform: ev.deviceKind === 'desktop' ? 'desktop' : 'android',
          historySource: ev.source,
          deviceKind: ev.deviceKind,
        };
      }),
    };
  }
}

const UNKNOWN_ARTIST_PATTERNS = new Set([
  '',
  'unknown',
  'unknown artist',
  '<unknown>',
  'n/a',
  'na',
  'none',
  '-',
]);

export function cleanArtistName(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return 'Unknown Artist';
  let cleaned = raw
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s*-\s*Topic$/i, '')
    .replace(/\s+Official\s+Artist\s+Channel$/i, '')
    .replace(/\s*-\s*Official$/i, '')
    .replace(/\s+VEVO$/i, '')
    .trim();
  if (UNKNOWN_ARTIST_PATTERNS.has(cleaned.toLowerCase())) {
    return 'Unknown Artist';
  }
  return cleaned;
}

export function normalizeArtistKey(name: string): string {
  return cleanArtistName(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitArtists(rawArtist: string | null | undefined): string[] {
  const cleaned = cleanArtistName(rawArtist);
  if (cleaned === 'Unknown Artist') return [];
  const parts = cleaned
    .split(/\s*(?:,|;|\bfeat\.?(?=\s|$)|\bft\.?(?=\s|$)|\bfeaturing\b)\s*/i)
    .map((p) => cleanArtistName(p))
    .filter((p) => p !== 'Unknown Artist');
  const seen = new Map<string, string>();
  for (const p of parts) {
    const k = normalizeArtistKey(p);
    if (k && !seen.has(k)) seen.set(k, p);
  }
  return Array.from(seen.values());
}

function preferDisplayCase(current: string, candidate: string): string {
  const isAllLower = (s: string) => s === s.toLowerCase() && s !== s.toUpperCase();
  if (isAllLower(current) && !isAllLower(candidate)) return candidate;
  return current;
}

export function cleanTrackMetadata(meta?: Partial<ConnectStatsSongMeta> | null): ConnectStatsSongMeta {
  let title = (meta?.title || '').replace(/\s+/g, ' ').trim();
  let artist = cleanArtistName(meta?.artist);

  // If artist is unknown and title follows "Artist - Title", parse it
  if (artist === 'Unknown Artist' && title.includes(' - ')) {
    const idx = title.indexOf(' - ');
    const left = cleanArtistName(title.slice(0, idx));
    const right = title.slice(idx + 3).trim();
    if (left !== 'Unknown Artist' && right.length > 0) {
      artist = left;
      title = right;
    }
  }

  return {
    title: title || 'Unknown Title',
    artist,
    album: meta?.album ? meta.album.replace(/\s+/g, ' ').trim() : null,
    thumbnailUrl: meta?.thumbnailUrl ?? null,
    durationMs: Math.max(0, Math.round(Number(meta?.durationMs) || 0)),
    source:
      meta?.source === 'spotify' || meta?.source === 'local' || meta?.source === 'youtube'
        ? meta.source
        : 'youtube',
  };
}
