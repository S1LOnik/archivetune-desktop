import { concurrencyLimit } from './asyncWork';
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

export interface ArchiveFetchOptions {
  ifNoneMatch?: string;
}

export type ArchiveRequest = (url: string, options?: ArchiveFetchOptions) => Promise<unknown>;

export interface LyricsArchiveRecord extends Omit<LyricsTrack, 'id' | 'spotifyUri'> {
  yt?: string;
  sp?: string;
  syncedLyrics?: string;
  plainLyrics?: string;
  instrumental?: boolean;
  contentSha256?: string;
  pipeline?: PipelineLyricsRecord;
  hq_version?: number | null;
  fetchedAt?: number;
  etag?: string;
  version?: string;
}

export type ArchiveUpgradeListener = (record: LyricsArchiveRecord, previous?: LyricsArchiveRecord) => void;

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_SHARD_BYTES = 2 * 1024 * 1024;
const LOCAL_FRESH_TTL_MS = 5 * 60_000;
const MUTABLE_REMOTE_TTL_MS = 5 * 60_000;
// Track files can be key-addressed (sha256(key)) and mutated in place on v6 -> v7 upgrades,
// so they must use short revalidation + ETag conditional GETs instead of a 30m immutable TTL.
const TRACK_REMOTE_TTL_MS = 5 * 60_000;
const NEGATIVE_REMOTE_TTL_MS = 60_000;
const ARCHIVE_FETCH_RESPONSE = Symbol('archiveFetchResponse');
const CANONICAL_TRACK_PATH_RE = /\/(tracks\/[0-9a-f]{2}\/[0-9a-f]{64}\.json)$/;
const EXACT_ARCHIVE_KEY_RE = /^(?:yt|sp|isrc):/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const SHA8_HEX_RE = /^[a-f0-9]{8}$/;

interface CanonicalIndexEntry {
  path: string;
  hqVersion?: number;
  contentSha8?: string;
  contentSha256?: string;
}

interface CanonicalFileOptions {
  bypassCache?: boolean;
  expectedKey?: string;
  expectedContentSha256?: string;
}

interface ArchiveFetchResult {
  [ARCHIVE_FETCH_RESPONSE]: true;
  notModified?: boolean;
  etag?: string;
  body: Buffer | null;
}

interface ParsedFetch {
  notModified: boolean;
  etag?: string;
  raw: unknown;
}

interface CachedRemoteEntry<T> {
  expiresAt: number;
  etag?: string;
  sourceUrl?: string;
  lastValue?: T | null;
  contents: Promise<T | null>;
}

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

function recordKeys(yt: string | undefined, sp: string | undefined, isrc: string | undefined, title?: string, artist?: string): string[] {
  const normalizedTitle = normalizeLyricsText(title || '');
  const normalizedArtist = normalizeLyricsText(artist || '');
  return [
    yt && `yt:${yt}`,
    sp && `sp:${sp}`,
    isrc && `isrc:${isrc}`,
    normalizedTitle && normalizedArtist && `meta:${normalizedTitle}|${normalizedArtist}`,
  ].filter((key): key is string => Boolean(key));
}

export function isExactArchiveKey(key: string): boolean {
  return EXACT_ARCHIVE_KEY_RE.test(key);
}

export function lyricsArchiveKeys(track: LyricsTrack): string[] {
  const keys = recordKeys(youtubeId(track.id), spotifyId(track.spotifyUri) || spotifyId(track.id), isrcId(track.isrc), track.title, track.artist);
  const alias = archiveLyricsMetadata(track.title, track.artist);
  if (alias) keys.push(...recordKeys(undefined, undefined, undefined, alias.title, alias.artist));
  return [...new Set(keys)];
}

export function lyricsArchiveRecordKeys(record: LyricsArchiveRecord): string[] {
  return lyricsRecordKeys(record);
}

export function isExactArchiveRecordMatch(track: LyricsTrack, record: LyricsArchiveRecord): boolean {
  const recKeys = lyricsRecordKeys(record);
  return lyricsArchiveKeys(track).some(key => isExactArchiveKey(key) && recKeys.includes(key));
}

function lyricsRecordKeys(record: LyricsArchiveRecord): string[] {
  return [...new Set([
    ...recordKeys(record.yt, record.sp, record.isrc, record.title, record.artist),
    ...(record.pipeline?.track?.keys ?? []),
    ...pipelineMetadataKeys(record.title || '', record.artist || '', record.pipeline?.track?.duration_ms ?? Math.round((record.duration || 0) * 1000)),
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
    const betterHq = best ? hqVersion(record) - hqVersion(best) : 1;
    const equalRank = best && betterHq === 0 && gap === distance;
    if (!best || betterHq > 0 || (betterHq === 0 && gap < distance) ||
        (equalRank && (record.fetchedAt ?? 0) > (best.fetchedAt ?? 0))) {
      best = record;
      distance = gap;
    }
  }
  return best;
}

function recordContentHash(record: LyricsArchiveRecord): string {
  return createHash('sha256').update(JSON.stringify({
    title: record.title ?? null,
    artist: record.artist ?? null,
    duration: record.duration ?? null,
    syncedLyrics: record.syncedLyrics ?? null,
    plainLyrics: record.plainLyrics ?? null,
    instrumental: Boolean(record.instrumental || record.pipeline?.instrumental),
    hqVersion: hqVersion(record),
    pipeline: record.pipeline ? {
      schema_version: record.pipeline.schema_version ?? null,
      track: record.pipeline.track ?? null,
      lrc: record.pipeline.lrc ?? null,
      words: record.pipeline.words ?? null,
      hq_version: record.pipeline.hq_version ?? null,
      instrumental: Boolean(record.pipeline.instrumental),
    } : null,
  })).digest('hex');
}

export function archiveRecordContentHash(record: LyricsArchiveRecord): string {
  const declared = record.contentSha256 ?? record.pipeline?.content_sha256;
  return declared && SHA256_HEX_RE.test(declared) ? declared : recordContentHash(record);
}

function urlPathname(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url.split(/[?#]/, 1)[0];
  }
}

function parseCanonicalIndexEntry(value: unknown): CanonicalIndexEntry | undefined {
  if (pipelineTrackPath(value)) return { path: value };
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const obj = value as Record<string, unknown>;
  if (!pipelineTrackPath(obj.path)) return undefined;
  const rawHq = obj.hq_version ?? obj.hq;
  const parsedHq = typeof rawHq === 'number' && Number.isSafeInteger(rawHq) && rawHq >= 0 ? rawHq : undefined;
  const rawSha256 = obj.content_sha256 ?? obj.sha256;
  const contentSha256 = typeof rawSha256 === 'string' && SHA256_HEX_RE.test(rawSha256) ? rawSha256 : undefined;
  const rawSha8 = obj.content_sha8 ?? obj.sha8 ?? obj.sha;
  const contentSha8 = typeof rawSha8 === 'string' && SHA8_HEX_RE.test(rawSha8)
    ? rawSha8
    : contentSha256?.slice(0, 8);
  return {
    path: obj.path,
    ...(parsedHq !== undefined ? { hqVersion: parsedHq } : {}),
    ...(contentSha8 ? { contentSha8 } : {}),
    ...(contentSha256 ? { contentSha256 } : {}),
  };
}

function isStaleLocal(record: LyricsArchiveRecord, now: number): boolean {
  return record.fetchedAt === undefined || now - record.fetchedAt >= LOCAL_FRESH_TTL_MS;
}

function shouldReplaceLocal(local: LyricsArchiveRecord, remote: LyricsArchiveRecord, now: number): boolean {
  const remoteHq = hqVersion(remote);
  const localHq = hqVersion(local);
  if (localHq > remoteHq) return false;
  if (remoteHq > localHq) return true;
  if (recordContentHash(remote) !== recordContentHash(local)) return true;
  if (remote.version && local.version !== remote.version) return true;
  if (remote.etag && local.etag !== remote.etag) return true;
  return isStaleLocal(local, now);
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
  const instrumental = item.instrumental === true;
  if ((!syncedLyrics && !plainLyrics && !instrumental) || (!yt && !sp && !isrc && !item.artist.trim())) return undefined;
  if (item.title.length > 1024 || item.artist.length > 1024 ||
      (syncedLyrics?.length ?? 0) + (plainLyrics?.length ?? 0) > 256 * 1024) return undefined;
  const contentSha256 = typeof item.contentSha256 === 'string' && SHA256_HEX_RE.test(item.contentSha256)
    ? item.contentSha256 : undefined;
  const record: LyricsArchiveRecord = {
    yt, sp, isrc,
    title: item.title.trim(),
    artist: item.artist.trim(),
    duration: item.duration,
    syncedLyrics,
    plainLyrics,
    ...(instrumental ? { instrumental: true } : {}),
    ...(contentSha256 ? { contentSha256 } : {}),
    hq_version: typeof item.hq_version === 'number' && Number.isSafeInteger(item.hq_version) && item.hq_version >= 0
      ? item.hq_version : undefined,
    fetchedAt: typeof item.fetchedAt === 'number' && Number.isFinite(item.fetchedAt) && item.fetchedAt >= 0
      ? item.fetchedAt : undefined,
    etag: typeof item.etag === 'string' && item.etag.trim() && item.etag.length <= 512 ? item.etag.trim() : undefined,
    version: typeof item.version === 'string' && item.version.trim() && item.version.length <= 512 ? item.version.trim() : undefined,
    pipeline: parsePipelineLyrics(item.pipeline),
  };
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
    title, artist, duration: duration_ms / 1000,
    ...(pipeline.lrc ? { syncedLyrics: pipeline.lrc } : {}),
    ...(pipeline.instrumental ? { instrumental: true } : {}),
    ...(pipeline.content_sha256 ? { contentSha256: pipeline.content_sha256 } : {}),
    ...(pipeline.hq_version !== undefined ? { hq_version: pipeline.hq_version } : {}),
    pipeline,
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

async function fetchShard(url: string, options?: ArchiveFetchOptions): Promise<ArchiveFetchResult | null> {
  const headers: Record<string, string> = {};
  if (options?.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch;
  const isIndex = urlPathname(url).endsWith('/index.json');
  const response = await fetch(url, {
    cache: 'no-cache',
    headers,
    signal: AbortSignal.timeout(isIndex ? 15_000 : 5_000),
  });
  const etag = response.headers.get('etag')?.trim() || undefined;
  if (response.status === 304) {
    return { [ARCHIVE_FETCH_RESPONSE]: true, notModified: true, etag: etag ?? options?.ifNoneMatch, body: null };
  }
  if (!response.ok || !response.body) return null;
  const reader = response.body.getReader();
  const data: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return { [ARCHIVE_FETCH_RESPONSE]: true, etag, body: Buffer.concat(data, size) };
      size += value.byteLength;
      const limit = isIndex ? 32 * 1024 * 1024 : MAX_SHARD_BYTES;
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

async function normalizeFetchResult(result: unknown): Promise<ParsedFetch> {
  if (result && typeof result === 'object' && ARCHIVE_FETCH_RESPONSE in result) {
    const typed = result as ArchiveFetchResult;
    return { notModified: Boolean(typed.notModified), etag: typed.etag, raw: typed.body };
  }
  if (typeof Response !== 'undefined' && result instanceof Response) {
    const etag = result.headers.get('etag')?.trim() || undefined;
    if (result.status === 304) return { notModified: true, etag, raw: null };
    if (!result.ok) return { notModified: false, etag, raw: null };
    return { notModified: false, etag, raw: Buffer.from(await result.arrayBuffer()) };
  }
  return { notModified: false, etag: undefined, raw: result };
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

// Do not evict queued or running requests. Trim as they settle, including misses.
function trimRemote<T>(cache: Map<string, CachedRemoteEntry<T>>) {
  if (cache.size <= 96) return;
  for (const [key, entry] of cache) {
    if (entry.expiresAt !== Infinity) cache.delete(key);
    if (cache.size <= 96) break;
  }
}

export class LyricsArchive {
  private requestSlot = concurrencyLimit(8);
  private records = new Map<string, LyricsArchiveRecord>();
  private byKey: Shard = new Map();
  private shards = new Map<string, CachedRemoteEntry<Shard>>();
  private canonical = new Map<string, CachedRemoteEntry<unknown>>();

  constructor(
    private file: string,
    private request: ArchiveRequest = fetchShard,
    private now = Date.now,
    private onRecordUpgraded?: ArchiveUpgradeListener,
  ) {
    try {
      for (const record of parseLyricsArchive(fs.readFileSync(file, 'utf8'), 'jsonl')) {
        this.records.set(identity(record), record);
      }
    } catch { /* The local archive may not exist yet. */ }
    this.reindex();
  }

  setOnRecordUpgraded(listener?: ArchiveUpgradeListener): void {
    this.onRecordUpgraded = listener;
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

  private canonicalFile(url: string, fetchOpts?: CanonicalFileOptions): Promise<unknown> {
    const cached = this.canonical.get(url);
    if (!fetchOpts?.bypassCache && cached && cached.expiresAt > this.now()) return cached.contents;
    const pathname = urlPathname(url);
    const isIndex = pathname.endsWith('/index.json');
    const trackMatch = CANONICAL_TRACK_PATH_RE.exec(pathname);
    const isTrackFile = Boolean(trackMatch);
    const positiveTtl = isTrackFile ? TRACK_REMOTE_TTL_MS : MUTABLE_REMOTE_TTL_MS;
    const options = !fetchOpts?.bypassCache && cached?.lastValue && cached.etag ? { ifNoneMatch: cached.etag } : undefined;
    const entry: CachedRemoteEntry<unknown> = {
      expiresAt: Infinity,
      etag: cached?.etag,
      lastValue: cached?.lastValue,
      contents: this.requestSlot(() => this.request(url, options)).then(async response => {
        const parsed = await normalizeFetchResult(response);
        if (parsed.notModified && cached?.lastValue != null) {
          entry.etag = parsed.etag ?? cached.etag;
          return cached.lastValue;
        }
        entry.etag = parsed.etag;
        const value = json(parsed.raw);
        if (isIndex) {
          const decoded = decodeIndex(value);
          if (decoded) return decoded;
          if (cached?.lastValue != null) {
            entry.etag = cached.etag;
            return cached.lastValue;
          }
          return null;
        }
        const record = fromPipeline(parsePipelineLyrics(value));
        const expected = pathname.slice(-69, -5);
        if (Buffer.isBuffer(parsed.raw)) {
          const rawSha256 = createHash('sha256').update(parsed.raw).digest('hex');
          if (rawSha256 !== expected) {
            // Support key-addressed track files (`tracks/<sha256(key)[:2]>/<sha256(key)>.json`)
            // while still rejecting corrupt content-addressed payloads.
            const candidateKeys = new Set<string>();
            if (fetchOpts?.expectedKey) candidateKeys.add(fetchOpts.expectedKey);
            if (record) {
              for (const k of lyricsRecordKeys(record)) candidateKeys.add(k);
            }
            const matchesKeyHash = [...candidateKeys].some(k =>
              createHash('sha256').update(k).digest('hex') === expected);
            if (!matchesKeyHash) return null;
            if (fetchOpts?.expectedContentSha256 && record?.contentSha256 &&
                record.contentSha256 !== fetchOpts.expectedContentSha256) {
              return null;
            }
          }
        }
        if (!record) return cached?.lastValue ?? null;
        const contentSha256 = record.contentSha256 ?? fetchOpts?.expectedContentSha256;
        const querySuffix = url.includes('?') ? url.slice(url.indexOf('?')) : '';
        return {
          ...record,
          ...(contentSha256 ? { contentSha256 } : {}),
          ...(trackMatch ? { version: `${trackMatch[1]}${querySuffix}` } : {}),
          ...(parsed.etag ? { etag: parsed.etag } : {}),
        };
      }).catch(() => {
        if (cached?.lastValue != null) {
          entry.etag = cached.etag;
          return cached.lastValue;
        }
        return null;
      }),
    };
    void entry.contents.then(value => {
      entry.lastValue = value;
      entry.expiresAt = this.now() + (value ? positiveTtl : NEGATIVE_REMOTE_TTL_MS);
      trimRemote(this.canonical);
    });
    this.canonical.delete(url);
    this.canonical.set(url, entry);
    return entry.contents;
  }

  private async lookupCanonical(repo: string, keys: string[], track: LyricsTrack): Promise<LyricsArchiveRecord | undefined> {
    if (!keys.length) return;
    const bases = ['HEAD', 'lyrics-db'].map(ref => `https://raw.githubusercontent.com/${repo}/${ref}`);
    const indexes = bases.map(base => this.canonicalFile(`${base}/index.json`));
    const candidates = indexes.map(async (pending, index) => {
      const entries = await pending as Record<string, unknown> | null;
      if (!entries) return [];
      return Promise.all(keys.map(async key => {
        if (!Object.hasOwn(entries, key)) return;
        const parsedEntry = parseCanonicalIndexEntry(entries[key]);
        if (!parsedEntry) return;
        const local = bestMatch(this.byKey.get(key) ?? [], key, track);
        const versionTag = [
          parsedEntry.hqVersion !== undefined ? `hq${parsedEntry.hqVersion}` : '',
          parsedEntry.contentSha8 ?? '',
        ].filter(Boolean).join('-');
        const expectedVersion = `${parsedEntry.path}${versionTag ? `?v=${versionTag}` : ''}`;
        const indexAdvertisesUpgrade = Boolean(
          local && (
            (parsedEntry.hqVersion !== undefined && parsedEntry.hqVersion > hqVersion(local)) ||
            (versionTag && local.version !== expectedVersion) ||
            (parsedEntry.contentSha256 && archiveRecordContentHash(local) !== parsedEntry.contentSha256)
          ),
        );
        const url = `${bases[index]}/${expectedVersion}`;
        const record = await this.canonicalFile(url, {
          bypassCache: indexAdvertisesUpgrade,
          expectedKey: key,
          expectedContentSha256: parsedEntry.contentSha256,
        }) as LyricsArchiveRecord | null;
        return record ? bestMatch([record], key, track) : undefined;
      }));
    });
    const matches = await Promise.all(candidates);
    let winner: LyricsArchiveRecord | undefined;
    for (const index of keys.keys()) {
      const candidates = matches.map(records => records[index]).filter(record => record !== undefined);
      const best = bestMatch(candidates, keys[index], track);
      if (best && (!winner || hqVersion(best) > hqVersion(winner))) winner = best;
    }
    return winner;
  }

  private remember(record: LyricsArchiveRecord, replaced?: LyricsArchiveRecord): LyricsArchiveRecord {
    const hq = record.pipeline?.hq_version ?? record.hq_version;
    const stamped: LyricsArchiveRecord = {
      ...record,
      ...(hq !== undefined && hq !== null ? { hq_version: hq } : {}),
      fetchedAt: this.now(),
    };
    const upgraded = Boolean(
      replaced && (
        hqVersion(stamped) !== hqVersion(replaced) ||
        recordContentHash(stamped) !== recordContentHash(replaced) ||
        (stamped.version && stamped.version !== replaced.version)
      ),
    );
    try {
      const next = new Map(this.records);
      const nextKey = identity(stamped);
      if (replaced) {
        const prevKey = identity(replaced);
        if (prevKey !== nextKey) next.delete(prevKey);
      }
      this.commit(next.set(nextKey, stamped));
    } catch { /* The fetched lyrics remain usable if the local disk is unavailable. */ }
    if (upgraded) {
      try {
        this.onRecordUpgraded?.(stamped, replaced);
      } catch { /* Listener errors must not break archive lookups. */ }
    }
    return stamped;
  }

  private getShard(repo: string, shard: string): Promise<Shard | null> {
    const cacheKey = `${repo.toLowerCase()}/${shard}`;
    const cached = this.shards.get(cacheKey);
    if (cached && cached.expiresAt > this.now()) return cached.contents;
    const entry: CachedRemoteEntry<Shard> = {
      expiresAt: Infinity,
      etag: cached?.etag,
      sourceUrl: cached?.sourceUrl,
      lastValue: cached?.lastValue,
      contents: Promise.resolve(null),
    };
    entry.contents = (async () => {
      for (const url of [
        `https://raw.githubusercontent.com/${repo}/HEAD/index/${shard}.json`,
        `https://github.com/${repo}/releases/latest/download/index-${shard}.json`,
      ]) {
        try {
          const options = cached?.sourceUrl === url && cached.etag && cached.lastValue
            ? { ifNoneMatch: cached.etag } : undefined;
          const parsed = await normalizeFetchResult(await this.requestSlot(() => this.request(url, options)));
          if (parsed.notModified && cached?.lastValue) {
            entry.sourceUrl = url;
            entry.etag = parsed.etag ?? cached.etag;
            return cached.lastValue;
          }
          const result = decodeShard(json(parsed.raw));
          if (result) {
            entry.sourceUrl = url;
            entry.etag = parsed.etag;
            if (parsed.etag) {
              for (const records of result.values()) {
                for (const record of records) record.etag = parsed.etag;
              }
            }
            return result;
          }
        } catch { /* Treat unavailable shards as misses. */ }
      }
      return null;
    })();
    void entry.contents.then(shardContents => {
      entry.lastValue = shardContents;
      entry.expiresAt = this.now() + (shardContents ? MUTABLE_REMOTE_TTL_MS : NEGATIVE_REMOTE_TTL_MS);
      trimRemote(this.shards);
    });
    this.shards.delete(cacheKey);
    this.shards.set(cacheKey, entry);
    return entry.contents;
  }

  async lookup(track: LyricsTrack, githubRepo?: string): Promise<LyricsArchiveRecord | undefined> {
    const repo = githubRepo && normalizeLyricsGithubRepo(githubRepo);
    if (!repo) return this.lookupLocal(track);
    // Recheck the cached index even on an exact disk hit. A concurrent import may
    // also have changed the local version while the requests were in flight.
    const canonical = await this.lookupCanonical(repo, this.lookupKeys(track), track);
    const now = this.now();
    const exact = this.lookupLocal(track, true);
    const localMetadata = this.lookupLocal(track);
    if (canonical) {
      const exactMatch = lyricsArchiveKeys(track).some(key => !key.startsWith('meta:') && lyricsRecordKeys(canonical).includes(key));
      if (exact && !exactMatch && hqVersion(canonical) <= hqVersion(exact)) return exact;
      const local = exactMatch || (exact && hqVersion(canonical) > hqVersion(exact)) ? exact : localMetadata;
      if (!local || shouldReplaceLocal(local, canonical, now)) {
        return this.remember(canonical, local);
      }
      return local;
    }
    const keys = lyricsArchiveKeys(track).filter(key =>
      !key.startsWith('meta:') || (track.duration > 0 && (!localMetadata || isStaleLocal(localMetadata, now))));
    const shards = await Promise.all(keys.map(key => this.getShard(repo, lyricsArchiveShard(key))));
    // An import or parallel lookup may have filled the local database while GitHub was responding.
    for (const [index, key] of keys.entries()) {
      const filled = bestMatch(this.byKey.get(key) ?? [], key, track);
      const record = bestMatch(shards[index]?.get(key) ?? [], key, track);
      if (!record) {
        if (filled) return filled;
        continue;
      }
      if (!filled || shouldReplaceLocal(filled, record, now)) {
        return this.remember(record, filled);
      }
      return filled;
    }
    return this.lookupLocal(track);
  }
}
