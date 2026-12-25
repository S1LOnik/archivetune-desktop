import { LYRICS_ARCHIVE_SOURCE } from './lyricsArchiveConfig';

export const ARCHIVE_STORE_TTL_MS = 5 * 60_000;
export const STANDARD_STORE_TTL_MS = 30 * 60_000;
export const EMPTY_STORE_TTL_MS = 60_000;

export interface LyricsCacheEntryMeta {
  trackId?: string;
  source?: string;
  fetchedAt: number;
  expiresAt: number;
  hqVersion?: number;
  contentHash?: string;
  lyricsVersionKey?: string;
  instrumental?: boolean;
}

export interface LyricsInvalidationSignal {
  trackIds?: readonly string[];
  keys?: readonly string[];
  reason?: 'archive-upgrade' | 'archive-import';
  hqVersion?: number;
  lyricsVersionKey?: string;
}

export function computeLyricsCacheTtlMs(result: {
  source?: string;
  synced?: readonly unknown[];
  plain?: string;
  instrumental?: boolean;
}): number {
  if (result.source === LYRICS_ARCHIVE_SOURCE) {
    return ARCHIVE_STORE_TTL_MS;
  }
  const hasContent = Boolean(result.synced?.length || result.plain?.trim() || result.instrumental);
  return hasContent ? STANDARD_STORE_TTL_MS : EMPTY_STORE_TTL_MS;
}

export function isLyricsCacheEntryFresh(
  entry: Pick<LyricsCacheEntryMeta, 'expiresAt' | 'lyricsVersionKey'> | undefined,
  nowMs = Date.now(),
  expectedVersionKey?: string,
): boolean {
  if (!entry || !Number.isFinite(entry.expiresAt) || nowMs >= entry.expiresAt) {
    return false;
  }
  if (expectedVersionKey && entry.lyricsVersionKey && entry.lyricsVersionKey !== expectedVersionKey) {
    return false;
  }
  return true;
}

export function shouldInvalidateLyricsCacheEntry(
  entry: Pick<LyricsCacheEntryMeta, 'trackId' | 'source' | 'lyricsVersionKey'>,
  signal?: LyricsInvalidationSignal,
): boolean {
  if (!signal || signal.reason === 'archive-import') return true;
  if (!signal.trackIds?.length) {
    return entry.source === LYRICS_ARCHIVE_SOURCE || !entry.source;
  }
  if (!entry.trackId || !signal.trackIds.includes(entry.trackId)) {
    return false;
  }
  if (signal.lyricsVersionKey && entry.lyricsVersionKey === signal.lyricsVersionKey) {
    return false;
  }
  return true;
}
