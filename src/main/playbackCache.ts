import { app, ipcMain } from 'electron';
import { planOffline } from './offlinePlan';
import type { SmartStreamResolution } from './providers';
import { pathToFileURL } from 'url';
import path from 'path';
import { previewTripPack, type TripCopy, type TripRequest } from './tripPack';
import { getOfflineLibrary, OfflineLibrary } from './offline';
import { getDb, pinMix, updateSettings, PersistedTrack } from './db';
import { getWarmedStreamCache, type TrackKeyInput, type WarmedStreamEntry, type WarmedStreamResult } from './warmedStreamCache';

export class PlaybackCache {
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private revision = 0;
  constructor(private library: OfflineLibrary, private limit: () => number,
    private pins = () => new Set(Object.values(getDb().pinnedMixes ?? {}).flat())) {}
  preview(request: TripRequest) {
    const copies = new Map<string, TripCopy>();
    for (const kind of ['temporary', 'manual'] as const) {
      for (const entry of kind === 'manual' ? getOfflineLibrary().list() : this.list()) {
        copies.set(entry.track.id, { kind, bytes: entry.bytes, quality: entry.attribution?.qualityLabel ?? entry.track.codec });
      }
    }
    return previewTripPack(request, copies);
  }
  private plan(includeNew = true) {
    return planOffline(getDb(), this.library.list(), this.pins(),
      getDb().settings.playbackCacheMinutes ?? null, this.limit(), includeNew);
  }
  private trim(): void {
    if (getDb().settings.playbackCacheMinutes == null && this.info().bytes <= this.limit()) return;
    for (const id of this.plan(false).evict) this.library.remove(id);
  }
  summary() {
    const { count, seconds, bytes, fetch } = this.plan();
    return { ...this.info(), minutes: getDb().settings.playbackCacheMinutes ?? null,
      preview: { count, seconds, bytes, missing: fetch.length } };
  }
  async fill(resolve: (track: PersistedTrack) => Promise<SmartStreamResolution>) {
    this.cancel();
    const revision = this.revision;
    const saved = new Set<string>();
    for (const track of this.plan().fetch) {
      if (revision !== this.revision) break;
      try {
        const stream = await resolve(track);
        if (revision !== this.revision) break;
        if (!stream.streamUrl?.startsWith('http') || this.pins().has(track.id)) continue;
        await this.store({ ...track, codec: stream.codec, lossless: stream.lossless }, stream.streamUrl, stream.headers);
        saved.add(track.id);
      } catch {
        // A provider failure should not prevent the remaining tracks from being cached.
      }
    }
    return { ...this.summary(), saved: this.library.list().filter(e => saved.has(e.track.id)).length };
  }
  find(id: string) {
    if (this.limit() <= 0 && !this.pins().has(id)) return null;
    return this.library.touch(id);
  }
  info() {
    const entries = this.library.list();
    return { bytes: entries.reduce((n,e) => n + e.bytes, 0), count: entries.length, limitMB: this.limit() === Infinity ? -1 : this.limit() / 1024 / 1024 };
  }
  *analysisEntries() {
    if (this.limit() > 0) yield* this.library.analysisEntries();
  }
  list() {
    const pins = this.pins();
    return this.library.list().filter(entry => this.limit() > 0 || pins.has(entry.track.id));
  }
  cancel(): void {
    ++this.revision;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.controller?.abort();
  }
  async store(track: PersistedTrack, url: string, headers?: Record<string,string>): Promise<void> {
    const revision = this.revision;
    if (this.limit() <= 0 || this.library.find(track.id)) return;
    const controller = new AbortController(); this.controller = controller;
    try {
      const entry = await this.library.save(track, url, headers, controller.signal);
      if (this.pins().has(track.id)) { this.trim(); return; }
      if (entry.bytes > this.limit()) { this.library.remove(track.id); return; }
      if (revision !== this.revision) {
        this.library.remove(track.id);
        return;
      }
      this.trim();
    } finally { if (this.controller === controller) this.controller = undefined; }
  }
  schedule(track: PersistedTrack, url: string, headers?: Record<string,string>): void {
    this.cancel();
    if (!url.startsWith('http') || this.limit() <= 0 || this.library.find(track.id)) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.store(track, url, headers).catch(() => { /* Cache failure never interrupts playback. */ });
    }, 1500);
  }
  async clear(): Promise<void> {
    this.cancel();
    getWarmedStreamCache().clear();
    // An aborted save removes its own temporary file; committed entries are independent.
    const pins = this.pins();
    for (const entry of this.library.list()) if (!pins.has(entry.track.id)) this.library.remove(entry.track.id);
  }
  getWarmedStream(track: TrackKeyInput): WarmedStreamEntry | null {
    return getWarmedStreamCache().get(track);
  }
  setWarmedStream(track: TrackKeyInput, result: WarmedStreamResult, ttlMs?: number): WarmedStreamEntry {
    return getWarmedStreamCache().set(track, result, ttlMs);
  }
  invalidateWarmedStream(track: TrackKeyInput): boolean {
    return getWarmedStreamCache().delete(track);
  }
  enforceLimit(): void { this.trim(); }
}
let instance: PlaybackCache | undefined;
// A track protected during a budget change becomes eligible once playback moves on.
export function refreshPlaybackCache() {
  instance?.enforceLimit();
}

type PlaybackStatus = { currentTrackId: string | null; standbyTrackId?: string | null };
let status: () => PlaybackStatus = () => ({ currentTrackId: null });

function protectedTracks() {
  const ids = new Set(Object.values(getDb().pinnedMixes ?? {}).flat());
  const { currentTrackId, standbyTrackId } = status();
  if (currentTrackId) ids.add(currentTrackId);
  if (standbyTrackId) ids.add(standbyTrackId);
  for (const entry of getOfflineLibrary().list()) ids.add(entry.track.id);
  return ids;
}

export function getPlaybackCache() {
  return instance ??= new PlaybackCache(new OfflineLibrary(path.join(app.getPath('userData'), 'playback-cache')), () => {
    const mb = getDb().settings.playbackCacheMB ?? 512;
    return mb === -1 ? Infinity : Math.max(0, mb) * 1024 * 1024;
  }, protectedTracks);
}

export function setupPlaybackCacheIPC(getStatus: () => PlaybackStatus,
  resolve: (track: PersistedTrack) => Promise<SmartStreamResolution>): void {
  status = getStatus;
  ipcMain.handle('cache:lookup', (_event, id: string) => {
    const entry = getOfflineLibrary().find(id) ?? getPlaybackCache().find(id);
    return entry ? { url: pathToFileURL(entry.filePath).href, lossless: !!entry.track.lossless } : null;
  });
  ipcMain.handle('cache:fill', () => getPlaybackCache().fill(resolve));
  ipcMain.handle('cache:cancel', () => getPlaybackCache().cancel());
  ipcMain.handle('cache:previewTrip', (_event, request: TripRequest) => getPlaybackCache().preview(request));
  ipcMain.handle('cache:isPinned', (_event, id: string) => Boolean(getDb().pinnedMixes[id]?.length));
  ipcMain.handle('cache:pinMix', (_event, id: string, tracks: string[]) => {
    pinMix(id, tracks);
    getPlaybackCache().enforceLimit();
  });
  ipcMain.handle('cache:info', () => getPlaybackCache().summary());
  ipcMain.handle('cache:configure', async (_event, limitMB: number, minutes: number | null = null) => {
    if ((minutes !== null && ![60,180,360].includes(minutes)) ||
        (limitMB === -1 && minutes === null) || ![-1,0,128,256,512,1024,2048,4096].includes(limitMB)) throw new Error('Invalid cache size limit');
    const cache = getPlaybackCache(); cache.cancel();
    updateSettings({ playbackCacheMB: limitMB, playbackCacheMinutes: minutes ?? undefined });
    cache.enforceLimit();
    return cache.summary();
  });
  ipcMain.handle('cache:clear', async () => { const cache = getPlaybackCache(); await cache.clear(); return cache.summary(); });
}
