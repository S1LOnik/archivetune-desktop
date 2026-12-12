import { app, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { LanMirror } from './lanMirror';
import { getDb, type PersistedTrack } from './db';
import { readArtwork } from './artwork';
import { pathToFileURL } from 'url';
import { saveResolvedAudio } from './downloadRouting';
import type { SmartStreamResolution } from './providers';
import { canUpgrade } from '../shared/acousticAudit';
import { downloadCandidate, upgradeStreams, verifiedHiRes } from './hiRes';
import { audioFileStamp, localAudioIdentity } from './audioFileIdentity';
import type { AcousticAuditVerdict, DownloadAudit } from '../shared/acousticAudit';

export interface OfflineEntry {
  track: PersistedTrack;
  filePath: string;
  bytes: number;
  savedAt: number;
  lastAccessed?: number;
  audit?: DownloadAudit;
  acousticVerdict?: AcousticAuditVerdict;
}

/** Only committed, complete files are visible. Explicit saves are never evicted automatically. */
export class OfflineLibrary {
  private entries: Record<string, OfflineEntry> = {};
  private pending = new Map<string, Promise<OfflineEntry>>();
  constructor(private root: string) {
    fs.mkdirSync(root, { recursive: true });
    try { this.entries = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8')); } catch { /* first run */ }
    // Recover space from downloads interrupted by a previous process crash.
    for (const name of fs.readdirSync(root)) {
      if (/^[a-f0-9]{64}\.part\.mka$/.test(name)) fs.rmSync(path.join(root, name), { force: true });
      if (/^[a-f0-9]{64}\.rollback$/.test(name)) {
        const key = name.slice(0, 64);
        const file = path.join(root, key + '.mka');
        const backup = path.join(root, name);
        const audit = this.entries[key]?.audit;
        if (audit && audit.identity !== localAudioIdentity(file)) fs.renameSync(backup, file);
        if (audit) fs.rmSync(backup, { force: true });
      }
    }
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
    if (!entry.audit || entry.audit.identity !== localAudioIdentity(entry.filePath)) {
      delete entry.audit;
      delete entry.acousticVerdict;
    }
    return entry;
  }
  list(): OfflineEntry[] {
    return Object.values(this.entries).filter(e => this.find(e.track.id)).sort((a,b) => b.savedAt - a.savedAt);
  }
  recordAcousticVerdict(entry: OfflineEntry, result: { verdict: AcousticAuditVerdict; audit: DownloadAudit }): boolean {
    if (this.find(entry.track.id) !== entry || localAudioIdentity(entry.filePath) !== result.audit.identity) return false;
    const previous = entry.acousticVerdict;
    const previousAudit = entry.audit;
    entry.audit = result.audit;
    entry.acousticVerdict = result.verdict;
    try { this.persist(); }
    catch (error) {
      entry.audit = previousAudit;
      entry.acousticVerdict = previous;
      throw error;
    }
    return true;
  }
  async save(track: PersistedTrack, url: string, headers?: Record<string, string>, signal?: AbortSignal): Promise<OfflineEntry> {
    const existing = this.find(track.id);
    if (existing) return existing;
    const key = this.key(track.id);
    if (this.upgrading.has(track.id)) throw new Error('Wait for the upgrade to finish');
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
        const entry = { track: metadata, filePath, bytes, savedAt: Date.now() };
        this.entries[key] = entry;
        try { this.persist(); } catch (error) { delete this.entries[key]; fs.rmSync(filePath, { force: true }); fs.rmSync(coverPath, { force: true }); throw error; }
        void new LanMirror(getDb().settings).uploadAudio(id, filePath);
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
  private upgrading = new Set<string>();

  async upgrade(id: string, streams = upgradeStreams, download = downloadCandidate): Promise<boolean> {
    const entry = this.find(id);
    const original = entry?.audit;
    if (!entry || !original || !canUpgrade(original.verdict) || !entry.track.isrc || this.upgrading.has(id)) return false;
    const key = this.key(id);
    const file = entry.filePath;
    const temp = path.join(this.root, key + '.part.mka');
    const backup = path.join(this.root, key + '.rollback');
    this.upgrading.add(id);
    try {
      for await (const url of streams(entry.track)) {
        const report = await download(entry.track, url, temp).catch(() => null);
        if (!verifiedHiRes(report)) continue;
        if (this.find(id)?.audit !== original) return false;
        const bytes = fs.statSync(temp).size;
        if (!bytes) continue;
        const coverBytes = Math.max(0, entry.bytes - fs.statSync(file).size);
        // Keep the original inode until the index rename commits. Readers always see a complete file.
        fs.linkSync(file, backup);
        try {
          fs.renameSync(temp, file);
          const stamp = audioFileStamp(file);
          if (!stamp) throw new Error('Missing replacement file');
          this.entries[key] = { ...entry, bytes: bytes + coverBytes, acousticVerdict: report.verdict,
            audit: { ...stamp, verdict: 'Authentic Hi-Res', scannedAt: Date.now(), sampleRate: report.sampleRate,
              bitDepth: report.bitDepth || null, cutoffHz: report.cutoffHz } };
          this.persist();
        } catch (error) {
          this.entries[key] = entry;
          fs.renameSync(backup, file);
          fs.rmSync(backup, { force: true });
          throw error;
        }
        fs.rmSync(backup, { force: true });
        void new LanMirror(getDb().settings).uploadAudio(id, file);
        return true;
      }
      return false;
    } finally {
      this.upgrading.delete(id);
      fs.rmSync(temp, { force: true });
    }
  }

  touch(id: string): OfflineEntry | null {
    const entry = this.find(id);
    if (entry) { entry.lastAccessed = Date.now(); this.persist(); }
    return entry;
  }
  remove(id: string): void {
    const key = this.key(id);
    if (this.pending.has(key) || this.upgrading.has(id)) throw new Error('Wait for the download to finish');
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
  ipcMain.handle('offline:upgrade', (_event, id: string) => getOfflineLibrary().upgrade(id));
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
      const entry = await saveResolvedAudio(
        excluded => resolve(track, excluded),
        (url, headers) => library.save(track, url, headers),
      );
      if (!entry) throw new Error('No audio stream available');
      return { ok: true, entry };
    } catch (error: any) { return { ok: false, error: error.message }; }
  });
}
