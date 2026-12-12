import { app, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import type { PersistedTrack } from './db';
import { readArtwork } from './artwork';
import { pathToFileURL } from 'url';
import { downloadedAudio, saveResolvedAudio } from './downloadRouting';
import type { SmartStreamResolution } from './providers';
import type { DownloadedAudio } from '../shared/downloadAudio';
import type { AcousticAuditVerdict } from '../shared/acousticAudit';

export interface OfflineEntry {
  track: PersistedTrack;
  filePath: string;
  bytes: number;
  savedAt: number;
  lastAccessed?: number;
  acousticVerdict?: AcousticAuditVerdict;
  attribution?: DownloadedAudio;
}

/** Only committed, complete files are visible. Explicit saves are never evicted automatically. */
export class OfflineLibrary {
  private entries: Record<string, OfflineEntry> = {};
  private pending = new Map<string, Promise<OfflineEntry>>();
  constructor(private root: string) {
    fs.mkdirSync(root, { recursive: true });
    // Recover space from downloads interrupted by a previous process crash.
    for (const name of fs.readdirSync(root)) {
      if (/^[a-f0-9]{64}\.part\.mka$/.test(name)) fs.rmSync(path.join(root, name), { force: true });
    }
    try { this.entries = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8')); } catch { /* first run */ }
  }
  private key(id: string): string { return crypto.createHash('sha256').update(id).digest('hex'); }
  private persist(): void {
    const dest = path.join(this.root, 'index.json');
    fs.writeFileSync(dest + '.tmp', JSON.stringify(this.entries));
    fs.renameSync(dest + '.tmp', dest);
  }
  find(id: string): OfflineEntry | null {
    const entry = this.entries[this.key(id)];
    if (!entry || path.dirname(entry.filePath) !== this.root || !fs.existsSync(entry.filePath)) return null;
    return entry;
  }
  list(): OfflineEntry[] {
    return Object.values(this.entries).filter(e => this.find(e.track.id)).sort((a,b) => b.savedAt - a.savedAt);
  }
  recordAcousticVerdicts(updates: Map<OfflineEntry, AcousticAuditVerdict>): void {
    const previous = new Map<OfflineEntry, AcousticAuditVerdict | undefined>();
    for (const [entry, verdict] of updates) {
      if (this.find(entry.track.id) !== entry || entry.acousticVerdict === verdict) continue;
      previous.set(entry, entry.acousticVerdict);
      entry.acousticVerdict = verdict;
    }
    if (!previous.size) return;
    try { this.persist(); }
    catch (error) {
      for (const [entry, verdict] of previous) entry.acousticVerdict = verdict;
      throw error;
    }
  }
  async save(track: PersistedTrack, url: string, headers?: Record<string, string>, signal?: AbortSignal, attribution?: DownloadedAudio): Promise<OfflineEntry> {
    const existing = this.find(track.id);
    if (existing) return existing;
    const key = this.key(track.id);
    const waiting = this.pending.get(key);
    if (waiting) return waiting;
    const task = (async () => {
      const filePath = path.join(this.root, key + '.mka');
      const temporary = path.join(this.root, key + '.part.mka');
      const coverPath = path.join(this.root, key + '.cover.png');
      try {
        const args = ['-nostdin', '-v', 'error', '-xerror', '-y'];
        if (headers && Object.keys(headers).length) args.push('-headers', Object.entries(headers).map(([k,v]) => `${k}: ${v}\r\n`).join(''));
        args.push('-i', url, '-map', '0:a:0', '-vn', '-c:a', 'copy', '-metadata', `title=${track.title}`, '-metadata', `artist=${track.artist}`, temporary);
        await new Promise<void>((resolve, reject) => execFile('ffmpeg', args, { timeout: 180000, signal }, err => {
          if (!err) resolve();
          else if (err.code === 'ENOENT') reject(err);
          else reject(new Error('Failed to save audio offline'));
        }));
        let bytes = fs.statSync(temporary).size;
        if (!bytes) throw new Error('Audio file is empty');
        const cover = track.thumbnail ? await readArtwork(track.thumbnail, signal) : null;
        if (signal?.aborted) throw new Error('Save cancelled');
        if (cover) { fs.writeFileSync(coverPath, cover); bytes += cover.length; }
        fs.renameSync(temporary, filePath);
        // Do not persist short-lived signed stream URLs or request headers.
        const { id, title, artist, album, duration, source, spotifyUri, isrc } = track;
        const metadata: PersistedTrack = { id, title, artist, album, duration, source, spotifyUri, isrc, thumbnail: cover ? pathToFileURL(coverPath).href : track.thumbnail };
        const entry = { track: metadata, filePath, bytes, savedAt: Date.now(), attribution };
        this.entries[key] = entry;
        try { this.persist(); } catch (error) { delete this.entries[key]; fs.rmSync(filePath, { force: true }); fs.rmSync(coverPath, { force: true }); throw error; }
        return entry;
      } catch (error) {
        fs.rmSync(filePath, { force: true });
        fs.rmSync(coverPath, { force: true });
        throw error;
      } finally { fs.rmSync(temporary, { force: true }); }
    })().finally(() => this.pending.delete(key));
    this.pending.set(key, task);
    return task;
  }
  touch(id: string): OfflineEntry | null {
    const entry = this.find(id);
    if (entry) { entry.lastAccessed = Date.now(); this.persist(); }
    return entry;
  }
  remove(id: string): void {
    const key = this.key(id);
    if (this.pending.has(key)) throw new Error('Wait for the download to finish');
    const entry = this.entries[key];
    if (entry && path.dirname(entry.filePath) === this.root) fs.rmSync(entry.filePath, { force: true });
    fs.rmSync(path.join(this.root, key + '.cover.png'), { force: true });
    delete this.entries[key];
    this.persist();
  }
}
let instance: OfflineLibrary | undefined;
export const getOfflineLibrary = () => instance ??= new OfflineLibrary(path.join(app.getPath('userData'), 'offline-audio'));

export function setupOfflineIPC(resolve: (track: PersistedTrack, excludedSources: string[]) => Promise<SmartStreamResolution>): void {
  ipcMain.handle('offline:find', (_event, id: string) => getOfflineLibrary().find(id));
  ipcMain.handle('offline:list', () => getOfflineLibrary().list());
  ipcMain.handle('offline:remove', (_event, id: string) => {
    try { getOfflineLibrary().remove(id); return { ok: true }; } catch (error: any) { return { ok: false, error: error.message }; }
  });
  ipcMain.handle('offline:save', async (_event, track: PersistedTrack) => {
    try {
      const library = getOfflineLibrary();
      const existing = library.find(track.id);
      if (existing) return { ok: true, entry: existing };
      const saved = await saveResolvedAudio(
        excluded => resolve(track, excluded),
        (url, headers, stream) => library.save(track, url, headers, undefined, downloadedAudio(stream, 'mka', stream.codec)),
      );
      if (!saved) throw new Error('No audio stream available');
      return { ok: true, entry: saved.value };
    } catch (error: any) { return { ok: false, error: error.message }; }
  });
}
