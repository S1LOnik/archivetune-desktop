import { create } from 'zustand';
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
}

interface LyricsStoreState {
  entries: Record<string, TrackLyricsEntry>;
  loadingByKey: Record<string, boolean>;
  errorByKey: Record<string, boolean>;
  setLoading: (key: string, loading: boolean) => void;
  setError: (key: string, error: boolean) => void;
  setEntry: (key: string, trackId: string | undefined, result: LyricsFetchResult) => void;
  applyAlignmentUpdate: (payload: LyricsAlignmentUpdatePayload) => void;
}

export const useLyricsStore = create<LyricsStoreState>((set) => ({
  entries: {},
  loadingByKey: {},
  errorByKey: {},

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
      const nextEntries = {
        ...s.entries,
        [key]: {
          trackId,
          synced: Array.isArray(result.synced) ? result.synced : [],
          plain: typeof result.plain === 'string' ? result.plain : '',
          source: typeof result.source === 'string' ? result.source : '',
          hasWordSync: Boolean(result.hasWordSync),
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
