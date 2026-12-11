export type TrackSource =
  | 'youtube'
  | 'local'
  | 'spotify'
  | 'soundcloud'
  | 'tidal'
  | 'qobuz'
  | 'deezer'
  | 'jiosaavn'
  | 'apple';
export type LibrarySortMode = 'recent' | 'title' | 'artist' | 'source';
export type LibrarySourceFilter = 'all' | TrackSource;

export interface LibrarySortableTrack {
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  duration: number;
  source: TrackSource;
  path?: string;
  addedAt?: number;
  likedAt?: number;
  lastPlayed?: number;
}

export function getEffectiveTimestamp(track: LibrarySortableTrack): number {
  return Math.max(track.likedAt ?? 0, track.addedAt ?? 0, track.lastPlayed ?? 0);
}

/**
 * Interleave lists from multiple sources in round-robin order so one source
 * never dominates the top of the library when timestamps are missing.
 */
export function interleaveBySource<T extends { source: string }>(
  items: T[],
  sourceOrder: readonly string[] = ['spotify', 'youtube', 'local']
): T[] {
  const buckets = new Map<string, T[]>();
  for (const src of sourceOrder) buckets.set(src, []);
  for (const item of items) {
    const bucket = buckets.get(item.source);
    if (bucket) bucket.push(item);
    else buckets.set(item.source, [item]);
  }

  const result: T[] = [];
  let added = true;
  let idx = 0;
  while (added) {
    added = false;
    for (const src of buckets.keys()) {
      const bucket = buckets.get(src)!;
      if (idx < bucket.length) {
        result.push(bucket[idx]);
        added = true;
      }
    }
    idx++;
  }
  return result;
}

function mergeTrackPair<T extends LibrarySortableTrack>(a: T, b: T): T {
  const tsA = getEffectiveTimestamp(a);
  const tsB = getEffectiveTimestamp(b);
  const primary = tsB > tsA ? b : a;
  const secondary = primary === a ? b : a;
  return {
    ...secondary,
    ...primary,
    thumbnail: primary.thumbnail || secondary.thumbnail,
    album: primary.album || secondary.album,
    path: primary.path || secondary.path,
    duration: primary.duration || secondary.duration,
    addedAt: Math.max(a.addedAt ?? 0, b.addedAt ?? 0) || undefined,
    likedAt: Math.max(a.likedAt ?? 0, b.likedAt ?? 0) || undefined,
    lastPlayed: Math.max(a.lastPlayed ?? 0, b.lastPlayed ?? 0) || undefined,
  };
}

/**
 * Deduplicate, filter, and sort unified library tracks from Spotify, YouTube, and Local.
 */
export function mergeAndSortLibraryTracks<T extends LibrarySortableTrack>(
  tracks: T[],
  sortMode: LibrarySortMode = 'recent',
  sourceFilter: LibrarySourceFilter = 'all'
): T[] {
  const deduped = new Map<string, T>();
  for (const track of tracks) {
    if (!track || !track.id) continue;
    const key = track.id;
    const existing = deduped.get(key);
    deduped.set(key, existing ? mergeTrackPair(existing, track) : track);
  }

  let list = Array.from(deduped.values());
  if (sourceFilter !== 'all') {
    list = list.filter((t) => t.source === sourceFilter);
  }

  if (sortMode === 'title') {
    return list.sort((a, b) => (a.title || '').localeCompare(b.title || ''));
  }

  if (sortMode === 'artist') {
    return list.sort(
      (a, b) =>
        (a.artist || '').localeCompare(b.artist || '') ||
        (a.title || '').localeCompare(b.title || '')
    );
  }

  if (sortMode === 'source') {
    const order: Partial<Record<TrackSource, number>> = { spotify: 0, youtube: 1, local: 2 };
    return list.sort(
      (a, b) =>
        (order[a.source] ?? 9) - (order[b.source] ?? 9) ||
        getEffectiveTimestamp(b) - getEffectiveTimestamp(a) ||
        (a.title || '').localeCompare(b.title || '')
    );
  }

  // Default 'recent': chronological mix across sources when timestamps exist,
  // or smart round-robin interleaving when a source lacks timestamps.
  const sourcesWithTs = new Set<TrackSource>();
  for (const t of list) {
    if (getEffectiveTimestamp(t) > 0) sourcesWithTs.add(t.source);
  }

  if (sourcesWithTs.size <= 1 && new Set(list.map((t) => t.source)).size > 1) {
    // Only one source (or none) has timestamps while multiple sources are present:
    // sort each source internally by timestamp descending, then round-robin interleave
    // so Spotify never dumps 50 tracks before YouTube appears.
    const bySourceSorted = new Map<TrackSource, T[]>();
    for (const t of list) {
      const arr = bySourceSorted.get(t.source) ?? [];
      arr.push(t);
      bySourceSorted.set(t.source, arr);
    }
    for (const arr of bySourceSorted.values()) {
      arr.sort((a, b) => getEffectiveTimestamp(b) - getEffectiveTimestamp(a));
    }
    const flattened: T[] = [];
    for (const arr of bySourceSorted.values()) flattened.push(...arr);
    return interleaveBySource(flattened);
  }

  const withTs = list
    .filter((t) => getEffectiveTimestamp(t) > 0)
    .sort((a, b) => getEffectiveTimestamp(b) - getEffectiveTimestamp(a));
  const withoutTs = interleaveBySource(list.filter((t) => getEffectiveTimestamp(t) === 0));
  return [...withTs, ...withoutTs];
}
/** Dated likes first. Preserve the service's order for undated likes and timestamp ties. */
export function sortLikedByAddedAt<T extends { addedAt?: number; likedAt?: number; source: string }>(
  tracks: readonly T[],
): T[] {
  const timestamp = (track: T) => {
    // Older Spotify imports only stored the real provider timestamp as likedAt.
    // Older YouTube imports assigned synthetic likedAt values during each refresh.
    const time = track.addedAt ?? (track.source === 'spotify' ? track.likedAt : undefined);
    return typeof time === 'number' && Number.isFinite(time) && time > 0 ? time : 0;
  };
  const dated = tracks.filter(track => timestamp(track) > 0).sort((a, b) => timestamp(b) - timestamp(a));
  return [...dated, ...interleaveBySource(tracks.filter(track => !timestamp(track)))];
}
