import { concurrencyLimit, sharePending } from './asyncWork';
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
import type { AcousticAuditResult, AcousticAuditVerdict } from '../shared/acousticAudit';

export interface OfflineEntry {
  track: PersistedTrack;
  filePath: string;
  bytes: number;
  savedAt: number;
  lastAccessed?: number;
  acousticVerdict?: AcousticAuditVerdict;
  acousticCutoffHz?: number;
  acousticSampleRate?: number;
  acousticBitDepth?: number;
  acousticIdentity?: string;
  attribution?: DownloadedAudio;
}

export interface OfflineAcousticAuditSnapshot {
  verdict: AcousticAuditVerdict;
  cutoffHz?: number;
  sampleRate?: number;
  bitDepth?: number;
  identity?: string;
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
    try {
      const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'));
      for (const [key, entry] of Object.entries<OfflineEntry>(index)) {
        if (typeof entry?.track?.id !== 'string' || this.key(entry.track.id) !== key ||
            entry.filePath !== path.join(root, key + '.mka') || !Number.isFinite(entry.bytes) || entry.bytes <= 0) continue;
        this.entries[key] = entry;
      }
    } catch { /* first run */ }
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
  *analysisEntries(): Iterable<OfflineEntry> {
    for (const key in this.entries) {
      const entry = this.entries[key];
      if (path.dirname(entry.filePath) === this.root && this.key(entry.track.id) === key) yield entry;
    }
  }
  list(): OfflineEntry[] {
    return Object.values(this.entries).filter(e => this.find(e.track.id)).sort((a,b) => b.savedAt - a.savedAt);
  }
  async listAsync(): Promise<OfflineEntry[]> {
    const entries = await fs.promises.readdir(this.root, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const files = new Set(entries.filter(file => file.isFile()).map(file => file.name));
    return Object.values(this.entries).filter(entry => files.has(path.basename(entry.filePath)))
      .sort((a, b) => b.savedAt - a.savedAt);
  }
  recordAcousticVerdicts(updates: Map<OfflineEntry, AcousticAuditVerdict | OfflineAcousticAuditSnapshot>): void {
    const previous = new Map<OfflineEntry, Pick<OfflineEntry, 'acousticVerdict' | 'acousticCutoffHz' | 'acousticSampleRate' | 'acousticBitDepth' | 'acousticIdentity'>>();
    for (const [entry, update] of updates) {
      if (this.find(entry.track.id) !== entry) continue;
      const next: OfflineAcousticAuditSnapshot = typeof update === 'string' ? { verdict: update } : update;
      const nextCutoff = typeof next.cutoffHz === 'number' && Number.isFinite(next.cutoffHz) ? next.cutoffHz : undefined;
      const nextSampleRate = typeof next.sampleRate === 'number' && Number.isFinite(next.sampleRate) ? next.sampleRate : undefined;
      const nextBitDepth = typeof next.bitDepth === 'number' && Number.isFinite(next.bitDepth) ? next.bitDepth : undefined;
      if (
        entry.acousticVerdict === next.verdict &&
        entry.acousticCutoffHz === nextCutoff &&
        entry.acousticSampleRate === nextSampleRate &&
        entry.acousticBitDepth === nextBitDepth &&
        entry.acousticIdentity === next.identity
      ) {
        continue;
      }
      previous.set(entry, {
        acousticVerdict: entry.acousticVerdict,
        acousticCutoffHz: entry.acousticCutoffHz,
        acousticSampleRate: entry.acousticSampleRate,
        acousticBitDepth: entry.acousticBitDepth,
        acousticIdentity: entry.acousticIdentity,
      });
      entry.acousticVerdict = next.verdict;
      entry.acousticCutoffHz = nextCutoff;
      entry.acousticSampleRate = nextSampleRate;
      entry.acousticBitDepth = nextBitDepth;
      entry.acousticIdentity = next.identity;
    }
    if (!previous.size) return;
    try { this.persist(); }
    catch (error) {
      for (const [entry, snapshot] of previous) Object.assign(entry, snapshot);
      throw error;
    }
  }
  recordAcousticReportUpdates(updates: Map<OfflineEntry, { verdict: AcousticAuditVerdict; report: AcousticAuditResult; identity?: string }>): void {
    const snapshots = new Map<OfflineEntry, OfflineAcousticAuditSnapshot>();
    for (const [entry, { verdict, report, identity }] of updates) {
      snapshots.set(entry, {
        verdict,
        cutoffHz: report.cutoffHz,
        sampleRate: report.sampleRate,
        bitDepth: report.bitDepth,
        identity,
      });
    }
    this.recordAcousticVerdicts(snapshots);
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
  ipcMain.handle('offline:list', () => getOfflineLibrary().listAsync());
  ipcMain.handle('offline:remove', (_event, id: string) => {
    try { getOfflineLibrary().remove(id); return { ok: true }; } catch (error: any) { return { ok: false, error: error.message }; }
  });
  const download = sharePending<OfflineEntry>();
  const slot = concurrencyLimit(3);
  ipcMain.handle('offline:save', async (_event, track: PersistedTrack) => {
    try {
      const entry = await download(track.id, () => slot(async () => {
        const library = getOfflineLibrary();
        const existing = library.find(track.id);
        if (existing) return existing;
        const saved = await saveResolvedAudio(
          excluded => resolve(track, excluded),
          (url, headers, stream) => library.save(track, url, headers, undefined, downloadedAudio(stream, 'mka', stream.codec)),
        );
        if (!saved) throw new Error('No audio stream available');
        return saved.value;
      }));
      return { ok: true, entry };
    } catch (error: any) { return { ok: false, error: error.message }; }
  });
}
