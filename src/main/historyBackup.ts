import type { ListeningStats, PersistedTrack } from './db';

type History = { stats: ListeningStats; history: PersistedTrack[] };

export function encodeHistory({ stats, history }: History): string {
  return JSON.stringify({ format: 'ArchiveTune.history', version: 1, stats, history }, null, 2);
}

export function decodeHistory(json: string): History {
  const { format, version, stats, history } = JSON.parse(json);
  const number = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0;
  const count = (n: unknown) => number(n) && Number.isSafeInteger(n);
  const record = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v);
  const track = (t: PersistedTrack) => t && typeof t.id === 'string' && t.id && typeof t.title === 'string'
    && typeof t.artist === 'string' && typeof t.source === 'string'
    && [t.thumbnail, t.album, t.path, t.isrc, t.spotifyUri].every(v => v == null || typeof v === 'string');
  if (format !== 'ArchiveTune.history' || version !== 1 || !Array.isArray(history) || history.length > 200
    || !history.every(t => track(t) && number(t.duration))
    || !stats || !count(stats.totalPlays) || !number(stats.totalSeconds)
    || !Array.isArray(stats.hourlyCounts) || stats.hourlyCounts.length !== 24 || !stats.hourlyCounts.every(count)
    || !record(stats.dailyMinutes) || !Object.entries(stats.dailyMinutes).every(([day, value]) =>
      /^\d{4}-\d{2}-\d{2}$/.test(day) && number(value))
    || !record(stats.tracks) || !Object.keys(stats.tracks).every(id => {
      const t = stats.tracks[id];
      return track(t) && t.id === id && count(t.count) && number(t.totalSec) && number(t.lastPlayedAt);
    })) throw new Error('Invalid ArchiveTune history backup');
  return { stats, history };
}
