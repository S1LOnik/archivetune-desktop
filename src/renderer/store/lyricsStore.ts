import { create } from 'zustand';
import {
  computeLyricsCacheTtlMs,
  isLyricsCacheEntryFresh,
  shouldInvalidateLyricsCacheEntry,
  type LyricsInvalidationSignal,
} from '../../shared/lyricsCachePolicy';
import type {
  LyricsAlignmentUpdatePayload,
  LyricsFetchResult,
  LyricsSyncLine,
  Track,
} from '../types/electron';

export function buildLyricsTrackKey(track: Track | null | undefined, spotifyId?: string | null): string {
  if (!track) return '';
  return [
    track.id || '',
    track.title || '',
    track.artist || '',
    Math.round(track.duration || 0),
    spotifyId || track.spotifyUri || '',
    track.isrc || '',
  ].join('::');
}

export interface TrackLyricsEntry {
  trackId?: string;
  synced: LyricsSyncLine[];
  plain: string;
  source: string;
  hasWordSync: boolean;
  fetchedAt: number;
  expiresAt: number;
  hqVersion?: number;
  contentHash?: string;
  lyricsVersionKey?: string;
  instrumental?: boolean;
}

interface LyricsStoreState {
  entries: Record<string, TrackLyricsEntry>;
  loadingByKey: Record<string, boolean>;
  errorByKey: Record<string, boolean>;
  cacheRevision: number;
  setLoading: (key: string, loading: boolean) => void;
  setError: (key: string, error: boolean) => void;
  setEntry: (key: string, trackId: string | undefined, result: LyricsFetchResult) => void;
  invalidateEntries: (signal?: LyricsInvalidationSignal) => void;
  applyAlignmentUpdate: (payload: LyricsAlignmentUpdatePayload) => void;
}

export { isLyricsCacheEntryFresh };

export const useLyricsStore = create<LyricsStoreState>((set) => ({
  entries: {},
  loadingByKey: {},
  errorByKey: {},
  cacheRevision: 0,

  setLoading: (key, loading) =>
    set((s) => ({
      loadingByKey: { ...s.loadingByKey, [key]: loading },
      ...(loading ? { errorByKey: { ...s.errorByKey, [key]: false } } : {}),
    })),

  setError: (key, error) =>
    set((s) => ({
      errorByKey: { ...s.errorByKey, [key]: error },
      loadingByKey: { ...s.loadingByKey, [key]: false },
    })),

  setEntry: (key, trackId, result) =>
    set((s) => {
      const now = Date.now();
      const ttlMs = computeLyricsCacheTtlMs(result);
      const nextEntries = {
        ...s.entries,
        [key]: {
          trackId,
          synced: Array.isArray(result.synced) ? result.synced : [],
          plain: typeof result.plain === 'string' ? result.plain : '',
          source: typeof result.source === 'string' ? result.source : '',
          hasWordSync: Boolean(result.hasWordSync),
          fetchedAt: now,
          expiresAt: now + ttlMs,
          hqVersion: result.hqVersion,
          contentHash: result.contentHash,
          lyricsVersionKey: result.lyricsVersionKey,
          instrumental: Boolean(result.instrumental),
        },
      };
      // Cap cache size to avoid unbounded memory growth over long sessions
      const keys = Object.keys(nextEntries);
      if (keys.length > 40) {
        for (const oldKey of keys.slice(0, keys.length - 40)) {
          if (oldKey !== key) delete nextEntries[oldKey];
        }
      }
      return {
        entries: nextEntries,
        errorByKey: { ...s.errorByKey, [key]: false },
      };
    }),

  invalidateEntries: (signal) =>
    set((s) => {
      let changed = false;
      const nextEntries = { ...s.entries };
      for (const [key, entry] of Object.entries(nextEntries)) {
        if (shouldInvalidateLyricsCacheEntry(entry, signal)) {
          delete nextEntries[key];
          changed = true;
        }
      }
      return changed
        ? { entries: nextEntries, cacheRevision: s.cacheRevision + 1 }
        : { cacheRevision: s.cacheRevision + 1 };
    }),

  applyAlignmentUpdate: (payload) =>
    set((s) => {
      let changed = false;
      const nextEntries = { ...s.entries };
      for (const [key, entry] of Object.entries(nextEntries)) {
        if (entry.trackId === payload.trackId && Array.isArray(payload.synced)) {
          nextEntries[key] = {
            ...entry,
            synced: payload.synced,
          };
          changed = true;
        }
      }
      return changed ? { entries: nextEntries } : s;
    }),
}));
