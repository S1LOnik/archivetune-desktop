/**
 * usePlayer.ts — React hook bridging Zustand store to Electron Dual-Deck mpv,
 * Universal Fallback Matrix, AutoMix Planner, Listen Together & Telemetry
 */

import type { DownloadFormat } from '../../shared/downloadAudio';
import { useCallback, useEffect, useRef } from 'react';
import {
  usePlayerStore,
  useLibraryStore,
  useUIStore,
  useAccountsStore,
} from '../store';
import { useConnectStore } from '../store/connectStore';
import {
  buildConnectTrackPayload,
  computeHandoffStartPositionSec,
  resolveTrackSourceType,
  type ConnectTrackResolutionMeta,
} from '../../shared/playerHelpers';
import type {
  ConnectStatsSongMeta,
  ConnectTrack,
  LivePlaybackPatch,
  PlaybackState,
  RepeatMode,
  WsAssumePlaybackMessage,
  WsLiveSyncUpdateMessage,
} from '../../shared/connectProtocol';
import type { Track, AudioSourceId } from '../types/electron';
import { isEditableTarget, matchesHotkey, mergeLocalHotkeys } from '../../shared/hotkeys';

export interface PlayTrackOptions {
  startPositionSec?: number;
  autoPlay?: boolean;
  handoffSnapshot?: PlaybackState;
  forceRefresh?: boolean;
  retryCount?: number;
}

async function resolveTrackStreamUrl(
  track: Track,
  forceSource?: AudioSourceId,
  priority: 'playback' | 'prebuffer' = 'playback'
): Promise<{
  url: string;
  spotifyId?: string;
  resolvedVideoId?: string;
  headers?: Record<string, string>;
  badge: string;
  actualSource: AudioSourceId | 'local';
  lossless: boolean;
  switched: boolean;
  switchedReason?: string;
}> {
  const api = window.electronAPI;
  if (!forceSource && track.source === 'local' && track.path) {
    return {
      url: `file://${track.path}`,
      badge: track.lossless
        ? `LOCAL ${track.codec || 'LOSSLESS'} • ${track.bitDepth || 16}bit`
        : `LOCAL ${track.codec || 'AUDIO'}`,
      actualSource: 'local',
      lossless: Boolean(track.lossless),
      switched: false,
    };
  }

  const uni = await api.providers.resolveUniversal(
    {
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      duration: track.duration,
      source: track.source,
      path: track.path,
      spotifyUri: track.spotifyUri,
      isrc: track.isrc,
      videoId: track.videoId,
      resolvedSource: track.resolvedSource,
    },
    forceSource,
    { priority }
  );

  if (uni.streamUrl) {
    return {
      url: uni.streamUrl,
      spotifyId: uni.spotifyId,
      resolvedVideoId: uni.resolvedVideoId,
      headers: uni.headers,
      badge: `${uni.actualSource.toUpperCase()} • ${uni.qualityLabel}`,
      actualSource: uni.actualSource,
      lossless: uni.lossless,
      switched: uni.switched,
      switchedReason: uni.switchedReason,
    };
  }

  throw new Error(uni.error || 'Could not resolve valid audio stream');
}

let prebufferGeneration = 0;
let prebufferTimer: ReturnType<typeof setTimeout> | null = null;
let playbackGeneration = 0;
// Pause cancels asynchronous work but resume retains the same deck generation.
let activeGeneration = 0;
let playPauseChain = Promise.resolve();
let playbackCommandRevision = 0;
let slowLoadingTimer: ReturnType<typeof setTimeout> | null = null;

function cancelScheduledPrebuffer(): void {
  ++prebufferGeneration;
  if (prebufferTimer) {
    clearTimeout(prebufferTimer);
    prebufferTimer = null;
  }
}

function clearSlowLoadingTimer(): void {
  if (slowLoadingTimer) {
    clearTimeout(slowLoadingTimer);
    slowLoadingTimer = null;
  }
}

function schedulePrebufferUpcomingTrack(delayMs = 900): void {
  cancelScheduledPrebuffer();
  const scheduledGen = prebufferGeneration;
  prebufferTimer = setTimeout(() => {
    prebufferTimer = null;
    if (scheduledGen !== prebufferGeneration) return;
    void prebufferUpcomingTrackInQueue(scheduledGen);
  }, delayMs);
}

async function prebufferUpcomingTrackInQueue(existingGen?: number): Promise<void> {
  const generation = existingGen ?? ++prebufferGeneration;
  const api = window.electronAPI;
  if (!api) return;

  const { queue, queueIndex, repeat, prebufferNextTrack, isPlaying, loading } = usePlayerStore.getState();
  if (loading || !isPlaying) return;
  if (!prebufferNextTrack || repeat === 'one') {
    await api.player.prebufferNext(null);
    return;
  }
  if (queue.length === 0) {
    await api.player.prebufferNext(null);
    return;
  }

  let nextIdx = queueIndex + 1;
  if (nextIdx >= queue.length) {
    if (repeat === 'all') nextIdx = 0;
    else {
      await api.player.prebufferNext(null);
      return;
    }
  }

  const nextTrack = queue[nextIdx];
  if (!nextTrack) return;
  try {
    const resolved = await resolveTrackStreamUrl(nextTrack, undefined, 'prebuffer');
    if (generation !== prebufferGeneration) return;
    await api.player.prebufferNext({
      url: resolved.url,
      headers: resolved.headers,
      meta: {
        id: nextTrack.id,
        title: nextTrack.title,
        artist: nextTrack.artist,
        album: nextTrack.album,
        duration: nextTrack.duration,
        source: resolved.actualSource,
        originalSource: nextTrack.source,
        spotifyUri: nextTrack.spotifyUri,
        isrc: nextTrack.isrc,
        spotifyId: resolved.spotifyId,
        resolvedVideoId: resolved.resolvedVideoId,
        badge: resolved.badge,
        lossless: resolved.lossless,
        thumbnail: nextTrack.thumbnail,
      },
    });
  } catch {
    if (generation === prebufferGeneration) await api.player.prebufferNext(null);
  }
}

function showPlaybackFeedback() {
  usePlayerStore.setState((state) => ({
    playbackStartAt: Math.max(performance.now(), state.playbackStartAt + 0.1),
  }));
}

export function usePlayer() {
  const {
    setCurrentTrack,
    setIsPlaying,
    setPosition,
    setDuration,
    setLoading,
    setLoadingStage,
    setPlaybackError,
    setTrackStartTimeSec,
    setResolvedStreamMeta,
    nextTrack,
    prevTrack,
  } = usePlayerStore.getState();

  const playTrack = useCallback(
    async (
      track: Track,
      forceSourceOrOptions?: AudioSourceId | PlayTrackOptions,
      showFeedback = true,
      extraOptions?: PlayTrackOptions
    ) => {
      const api = window.electronAPI;
      if (!api) return;

      const forceSource = typeof forceSourceOrOptions === 'string' ? forceSourceOrOptions : undefined;
      const options = typeof forceSourceOrOptions === 'object' ? forceSourceOrOptions : extraOptions;
      const autoPlay = options?.autoPlay !== false;
      const initialStartSec = options?.handoffSnapshot
        ? computeHandoffStartPositionSec(options.handoffSnapshot)
        : (options?.startPositionSec ?? 0);

      lastAttemptMeta.track = track;
      lastAttemptMeta.startedAtMs = Date.now();
      lastAttemptMeta.retryCount = options?.retryCount ?? 0;

      const store = usePlayerStore.getState();
      const ui = useUIStore.getState();

      ++playbackCommandRevision;
      const generation = ++playbackGeneration;
      activeGeneration = generation;
      cancelScheduledPrebuffer();
      clearSlowLoadingTimer();
      setPlaybackError(null);
      setLoading(true);
      setLoadingStage('resolving');
      setCurrentTrack(track);
      setIsPlaying(false);
      setPosition(initialStartSec);
      if (showFeedback) showPlaybackFeedback();

      slowLoadingTimer = setTimeout(() => {
        if (generation === playbackGeneration && usePlayerStore.getState().loading) {
          setLoadingStage('slow');
        }
      }, 2200);

      // Use pause() so only the active deck is halted and a prebuffered standby deck stays intact.
      void api.player.pause().catch(() => {});
      void api.desktop?.updatePresence({ id: track.id, title: track.title, artist: track.artist, album: track.album, duration: track.duration, position: initialStartSec, isPlaying: false, thumbnail: track.thumbnail }).catch(() => {});
      // Use the saved cover before asking a CDN; apply artwork only to the current request.
      void (async () => {
        const saved = await api.offline?.find(track.id).catch(() => null);
        if (generation !== playbackGeneration) return;
        const thumbnail = saved?.track?.thumbnail || track.thumbnail;
        if (thumbnail && thumbnail !== track.thumbnail) {
          usePlayerStore.setState(state => ({
            currentTrack: state.currentTrack && state.currentTrack.id === track.id
              ? { ...state.currentTrack, thumbnail }
              : state.currentTrack,
          }));
        }
      })();
      setResolvedStreamMeta(forceSource ? `Connecting ${forceSource.toUpperCase()}…` : 'Finding audio stream…', null, false);

      try {
        const resolved = await resolveTrackStreamUrl(track, forceSource, 'playback');
        if (generation !== playbackGeneration) return;
        setLoadingStage('buffering');
        setResolvedStreamMeta(resolved.badge, resolved.actualSource, resolved.lossless, resolved.spotifyId, resolved.resolvedVideoId);

        const latestThumbnail = usePlayerStore.getState().currentTrack?.id === track.id
          ? usePlayerStore.getState().currentTrack?.thumbnail || track.thumbnail
          : track.thumbnail;

        // Compute handoff position AFTER stream URL resolves so resolver latency causes zero drift
        const startSec = options?.handoffSnapshot
          ? computeHandoffStartPositionSec(options.handoffSnapshot)
          : (options?.startPositionSec ?? 0);
        setPosition(startSec);

        const res = await api.player.play(resolved.url, {
          generation,
          id: track.id,
          title: track.title,
          artist: track.artist,
          album: track.album,
          duration: track.duration,
          source: resolved.actualSource,
          originalSource: track.source,
          spotifyUri: track.spotifyUri,
          isrc: track.isrc,
          spotifyId: resolved.spotifyId,
          resolvedVideoId: resolved.resolvedVideoId,
          badge: resolved.badge,
          lossless: resolved.lossless,
          thumbnail: latestThumbnail,
          headers: resolved.headers,
          startSec,
          autoPlay,
        });

        if (generation !== playbackGeneration) return;
        if (!res.ok) {
          throw new Error(res.error || 'mpv failed to start stream');
        }

        clearSlowLoadingTimer();
        setLoadingStage('idle');
        setPlaybackError(null);
        const playing = usePlayerStore.getState();
        if (playing.resolvedSourceId === resolved.actualSource &&
            (forceSource || (ui.showSmartSwitchToasts && resolved.switched))) {
          ui.pushToast(resolved.switchedReason || `Playing ${resolved.badge}`, resolved.lossless ? 'lossless' : 'switch');
        }
        store.addToHistory(track);
        setIsPlaying(autoPlay);
        setTrackStartTimeSec(Date.now() / 1000);
        if (track.duration) setDuration(track.duration);

        // Scrobbling & OS Presence + Stats
        const presencePayload = {
          id: track.id,
          title: track.title,
          artist: track.artist,
          album: track.album,
          duration: track.duration,
          position: startSec,
          isPlaying: autoPlay,
          thumbnail: latestThumbnail,
        };
        api.desktop?.updatePresence(presencePayload).catch(() => {});
        api.scrobble?.updateNowPlaying(track).catch(() => {});
        if (ui.listenBrainzEnabled) {
          api.desktop?.listenBrainzNowPlaying(presencePayload).catch(() => {});
        }
        api.db?.recordStats(track, 0).catch(() => {});

        // Broadcast Listen Together if host
        const togetherRole = useAccountsStore.getState().together.role;
        if (togetherRole === 'host') {
          api.together?.syncHostState({ track, position: startSec, isPlaying: autoPlay }).catch(() => {});
        }

        schedulePrebufferUpcomingTrack(1800);
      } catch (err: any) {
        if (generation !== playbackGeneration) return;
        clearSlowLoadingTimer();
        const reason = err?.message || 'Stream unavailable';
        const message = forceSource
          ? `${reason} Choose another service under Source or retry.`
          : reason;
        console.error('Playback error:', err);
        useUIStore.getState().pushToast(`Playback error: ${message}`, 'error');
        setPlaybackError(message);
        setLoadingStage('idle');
        setResolvedStreamMeta('Stream unavailable', null, false);
        setIsPlaying(false);
      } finally {
        if (generation === playbackGeneration) {
          clearSlowLoadingTimer();
          setLoading(false);
          if (usePlayerStore.getState().loadingStage !== 'idle') setLoadingStage('idle');
        }
      }
    },
    [
      setLoading,
      setLoadingStage,
      setPlaybackError,
      setCurrentTrack,
      setPosition,
      setResolvedStreamMeta,
      setIsPlaying,
      setTrackStartTimeSec,
      setDuration,
    ]
  );

  const retryCurrentTrack = useCallback(async () => {
    const track = usePlayerStore.getState().currentTrack;
    if (track) await playTrack(track, undefined, true);
  }, [playTrack]);

  const playFromQueue = useCallback(
    async (tracks: Track[], index = 0) => {
      usePlayerStore.getState().setQueue(tracks, index);
      const track = usePlayerStore.getState().currentTrack;
      if (track) await playTrack(track);
    },
    [playTrack]
  );

  const startRadio = useCallback(
    async (seedTrack: Track) => {
      const api = window.electronAPI;
      const ui = useUIStore.getState();
      if (!api) return;
      ui.pushToast(`Starting radio from "${seedTrack.title}"...`, 'info');
      usePlayerStore.getState().setQueue([seedTrack], 0);
      const radioQueue = usePlayerStore.getState().queue;
      const playback = playTrack(seedTrack);
      try {
        let radioTracks: Track[] = [];
        const cleanId = seedTrack.id.replace(/^youtube:/, '');
        let videoId = seedTrack.source === 'youtube' && cleanId.length === 11 ? cleanId : '';
        if (!videoId) {
          const matches = await api.ytmusic.search(`${seedTrack.artist} ${seedTrack.title}`).catch(() => []);
          const normalize = (value: string) => value.toLocaleLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
          const title = normalize(seedTrack.title);
          const artist = normalize(seedTrack.artist);
          const match = matches.find((candidate) => {
            const candidateTitle = normalize(candidate.title || '');
            const candidateArtist = normalize(candidate.artist || '');
            const titleMatches = title.length > 0 && (candidateTitle.includes(title) || title.includes(candidateTitle) && candidateTitle.length >= 5);
            const artistMatches = artist.length > 0 && (candidateArtist.includes(artist) || candidateTitle.includes(artist));
            const durationMatches = !seedTrack.duration || (candidate.duration > 0 && Math.abs(seedTrack.duration - candidate.duration) <= 20);
            const versionMatches = ['remix', 'nightcore', 'slowed', 'sped up', 'live', 'cover', 'hardstyle'].every((version) =>
              title.includes(version) === candidateTitle.includes(version));
            return titleMatches && artistMatches && durationMatches && versionMatches;
          });
          videoId = match?.id?.replace(/^youtube:/, '') || '';
        }
        if (videoId.length === 11) radioTracks = await api.ytmusic.getSuggested(videoId).catch(() => []);
        if (radioTracks.length < 4) {
          const searchRes = await api.ytmusic.search(`${seedTrack.artist} mix`);
          radioTracks = [...radioTracks, ...searchRes];
        }
        const state = usePlayerStore.getState();
        if (state.queue !== radioQueue || state.currentTrack?.id !== seedTrack.id) return;
        const seen = new Set([seedTrack.id, videoId]);
        for (const track of radioTracks) {
          if (!track.id || seen.has(track.id)) continue;
          seen.add(track.id);
          state.addToQueue(track);
          if (seen.size >= 26) break;
        }
        // If the seed is still opening, playTrack will prebuffer after it starts.
        if (usePlayerStore.getState().isPlaying) void prebufferUpcomingTrackInQueue();
        await playback;
      } catch {
        await playback;
      }
    },
    [playTrack]
  );

  const pause = useCallback(() => {
    const commandRevision = ++playbackCommandRevision;
    ++playbackGeneration;
    cancelScheduledPrebuffer();
    clearSlowLoadingTimer();
    setLoading(false);
    setLoadingStage('idle');
    setIsPlaying(false);
    playPauseChain = playPauseChain.then(async () => {
      if (commandRevision !== playbackCommandRevision) return;
      await window.electronAPI?.player.pause();
      if (commandRevision !== playbackCommandRevision) return;
      const t = usePlayerStore.getState().currentTrack;
      if (t) {
        window.electronAPI?.desktop?.updatePresence({
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          duration: t.duration,
          position: usePlayerStore.getState().position,
          isPlaying: false,
          thumbnail: t.thumbnail,
        });
        if (useAccountsStore.getState().together.role === 'host') {
          window.electronAPI?.together?.syncHostState({ isPlaying: false, position: usePlayerStore.getState().position });
        }
      }
    }).catch(() => {});
    return playPauseChain;
  }, [setIsPlaying, setLoading, setLoadingStage]);

  const resume = useCallback(() => {
    const commandRevision = ++playbackCommandRevision;
    if (usePlayerStore.getState().currentTrack) showPlaybackFeedback();
    setIsPlaying(true);
    playPauseChain = playPauseChain.then(async () => {
      const state = usePlayerStore.getState();
      const st = await window.electronAPI?.player.getStatus();
      if (commandRevision !== playbackCommandRevision) return;
      if (state.currentTrack && (state.playbackError || !st?.currentUrl || st.currentTrackId !== state.currentTrack.id)) {
        void playTrack(state.currentTrack, undefined, false);
        return;
      }
      await window.electronAPI?.player.resume();
      if (state.currentTrack) {
        window.electronAPI?.desktop?.updatePresence({
          id: state.currentTrack.id,
          title: state.currentTrack.title,
          artist: state.currentTrack.artist,
          album: state.currentTrack.album,
          duration: state.currentTrack.duration,
          position: state.position,
          isPlaying: true,
          thumbnail: state.currentTrack.thumbnail,
        });
        if (useAccountsStore.getState().together.role === 'host') {
          window.electronAPI?.together?.syncHostState({ isPlaying: true, position: state.position });
        }
      }
    }).catch(() => {});
    return playPauseChain;
  }, [playTrack, setIsPlaying]);

  const seek = useCallback(
    async (seconds: number) => {
      const trackId = usePlayerStore.getState().currentTrack?.id;
      setPosition(seconds);
      await window.electronAPI?.player.seek(seconds);
      window.electronAPI?.desktop?.updatePosition(seconds, true, trackId);
      if (useAccountsStore.getState().together.role === 'host') {
        window.electronAPI?.together?.syncHostState({ position: seconds });
      }
      publishLocalState();
    },
    [setPosition]
  );

  const setVolume = useCallback(async (vol: number) => {
    usePlayerStore.getState().setVolume(vol);
    await window.electronAPI?.player.setVolume(vol);
  }, []);

  const skipNext = useCallback(async () => {
    const next = nextTrack();
    if (next) {
      await playTrack(next);
    } else {
      const state = usePlayerStore.getState();
      if (state.currentTrack && state.autoRadioOnQueueEnd) {
        await startRadio(state.currentTrack);
        return;
      }
      await window.electronAPI?.player.stop();
      setIsPlaying(false);
    }
  }, [nextTrack, playTrack, setIsPlaying, startRadio]);

  const skipPrev = useCallback(async () => {
    const { position } = usePlayerStore.getState();
    if (position > 4) {
      await seek(0);
      return;
    }
    const prev = prevTrack();
    if (prev) await playTrack(prev);
  }, [prevTrack, playTrack, seek]);

  const toggleLikeCurrent = useCallback((track?: Track | null) => {
    const t = track ?? usePlayerStore.getState().currentTrack;
    if (t) usePlayerStore.getState().toggleLike(t);
  }, []);

  const changeSpeed = useCallback(async (speed: number) => {
    usePlayerStore.getState().setSpeed(speed);
  }, []);

  const toggleNormalization = useCallback(async (enabled?: boolean) => {
    const next = enabled ?? !usePlayerStore.getState().normalization;
    usePlayerStore.getState().setDspOption({ normalization: next });
  }, []);

  const downloadCurrentTrack = useCallback(
    async (format?: DownloadFormat, lrc?: string) => {
      const t = usePlayerStore.getState().currentTrack;
      if (!t) return { ok: false, error: 'No active track', attribution: undefined };
      return window.electronAPI.player.downloadTrack({ ...t, format, lrc });
    },
    []
  );

  return {
    playTrack,
    retryCurrentTrack,
    playFromQueue,
    startRadio,
    pause,
    resume,
    seek,
    setVolume,
    skipNext,
    skipPrev,
    toggleLikeCurrent,
    changeSpeed,
    toggleNormalization,
    downloadCurrentTrack,
  };
}

let lastScrobbledTrackId = '';

function getTrackResolutionMeta(trackId: string): ConnectTrackResolutionMeta | undefined {
  const st = usePlayerStore.getState();
  if (st.currentTrack?.id !== trackId) return undefined;
  return {
    resolvedSourceId: st.resolvedSourceId,
    resolvedVideoId:
      st.resolvedYouTubeTrack?.trackId === trackId ? st.resolvedYouTubeTrack.videoId : undefined,
    resolvedSpotifyId:
      st.resolvedSpotifyTrack?.trackId === trackId ? st.resolvedSpotifyTrack.spotifyId : undefined,
  };
}

function toConnectTrack(t: Track): ConnectTrack {
  return buildConnectTrackPayload(t, getTrackResolutionMeta(t.id));
}

export function fromConnectTrack(ct: ConnectTrack): Track {
  if (ct.source === 'local') {
    const local = useLibraryStore.getState().tracks.find(track => track.id === ct.id);
    if (local) return local;
  }
  return {
    id: ct.id,
    title: ct.title,
    artist: ct.artist,
    album: ct.album ?? undefined,
    thumbnail: ct.thumbnailUrl ?? undefined,
    duration: Math.max(0, ct.durationMs / 1000),
    source: ct.source,
    isrc: ct.isrc,
    spotifyUri: ct.spotifyUri,
    videoId: ct.videoId,
    resolvedSource: ct.resolvedSource,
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

let localRevision = 0;
function publishLocalState(heartbeat = false) {
  const connect = window.electronAPI?.connect;
  if (!connect) return;
  const update = heartbeat && localRevision
    ? { revision: localRevision, positionMs: Math.max(0, Math.round(usePlayerStore.getState().position * 1000)), updatedAtMs: Date.now() }
    : { revision: ++localRevision, ...buildLocalSnapshot() };
  void connect.updateLocalState(update).then(accepted => {
    if (!accepted && heartbeat && update.revision === localRevision) publishLocalState();
  }).catch(error => console.warn('Connect state update failed', error));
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

const lastAttemptMeta: { track: Track | null; startedAtMs: number; retryCount: number } = {
  track: null,
  startedAtMs: 0,
  retryCount: 0,
};

export function usePlayerEvents() {
  const { playTrack, skipNext, skipPrev, pause, resume, seek, setVolume } = usePlayer();
  const preResolvedIdRef = useRef<string | null>(null);
  const lastTrackIdRef = useRef<string | null>(null);
  const playSessionRef = useRef<ActivePlaySession | null>(null);
  const applyingLiveSync = useRef(false);
  const lastLiveRevision = useRef(0);

  const currentTrack = usePlayerStore((s) => s.currentTrack);
  const resolvedSourceId = usePlayerStore((s) => s.resolvedSourceId);
  const resolvedSpotifyTrack = usePlayerStore((s) => s.resolvedSpotifyTrack);
  const resolvedYouTubeTrack = usePlayerStore((s) => s.resolvedYouTubeTrack);

  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const queue = usePlayerStore((s) => s.queue);
  const queueIndex = usePlayerStore((s) => s.queueIndex);
  const volume = usePlayerStore((s) => s.volume);
  const repeat = usePlayerStore((s) => s.repeat);
  const shuffle = usePlayerStore((s) => s.shuffle);
  const lyricsOffset = usePlayerStore((s) => s.lyricsOffset);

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

  // Track the active listening session
  useEffect(() => {
    const api = window.electronAPI;
    if (!api || !currentTrack) {
      finalizePlaySession();
      lastTrackIdRef.current = null;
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

  // Push Connect PlaybackState immediately on key state changes (debounced 80ms)
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.connect) return;
    const timer = setTimeout(() => {
      publishLocalState();
    }, 80);
    return () => clearTimeout(timer);
  }, [
    currentTrack?.id,
    resolvedSourceId,
    resolvedSpotifyTrack?.trackId,
    resolvedSpotifyTrack?.spotifyId,
    resolvedYouTubeTrack?.trackId,
    resolvedYouTubeTrack?.videoId,
    isPlaying,
    queue,
    queueIndex,
    volume,
    repeat,
    shuffle,
    lyricsOffset,
  ]);

  useEffect(() => {
    const connect = window.electronAPI?.connect;
    if (!connect) return;
    return usePlayerStore.subscribe((state, previous) => {
      if (applyingLiveSync.current) return;
      const patch: LivePlaybackPatch = {};
      if (state.queue !== previous.queue || state.queueIndex !== previous.queueIndex) {
        const snapshot = buildLocalSnapshot();
        patch.queue = { tracks: snapshot.queue, currentIndex: snapshot.currentIndex };
      }
      if (state.volume !== previous.volume) patch.volume = state.volume;
      if (patch.queue || patch.volume !== undefined) connect.updateLiveSync(patch);
    });
  }, []);

  // Periodic 5s Connect state sync ticker while playing
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.connect || !isPlaying) return;
    const interval = setInterval(() => {
      publishLocalState(true);
    }, 5000);
    return () => clearInterval(interval);
  }, [isPlaying]);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api) return;

    useConnectStore.getState().fetchStatus();
    useConnectStore.getState().fetchStatsSummary();

    let online = new Set<string>();
    const unsubConnectStatus = api.connect?.onStatusChanged((status) => {
      const peers = status.devices.filter(d => d.isOnline && d.deviceId !== status.deviceId).map(d => d.deviceId);
      const joined = peers.some(id => !online.has(id));
      online = new Set(peers);
      if (joined) publishLocalState();
      useConnectStore.getState().setStatus(status);
    });
    const unsubStatsUpdated = api.connect?.onStatsUpdated(() => {
      useConnectStore.getState().fetchStatsSummary();
    });

    let lastStatsTick = 0;
    let lastSystemPositionTick = 0;
    const publishMode = () => {
      const { shuffle, repeat, queue, queueIndex } = usePlayerStore.getState();
      api.desktop?.updatePlaybackMode({ shuffle, repeat, queueLength: queue.length, queueIndex });
    };
    publishMode();
    const unsubMode = usePlayerStore.subscribe((state, previous) => {
      if (
        state.shuffle !== previous.shuffle ||
        state.repeat !== previous.repeat ||
        state.queue !== previous.queue ||
        state.queueIndex !== previous.queueIndex
      ) {
        publishMode();
      }
    });
    const unsubSystemMode = api.desktop?.onPlaybackMode(mode => {
      const state = usePlayerStore.getState();
      if (typeof mode.shuffle === 'boolean' && mode.shuffle !== state.shuffle) state.toggleShuffle();
      if (mode.repeat && mode.repeat !== state.repeat) state.setRepeat(mode.repeat);
    });
    const unsubRepeat = usePlayerStore.subscribe((state, previous) => {
      if (state.repeat !== previous.repeat) void prebufferUpcomingTrackInQueue();
    });

    const unsubRecovery = api.player.onRecovery?.((info) => {
      const store = usePlayerStore.getState();
      if (info.generation != null && info.generation !== activeGeneration) return;
      if (store.currentTrack?.id !== info.trackId) return;
      store.setLoading(info.loading);
      store.setLoadingStage(info.loading ? 'resolving' : 'idle');
      if (info.error) {
        store.setPlaybackError(info.error);
        store.setResolvedStreamMeta('Stream unavailable', null, false);
        store.setIsPlaying(false);
        useUIStore.getState().pushToast(info.error, 'error');
      } else if (info.badge && info.source) {
        store.setPlaybackError(null);
        store.setResolvedStreamMeta(info.badge, info.source as AudioSourceId, Boolean(info.lossless), info.spotifyId, info.resolvedVideoId);
        store.setIsPlaying(true);
      }
    });
    const unsubProgress = api.player.onProgress((info) => {
      const store = usePlayerStore.getState();
      if (info.generation != null && info.generation !== activeGeneration) return;
      if (store.loading) return;
      if (info.trackId && info.trackId !== store.currentTrack?.id) return;
      if (Date.now() - lastSystemPositionTick >= 1000) {
        api.desktop?.updatePosition(info.position, false, store.currentTrack?.id);
        lastSystemPositionTick = Date.now();
      }
      const update: Partial<typeof store> = {};
      if (info.position !== store.position) update.position = info.position;
      if (info.duration > 0 && info.duration !== store.duration) update.duration = info.duration;
      const automixing = Boolean(info.automixing);
      if (automixing !== store.automixing) update.automixing = automixing;
      if (Object.keys(update).length) usePlayerStore.setState(update);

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
      if (info.duration > 0 && info.duration - info.position <= 20) {
        const nextIdx = store.queueIndex + 1;
        const upcoming = store.queue[nextIdx];
        if (upcoming && upcoming.source === 'youtube' && preResolvedIdRef.current !== upcoming.id) {
          preResolvedIdRef.current = upcoming.id;
          api.ytmusic.preResolve?.(upcoming.id).catch(() => {});
        }
      }

      const track = store.currentTrack;
      if (track && info.isPlaying) {
        // Periodic listening stats update every 15s of playback
        const now = Date.now();
        if (now - lastStatsTick >= 15000) {
          lastStatsTick = now;
          api.db?.recordStats(track, 15).catch(() => {});
        }

        // Scrobble at 50% or 120s
        if (
          info.duration > 30 &&
          lastScrobbledTrackId !== track.id &&
          (info.position >= info.duration * 0.5 || info.position >= 120)
        ) {
          lastScrobbledTrackId = track.id;
          api.scrobble?.scrobble(track).catch(() => {});
          if (useUIStore.getState().listenBrainzEnabled) {
            api.desktop
              ?.listenBrainzScrobble({
                title: track.title,
                artist: track.artist,
                album: track.album,
                duration: info.duration,
              })
              .catch(() => {});
          }
        }
      }
    });

    const unsubEnded = api.player.onEnded((info) => {
      const state = usePlayerStore.getState();
      if (info?.generation != null && info.generation !== activeGeneration) return;
      if (state.loading) return;
      if (info?.trackId && state.currentTrack?.id && info.trackId !== state.currentTrack.id) return;
      finalizePlaySession();
      if (state.repeat === 'one' && state.currentTrack) void playTrack(state.currentTrack);
      else void skipNext();
    });

    const unsubAutomix = api.player.onAutomixTransition((info) => {
      const store = usePlayerStore.getState();
      if (info.generation != null && info.generation !== activeGeneration) return;
      if (info.fromTrackId && store.currentTrack?.id !== info.fromTrackId) return;
      const expected = (store.queueIndex + 1) % store.queue.length;
      const idx = store.queue[expected]?.id === info.nextTrackId
        ? expected : store.queue.findIndex(t => t.id === info.nextTrackId);
      const next = store.queue[idx] ?? info.track;
      const { position, spotifyId, resolvedVideoId } = info;
      clearSlowLoadingTimer();
      usePlayerStore.setState({
        queueIndex: idx, currentTrack: next, position, duration: info.duration || next.duration || 0,
        isPlaying: true, loading: false, loadingStage: 'idle', playbackError: null,
        automixing: false, automixPlan: null, trackStartTimeSec: Date.now() / 1000,
        resolvedSourceBadge: info.badge ?? 'Audio', resolvedSourceId: info.source ?? null,
        isLosslessActive: Boolean(info.lossless),
        resolvedSpotifyTrack: spotifyId ? { trackId: next.id, spotifyId } : undefined,
        resolvedYouTubeTrack: resolvedVideoId ? { trackId: next.id, videoId: resolvedVideoId } : undefined,
      });
      store.addToHistory(next);
      void api.together?.syncHostState({ track: next, position, isPlaying: true }).catch(() => {});
      void api.desktop?.updatePresence({
        id: next.id, title: next.title, artist: next.artist, album: next.album,
        duration: info.duration, position, isPlaying: true, thumbnail: next.thumbnail,
      });
      schedulePrebufferUpcomingTrack(1800);
    });

    const unsubPlan = api.player.onAutomixPlan?.((plan) => {
      usePlayerStore.getState().setAutomixPlan(plan);
    });

    const unsubToast = api.player.onSmartToast?.((toast) => {
      useUIStore.getState().pushToast(toast.message, toast.kind);
    });

    const unsubSleep = api.player.onSleepTimerUpdate?.((info) => {
      usePlayerStore.getState().setSleepProgress(info.remainingSec, info.afterTrack);
    });

    const unsubShortcut = api.onMediaShortcut((action) => {
      const state = usePlayerStore.getState();
      const { isPlaying } = state;
      if (action === 'playPause') void (isPlaying ? pause() : resume());
      else if (action === 'play' && !isPlaying) void resume();
      else if (action === 'pause' && isPlaying) void pause();
      else if (action === 'next') void skipNext();
      else if (action === 'prev') void skipPrev();
      else if (action === 'likeCurrent' && state.currentTrack) state.toggleLike(state.currentTrack);
    });

    const unsubMediaSeek = api.onMediaSeek((event) => {
      const state = usePlayerStore.getState();
      const target = typeof event.position === 'number' ? event.position : state.position + (event.offset || 0);
      void seek(Math.max(0, Math.min(state.duration || Infinity, target)));
    });

    const unsubTogetherState = api.together?.onState?.((st) => {
      useAccountsStore.getState().setTogetherState(st);
    });

    const unsubTogetherSync = api.together?.onSyncPlayback?.(async (payload) => {
      if (payload.track && usePlayerStore.getState().currentTrack?.id !== payload.track.id) {
        await playTrack(payload.track, { autoPlay: false, startPositionSec: payload.positionSec });
      }
      const playing = await api.together.ready(payload.revision);
      if (playing !== null) usePlayerStore.setState({ isPlaying: playing });
    });

    const unsubPlaylists = api.playlists?.onUpdated?.((playlists) => {
      usePlayerStore.setState({ playlists });
    });

    // Global keyboard shortcuts (ignoring inputs and respecting active modal/control focus)
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;

      if (e.key === 'Escape') {
        const ui = useUIStore.getState();
        if (ui.contextMenu) {
          e.preventDefault();
          e.stopPropagation();
          ui.setContextMenu(null);
        } else if (ui.sourceSwitcherTrack) {
          e.preventDefault();
          e.stopPropagation();
          ui.setSourceSwitcherTrack(null);
        } else if (ui.auditTarget) {
          e.preventDefault();
          e.stopPropagation();
          ui.setAuditTarget(null);
        } else if (ui.tagEditorTrack) {
          e.preventDefault();
          e.stopPropagation();
          ui.setTagEditorTrack(null);
        } else if (ui.queueDrawerOpen) {
          e.preventDefault();
          e.stopPropagation();
          ui.setQueueDrawerOpen(false);
        } else if (ui.showNowPlaying) {
          e.preventDefault();
          e.stopPropagation();
          ui.setShowNowPlaying(false);
        }
        return;
      }

      const store = usePlayerStore.getState();
      if (!store.keyboardShortcutsEnabled) return;

      if (isEditableTarget(e.target)) return;

      const inModal = Boolean(target?.closest('[role="dialog"], [aria-modal="true"]'));
      const isInteractive = Boolean(
        target?.closest(
          'button, a, [role="button"], [role="menuitem"], [role="tab"], [role="option"], [role="slider"]'
        )
      );

      const hk = mergeLocalHotkeys(store.localHotkeys);
      const hasMods = e.ctrlKey || e.metaKey || e.altKey;
      const allowNav = hasMods || (!inModal && !isInteractive);
      const allowPlain = hasMods || !inModal;

      if (matchesHotkey(e, hk.playPause)) {
        if (!allowNav) return;
        e.preventDefault();
        void (store.isPlaying ? pause() : resume());
      } else if (matchesHotkey(e, hk.nextTrack)) {
        if (!allowPlain) return;
        e.preventDefault();
        void skipNext();
      } else if (matchesHotkey(e, hk.prevTrack)) {
        if (!allowPlain) return;
        e.preventDefault();
        void skipPrev();
      } else if (matchesHotkey(e, hk.seekForward5)) {
        if (!allowNav) return;
        e.preventDefault();
        void seek(Math.min(store.duration || 9999, store.position + 5));
      } else if (matchesHotkey(e, hk.seekBack5)) {
        if (!allowNav) return;
        e.preventDefault();
        void seek(Math.max(0, store.position - 5));
      } else if (matchesHotkey(e, hk.seekForward10)) {
        if (!allowPlain) return;
        e.preventDefault();
        void seek(Math.min(store.duration || 9999, store.position + 10));
      } else if (matchesHotkey(e, hk.seekBack10)) {
        if (!allowPlain) return;
        e.preventDefault();
        void seek(Math.max(0, store.position - 10));
      } else if (matchesHotkey(e, hk.mute)) {
        if (!allowPlain) return;
        e.preventDefault();
        void setVolume(store.volume > 0 ? 0 : 0.85);
      } else if (matchesHotkey(e, hk.toggleQueue)) {
        e.preventDefault();
        useUIStore.getState().toggleQueueDrawer();
      } else if (matchesHotkey(e, hk.likeCurrent)) {
        if (!allowPlain) return;
        if (store.currentTrack) {
          e.preventDefault();
          store.toggleLike(store.currentTrack);
        }
      } else if (matchesHotkey(e, hk.toggleShuffle)) {
        if (!allowPlain) return;
        e.preventDefault();
        store.toggleShuffle();
      } else if (matchesHotkey(e, hk.cycleRepeat)) {
        if (!allowPlain) return;
        e.preventDefault();
        const next = store.repeat === 'none' ? 'all' : store.repeat === 'all' ? 'one' : 'none';
        store.setRepeat(next);
      }
    };
    window.addEventListener('keydown', onKeyDown);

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
        case 'connectLiveSync': {
          const { patch, revision } = cmd.value as Pick<WsLiveSyncUpdateMessage, 'patch' | 'revision'>;
          if (revision <= lastLiveRevision.current) break;
          lastLiveRevision.current = revision;
          applyingLiveSync.current = true;
          try {
            if (patch.queue) {
              const known = new Map(st.queue.map(track => [track.id, track]));
              const queue = patch.queue.tracks.map(track => known.get(track.id) ?? fromConnectTrack(track));
              const suggested = patch.queue.currentIndex;
              const currentId = st.currentTrack?.id;
              const queueIndex = currentId && queue[suggested]?.id !== currentId
                ? queue.findIndex(track => track.id === currentId) : suggested;
              usePlayerStore.setState({ queue, originalQueue: queue, queueIndex });
            }
            if (patch.volume !== undefined) {
              st.setVolume(patch.volume);
              void api.player.setVolume(patch.volume);
            }
          } finally {
            applyingLiveSync.current = false;
          }
          break;
        }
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
          if (cmd.value === 'track') st.setSleepTimer(null, true);
          else st.setSleepTimer(typeof cmd.value === 'number' ? cmd.value : null, false);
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
      unsubRecovery?.();
      unsubProgress();
      unsubEnded();
      unsubAutomix();
      unsubPlan?.();
      unsubToast?.();
      unsubSleep?.();
      unsubShortcut();
      unsubMediaSeek();
      unsubRepeat();
      unsubMode();
      unsubSystemMode?.();
      unsubTogetherState?.();
      unsubTogetherSync?.();
      unsubPlaylists?.();
      unsubError?.();
      unsubRemote?.();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [playTrack, skipNext, skipPrev, pause, resume, seek, setVolume, finalizePlaySession]);
}
