import { app, ipcMain } from 'electron';
import path from 'path';
import { previewTripPack, type TripCopy, type TripRequest } from './tripPack';
import { getOfflineLibrary, OfflineLibrary } from './offline';
import { getDb, pinMix, updateSettings, PersistedTrack } from './db';
import { getWarmedStreamCache, type TrackKeyInput, type WarmedStreamEntry, type WarmedStreamResult } from './warmedStreamCache';

export class PlaybackCache {
  private controllers = new Set<AbortController>();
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
  private trim(): void {
    const entries = this.library.list();
    let total = entries.reduce((n,e) => n + e.bytes, 0);
    const limit = this.limit();
    if (total <= limit) return;
    const pins = this.pins();
    entries.sort((a,b) => (a.lastAccessed || a.savedAt) - (b.lastAccessed || b.savedAt));
    for (const entry of entries) {
      if (total <= limit) break;
      if (pins.has(entry.track.id)) continue;
      this.library.remove(entry.track.id); total -= entry.bytes;
    }
  }
  find(id: string) {
    if (this.limit() <= 0 && !this.pins().has(id)) return null;
    return this.library.touch(id);
  }
  info() {
    const entries = this.library.list();
    return { bytes: entries.reduce((n,e) => n + e.bytes, 0), count: entries.length, limitMB: this.limit() / 1024 / 1024 };
  }
  *analysisEntries() {
    if (this.limit() > 0) return yield* this.library.analysisEntries();
    const pins = this.pins();
    for (const entry of this.library.analysisEntries()) {
      if (pins.has(entry.track.id)) yield entry;
    }
  }
  list() {
    const pins = this.pins();
    return this.library.list().filter(entry => this.limit() > 0 || pins.has(entry.track.id));
  }
  cancel(): void {
    ++this.revision;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const controller of this.controllers) controller.abort();
  }
  async store(track: PersistedTrack, url: string, headers?: Record<string,string>): Promise<void> {
    const revision = this.revision;
    if (this.limit() <= 0 || this.library.find(track.id)) return;
    const controller = new AbortController(); this.controllers.add(controller);
    try {
      const entry = await this.library.save(track, url, headers, controller.signal);
      if (this.pins().has(track.id)) { this.trim(); return; }
      if (entry.bytes > this.limit()) { this.library.remove(track.id); return; }
      if (revision !== this.revision) {
        this.library.remove(track.id);
        return;
      }
      this.trim();
    } finally { this.controllers.delete(controller); }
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
export function getPlaybackCache() {
  return instance ??= new PlaybackCache(new OfflineLibrary(path.join(app.getPath('userData'), 'playback-cache')), () => Math.max(0, getDb().settings.playbackCacheMB ?? 512) * 1024 * 1024);
}
export function setupPlaybackCacheIPC(): void {
  ipcMain.handle('cache:previewTrip', (_event, request: TripRequest) => getPlaybackCache().preview(request));
  ipcMain.handle('cache:isPinned', (_event, id: string) => Boolean(getDb().pinnedMixes[id]?.length));
  ipcMain.handle('cache:pinMix', (_event, id: string, tracks: string[]) => {
    pinMix(id, tracks);
    getPlaybackCache().enforceLimit();
  });
  ipcMain.handle('cache:info', () => getPlaybackCache().info());
  ipcMain.handle('cache:configure', async (_event, limitMB: number) => {
    if (![0,128,256,512,1024,2048].includes(limitMB)) throw new Error('Invalid cache size limit');
    const cache = getPlaybackCache(); cache.cancel();
    updateSettings({ playbackCacheMB: limitMB });
    cache.enforceLimit();
    return cache.info();
  });
  ipcMain.handle('cache:clear', async () => { const cache = getPlaybackCache(); await cache.clear(); return cache.info(); });
}
