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
  timestampEstimated?: boolean;
}

export function getLikedTimestamp(track: {
  addedAt?: number;
  likedAt?: number;
  source: string;
}): number {
  // Older YouTube imports assigned non-monotonic synthetic likedAt values without addedAt on each refresh.
  // Real provider imports and reconciled tracks store canonical addedAt (and legacy Spotify/SC/local stores likedAt).
  const time = track.addedAt ?? (track.source !== 'youtube' ? track.likedAt : undefined);
  return typeof time === 'number' && Number.isFinite(time) && time > 0 ? time : 0;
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
/**
 * Proportionally interleave pre-ordered per-source buckets so sources of different
 * lengths stay balanced from the first item to the last without dumping tail blocks.
 */
function interleaveBySourceProportionally<T>(buckets: readonly (readonly T[])[]): T[] {
  const active = buckets.filter((b) => b.length > 0);
  if (active.length <= 1) return active[0] ? [...active[0]] : [];

  const cursors = new Array<number>(active.length).fill(0);
  const total = active.reduce((sum, b) => sum + b.length, 0);
  const result: T[] = [];

  for (let emitted = 0; emitted < total; emitted++) {
    let bestIdx = -1;
    let bestProgress = Infinity;
    for (let i = 0; i < active.length; i++) {
      const len = active[i].length;
      if (cursors[i] >= len) continue;
      const progress = (cursors[i] + 0.5) / len;
      if (progress < bestProgress) {
        bestProgress = progress;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    result.push(active[bestIdx][cursors[bestIdx]++]);
  }
  return result;
}

export interface ReconcileLikedOptions<T> {
  previousByKey?: ReadonlyMap<string, T>;
  referenceTimestamps?: readonly number[];
  now?: number;
}

/**
 * Reconcile timestamps for an ordered (newest-first) single-source liked list,
 * mirroring Android SyncUtils.reconcileLikedSongTimestamps while placing bulk
 * initial undated imports cleanly across any existing reference timeline.
 */
export function reconcileLikedTimestamps<
  T extends { id: string; source: string; addedAt?: number; likedAt?: number; timestampEstimated?: boolean },
>(tracks: readonly T[], options: ReconcileLikedOptions<T> = {}): T[] {
  const n = tracks.length;
  if (n === 0) return [];

  const previousByKey = options.previousByKey ?? new Map<string, T>();
  const now = options.now ?? Date.now();
  const refs = (options.referenceTimestamps ?? []).filter(
    (r) => typeof r === 'number' && Number.isFinite(r) && r > 0,
  );
  const hasRefs = refs.length > 0;
  const refMax = hasRefs ? Math.max(...refs) : 0;
  const refMin = hasRefs ? Math.min(...refs) : 0;

  const timestamps = new Array<number>(n).fill(0);
  const estimated = new Array<boolean>(n).fill(false);

  for (let i = 0; i < n; i++) {
    const track = tracks[i];
    const incomingTs = getLikedTimestamp(track);
    const stored = previousByKey.get(`${track.source}:${track.id}`) ?? previousByKey.get(track.id);
    const storedTs = stored ? getLikedTimestamp(stored) : 0;

    if (incomingTs > 0) {
      timestamps[i] = incomingTs;
      estimated[i] = Boolean(track.timestampEstimated);
    } else if (storedTs > 0) {
      timestamps[i] = storedTs;
      estimated[i] = Boolean(stored?.timestampEstimated);
    }
  }

  // If every track in this source only holds a bulk-estimated window that was compressed above
  // another source's real timeline (e.g. YouTube synced first, Spotify finished 50ms later),
  // clear the temporary bulk markers once so they re-span onto [refMin, refMax].
  const allPositiveAndEstimated = timestamps.every((ts, i) => ts > 0 && estimated[i]);
  if (allPositiveAndEstimated && hasRefs && refMax > refMin) {
    const minEst = Math.min(...timestamps);
    if (minEst > refMax) {
      timestamps.fill(0);
    }
  }

  let index = 0;
  while (index < n) {
    if (timestamps[index] > 0) {
      index += 1;
      continue;
    }
    const runStart = index;
    while (index < n && timestamps[index] === 0) {
      index += 1;
    }
    const runEnd = index;
    const runLength = runEnd - runStart;
    const previousTs = runStart > 0 ? timestamps[runStart - 1] : 0;
    const nextTs = runEnd < n ? timestamps[runEnd] : 0;

    if (previousTs > 0 && nextTs > 0) {
      // Undated gap strictly between two dated items: interpolate inside (nextTs, previousTs).
      let prevAssigned = previousTs;
      const span = previousTs - nextTs;
      for (let k = 0; k < runLength; k++) {
        let candidate =
          span > runLength
            ? Math.round(previousTs - ((k + 1) / (runLength + 1)) * span)
            : previousTs - (k + 1);
        candidate = Math.min(candidate, prevAssigned - 1);
        if (nextTs > 0 && span > runLength) {
          candidate = Math.max(nextTs + (runLength - k), candidate);
        }
        candidate = Math.max(1, candidate);
        timestamps[runStart + k] = candidate;
        estimated[runStart + k] = true;
        prevAssigned = candidate;
      }
    } else if (previousTs === 0 && nextTs > 0) {
      // Newly liked tracks at the top of service order: anchor to discovery/sync time (`now`)
      // while remaining strictly newer than `nextTs`.
      const defaultStep = 1000;
      const topAnchor = Math.max(now, nextTs + runLength * defaultStep);
      const headroom = topAnchor - nextTs;
      const step =
        headroom >= runLength * defaultStep
          ? defaultStep
          : Math.max(1, Math.floor(headroom / (runLength + 1)));
      for (let k = 0; k < runLength; k++) {
        timestamps[runStart + k] = Math.max(nextTs + (runLength - k), topAnchor - k * step);
        estimated[runStart + k] = false;
      }
    } else if (previousTs > 0 && nextTs === 0) {
      // Older tail tracks appended below all previously known dated tracks.
      const step =
        previousTs > runLength * 1000
          ? 1000
          : Math.max(1, Math.floor((previousTs - 1) / (runLength + 1)));
      for (let k = 0; k < runLength; k++) {
        timestamps[runStart + k] = Math.max(1, previousTs - (k + 1) * step);
        estimated[runStart + k] = true;
      }
    } else {
      // Initial bulk undated source (`previousTs === 0 && nextTs === 0`).
      const useRefSpan = hasRefs && refMax > refMin;
      let prevAssigned = Infinity;
      for (let k = 0; k < runLength; k++) {
        let candidate: number;
        if (useRefSpan) {
          if (n === 1) {
            candidate = refMax;
          } else if (k === n - 1) {
            candidate = Math.min(refMin, prevAssigned - 1);
          } else {
            const raw = Math.round(refMax - (k / (n - 1)) * (refMax - refMin));
            candidate = Math.min(raw, prevAssigned - 1);
          }
        } else {
          const base = hasRefs ? Math.max(now, refMax) : now;
          candidate = base - k * 1000;
        }
        candidate = Math.max(1, candidate);
        timestamps[runStart + k] = candidate;
        estimated[runStart + k] = true;
        prevAssigned = candidate;
      }
    }
  }

  return tracks.map((track, i) => {
    const stored = previousByKey.get(`${track.source}:${track.id}`) ?? previousByKey.get(track.id);
    const ts = timestamps[i];
    const likedAt =
      (typeof track.likedAt === 'number' && Number.isFinite(track.likedAt) && track.likedAt > 0
        ? track.likedAt
        : undefined) ??
      (track.source !== 'youtube' &&
      stored &&
      typeof stored.likedAt === 'number' &&
      Number.isFinite(stored.likedAt) &&
      stored.likedAt > 0
        ? stored.likedAt
        : undefined) ??
      ts;
    const next: T = {
      ...track,
      addedAt: ts,
      likedAt,
    };
    if (estimated[i]) {
      next.timestampEstimated = true;
    } else if ('timestampEstimated' in next) {
      delete next.timestampEstimated;
    }
    return next;
  });
}

/**
 * Chronologically merge liked tracks newest-first across platforms.
 * If only one source has timestamps among multiple sources, interleave sources
 * proportionally so dated platforms never dump a contiguous block above undated ones.
 */
export function sortLikedByAddedAt<
  T extends { addedAt?: number; likedAt?: number; source: string; timestampEstimated?: boolean },
>(
  tracks: readonly T[],
): T[] {
  const compareLiked = (a: T, b: T): number => {
    const diff = getLikedTimestamp(b) - getLikedTimestamp(a);
    if (diff !== 0) return diff;
    return Number(Boolean(a.timestampEstimated)) - Number(Boolean(b.timestampEstimated));
  };

  const distinctSources = new Set<string>();
  const sourcesWithTs = new Set<string>();
  for (const track of tracks) {
    distinctSources.add(track.source);
    if (getLikedTimestamp(track) > 0) sourcesWithTs.add(track.source);
  }

  if (sourcesWithTs.size <= 1 && distinctSources.size > 1) {
    const bySource = new Map<string, T[]>();
    for (const track of tracks) {
      const arr = bySource.get(track.source) ?? [];
      arr.push(track);
      bySource.set(track.source, arr);
    }
    for (const arr of bySource.values()) {
      arr.sort(compareLiked);
    }
    return interleaveBySourceProportionally(Array.from(bySource.values()));
  }

  const dated = tracks
    .filter((track) => getLikedTimestamp(track) > 0)
    .sort(compareLiked);
  return [...dated, ...interleaveBySource(tracks.filter((track) => getLikedTimestamp(track) === 0))];
}
