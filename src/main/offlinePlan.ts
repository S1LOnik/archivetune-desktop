import type { AppSettings, PersistedTrack } from './db';
import type { OfflineEntry } from './offline';

export function estimateAudioBytes(seconds: number, codec = 'AAC', bitrate = 0): number {
  const bps = bitrate > 0 ? bitrate * (bitrate < 10000 ? 1000 : 1)
    : /flac|lossless/i.test(codec) ? 1000000 : /opus/i.test(codec) ? 160000
    : /mp3/i.test(codec) ? 320000 : 256000;
  return Math.ceil(Math.max(0, seconds) * bps / 8);
}

function estimate(track: PersistedTrack, settings: AppSettings) {
  const quality = {
    tidal: settings.tidalQuality, qobuz: settings.qobuzQuality, deezer: settings.deezerQuality,
    soundcloud: settings.soundcloudQuality, jiosaavn: settings.saavnQuality, youtube: 'OPUS_160',
    apple: 'AAC', spotify: 'AAC', local: '',
  }[track.source];
  const fallback = settings.audioQualityMode === 'saver' ? 96
    : /HI_RES/.test(quality) ? 2500 : Number(quality?.match(/\d+$/)?.[0]);
  return estimateAudioBytes(track.duration, track.codec || (track.lossless ? 'FLAC' : quality),
    track.bitrate || (track.codec || track.lossless ? 0 : fallback));
}

export interface CacheLibrary {
  likedSongs: PersistedTrack[];
  history: PersistedTrack[];
  queueState: { queue: PersistedTrack[]; queueIndex: number };
  playlists: { tracks: PersistedTrack[] }[];
  settings: AppSettings;
}

export function planOffline(db: CacheLibrary, entries: OfflineEntry[], protectedIds: Set<string>,
  minutes: number | null, byteCap: number | null, includeNew = true) {
  const candidates = new Map<string, { track: PersistedTrack; score: number; entry?: OfflineEntry }>();
  for (const entry of entries) candidates.set(entry.track.id, { track: entry.track, score: 0, entry });
  function add(tracks: PersistedTrack[], weight: number, ranked = false) {
    const seen = new Set<string>();
    tracks.forEach((track, i) => {
      if (!track?.id || seen.has(track.id) || track.source === 'local') return;
      seen.add(track.id);
      const item = candidates.get(track.id);
      if (!item && (!includeNew || protectedIds.has(track.id) || !Number.isFinite(track.duration) || track.duration <= 0)) return;
      const score = weight - (ranked ? Math.min(i, 99) : 0);
      if (item) item.score += score;
      else candidates.set(track.id, { track, score });
    });
  }
  add(db.likedSongs, 400);
  add(db.queueState.queue.slice(db.queueState.queueIndex + 1, db.queueState.queueIndex + 101), 300, true);
  add(db.history.slice(0, 100), 100, true);
  add(db.playlists.flatMap(p => p.tracks), 25);

  // Protected files may exceed the cap. Retain cached tracks before filling free space.
  const touch = (entry?: OfflineEntry) => entry?.lastAccessed ?? entry?.savedAt ?? 0;
  const ordered = [...candidates.values()].sort((a, b) =>
    Number(protectedIds.has(b.track.id)) - Number(protectedIds.has(a.track.id)) ||
    Number(!!b.entry) - Number(!!a.entry) || b.score - a.score ||
    touch(b.entry) - touch(a.entry) || (a.track.id < b.track.id ? -1 : 1));
  let seconds = 0, bytes = 0, count = 0;
  const fetch: PersistedTrack[] = [];
  const evict: string[] = [];
  for (const { track, entry } of ordered) {
    const size = entry && Number.isSafeInteger(entry.bytes) && entry.bytes >= 0
      ? entry.bytes : estimate(track, db.settings);
    if (!Number.isSafeInteger(size) || size < 0) {
      if (entry && !protectedIds.has(track.id)) evict.push(track.id);
      continue;
    }
    const duration = Number.isFinite(track.duration) && track.duration > 0 ? track.duration : Math.max(1, Math.ceil(size / estimateAudioBytes(1, track.codec, track.bitrate)));
    if (!protectedIds.has(track.id) && (size > (byteCap ?? Infinity) - bytes ||
        duration > (minutes ?? Infinity) * 60 - seconds)) {
      if (entry) evict.push(track.id);
      continue;
    }
    if (!entry) fetch.push(track);
    bytes += size;
    seconds += duration;
    count++;
  }
  return { seconds, bytes, count, fetch, evict };
}
