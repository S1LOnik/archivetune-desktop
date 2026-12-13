import type { LibrarySortableTrack } from './libraryHelpers';
import { MAX_HOME_WIDGET_TILES, type HomeWidgetTileCount } from './homeWidgetGrid';

// A source change can give one recording several IDs. Library fillers come last.
export function uniqueHistoryTracks<T extends LibrarySortableTrack>(history: T[], fillers: T[] = []): T[] {
  const recent = [...history].sort((a, b) => (b.lastPlayed || 0) - (a.lastPlayed || 0));
  const ids = new Set<string>();
  const recordings = new Set<string>();
  const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
  return [...recent, ...fillers].filter(track => {
    if (!track?.id || ids.has(track.id)) return false;
    ids.add(track.id);
    const title = normalize(track.title || '');
    const artist = normalize(track.artist || '');
    if (!title || !artist || title === 'unknown title' || artist === 'unknown artist') return true;
    const key = JSON.stringify([artist, title]);
    if (recordings.has(key)) return false;
    recordings.add(key);
    return true;
  });
}

export type RecommendationMode = 'smart' | 'fresh30' | 'deep60';

export interface SmartMixCluster<T extends LibrarySortableTrack = LibrarySortableTrack> {
  id: string;
  title: string;
  subtitle: string;
  tracks: T[];
}

/**
 * Deterministic-friendly PRNG (Mulberry32) so tests can verify behavior and UI
 * can re-roll mixes cleanly by incrementing a numeric seed.
 */
export function createSeededRng(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(items: T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function normalizeArtist(artist: string | undefined): string {
  return (artist || 'unknown')
    .split(',')[0]
    .trim()
    .toLowerCase();
}

/**
 * Pick up to `count` tracks with artist-diversity weighting (first pass picks
 * at most 1 track per artist, second pass fills remaining slots if needed).
 */
export function pickDiverseTracks<T extends LibrarySortableTrack>(
  pool: T[],
  count: number,
  rng: (() => number) | null = Math.random
): T[] {
  const deduped = new Map<string, T>();
  for (const t of pool) {
    if (t && t.id && !deduped.has(t.id)) {
      deduped.set(t.id, t);
    }
  }
  const tracks = Array.from(deduped.values());
  const ordered = rng ? shuffleWithRng(tracks, rng) : tracks;

  const picked: T[] = [];
  const pickedIds = new Set<string>();
  const usedArtists = new Set<string>();

  // Pass 1: unique artists
  for (const track of ordered) {
    if (picked.length >= count) break;
    const artistKey = normalizeArtist(track.artist);
    if (!usedArtists.has(artistKey)) {
      usedArtists.add(artistKey);
      picked.push(track);
      pickedIds.add(track.id);
    }
  }

  // Pass 2: backfill if pool has fewer unique artists than `count`
  if (picked.length < count) {
    for (const track of ordered) {
      if (picked.length >= count) break;
      if (!pickedIds.has(track.id)) {
        picked.push(track);
        pickedIds.add(track.id);
      }
    }
  }

  return picked;
}

/**
 * Blend Spotify & YouTube track pools according to `spotifyRatio` (0..100).
 * Interleaves selected tracks so sources sit naturally side-by-side.
 */
export function blendPoolsByRatio<T extends LibrarySortableTrack>(
  spotifyPool: T[],
  youtubePool: T[],
  spotifyRatio: number,
  targetCount: number,
  rng: (() => number) | null = Math.random
): T[] {
  const clampedRatio = Math.max(0, Math.min(100, spotifyRatio));
  const wantSpotify = Math.round((targetCount * clampedRatio) / 100);
  const wantYouTube = Math.max(0, targetCount - wantSpotify);

  const pickedSpotify = pickDiverseTracks(spotifyPool, wantSpotify, rng);
  const pickedYouTube = pickDiverseTracks(youtubePool, wantYouTube, rng);

  // Backfill if one source has fewer tracks than requested
  const totalPicked = pickedSpotify.length + pickedYouTube.length;
  if (totalPicked < targetCount) {
    const remaining = targetCount - totalPicked;
    const usedIds = new Set([...pickedSpotify, ...pickedYouTube].map((t) => t.id));
    const extraSpotify = pickDiverseTracks(
      spotifyPool.filter((t) => !usedIds.has(t.id)),
      remaining,
      rng
    );
    const extraYouTube = pickDiverseTracks(
      youtubePool.filter((t) => !usedIds.has(t.id)),
      remaining - extraSpotify.length,
      rng
    );
    if (clampedRatio >= 50) {
      pickedSpotify.push(...extraSpotify);
      pickedYouTube.push(...extraYouTube);
    } else {
      pickedYouTube.push(...extraYouTube);
      pickedSpotify.push(...extraSpotify);
    }
  }

  // Smooth proportional interleaving
  const result: T[] = [];
  let si = 0;
  let yi = 0;
  const spRatioFrac = clampedRatio / 100;
  while (si < pickedSpotify.length || yi < pickedYouTube.length) {
    const currentSpFrac = result.length === 0 ? 0 : si / result.length;
    const pickSp =
      si < pickedSpotify.length &&
      (yi >= pickedYouTube.length || currentSpFrac <= spRatioFrac);
    if (pickSp) {
      result.push(pickedSpotify[si++]);
    } else if (yi < pickedYouTube.length) {
      result.push(pickedYouTube[yi++]);
    }
  }

  return result.slice(0, targetCount);
}

/**
 * Mode 2 ("Для тебя — Свежие: 9 из 30") & Mode 3 ("Для тебя — Глубокие: 9 из 60").
 */
export function buildPersonalMix<T extends LibrarySortableTrack>(params: {
  mode: 'fresh30' | 'deep60';
  recentPool: T[]; // ordered most-recent first
  spotifyCandidates?: T[];
  youtubeCandidates?: T[];
  spotifyRatio: number;
  seed?: number;
}): T[] {
  const {
    mode,
    recentPool,
    spotifyCandidates = [],
    youtubeCandidates = [],
    spotifyRatio,
    seed = Date.now(),
  } = params;
  const rng = createSeededRng(seed);
  const windowSize = mode === 'fresh30' ? 30 : 60;
  const windowed = recentPool.slice(0, windowSize);

  // For deep60 rediscovery, prefer tracks beyond the top 10 most recent if available
  const preferredPool =
    mode === 'deep60' && windowed.length > 18 ? windowed.slice(10) : windowed;

  const spFromHistory = preferredPool.filter((t) => t.source === 'spotify');
  const ytFromHistory = preferredPool.filter((t) => t.source !== 'spotify');

  const spPool = spFromHistory.length >= 3 ? spFromHistory : [...spFromHistory, ...spotifyCandidates];
  const ytPool = ytFromHistory.length >= 3 ? ytFromHistory : [...ytFromHistory, ...youtubeCandidates];

  return blendPoolsByRatio(spPool, ytPool, spotifyRatio, 9, rng);
}

/**
 * Mode 1 ("Умные миксы (YTM-style)"): groups user history/likes & live candidates
 * into YTM-style smart mix clusters + a unified blended feed.
 */
export function buildSmartMixClusters<T extends LibrarySortableTrack>(params: {
  recentPool: T[];
  spotifyPool: T[];
  youtubePool: T[];
  spotifyRatio: number;
  seed?: number;
}): { clusters: SmartMixCluster<T>[]; blendedFeed: T[] } {
  const { recentPool, spotifyPool, youtubePool, spotifyRatio, seed = Date.now() } = params;
  const rng = createSeededRng(seed);

  const combinedSp = [...recentPool.filter((t) => t.source === 'spotify'), ...spotifyPool];
  const combinedYt = [...recentPool.filter((t) => t.source === 'youtube'), ...youtubePool];
  const blendedFeed = blendPoolsByRatio(combinedSp, combinedYt, spotifyRatio, 24, rng);

  // Cluster 1: Top Artist Focus Mix
  const artistCounts = new Map<string, { display: string; count: number }>();
  for (const t of recentPool) {
    const firstArtist = (t.artist || '').split(',')[0].trim();
    if (!firstArtist || firstArtist.toLowerCase() === 'unknown artist') continue;
    const key = firstArtist.toLowerCase();
    const cur = artistCounts.get(key);
    if (cur) cur.count++;
    else artistCounts.set(key, { display: firstArtist, count: 1 });
  }
  const topArtist = Array.from(artistCounts.values()).sort((a, b) => b.count - a.count)[0];

  const clusters: SmartMixCluster<T>[] = [];

  if (topArtist) {
    const artistTracks = [...recentPool, ...spotifyPool, ...youtubePool].filter((t) =>
      (t.artist || '').toLowerCase().includes(topArtist.display.toLowerCase())
    );
    if (artistTracks.length > 0) {
      clusters.push({
        id: 'artist-mix',
        title: `${topArtist.display} Mix`,
        subtitle: 'Inspired by your top artist',
        tracks: pickDiverseTracks(artistTracks, 9, rng),
      });
    }
  }

  clusters.push({
    id: 'daily-blend',
    title: 'Daily Supermix',
    subtitle: `Spotify ${spotifyRatio}% · YouTube ${100 - spotifyRatio}%`,
    tracks: blendPoolsByRatio(combinedSp, combinedYt, spotifyRatio, 12, rng),
  });

  clusters.push({
    id: 'discovery-radar',
    title: 'Discovery & Up Next',
    subtitle: 'Fresh picks outside your usual rotation',
    tracks: blendPoolsByRatio(
      spotifyPool.filter((t) => !recentPool.some((r) => r.id === t.id)),
      youtubePool.filter((t) => !recentPool.some((r) => r.id === t.id)),
      spotifyRatio,
      12,
      rng
    ),
  });

  return { clusters: clusters.filter((c) => c.tracks.length > 0), blendedFeed };
}

/**
 * TypeScript fallback for Section 1: "Mixes for you" (History 30 / 60 / 90).
 * Picks up to the requested tile count per history window, with no cross-page duplicates.
 */
export function buildMixesForYouPagesTS<T extends LibrarySortableTrack>(params: {
  historyPool: T[];
  spotifyRatio: number;
  seed?: number;
  tileCount?: HomeWidgetTileCount;
}): T[][] {
  const { historyPool, spotifyRatio, seed = 1, tileCount = MAX_HOME_WIDGET_TILES } = params;
  const windows = [30, 60, 90];
  const usedIds = new Set<string>();
  const pages: T[][] = [];

  for (let p = 0; p < windows.length; p++) {
    const rng = createSeededRng((seed ^ ((p + 1) * 0x9e3779b9)) >>> 0);
    const eligible = historyPool
      .slice(0, windows[p])
      .filter((t) => t && t.id && !usedIds.has(t.id));

    const spPool = eligible.filter((t) => t.source === 'spotify');
    const ytPool = eligible.filter((t) => t.source !== 'spotify');
    const pageTracks = blendPoolsByRatio(spPool, ytPool, spotifyRatio, tileCount, rng);
    for (const t of pageTracks) {
      usedIds.add(t.id);
    }
    pages.push(pageTracks);
  }

  return pages;
}

export interface WeightedDiscoveryTrack<T extends LibrarySortableTrack = LibrarySortableTrack> {
  track: T;
  weight?: number;
}

/**
 * TypeScript fallback for Section 2: "Speed dial" (YouTube Music-style semi-random discovery).
 * Combines YTM discovery/mixes/playlists with semi-random Spotify tracks/playlists
 * across three pages with no cross-page duplicates.
 */
export function buildSpeedDialPagesTS<T extends LibrarySortableTrack>(params: {
  youtubeDiscoveryPool: Array<T | WeightedDiscoveryTrack<T>>;
  spotifyDiscoveryPool: Array<T | WeightedDiscoveryTrack<T>>;
  spotifyRatio: number;
  seed?: number;
  tileCount?: HomeWidgetTileCount;
}): T[][] {
  const {
    youtubeDiscoveryPool, spotifyDiscoveryPool, spotifyRatio, seed = 1, tileCount = MAX_HOME_WIDGET_TILES,
  } = params;
  const rng = createSeededRng((seed ^ 0x517cc1b7) >>> 0);
  const usedIds = new Set<string>();
  const pages: T[][] = [];

  // Match the WASM weight range and score distribution with a seeded draw per candidate.
  const rankPool = (pool: Array<T | WeightedDiscoveryTrack<T>>): T[] =>
    pool
      .filter(Boolean)
      .map((item) => ('track' in item ? item : { track: item, weight: 1 }))
      .filter(({ track }) => track?.id)
      .map(({ track, weight = 1 }) => {
        const clampedWeight = Math.max(0.05, Math.min(10, Number.isNaN(weight) ? 1 : weight));
        const score = clampedWeight * (0.35 + 1.3 * Math.max(rng(), 1e-4)) + rng() * 0.45;
        return { track, score };
      })
      .sort((a, b) => b.score - a.score)
      .map(({ track }) => track);

  const rankedSp = rankPool(spotifyDiscoveryPool);
  const rankedYt = rankPool(youtubeDiscoveryPool);

  for (let p = 0; p < 3; p++) {
    const availSp = rankedSp.filter((t) => !usedIds.has(t.id));
    const availYt = rankedYt.filter((t) => !usedIds.has(t.id));
    const pageTracks = blendPoolsByRatio(availSp, availYt, Math.round(spotifyRatio), tileCount, null);
    for (const t of pageTracks) {
      usedIds.add(t.id);
    }
    pages.push(pageTracks);
  }

  return pages;
}

/**
 * Deduplicate and merge YouTube Music track pools in priority order.
 */
export function mergeYouTubeQuickPicks<T extends LibrarySortableTrack>(...pools: T[][]): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const pool of pools) {
    if (!Array.isArray(pool)) continue;
    for (const track of pool) {
      if (!track?.id || seen.has(track.id)) continue;
      seen.add(track.id);
      merged.push(track);
    }
  }
  return merged;
}

/**
 * Balanced interleaving of YouTube Music + Spotify tracks.
 * Preserves `spotifyShare` (default 35%) when both providers have candidates,
 * shrinking total length rather than filling a YouTube shortfall with extra Spotify tracks.
 */
export function createBalancedRecommendations<T extends LibrarySortableTrack>(
  ytTracks: T[],
  spTracks: T[],
  targetMax = 36,
  spotifyShare = 0.35
): T[] {
  if (!ytTracks.length && !spTracks.length) return [];
  if (!ytTracks.length) return spTracks.slice(0, targetMax);
  if (!spTracks.length) return ytTracks.slice(0, targetMax);

  const clampedShare = Math.max(0, Math.min(1, spotifyShare));
  const available = ytTracks.length + spTracks.length;
  let total = Math.min(targetMax, available);

  while (total > 0) {
    const spotifyNeeded = Math.round(total * clampedShare);
    const youtubeNeeded = total - spotifyNeeded;
    if (spotifyNeeded <= spTracks.length && youtubeNeeded <= ytTracks.length) break;
    total -= 1;
  }

  const spotifyTarget = Math.round(total * clampedShare);
  const ytTarget = total - spotifyTarget;
  const actualTotal = ytTarget + spotifyTarget;

  let yIdx = 0;
  let sIdx = 0;
  const mixed: T[] = [];

  for (let i = 0; i < actualTotal; i++) {
    const useSpotify =
      sIdx < spotifyTarget &&
      (yIdx >= ytTarget || Math.floor(((i + 1) * spotifyTarget) / actualTotal) > sIdx);

    if (useSpotify) {
      mixed.push(spTracks[sIdx++]);
    } else if (yIdx < ytTarget) {
      mixed.push(ytTracks[yIdx++]);
    }
  }
  return mixed;
}

/**
 * Build the Home "Quick Picks" ("Быстрый выбор") feed by combining YouTube Music
 * home quick picks with recent YouTube tracks before balancing against Spotify.
 */
export function buildQuickPicksFeed<T extends LibrarySortableTrack>(params: {
  ytQuickPicks: T[];
  recentYoutube: T[];
  spotifyHomeTracks: T[];
  spotifyConnected: boolean;
  targetMax?: number;
  spotifyShare?: number;
}): T[] {
  const {
    ytQuickPicks,
    recentYoutube,
    spotifyHomeTracks,
    spotifyConnected,
    targetMax = 36,
    spotifyShare = 0.35,
  } = params;

  const combinedYoutube = mergeYouTubeQuickPicks(ytQuickPicks, recentYoutube);
  const spTracks = spotifyConnected
    ? spotifyHomeTracks.filter((_, i) => i % 3 === 2)
    : [];

  return createBalancedRecommendations(combinedYoutube, spTracks, targetMax, spotifyShare);
}
