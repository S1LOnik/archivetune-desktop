import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { archiveLyricsMetadata, archiveSpelling, normalizeLyricsText } from '../shared/lyricsSearch';
import { normalizeLyricsGithubRepo } from '../shared/lyricsArchiveConfig';
import { parsePipelineLyrics, pipelineMetadataKeys, pipelineTrackPath, type PipelineLyricsRecord } from './pipelineLyrics';

interface LyricsTrack {
  id?: string;
  spotifyUri?: string;
  isrc?: string;
  title: string;
  artist: string;
  duration: number;
}

export interface LyricsArchiveRecord extends Omit<LyricsTrack, 'id' | 'spotifyUri'> {
  yt?: string;
  sp?: string;
  syncedLyrics?: string;
  plainLyrics?: string;
  pipeline?: PipelineLyricsRecord;
  hq_version?: number | null;
}

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SHARD_BYTES = 2 * 1024 * 1024;

function youtubeId(value?: string): string | undefined {
  const id = value?.replace(/^(?:yt|youtube):/, '');
  return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : undefined;
}

function spotifyId(value?: string): string | undefined {
  const id = value?.replace(/^(?:sp:|spotify:(?:track:)?)|^https:\/\/open\.spotify\.com\/(?:intl-[a-z]+\/)?track\//, '').split(/[?#]/, 1)[0];
  return id && /^[A-Za-z0-9]{22}$/.test(id) ? id : undefined;
}

function isrcId(value?: string): string | undefined {
  const id = value?.replace(/^isrc:/i, '').replace(/[\s-]/g, '').toUpperCase();
  return id && /^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(id) ? id : undefined;
}

function recordKeys(yt: string | undefined, sp: string | undefined, isrc: string | undefined, title: string, artist: string): string[] {
  const normalizedTitle = normalizeLyricsText(title);
  const normalizedArtist = normalizeLyricsText(artist);
  return [
    yt && `yt:${yt}`,
    sp && `sp:${sp}`,
    isrc && `isrc:${isrc}`,
    normalizedTitle && normalizedArtist && `meta:${normalizedTitle}|${normalizedArtist}`,
  ].filter((key): key is string => Boolean(key));
}

export function lyricsArchiveKeys(track: LyricsTrack): string[] {
  const keys = recordKeys(youtubeId(track.id), spotifyId(track.spotifyUri) || spotifyId(track.id), isrcId(track.isrc), track.title, track.artist);
  const alias = archiveLyricsMetadata(track.title, track.artist);
  if (alias) keys.push(...recordKeys(undefined, undefined, undefined, alias.title, alias.artist));
  return [...new Set(keys)];
}

function lyricsRecordKeys(record: LyricsArchiveRecord): string[] {
  return [...new Set([
    ...recordKeys(record.yt, record.sp, record.isrc, record.title, record.artist),
    ...(record.pipeline?.track.keys ?? []),
    ...pipelineMetadataKeys(record.title, record.artist, record.pipeline?.track.duration_ms ?? Math.round(record.duration * 1000)),
  ])];
}

export function lyricsArchiveShard(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 2);
}

function durationDistance(a: number, b: number): number {
  return a > 0 && b > 0 ? Math.abs(a - b) : Infinity;
}

function matchesSpelling(track: LyricsTrack, record: LyricsArchiveRecord): boolean {
  const title = archiveSpelling(record.title);
  const artist = archiveSpelling(record.artist);
  if (archiveSpelling(track.title) === title && archiveSpelling(track.artist) === artist) return true;
  const alias = archiveLyricsMetadata(track.title, track.artist);
  return !!alias && archiveSpelling(alias.title) === title && archiveSpelling(alias.artist) === artist;
}

function hqVersion(record: LyricsArchiveRecord): number {
  return record.pipeline?.hq_version ?? record.hq_version ?? 0;
}

function bestMatch(records: readonly LyricsArchiveRecord[], key: string, track: LyricsTrack): LyricsArchiveRecord | undefined {
  let best: LyricsArchiveRecord | undefined;
  let distance = Infinity;
  for (const record of records) {
    if (!lyricsRecordKeys(record).includes(key)) continue;
    const gap = durationDistance(record.duration, track.duration);
    if (!/^(?:yt|sp|isrc):/.test(key)) {
      if (gap > 2 || gap > track.duration * 0.05 || !matchesSpelling(track, record)) continue;
    }
    if (!best || hqVersion(record) > hqVersion(best) || (hqVersion(record) === hqVersion(best) && gap < distance)) {
      best = record;
      distance = gap;
    }
  }
  return best;
}

function parseRecord(value: unknown): LyricsArchiveRecord | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as Record<string, unknown>;
  if ('schema_version' in item) return fromPipeline(parsePipelineLyrics(value));
  if (typeof item.title !== 'string' || typeof item.artist !== 'string' || !item.title.trim() ||
      typeof item.duration !== 'number' || !Number.isFinite(item.duration) || item.duration < 0) return undefined;
  const yt = typeof item.yt === 'string' ? youtubeId(item.yt) : undefined;
  const sp = typeof item.sp === 'string' ? spotifyId(item.sp) : undefined;
  const isrc = typeof item.isrc === 'string' ? isrcId(item.isrc) : undefined;
  const syncedLyrics = typeof item.syncedLyrics === 'string' && item.syncedLyrics.trim() ? item.syncedLyrics : undefined;
  const plainLyrics = typeof item.plainLyrics === 'string' && item.plainLyrics.trim() ? item.plainLyrics : undefined;
  if ((!syncedLyrics && !plainLyrics) || (!yt && !sp && !isrc && !item.artist.trim())) return undefined;
  if (item.title.length > 1024 || item.artist.length > 1024 ||
      (syncedLyrics?.length ?? 0) + (plainLyrics?.length ?? 0) > 256 * 1024) return undefined;
  const record = { yt, sp, isrc, title: item.title.trim(), artist: item.artist.trim(), duration: item.duration, syncedLyrics, plainLyrics,
    hq_version: typeof item.hq_version === 'number' && Number.isSafeInteger(item.hq_version) && item.hq_version >= 0
      ? item.hq_version : undefined,
    pipeline: parsePipelineLyrics(item.pipeline) };
  if (!yt && !sp && !isrc && (record.duration <= 0 || !lyricsRecordKeys(record).length)) return undefined;
  return record;
}

function fromPipeline(pipeline?: PipelineLyricsRecord): LyricsArchiveRecord | undefined {
  if (!pipeline) return undefined;
  const { title, artist, duration_ms, keys } = pipeline.track;
  return {
    yt: keys.find(key => key.startsWith('yt:'))?.slice(3),
    sp: keys.find(key => key.startsWith('sp:'))?.slice(3),
    isrc: keys.find(key => key.startsWith('isrc:'))?.slice(5),
    title, artist, duration: duration_ms / 1000, syncedLyrics: pipeline.lrc, pipeline,
  };
}

export function parseLyricsArchive(content: string, format: 'json' | 'jsonl'): LyricsArchiveRecord[] {
  const normalized = content.replace(/^\uFEFF/, '');
  const values: unknown = format === 'json'
    ? JSON.parse(normalized)
    : normalized.split(/\r?\n/).filter(line => line.trim()).map(line => JSON.parse(line));
  if (!Array.isArray(values)) throw new Error('Expected an array of lyrics records');
  return values.map((value, index) => {
    const record = parseRecord(value);
    if (!record) throw new Error(`Invalid lyrics record ${index + 1}`);
    return record;
  });
}

function encodeRecords(records: readonly LyricsArchiveRecord[], format: 'json' | 'jsonl', canonical = false): string {
  if (format === 'json') return JSON.stringify(records) + '\n';
  return records.map(record => {
    if (!canonical) return JSON.stringify(record) + '\n';
    const pipeline = record.pipeline ?? parsePipelineLyrics({
      schema_version: 1,
      track: {
        title: record.title, artist: record.artist, duration_ms: Math.round(record.duration * 1000),
        keys: lyricsRecordKeys(record).filter(key => /^(?:yt|sp|isrc):/.test(key)).sort(),
      },
      lrc: record.syncedLyrics,
    });
    if (!pipeline) throw new Error(`“${record.title}” has no pipeline-compatible timed lyrics. Use JSON export to preserve it.`);
    return JSON.stringify(pipeline) + '\n';
  }).join('');
}

function identity(record: LyricsArchiveRecord): string {
  const keys = lyricsRecordKeys(record);
  const key = keys[0];
  return key.startsWith('meta:') ? `${key}|${record.duration}` : key;
}

async function fetchShard(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(url.endsWith('/index.json') ? 4000 : 1100) });
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const data: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(data, size);
      size += value.byteLength;
      const limit = url.endsWith('/index.json') ? 32 * 1024 * 1024 : MAX_SHARD_BYTES;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      data.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function json(value: unknown): unknown {
  return Buffer.isBuffer(value) ? JSON.parse(value.toString('utf8')) : value;
}

function decodeIndex(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null;
  const { schema_version, keys } = value as Record<string, unknown>;
  return schema_version === 1 && keys && typeof keys === 'object' && !Array.isArray(keys)
    ? keys as Record<string, unknown> : null;
}

type Shard = Map<string, LyricsArchiveRecord[]>;

function decodeShard(value: unknown): Shard | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const shard: Shard = new Map();
  for (const [key, entries] of Object.entries(value)) {
    const records = (Array.isArray(entries) ? entries : [entries])
      .map(parseRecord)
      .filter((record): record is LyricsArchiveRecord => Boolean(record && lyricsRecordKeys(record).includes(key)));
    if (records.length) shard.set(key, records);
  }
  return shard;
}

export class LyricsArchive {
  private records = new Map<string, LyricsArchiveRecord>();
  private byKey: Shard = new Map();
  private shards = new Map<string, { expiresAt: number; contents: Promise<Shard | null> }>();
  private canonical = new Map<string, { expiresAt: number; contents: Promise<unknown> }>();

  constructor(private file: string, private request = fetchShard, private now = Date.now) {
    try {
      for (const record of parseLyricsArchive(fs.readFileSync(file, 'utf8'), 'jsonl')) {
        this.records.set(identity(record), record);
      }
    } catch { /* The local archive may not exist yet. */ }
    this.reindex();
  }

  private reindex(): void {
    this.byKey.clear();
    for (const record of this.records.values()) {
      for (const key of lyricsRecordKeys(record)) {
        const entries = this.byKey.get(key);
        if (entries) entries.push(record);
        else this.byKey.set(key, [record]);
      }
    }
  }

  private commit(records: Map<string, LyricsArchiveRecord>): void {
    const content = encodeRecords([...records.values()], 'jsonl');
    if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error('Lyrics database exceeds 16 MB');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temporary = this.file + '.tmp';
    try {
      fs.writeFileSync(temporary, content, { mode: 0o600 });
      fs.renameSync(temporary, this.file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    this.records = records;
    this.reindex();
  }

  importFile(file: string, format: 'json' | 'jsonl'): number {
    if (fs.statSync(file).size > MAX_FILE_BYTES) throw new Error('Lyrics database exceeds 16 MB');
    const imported = parseLyricsArchive(fs.readFileSync(file, 'utf8'), format);
    const records = new Map(this.records);
    for (const record of imported) records.set(identity(record), record);
    if (imported.length) this.commit(records);
    return imported.length;
  }

  exportFile(file: string, format: 'json' | 'jsonl'): number {
    fs.writeFileSync(file, encodeRecords([...this.records.values()], format, true));
    return this.records.size;
  }

  lookupLocal(track: LyricsTrack, exactOnly = false): LyricsArchiveRecord | undefined {
    for (const key of this.lookupKeys(track)) {
      if (exactOnly && !/^(?:yt|sp|isrc):/.test(key)) continue;
      const record = bestMatch(this.byKey.get(key) ?? [], key, track);
      if (record) return record;
    }
    return undefined;
  }

  private lookupKeys(track: LyricsTrack): string[] {
    const keys = lyricsArchiveKeys(track);
    const exact = keys.filter(key => !key.startsWith('meta:'));
    const ms = Math.round(track.duration * 1000);
    const primary = pipelineMetadataKeys(track.title, track.artist, ms);
    const metadata = keys.filter(key => key.startsWith('meta:'));
    const alias = archiveLyricsMetadata(track.title, track.artist);
    const fallback = alias && (alias.title !== track.title || alias.artist !== track.artist)
      ? [ms, ms - 2000, ms + 2000].flatMap(time => pipelineMetadataKeys(alias.title, alias.artist, time))
      : [];
    return [...new Set([...exact, ...primary, ...metadata.slice(0, 1), ...fallback, ...metadata.slice(1)])];
  }

  private canonicalFile(url: string): Promise<unknown> {
    const cached = this.canonical.get(url);
    if (cached && cached.expiresAt > this.now()) return cached.contents;
    const entry = {
      expiresAt: Infinity,
      contents: Promise.resolve().then(() => this.request(url)).then(raw => {
        const value = json(raw);
        if (url.endsWith('/index.json')) return decodeIndex(value);
        const expected = url.slice(-69, -5);
        if (Buffer.isBuffer(raw) && createHash('sha256').update(raw).digest('hex') !== expected) return null;
        return fromPipeline(parsePipelineLyrics(value)) ?? null;
      }).catch(() => null),
    };
    void entry.contents.then(value => { entry.expiresAt = this.now() + (value ? 30 * 60_000 : 60_000); });
    if (this.canonical.size >= 96) {
      const oldest = this.canonical.keys().next().value;
      if (oldest) this.canonical.delete(oldest);
    }
    this.canonical.set(url, entry);
    return entry.contents;
  }

  private async lookupCanonical(repo: string, keys: string[], track: LyricsTrack): Promise<LyricsArchiveRecord | undefined> {
    if (!keys.length) return;
    const bases = ['lyrics-db', 'HEAD'].map(ref => `https://raw.githubusercontent.com/${repo}/${ref}`);
    const indexes = bases.map(base => this.canonicalFile(`${base}/index.json`));
    const candidates = indexes.map(async (pending, index) => {
      const entries = await pending as Record<string, unknown> | null;
      if (!entries) return [];
      return Promise.all(keys.map(async key => {
        const file = Object.hasOwn(entries, key) && entries[key];
        if (!pipelineTrackPath(file)) return;
        const record = await this.canonicalFile(`${bases[index]}/${file}`) as LyricsArchiveRecord | null;
        return record ? bestMatch([record], key, track) : undefined;
      }));
    });
    const matches = await Promise.all(candidates);
    for (const index of keys.keys()) {
      const candidates = matches.map(records => records[index]).filter(record => record !== undefined);
      const best = bestMatch(candidates, keys[index], track);
      if (best) return best;
    }
  }

  private remember(record: LyricsArchiveRecord): LyricsArchiveRecord {
    try {
      this.commit(new Map(this.records).set(identity(record), record));
    } catch { /* The fetched lyrics remain usable if the local disk is unavailable. */ }
    return record;
  }

  private getShard(repo: string, shard: string): Promise<Shard | null> {
    const cacheKey = `${repo.toLowerCase()}/${shard}`;
    const cached = this.shards.get(cacheKey);
    if (cached && cached.expiresAt > this.now()) return cached.contents;
    const entry = {
      expiresAt: Infinity,
      contents: (async () => {
        for (const url of [
          `https://raw.githubusercontent.com/${repo}/HEAD/index/${shard}.json`,
          `https://github.com/${repo}/releases/latest/download/index-${shard}.json`,
        ]) {
          try {
            const result = decodeShard(json(await this.request(url)));
            if (result) return result;
          } catch { /* Treat unavailable shards as misses. */ }
        }
        return null;
      })(),
    };
    void entry.contents.then(shardContents => { entry.expiresAt = this.now() + (shardContents ? 30 * 60_000 : 60_000); });
    if (this.shards.size >= 96) {
      const oldest = this.shards.keys().next().value;
      if (oldest) this.shards.delete(oldest);
    }
    this.shards.set(cacheKey, entry);
    return entry.contents;
  }

  async lookup(track: LyricsTrack, githubRepo?: string): Promise<LyricsArchiveRecord | undefined> {
    const repo = githubRepo && normalizeLyricsGithubRepo(githubRepo);
    if (!repo) return this.lookupLocal(track);
    // Recheck the cached index even on an exact disk hit. A concurrent import may
    // also have changed the local version while the requests were in flight.
    const canonical = await this.lookupCanonical(repo, this.lookupKeys(track), track);
    const exact = this.lookupLocal(track, true);
    const localMetadata = this.lookupLocal(track);
    if (canonical) {
      const exactMatch = lyricsArchiveKeys(track).some(key => !key.startsWith('meta:') && lyricsRecordKeys(canonical).includes(key));
      if (exact && !exactMatch) return exact;
      const local = exactMatch ? exact : localMetadata;
      if (local && hqVersion(local) >= hqVersion(canonical)) return local;
      return this.remember(canonical);
    }
    const keys = lyricsArchiveKeys(track).filter(key => !key.startsWith('meta:') || (!localMetadata && track.duration > 0));
    const shards = await Promise.all(keys.map(key => this.getShard(repo, lyricsArchiveShard(key))));
    // An import or parallel lookup may have filled the local database while GitHub was responding.
    for (const [index, key] of keys.entries()) {
      const filled = bestMatch(this.byKey.get(key) ?? [], key, track);
      const record = bestMatch(shards[index]?.get(key) ?? [], key, track);
      if (filled && (!record || hqVersion(filled) >= hqVersion(record))) return filled;
      if (!record) continue;
      return this.remember(record);
    }
    return this.lookupLocal(track);
  }
}
