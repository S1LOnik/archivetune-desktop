import { usePlayerStore } from '../store';
import type { Track } from '../types/electron';
import { recordingVersionTokens } from '../../shared/recordingVersion';

export function useSpotifyLyricsId(track: Track | null) {
  const resolvedId = usePlayerStore((state) => {
    const resolved = state.resolvedSpotifyTrack;
    return resolved && resolved.trackId === track?.id ? resolved.spotifyId : undefined;
  });
  if (resolvedId || !track) return resolvedId;
  if (track.source === 'spotify') return track.spotifyUri || track.id;
  return recordingVersionTokens(track).length ? undefined : track.spotifyUri;
}
