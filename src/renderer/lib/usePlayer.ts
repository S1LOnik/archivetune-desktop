/**
 * usePlayer.ts — React hook that bridges the Zustand store to Electron IPC
 *
 * Handles play, pause, resume, seek, queue navigation, and progress polling.
 */

import { useCallback, useEffect, useRef } from 'react';
import { usePlayerStore, Track } from '../store';
import { useConnectStore, computeEffectivePositionMs } from '../store/connectStore';
import {
  computeHandoffStartPositionSec,
  extractYouTubeVideoId,
  getLocalTrackFileUrl,
  resolveTrackSourceType,
} from '../../shared/playerHelpers';
import type {
  ConnectServerStatus,
  ConnectStatsSongMeta,
  ConnectTrack,
  PlaybackState,
  RemoteAction,
  RepeatMode,
  StatsSummary,
  WsAssumePlaybackMessage,
} from '../../shared/connectProtocol';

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
        onError: (cb: (err: { reason?: string; fileError?: string }) => void) => () => void;
        onRemoteCommand: (cb: (cmd: { type: string; value?: unknown }) => void) => () => void;
      };
      ytmusic: {
        search: (query: string) => Promise<Track[]>;
        getStreamUrl: (videoId: string, forceRefresh?: boolean) => Promise<{ url: string; ok: boolean; error?: string }>;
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
        resolveTrack: (track: { title: string; artist: string; forceRefresh?: boolean }) => Promise<{ url: string | null; id: string | null }>;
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
      connect: {
        getStatus: () => Promise<ConnectServerStatus | null>;
        updateSettings: (patch: {
          enabled?: boolean;
          deviceName?: string;
          port?: number;
          autoTrustLocalNetwork?: boolean;
        }) => Promise<ConnectServerStatus>;
        regeneratePin: () => Promise<string | null>;
        unpairDevice: (deviceId: string) => Promise<{ ok: boolean }>;
        updateLocalState: (
          state: Omit<PlaybackState, 'deviceId' | 'deviceName' | 'platform' | 'isActive'>
        ) => void;
        sendCommand: (
          targetDeviceId: string,
          action: RemoteAction,
          value?: unknown,
          track?: ConnectTrack | null
        ) => Promise<{ ok: boolean; error?: string }>;
        transferPlayback: (
          targetDeviceId: string,
          playImmediately?: boolean
        ) => Promise<{ ok: boolean; error?: string }>;
        syncStatsHint: () => Promise<{ ok: boolean }>;
        onStatusChanged: (cb: (status: ConnectServerStatus) => void) => () => void;
        onStatsUpdated: (cb: () => void) => () => void;
      };
      stats: {
        recordEvent: (event: {
          eventUuid: string;
          songId: string;
          timestampMs: number;
          playTimeMs: number;
          songMeta: ConnectStatsSongMeta;
        }) => Promise<{ accepted: boolean; updated: boolean }>;
        getSummary: () => Promise<StatsSummary | null>;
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

  const playTrack = useCallback(
    async (
      track: Track,
      options?: {
        startPositionSec?: number;
        autoPlay?: boolean;
        handoffSnapshot?: PlaybackState;
        forceRefresh?: boolean;
        retryCount?: number;
      }
    ) => {
      const api = window.electronAPI;
      if (!api) return;

      const initialStartSec = options?.handoffSnapshot
        ? computeHandoffStartPositionSec(options.handoffSnapshot)
        : (options?.startPositionSec ?? 0);
      const autoPlay = options?.autoPlay !== false;
      const forceRefresh = Boolean(options?.forceRefresh);
      const retryCount = options?.retryCount ?? 0;

      lastAttemptMeta.track = track;
      lastAttemptMeta.startedAtMs = Date.now();
      lastAttemptMeta.retryCount = retryCount;

      setLoading(true);
      setCurrentTrack(track);
      setIsPlaying(false);
      setPosition(initialStartSec);

      const resolvePlayableUrl = async (refresh: boolean): Promise<string> => {
        const effectiveSource = resolveTrackSourceType(track);
        if (effectiveSource === 'local') {
          const fileUrl = getLocalTrackFileUrl(track);
          if (!fileUrl) throw new Error('Missing local file path');
          return fileUrl;
        }
        if (effectiveSource === 'spotify') {
          const resolved = await api.spotify.resolveTrack({
            title: track.title,
            artist: track.artist,
            forceRefresh: refresh,
          });
          if (!resolved.url) throw new Error('Could not resolve Spotify audio stream');
          return resolved.url;
        }
        const videoId = extractYouTubeVideoId(track.id);
        const res = await api.ytmusic.getStreamUrl(videoId, refresh);
        if (!res.ok || !res.url) throw new Error(res.error ?? 'No stream URL');
        return res.url;
      };

      try {
        let url: string;
        try {
          url = await resolvePlayableUrl(forceRefresh);
        } catch (firstErr) {
          if (!forceRefresh && resolveTrackSourceType(track) !== 'local') {
            url = await resolvePlayableUrl(true);
          } else {
            throw firstErr;
          }
        }

        // Compute handoff position AFTER stream URL resolves so yt-dlp latency causes zero drift
        const startSec = options?.handoffSnapshot
          ? computeHandoffStartPositionSec(options.handoffSnapshot)
          : (options?.startPositionSec ?? 0);
        setPosition(startSec);

        await api.player.play(url, {
          id: track.id,
          title: track.title,
          artist: track.artist,
          album: track.album ?? '',
          thumbnail: track.thumbnail ?? '',
          duration: track.duration ?? 0,
          startSec,
          autoPlay,
        });

        await api.player.setVolume(usePlayerStore.getState().volume);
        setIsPlaying(autoPlay);
        setLoading(false);
        startTimeRef.current = Math.floor(Date.now() / 1000);

        // Now-playing scrobble
        api.scrobble
          .updateNowPlaying({
            artist: track.artist,
            track: track.title,
            album: track.album,
            duration: track.duration,
          })
          .catch(() => {
            /* ignore if not configured */
          });
      } catch (err) {
        console.error('playTrack error', err);
        setLoading(false);
      }
    },
    [setCurrentTrack, setIsPlaying, setPosition, setLoading]
  );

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
    window.electronAPI?.connect?.updateLocalState(buildLocalSnapshot());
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

function toConnectTrack(t: Track): ConnectTrack {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album ?? null,
    thumbnailUrl: t.thumbnail ?? null,
    durationMs: Math.max(0, Math.round((t.duration || 0) * 1000)),
    source: t.source,
  };
}

function fromConnectTrack(ct: ConnectTrack): Track {
  return {
    id: ct.id,
    title: ct.title,
    artist: ct.artist,
    album: ct.album ?? undefined,
    thumbnail: ct.thumbnailUrl ?? undefined,
    duration: Math.max(0, Math.round(ct.durationMs / 1000)),
    source: ct.source,
  };
}

function toWireRepeat(r: 'none' | 'one' | 'all'): RepeatMode {
  return r === 'none' ? 'off' : r;
}

function fromWireRepeat(r: RepeatMode): 'none' | 'one' | 'all' {
  return r === 'off' ? 'none' : r;
}

function buildLocalSnapshot(): Omit<PlaybackState, 'deviceId' | 'deviceName' | 'platform' | 'isActive'> {
  const st = usePlayerStore.getState();
  const maxQueue = 200;
  let slicedQueue = st.queue;
  let adjustedIndex = st.queue.length > 0 ? st.queueIndex : -1;

  if (st.queue.length > maxQueue) {
    const half = Math.floor(maxQueue / 2);
    const start = Math.max(0, Math.min(st.queue.length - maxQueue, st.queueIndex - half));
    slicedQueue = st.queue.slice(start, start + maxQueue);
    adjustedIndex = st.queueIndex - start;
  }

  return {
    currentTrack: st.currentTrack ? toConnectTrack(st.currentTrack) : null,
    positionMs: Math.max(0, Math.round(st.position * 1000)),
    updatedAtMs: Date.now(),
    isPlaying: st.isPlaying,
    queue: slicedQueue.map(toConnectTrack),
    currentIndex: adjustedIndex,
    volume: st.volume,
    repeatMode: toWireRepeat(st.repeat),
    shuffle: st.shuffle,
  };
}

interface ActivePlaySession {
  eventUuid: string;
  songId: string;
  startedAtMs: number;
  accumulatedPlayMs: number;
  lastTickMs: number;
  thresholdReached: boolean;
  songMeta: ConnectStatsSongMeta;
}

let globalEventsRegistered = false;
const lastAttemptMeta: { track: Track | null; startedAtMs: number; retryCount: number } = {
  track: null,
  startedAtMs: 0,
  retryCount: 0,
};

export function usePlayerEvents() {
  const { setPosition, setDuration } = usePlayerStore();
  const { playTrack, skipNext, skipPrev, pause, resume, seek } = usePlayer();
  const startTimeRef = useRef<number>(0);
  const preResolvedIdRef = useRef<string | null>(null);
  const syncedLyricsRef = useRef<Array<{ time: number; text: string }>>([]);
  const lastLyricSentRef = useRef<string>('');
  const lastTrackIdRef = useRef<string | null>(null);
  const playSessionRef = useRef<ActivePlaySession | null>(null);

  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const volume = usePlayerStore((s) => s.volume);
  const repeat = usePlayerStore((s) => s.repeat);
  const shuffle = usePlayerStore((s) => s.shuffle);

  const finalizePlaySession = useCallback(() => {
    const session = playSessionRef.current;
    playSessionRef.current = null;
    lastTrackIdRef.current = null;
    if (!session) return;
    if (session.accumulatedPlayMs >= 10_000) {
      window.electronAPI?.stats
        ?.recordEvent({
          eventUuid: session.eventUuid,
          songId: session.songId,
          timestampMs: session.startedAtMs,
          playTimeMs: Math.round(session.accumulatedPlayMs),
          songMeta: session.songMeta,
        })
        .catch(() => {});
    }
  }, []);

  // Track active listening session & fetch synced lyrics on track change
  useEffect(() => {
    const api = window.electronAPI;
    if (!api || !currentTrack) {
      finalizePlaySession();
      syncedLyricsRef.current = [];
      lastLyricSentRef.current = '';
      api?.desktop?.setActiveLyric('');
      return;
    }
    if (lastTrackIdRef.current === currentTrack.id) return;

    finalizePlaySession();
    playSessionRef.current = {
      eventUuid: crypto.randomUUID(),
      songId: currentTrack.id,
      startedAtMs: Date.now(),
      accumulatedPlayMs: 0,
      lastTickMs: Date.now(),
      thresholdReached: false,
      songMeta: {
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album ?? null,
        thumbnailUrl: currentTrack.thumbnail ?? null,
        durationMs: Math.max(0, Math.round((currentTrack.duration || 0) * 1000)),
        source: currentTrack.source,
      },
    };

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
  }, [
    currentTrack?.id,
    currentTrack?.title,
    currentTrack?.artist,
    currentTrack?.album,
    currentTrack?.thumbnail,
    currentTrack?.duration,
    currentTrack?.source,
    finalizePlaySession,
  ]);

  // Reset lastTickMs on play/pause transitions
  useEffect(() => {
    if (playSessionRef.current) {
      playSessionRef.current.lastTickMs = Date.now();
    }
  }, [isPlaying]);

  // Push Connect PlaybackState immediately on key state changes (debounced 150ms for volume)
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.connect) return;
    const timer = setTimeout(() => {
      api.connect.updateLocalState(buildLocalSnapshot());
    }, 80);
    return () => clearTimeout(timer);
  }, [currentTrack?.id, isPlaying, queue, queueIndex, volume, repeat, shuffle]);

  // Periodic 5s Connect state sync ticker while playing
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.connect || !isPlaying) return;
    const interval = setInterval(() => {
      api.connect.updateLocalState(buildLocalSnapshot());
    }, 5000);
    return () => clearInterval(interval);
  }, [isPlaying]);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api || globalEventsRegistered) return;
    globalEventsRegistered = true;

    useConnectStore.getState().fetchStatus();
    useConnectStore.getState().fetchStatsSummary();

    const unsubConnectStatus = api.connect?.onStatusChanged((status) => {
      useConnectStore.getState().setStatus(status);
    });
    const unsubStatsUpdated = api.connect?.onStatsUpdated(() => {
      useConnectStore.getState().fetchStatsSummary();
    });

    const unsubProgress = api.player.onProgress((info: any) => {
      setPosition(info.position);
      setDuration(info.duration);

      // Accumulate real play time for Unified Listening Stats
      const session = playSessionRef.current;
      if (session && info.isPlaying) {
        const now = Date.now();
        const delta = Math.max(0, Math.min(2000, now - session.lastTickMs));
        session.lastTickMs = now;
        session.accumulatedPlayMs += delta;
        const thresholdMs = Math.min(
          30_000,
          Math.max(10_000, (session.songMeta.durationMs || 60_000) / 2)
        );
        if (!session.thresholdReached && session.accumulatedPlayMs >= thresholdMs) {
          session.thresholdReached = true;
          api.stats
            ?.recordEvent({
              eventUuid: session.eventUuid,
              songId: session.songId,
              timestampMs: session.startedAtMs,
              playTimeMs: Math.round(session.accumulatedPlayMs),
              songMeta: session.songMeta,
            })
            .catch(() => {});
        }
      } else if (session) {
        session.lastTickMs = Date.now();
      }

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
      finalizePlaySession();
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
          timestamp: startTimeRef.current || Math.floor(Date.now() / 1000) - Math.round(ct.duration),
          duration: ct.duration,
        }).catch(() => {});
      }
      skipNext();
    });

    const unsubError = api.player.onError?.((_err) => {
      const activeTrack = lastAttemptMeta.track ?? usePlayerStore.getState().currentTrack;
      if (
        activeTrack &&
        lastAttemptMeta.retryCount < 1 &&
        resolveTrackSourceType(activeTrack) !== 'local'
      ) {
        playTrack(activeTrack, {
          forceRefresh: true,
          retryCount: lastAttemptMeta.retryCount + 1,
        });
      }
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
        case 'setRepeat': {
          const mode = fromWireRepeat((cmd.value as RepeatMode) ?? 'off');
          st.setRepeat(mode);
          break;
        }
        case 'setShuffle': {
          const wantShuffle = Boolean(cmd.value);
          if (wantShuffle !== st.shuffle) {
            st.toggleShuffle();
          }
          break;
        }
        case 'jumpToIndex': {
          if (typeof cmd.value === 'number' && cmd.value >= 0 && cmd.value < st.queue.length) {
            usePlayerStore.setState({ queueIndex: cmd.value });
            playTrack(st.queue[cmd.value]);
          }
          break;
        }
        case 'addToQueue': {
          if (cmd.value && typeof cmd.value === 'object') {
            st.addToQueue(fromConnectTrack(cmd.value as ConnectTrack));
          }
          break;
        }
        case 'playNext': {
          if (cmd.value && typeof cmd.value === 'object') {
            const nextT = fromConnectTrack(cmd.value as ConnectTrack);
            const insertAt = Math.min(st.queue.length, st.queueIndex + 1);
            const updatedQueue = [...st.queue];
            updatedQueue.splice(insertAt, 0, nextT);
            usePlayerStore.setState({
              queue: updatedQueue,
              originalQueue: [...st.originalQueue, nextT],
            });
          }
          break;
        }
        case 'pauseForHandoff': {
          finalizePlaySession();
          pause();
          break;
        }
        case 'assumePlayback': {
          const msg = cmd.value as WsAssumePlaybackMessage | undefined;
          if (!msg || !msg.snapshot) break;
          const snap = msg.snapshot;
          const tracks = (snap.queue || []).map(fromConnectTrack);
          const idx =
            snap.currentIndex >= 0 && snap.currentIndex < tracks.length ? snap.currentIndex : 0;
          const targetTrack =
            tracks[idx] ?? (snap.currentTrack ? fromConnectTrack(snap.currentTrack) : null);
          if (!targetTrack) break;

          const initialPosSec = computeHandoffStartPositionSec(snap);
          st.setQueue(tracks.length > 0 ? tracks : [targetTrack], idx);
          st.setRepeat(fromWireRepeat(snap.repeatMode ?? 'off'));
          if (Boolean(snap.shuffle) !== usePlayerStore.getState().shuffle) {
            usePlayerStore.setState({ shuffle: Boolean(snap.shuffle) });
          }
          if (typeof snap.volume === 'number') {
            st.setVolume(snap.volume);
          }
          playTrack(targetTrack, {
            startPositionSec: initialPosSec,
            handoffSnapshot: snap,
            autoPlay: msg.playImmediately,
          });
          break;
        }
      }
    });

    return () => {
      unsubConnectStatus?.();
      unsubStatsUpdated?.();
      unsubProgress();
      unsubEnded();
      unsubError?.();
      unsubRemote();
      globalEventsRegistered = false;
    };
  }, [setPosition, setDuration, playTrack, skipNext, skipPrev, pause, resume, seek, finalizePlaySession]);
}
