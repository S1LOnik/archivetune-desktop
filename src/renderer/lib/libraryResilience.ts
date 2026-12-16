import type { PlaylistItem, Track } from '../types/electron';

const VALID_SOURCES = new Set<Track['source']>(['youtube', 'soundcloud', 'spotify', 'local']);
const VALID_PLAYLIST_SOURCES = new Set<PlaylistItem['source']>([
  'local',
  'spotify',
  'youtube',
  'soundcloud',
  'imported',
]);

/**
 * Returns a dense array with nullish entries removed when the input is an array.
 */
export function sanitizeArray<T>(list: readonly (T | null | undefined)[] | null | undefined): T[] {
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is T => item !== null && item !== undefined);
}

/**
 * Normalizes track arrays from persisted stores or remote sync responses so missing fields never throw.
 */
export function sanitizeTracks(
  list: readonly (Partial<Track> | null | undefined)[] | null | undefined
): Track[] {
  if (!Array.isArray(list)) return [];
  const clean: Track[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const source = typeof raw.source === 'string' && VALID_SOURCES.has(raw.source) ? raw.source : 'local';
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title : 'Unknown Title';
    const artist = typeof raw.artist === 'string' && raw.artist.trim() ? raw.artist : 'Unknown Artist';
    const id = typeof raw.id === 'string' && raw.id ? raw.id : raw.path || `track_${i}`;
    clean.push({
      ...raw,
      id,
      title,
      artist,
      source,
      album: typeof raw.album === 'string' ? raw.album : '',
    } as Track);
  }
  return clean;
}

/**
 * Normalizes persisted or imported playlist objects so `tracks`, `name`, and `source` are always valid.
 */
export function sanitizePlaylists(
  list: readonly (Partial<PlaylistItem> | null | undefined)[] | null | undefined
): PlaylistItem[] {
  if (!Array.isArray(list)) return [];
  const clean: PlaylistItem[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') continue;
    const tracks = sanitizeTracks(raw.tracks);
    const source =
      typeof raw.source === 'string' && VALID_PLAYLIST_SOURCES.has(raw.source) ? raw.source : 'local';
    const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name : 'Untitled Playlist';
    const id = typeof raw.id === 'string' && raw.id ? raw.id : `pl_${i}`;
    const tags = Array.isArray(raw.tags)
      ? raw.tags.filter((tag: unknown): tag is string => typeof tag === 'string' && tag.trim().length > 0)
      : undefined;
    clean.push({
      ...raw,
      id,
      name,
      source,
      tracks,
      trackCount: typeof raw.trackCount === 'number' ? raw.trackCount : tracks.length,
      tags,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : 0,
    });
  }
  return clean;
}

/**
 * Filters a track list case-insensitively across title, artist, and album without crashing on missing fields.
 */
export function filterLibraryTracks(
  list: readonly (Track | null | undefined)[] | null | undefined,
  query: string
): Track[] {
  const safeList = sanitizeTracks(list);
  const normalizedQuery = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (!normalizedQuery) return safeList;
  return safeList.filter(
    (track) =>
      track.title.toLowerCase().includes(normalizedQuery) ||
      track.artist.toLowerCase().includes(normalizedQuery) ||
      (track.album || '').toLowerCase().includes(normalizedQuery)
  );
}

/**
 * Filters playlists by source, tag, and search query without assuming complete metadata fields.
 */
export function filterLibraryPlaylists(
  list: readonly (PlaylistItem | null | undefined)[] | null | undefined,
  sourceFilter: string,
  selectedTag: string,
  query: string
): PlaylistItem[] {
  let result = sanitizePlaylists(list);
  if (sourceFilter && sourceFilter !== 'all') {
    result = result.filter((pl) => pl.source === sourceFilter);
  }
  if (selectedTag && selectedTag !== 'all') {
    result = result.filter((pl) => Array.isArray(pl.tags) && pl.tags.includes(selectedTag));
  }
  const normalizedQuery = typeof query === 'string' ? query.trim().toLowerCase() : '';
  if (normalizedQuery) {
    result = result.filter((pl) => pl.name.toLowerCase().includes(normalizedQuery));
  }
  return result;
}

/**
 * Returns the safest known track count for a playlist item.
 */
export function getPlaylistTrackCount(playlist: Partial<PlaylistItem> | null | undefined): number {
  if (!playlist || typeof playlist !== 'object') return 0;
  if (Array.isArray(playlist.tracks) && playlist.tracks.length > 0) {
    return playlist.tracks.length;
  }
  return typeof playlist.trackCount === 'number' && Number.isFinite(playlist.trackCount)
    ? Math.max(0, playlist.trackCount)
    : 0;
}

/**
 * Returns a display-safe playlist source string without throwing on undefined sources.
 */
export function getPlaylistSourceLabel(
  playlist: Partial<PlaylistItem> | null | undefined,
  fallback = 'local'
): string {
  const source = typeof playlist?.source === 'string' && playlist.source.trim() ? playlist.source : fallback;
  return source;
}
