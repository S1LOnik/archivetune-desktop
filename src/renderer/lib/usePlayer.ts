/**
 * usePlayer.ts — React hook that bridges the Zustand store to Electron IPC
 *
 * Handles play, pause, resume, seek, queue navigation, and progress polling.
 */

import { useCallback, useEffect, useRef } from 'react';
import { usePlayerStore, Track } from '../store';

declare global {
  interface Window {
    electronAPI: {
      player: {
        play: (url: string, meta: object) => Promise<{ ok: boolean }>;
        pause: () => Promise<void>;
        resume: () => Promise<void>;
        stop: () => Promise<void>;
        seek: (seconds: number) => Promise<void>;
        setVolume: (vol: number) => Promise<void>;
        setSpeed: (speed: number) => Promise<{ ok: boolean }>;
        setNormalization: (enabled: boolean) => Promise<{ ok: boolean }>;
        downloadTrack: (track: object) => Promise<{ ok: boolean; path?: string; error?: string }>;
        getStatus: () => Promise<{ isPlaying: boolean; position: number; duration: number }>;
        onProgress: (cb: (info: { position: number; duration: number; isPlaying: boolean }) => void) => () => void;
        onEnded: (cb: () => void) => () => void;
        onRemoteCommand: (cb: (cmd: { type: string; value?: unknown }) => void) => () => void;
      };
      ytmusic: {
        search: (query: string) => Promise<Track[]>;
        getStreamUrl: (videoId: string) => Promise<{ url: string; ok: boolean; error?: string }>;
        preResolve: (videoId: string) => Promise<{ ok: boolean }>;
        getHome: () => Promise<{ trending: Track[] }>;
        getCategory: (category: string, forceRefresh?: boolean) => Promise<Track[]>;
        getSuggested: (videoId: string) => Promise<Track[]>;
        getAlbum: (albumId: string) => Promise<Track[]>;
        getPlaylist: (playlistId: string) => Promise<Track[]>;
      };
      spotify: {
        getStatus: () => Promise<{ connected: boolean; user?: any }>;
        login: () => Promise<{ ok: boolean; user?: any; error?: string }>;
        connectManual: (spDc: string) => Promise<{ ok: boolean; user?: any; error?: string }>;
        disconnect: () => Promise<{ ok: boolean }>;
        getLikedSongs: (limit?: number, offset?: number) => Promise<Track[]>;
        getPlaylists: (limit?: number) => Promise<Array<{ id: string; name: string; description?: string; trackCount: number; thumbnail?: string }>>;
        getPlaylistTracks: (playlistId: string) => Promise<Track[]>;
        resolveTrack: (track: { title: string; artist: string }) => Promise<{ url: string | null; id: string | null }>;
      };
      library: {
        scan: (dir: string) => Promise<Track[]>;
        addDirectory: () => Promise<string | null>;
        addFiles: () => Promise<string[]>;
        getMetadata: (path: string) => Promise<Track>;
      };
      lyrics: {
        get: (title: string, artist: string, duration: number) => Promise<{
          synced: Array<{ time: number; text: string }>;
          plain: string;
          source: string;
        }>;
      };
      scrobble: {
        configure: (apiKey: string, apiSecret: string, sessionKey: string) => Promise<{ ok: boolean }>;
        updateNowPlaying: (track: object) => Promise<{ ok: boolean }>;
        scrobble: (track: object) => Promise<{ ok: boolean }>;
      };
      desktop: {
        setCloseToTray: (enabled: boolean) => Promise<{ ok: boolean }>;
        setWaybarExport: (enabled: boolean) => Promise<{ ok: boolean }>;
        setActiveLyric: (line: string) => void;
        getWaybarPath: () => Promise<string>;
      };
      minimize: () => void;
      maximize: () => void;
      close: () => void;
      openExternal: (url: string) => void;
    };
  }
}

export function usePlayer() {
  const {
    currentTrack, queue, queueIndex, isPlaying, volume,
    setCurrentTrack, setIsPlaying, setPosition, setDuration, setLoading,
    nextTrack, prevTrack,
  } = usePlayerStore();

  const scrobbleTimerRef = useRef<NodeJS.Timeout | null>(null);
  const startTimeRef = useRef<number>(0);

  const playTrack = useCallback(async (track: Track) => {
    const api = window.electronAPI;
    if (!api) return;

    setLoading(true);
    setCurrentTrack(track);
    setIsPlaying(false);
    setPosition(0);

    try {
      let url: string;
      if (track.source === 'local' && track.path) {
        url = `file://${track.path}`;
      } else if (track.source === 'spotify') {
        const resolved = await api.spotify.resolveTrack({ title: track.title, artist: track.artist });
        if (!resolved.url) throw new Error('Could not resolve Spotify audio stream');
        url = resolved.url;
      } else {
        const res = await api.ytmusic.getStreamUrl(track.id);
        if (!res.ok || !res.url) throw new Error(res.error ?? 'No stream URL');
        url = res.url;
      }

      await api.player.play(url, {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album ?? '',
        thumbnail: track.thumbnail ?? '',
        duration: track.duration ?? 0,
      });

      await api.player.setVolume(volume);
      setIsPlaying(true);
      setLoading(false);
      startTimeRef.current = Math.floor(Date.now() / 1000);

      // Now-playing scrobble
      api.scrobble.updateNowPlaying({
        artist: track.artist,
        track: track.title,
        album: track.album,
        duration: track.duration,
      }).catch(() => {/* ignore if not configured */});

    } catch (err) {
      console.error('playTrack error', err);
      setLoading(false);
    }
  }, [volume, setCurrentTrack, setIsPlaying, setPosition, setLoading]);

  const pause = useCallback(async () => {
    await window.electronAPI?.player.pause();
    setIsPlaying(false);
  }, [setIsPlaying]);

  const resume = useCallback(async () => {
    await window.electronAPI?.player.resume();
    setIsPlaying(true);
  }, [setIsPlaying]);

  const seek = useCallback(async (seconds: number) => {
    await window.electronAPI?.player.seek(seconds);
    setPosition(seconds);
  }, [setPosition]);

  const skipNext = useCallback(async () => {
    const next = nextTrack();
    if (next) await playTrack(next);
  }, [nextTrack, playTrack]);

  const skipPrev = useCallback(async () => {
    const prev = prevTrack();
    if (prev) await playTrack(prev);
  }, [prevTrack, playTrack]);

  const changeSpeed = useCallback(async (speed: number) => {
    usePlayerStore.getState().setSpeed(speed);
    await window.electronAPI?.player.setSpeed(speed);
  }, []);

  const toggleNormalization = useCallback(async () => {
    const next = !usePlayerStore.getState().normalization;
    usePlayerStore.getState().setNormalization(next);
    await window.electronAPI?.player.setNormalization(next);
  }, []);

  const downloadCurrentTrack = useCallback(async (track?: Track) => {
    const target = track || currentTrack;
    if (!target) return { ok: false, error: 'No track selected' };
    return await window.electronAPI?.player.downloadTrack({
      id: target.id,
      title: target.title,
      artist: target.artist,
    });
  }, [currentTrack]);

  // Sleep timer interval (countdown every 60s)
  useEffect(() => {
    const timer = setInterval(() => {
      const { sleepTimer, setSleepTimer } = usePlayerStore.getState();
      if (typeof sleepTimer !== 'number' || sleepTimer <= 0) return;
      if (sleepTimer <= 1) {
        setSleepTimer(null);
        pause();
      } else {
        setSleepTimer(sleepTimer - 1);
      }
    }, 60000);
    return () => clearInterval(timer);
  }, [pause]);

  return {
    currentTrack,
    queue,
    queueIndex,
    isPlaying,
    playTrack,
    pause,
    resume,
    seek,
    skipNext,
    skipPrev,
    changeSpeed,
    toggleNormalization,
    downloadCurrentTrack,
  };
}

let globalEventsRegistered = false;

export function usePlayerEvents() {
  const { setPosition, setDuration } = usePlayerStore();
  const { skipNext, skipPrev, pause, resume, seek } = usePlayer();
  const startTimeRef = useRef<number>(0);
  const preResolvedIdRef = useRef<string | null>(null);
  const syncedLyricsRef = useRef<Array<{ time: number; text: string }>>([]);
  const lastLyricSentRef = useRef<string>('');
  const lastTrackIdRef = useRef<string | null>(null);

  const currentTrack = usePlayerStore((s) => s.currentTrack);

  // Fetch synced lyrics in background on track change for Waybar/Hyprland live export
  useEffect(() => {
    const api = window.electronAPI;
    if (!api || !currentTrack) {
      syncedLyricsRef.current = [];
      lastLyricSentRef.current = '';
      api?.desktop?.setActiveLyric('');
      return;
    }
    if (lastTrackIdRef.current === currentTrack.id) return;
    lastTrackIdRef.current = currentTrack.id;
    syncedLyricsRef.current = [];
    lastLyricSentRef.current = '';
    api.desktop?.setActiveLyric('');

    api.lyrics
      .get(currentTrack.title, currentTrack.artist, currentTrack.duration)
      .then((res) => {
        if (usePlayerStore.getState().currentTrack?.id === currentTrack.id) {
          syncedLyricsRef.current = res.synced || [];
        }
      })
      .catch(() => {});
  }, [currentTrack?.id, currentTrack?.title, currentTrack?.artist, currentTrack?.duration]);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api || globalEventsRegistered) return;
    globalEventsRegistered = true;

    const unsubProgress = api.player.onProgress((info: any) => {
      setPosition(info.position);
      setDuration(info.duration);

      // Background pre-resolve next YouTube track ~20s before current track ends
      const st = usePlayerStore.getState();
      if (info.duration > 0 && info.duration - info.position <= 20) {
        const nextIdx = st.queueIndex + 1;
        const upcoming = st.queue[nextIdx];
        if (upcoming && upcoming.source === 'youtube' && preResolvedIdRef.current !== upcoming.id) {
          preResolvedIdRef.current = upcoming.id;
          api.ytmusic.preResolve(upcoming.id).catch(() => {});
        }
      }

      // Update Waybar/Hyprland live lyric line
      const lines = syncedLyricsRef.current;
      if (lines.length > 0) {
        const effectivePos = info.position + st.lyricsOffset / 1000;
        let activeText = '';
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].time <= effectivePos) activeText = lines[i].text;
          else break;
        }
        if (activeText !== lastLyricSentRef.current) {
          lastLyricSentRef.current = activeText;
          api.desktop?.setActiveLyric(activeText);
        }
      }
    });

    const unsubEnded = api.player.onEnded(() => {
      const { sleepTimer, setSleepTimer } = usePlayerStore.getState();
      if (sleepTimer === 'track') {
        setSleepTimer(null);
        pause();
        return;
      }

      const { currentTrack: ct } = usePlayerStore.getState();
      if (ct && ct.duration > 30) {
        api.scrobble.scrobble({
          artist: ct.artist,
          track: ct.title,
          album: ct.album,
          timestamp: startTimeRef.current,
          duration: ct.duration,
        }).catch(() => {});
      }
      skipNext();
    });

    const unsubRemote = api.player.onRemoteCommand((cmd) => {
      const st = usePlayerStore.getState();
      switch (cmd.type) {
        case 'play':
          resume();
          break;
        case 'pause':
          pause();
          break;
        case 'playPause':
          if (st.isPlaying) pause();
          else resume();
          break;
        case 'stop':
          api.player.stop();
          st.setIsPlaying(false);
          st.setPosition(0);
          break;
        case 'next':
          skipNext();
          break;
        case 'previous':
          skipPrev();
          break;
        case 'seekRelative':
          if (typeof cmd.value === 'number') {
            seek(Math.max(0, Math.min(st.duration || 9999, st.position + cmd.value)));
          }
          break;
        case 'setPosition':
          if (typeof cmd.value === 'number') {
            seek(Math.max(0, cmd.value));
          }
          break;
        case 'setVolume':
          if (typeof cmd.value === 'number') {
            const v = Math.max(0, Math.min(1, cmd.value));
            st.setVolume(v);
            api.player.setVolume(v);
          }
          break;
        case 'sleepTimer':
          st.setSleepTimer((cmd.value as number | 'track' | null) ?? null);
          break;
      }
    });

    return () => {
      unsubProgress();
      unsubEnded();
      unsubRemote();
      globalEventsRegistered = false;
    };
  }, [setPosition, setDuration, skipNext, skipPrev, pause, resume, seek]);
}
