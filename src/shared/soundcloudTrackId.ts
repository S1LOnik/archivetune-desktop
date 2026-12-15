/**
 * Shared helpers for normalizing SoundCloud track identifiers and URNs
 * (e.g. `soundcloud:tracks:2419552194`, `soundcloud:2419552194`, `2419552194`).
 */

const NON_TRACK_SC_PREFIXES = ['soundcloud:playlist:', 'soundcloud:playlists:', 'soundcloud:genres:', 'soundcloud:users:'];

/** Return true if the ID denotes a SoundCloud track (including `soundcloud:tracks:<id>` URNs). */
export function isSoundCloudTrackId(rawId?: string | null): boolean {
  if (!rawId) return false;
  const trimmed = rawId.trim().toLowerCase();
  if (!trimmed.startsWith('soundcloud:')) return false;
  return !NON_TRACK_SC_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

/** Extract the raw SoundCloud track ID suitable for `/tracks/<id>` API calls. */
export function soundCloudTrackId(rawId: string): string {
  return rawId.trim().replace(/^(?:soundcloud:)?(?:tracks?:)?/i, '');
}
