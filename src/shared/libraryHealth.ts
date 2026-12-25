import { antiRemixGuard } from './recordingVersion';

export interface HealthTrack {
  id: string;
  source: string;
  title: string;
  artist: string;
  duration: number;
  spotifyUri?: string;
  isrc?: string;
}

export interface AuditedTrack extends HealthTrack {
  analyzed: boolean;
  available: boolean;
  lyricsCached: boolean;
}

export function uniqueTracks<T extends HealthTrack>(tracks: T[]): T[] {
  return [...new Map(tracks.map(track => [JSON.stringify([track.source, track.id]), track])).values()];
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function duplicateGroups(tracks: HealthTrack[]): HealthTrack[][] {
  const buckets = new Map<string, HealthTrack[]>();
  for (const track of tracks) {
    if (!Number.isFinite(track.duration) || track.duration <= 0) continue;
    const artist = normalize(track.artist.replace(/\s+-\s+Topic$/i, ''));
    const title = normalize(track.title.replace(/[(\[]\s*(?:official\s+)?(?:music video|video|audio|lyrics?|lyric video)\s*[)\]]/gi, ' '));
    if (!artist || !title || artist === 'unknown artist' || artist === 'unknown') continue;
    const key = JSON.stringify([artist, title]);
    const bucket = buckets.get(key) ?? [];
    bucket.push(track);
    buckets.set(key, bucket);
  }
  const groups: HealthTrack[][] = [];
  for (const bucket of buckets.values()) {
    if (bucket.length < 2) continue;
    // Compare with the shortest member so a chain of near matches cannot widen the tolerance.
    const versions: HealthTrack[][] = [];
    for (const track of bucket.sort((a, b) => a.duration - b.duration)) {
      const match = versions.find(group => antiRemixGuard(group[0], track));
      if (match) match.push(track);
      else versions.push([track]);
    }
    groups.push(...versions.filter(group => group.some(t => t.source !== group[0].source)));
  }
  return groups;
}

export function libraryHealth(input: AuditedTrack[]) {
  const tracks = uniqueTracks(input);
  const total = tracks.length;
  const analyzed = tracks.filter(t => t.analyzed).length;
  const cached = tracks.filter(t => t.lyricsCached).length;
  const eligible = tracks.filter(t => !t.analyzed && t.available).map(t => t.id);
  return {
    total, analyzed, pending: total - analyzed, eligible,
    cached, missing: total - cached, duplicates: duplicateGroups(tracks),
  };
}

export type LibraryHealthReport = ReturnType<typeof libraryHealth>;
