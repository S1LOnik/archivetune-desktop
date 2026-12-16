import { useEffect } from 'react';
import type { LyricsFetchResult, Track } from '../types/electron';
import { buildLyricsTrackKey, useLyricsStore } from '../store/lyricsStore';
import { useSpotifyLyricsId } from './useSpotifyLyricsId';

const EMPTY_LYRICS_ENTRY = {
  synced: [],
  plain: '',
  source: '',
  hasWordSync: false,
};

export function useTrackLyrics(track: Track | null | undefined, enabled = true) {
  const spotifyLyricsId = useSpotifyLyricsId(track ?? null);
  const trackKey = buildLyricsTrackKey(track, spotifyLyricsId);

  const entry = useLyricsStore((s) => (trackKey ? s.entries[trackKey] : undefined));
  const loading = useLyricsStore((s) => (trackKey ? Boolean(s.loadingByKey[trackKey]) : false));
  const error = useLyricsStore((s) => (trackKey ? Boolean(s.errorByKey[trackKey]) : false));

  useEffect(() => {
    const api = window.electronAPI?.lyrics;
    if (!enabled || !track || !trackKey || !api?.get) return;

    const existing = useLyricsStore.getState().entries[trackKey];
    if (existing && (existing.synced.length > 0 || existing.plain.trim().length > 0)) {
      return;
    }

    let cancelled = false;
    useLyricsStore.getState().setLoading(trackKey, true);

    const handlePreview = (preview: LyricsFetchResult) => {
      if (cancelled || !preview) return;
      if ((preview.synced && preview.synced.length > 0) || (preview.plain && preview.plain.trim())) {
        useLyricsStore.getState().setEntry(trackKey, track.id, preview);
      }
    };

    api
      .get(
        track.title || '',
        track.artist || '',
        track.duration || 0,
        track.id,
        spotifyLyricsId || undefined,
        track.isrc,
        handlePreview
      )
      .then((result) => {
        if (cancelled) return;
        const store = useLyricsStore.getState();
        if (result) {
          store.setEntry(trackKey, track.id, result);
        }
        store.setLoading(trackKey, false);
      })
      .catch(() => {
        if (!cancelled) {
          useLyricsStore.getState().setError(trackKey, true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, track, trackKey, spotifyLyricsId]);

  useEffect(() => {
    const api = window.electronAPI?.lyrics;
    if (!enabled || !api?.onAlignmentUpdated) return;
    return api.onAlignmentUpdated((payload) => {
      if (payload) {
        useLyricsStore.getState().applyAlignmentUpdate(payload);
      }
    });
  }, [enabled]);

  return {
    ...(entry ?? EMPTY_LYRICS_ENTRY),
    loading,
    error,
    spotifyLyricsId,
  };
}
