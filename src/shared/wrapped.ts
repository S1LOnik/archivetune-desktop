export interface TrackListenStat {
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  source: string;
  count: number;
  totalSec: number;
  lastPlayedAt: number;
}

export interface ListeningStats {
  totalPlays: number;
  totalSeconds: number;
  tracks: Record<string, TrackListenStat>;
  dailyMinutes: Record<string, number>; // YYYY-MM-DD -> minutes
  hourlyCounts: number[]; // 24 buckets
}

export function localDay(date: Date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function wrapped(stats: ListeningStats, now = new Date()) {
  const tracks = Object.values(stats.tracks).sort((a, b) => b.count - a.count || b.totalSec - a.totalSec);
  const artists = new Map<string, number>();
  for (const t of tracks) artists.set(t.artist, (artists.get(t.artist) || 0) + t.count);
  const monthly = new Map<string, number>();
  for (const [day, minutes] of Object.entries(stats.dailyMinutes)) {
    const month = day.slice(0, 7);
    monthly.set(month, (monthly.get(month) || 0) + minutes);
  }
  const y = now.getFullYear(), m = now.getMonth();
  return {
    tracks: tracks.slice(0, 10),
    artists: [...artists].sort((a, b) => b[1] - a[1]).slice(0, 10),
    hours: stats.totalSeconds / 3600,
    plays: stats.totalPlays,
    hourly: stats.hourlyCounts.map((value, i) => ({ label: String(i).padStart(2, '0') + ':00', value })),
    days: Array.from({ length: 14 }, (_, i) => {
      const label = localDay(new Date(y, m, now.getDate() - 13 + i));
      return { label, value: stats.dailyMinutes[label] || 0 };
    }),
    months: Array.from({ length: 12 }, (_, i) => {
      const label = localDay(new Date(y, m - 11 + i, 1)).slice(0, 7);
      return { label, value: monthly.get(label) || 0 };
    }),
  };
}
