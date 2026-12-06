/**
 * statsStore.ts — Zero-dep persistent unified listening stats store
 *
 * Persists to <userData>/connect_stats.json with atomic writes (tmp + rename),
 * debounced 1s + synchronous flush on quit.
 * Implements idempotent max-merge by eventUuid and cursor-based incremental sync.
 */

import fs from 'fs';
import path from 'path';
import type {
  ConnectStatsEvent,
  ConnectStatsSongMeta,
  DesktopStatsFile,
  DevicePlatform,
  StatsSummary,
  StatsSyncRequest,
  StatsSyncResponse,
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

  constructor(userDataDir: string, deviceId: string) {
    this.filePath = path.join(userDataDir, 'connect_stats.json');
    this.deviceId = deviceId;
    this.load();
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
            this.eventsMap.set(ev.eventUuid, ev);
            if (typeof ev.updatedAtMs === 'number' && ev.updatedAtMs > this.currentWatermark) {
              this.currentWatermark = ev.updatedAtMs;
            }
          }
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

    for (const ev of incoming) {
      if (!ev || typeof ev.eventUuid !== 'string' || !ev.eventUuid || typeof ev.songId !== 'string') {
        skippedCount++;
        continue;
      }

      const playTimeMs = Math.max(0, Math.round(Number(ev.playTimeMs) || 0));
      const timestampMs = Math.round(Number(ev.timestampMs) || Date.now());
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
          songMeta: normalizeSongMeta(ev.songMeta),
        };
        this.eventsMap.set(ev.eventUuid, stored);
        acceptedCount++;
      } else if (playTimeMs > existing.playTimeMs) {
        const watermark = this.nextWatermark();
        existing.playTimeMs = playTimeMs;
        existing.updatedAtMs = watermark;
        if (ev.songMeta) {
          existing.songMeta = normalizeSongMeta(ev.songMeta);
        }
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

    return { acceptedCount, updatedCount, skippedCount };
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

      const existingTrack = trackAgg.get(ev.songId);
      if (existingTrack) {
        existingTrack.playCount++;
        existingTrack.totalPlayTimeMs += ev.playTimeMs;
        if (!existingTrack.thumbnailUrl && ev.songMeta?.thumbnailUrl) {
          existingTrack.thumbnailUrl = ev.songMeta.thumbnailUrl;
        }
      } else {
        trackAgg.set(ev.songId, {
          songId: ev.songId,
          title: ev.songMeta?.title || 'Unknown Title',
          artist: ev.songMeta?.artist || 'Unknown Artist',
          album: ev.songMeta?.album ?? null,
          thumbnailUrl: ev.songMeta?.thumbnailUrl ?? null,
          source: ev.songMeta?.source ?? 'youtube',
          playCount: 1,
          totalPlayTimeMs: ev.playTimeMs,
        });
      }

      const rawArtist = ev.songMeta?.artist || 'Unknown Artist';
      const artists = rawArtist
        .split(',')
        .map((a) => a.trim())
        .filter(Boolean);
      const uniqueArtists = Array.from(new Set(artists.length > 0 ? artists : ['Unknown Artist']));
      for (const artistName of uniqueArtists) {
        const existingArtist = artistAgg.get(artistName);
        if (existingArtist) {
          existingArtist.playCount++;
          existingArtist.totalPlayTimeMs += ev.playTimeMs;
        } else {
          artistAgg.set(artistName, {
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
}

function normalizeSongMeta(meta?: Partial<ConnectStatsSongMeta> | null): ConnectStatsSongMeta {
  return {
    title: meta?.title || 'Unknown Title',
    artist: meta?.artist || 'Unknown Artist',
    album: meta?.album ?? null,
    thumbnailUrl: meta?.thumbnailUrl ?? null,
    durationMs: Math.max(0, Math.round(Number(meta?.durationMs) || 0)),
    source:
      meta?.source === 'spotify' || meta?.source === 'local' || meta?.source === 'youtube'
        ? meta.source
        : 'youtube',
  };
}
