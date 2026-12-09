import {
  mergeRemoteHistoryNative,
  type HistoryPlayEvent,
} from './archivetuneCore';
import { fetchSpotifyRecentlyPlayed } from './spotify';
import { fetchYouTubeHistory } from './youtubeAuth';

const REMOTE_HISTORY_TTL_MS = 3 * 60 * 1000;

let cachedMergedRemote: HistoryPlayEvent[] = [];
let cachedAtMs = 0;
let inFlightFetch: Promise<HistoryPlayEvent[]> | null = null;

/**
 * Fetches YouTube Music history and Spotify recently played in parallel,
 * normalizes both into HistoryPlayEvent, and merges/deduplicates them via Rust.
 * Uses a 3-minute TTL cache so upstream APIs are not hammered.
 */
export async function getMergedRemoteHistory(
  forceRefresh = false,
): Promise<HistoryPlayEvent[]> {
  const now = Date.now();
  if (!forceRefresh && cachedAtMs > 0 && now - cachedAtMs < REMOTE_HISTORY_TTL_MS) {
    return cachedMergedRemote;
  }
  if (inFlightFetch) {
    return inFlightFetch;
  }

  inFlightFetch = (async () => {
    try {
      const [ytRes, spRes] = await Promise.allSettled([
        fetchYouTubeHistory(),
        fetchSpotifyRecentlyPlayed(50),
      ]);

      const baseNow = Date.now();
      const ytTracks = ytRes.status === 'fulfilled' ? ytRes.value : [];
      const ytEvents: HistoryPlayEvent[] = ytTracks.map((t, index) => {
        const rawId = t.id || '';
        const sourceId = rawId.replace(/^youtube:/, '');
        return {
          id: rawId,
          title: t.title || 'Unknown Title',
          artist: t.artist || 'Unknown Artist',
          album: t.album ?? null,
          thumbnailUrl: t.thumbnail ?? null,
          durationMs: Math.max(0, Math.round((t.duration || 0) * 1000)),
          // YouTube Music's FEmusic_history shelf is ordered newest-first without per-item timestamps;
          // assign descending timestamps spaced 3 minutes apart so ordering and dedup remain deterministic.
          playedAtMs: baseNow - index * 180_000,
          source: 'youtube',
          deviceName: 'YouTube',
          deviceKind: 'remote',
          sourceId,
        };
      });

      const spTracks = spRes.status === 'fulfilled' ? spRes.value : [];
      const spEvents: HistoryPlayEvent[] = spTracks.map((t) => ({
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        thumbnailUrl: t.thumbnailUrl,
        durationMs: t.durationMs,
        playedAtMs: t.playedAtMs,
        source: 'spotify',
        deviceName: 'Spotify',
        deviceKind: 'remote',
        sourceId: t.sourceId,
      }));

      const merged = mergeRemoteHistoryNative(ytEvents, spEvents);
      cachedMergedRemote = merged;
      cachedAtMs = Date.now();
      return merged;
    } catch (err) {
      console.warn('[RemoteHistory] Failed to fetch/merge remote history:', err);
      return cachedMergedRemote;
    } finally {
      inFlightFetch = null;
    }
  })();

  return inFlightFetch;
}
