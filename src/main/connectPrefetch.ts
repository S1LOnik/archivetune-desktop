import type { ConnectTrack, PlaybackState, TrackSource } from '../shared/connectProtocol.js';
import {
  canonicalTrackKey,
  getWarmedStreamCache,
  type WarmedStreamCache,
  type WarmedStreamResult,
} from './warmedStreamCache.js';

export interface StreamTrackInput {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  source: TrackSource;
  isrc?: string;
  spotifyUri?: string;
}

export type ConnectPrefetchEvent =
  | { type: 'scheduled'; key: string; delayMs: number }
  | { type: 'cache_hit_skip'; key: string }
  | { type: 'skipped_desktop_playing' }
  | { type: 'started'; key: string; isNextTrack: boolean }
  | { type: 'warmed'; key: string; isNextTrack: boolean }
  | { type: 'cancelled'; key: string; reason: string }
  | { type: 'backoff'; key: string; delayMs: number; rateLimited: boolean; error: string };

export interface ConnectPrefetchOptions {
  cache?: WarmedStreamCache;
  resolveStream: (track: StreamTrackInput, signal: AbortSignal) => Promise<WarmedStreamResult | null | undefined>;
  debounceMs?: number;
  nextTrackDelayMs?: number;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  onEvent?: (event: ConnectPrefetchEvent) => void;
}

const DEFAULT_DEBOUNCE_MS = 1000;
const DEFAULT_NEXT_TRACK_DELAY_MS = 3000;
const DEFAULT_BASE_BACKOFF_MS = 5000;
const DEFAULT_MAX_BACKOFF_MS = 60_000;

export function connectTrackToStreamTrack(ct: ConnectTrack): StreamTrackInput {
  return {
    id: ct.id,
    title: ct.title,
    artist: ct.artist,
    album: ct.album ?? undefined,
    duration: Math.max(0, (ct.durationMs || 0) / 1000),
    source: ct.source,
    isrc: ct.isrc,
    spotifyUri: ct.spotifyUri,
  };
}

function isValidRemoteTrack(track: ConnectTrack | null | undefined): track is ConnectTrack {
  if (!track) return false;
  if (!track.id || !track.id.trim()) return false;
  if (!track.title || !track.title.trim()) return false;
  if (!track.source || track.source === 'local') return false;
  return true;
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: string }).name;
  const code = (err as { code?: string }).code;
  return name === 'AbortError' || code === 'ABORT_ERR';
}

function isRateLimitError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && /\b429\b|rate.?limit|too many requests/i.test(err);
  }
  const status = (err as { status?: number; statusCode?: number }).status
    ?? (err as { statusCode?: number }).statusCode;
  if (status === 429) return true;
  const msg = String((err as { message?: string }).message || '');
  return /\b429\b|rate.?limit|too many requests/i.test(msg);
}

export class ConnectPrefetcher {
  private readonly cache: WarmedStreamCache;
  private readonly resolveStream: ConnectPrefetchOptions['resolveStream'];
  private readonly debounceMs: number;
  private readonly nextTrackDelayMs: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly now: () => number;
  private readonly onEvent?: (event: ConnectPrefetchEvent) => void;

  private disposed = false;
  private desktopPlaying = false;
  private pendingTrackKey: string | null = null;
  private latestNextTrack: ConnectTrack | null = null;
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private nextTrackTimer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: { key: string; gen: number; controller: AbortController } | null = null;
  private generation = 0;
  private consecutiveFailures = 0;
  private backoffUntil = 0;

  constructor(options: ConnectPrefetchOptions) {
    this.cache = options.cache ?? getWarmedStreamCache();
    this.resolveStream = options.resolveStream;
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.nextTrackDelayMs = Math.max(0, options.nextTrackDelayMs ?? DEFAULT_NEXT_TRACK_DELAY_MS);
    this.baseBackoffMs = Math.max(100, options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS);
    this.maxBackoffMs = Math.max(this.baseBackoffMs, options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS);
    this.now = options.now ?? (() => Date.now());
    this.onEvent = options.onEvent;
  }

  onPlaybackSnapshot(remoteStates: Map<string, PlaybackState>, desktopState: PlaybackState): void {
    if (this.disposed) return;

    this.desktopPlaying = Boolean(desktopState?.isPlaying);
    if (this.desktopPlaying) {
      this.cancelPending('desktop_playing');
      this.pendingTrackKey = null;
      this.latestNextTrack = null;
      this.onEvent?.({ type: 'skipped_desktop_playing' });
      return;
    }

    const activeRemote = this.pickActiveRemoteState(remoteStates);
    if (!activeRemote || !isValidRemoteTrack(activeRemote.currentTrack)) {
      this.cancelPending('no_active_remote');
      this.pendingTrackKey = null;
      this.latestNextTrack = null;
      return;
    }

    const activeTrack = activeRemote.currentTrack;
    const key = canonicalTrackKey(activeTrack);
    const nextTrack = this.pickNextTrack(activeRemote, key);
    this.latestNextTrack = nextTrack;

    // Progress updates for the same track must not reset the debounce timer or cancel in-flight work.
    if (this.pendingTrackKey === key && (this.debounceTimer !== null || this.inFlight?.key === key)) {
      return;
    }

    if (this.cache.hasFresh(key)) {
      if (this.pendingTrackKey !== key) {
        this.cancelPending('switched_to_cached');
        this.pendingTrackKey = key;
        this.onEvent?.({ type: 'cache_hit_skip', key });
        this.scheduleNextTrackWarmup(key);
      }
      return;
    }

    this.cancelPending('track_changed');
    this.pendingTrackKey = key;

    const backoffRemaining = Math.max(0, this.backoffUntil - this.now());
    const delayMs = Math.max(this.debounceMs, backoffRemaining);
    this.onEvent?.({ type: 'scheduled', key, delayMs });

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.executePrefetch(activeTrack, key, false);
    }, delayMs);
    this.debounceTimer.unref?.();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPending('disposed');
    this.pendingTrackKey = null;
    this.latestNextTrack = null;
  }

  private pickActiveRemoteState(remoteStates: Map<string, PlaybackState>): PlaybackState | null {
    for (const state of remoteStates.values()) {
      if (state.platform === 'android' && state.isPlaying && isValidRemoteTrack(state.currentTrack)) {
        return state;
      }
    }
    return null;
  }

  private pickNextTrack(state: PlaybackState, currentKey: string): ConnectTrack | null {
    const idx = state.currentIndex;
    if (!Array.isArray(state.queue) || idx < 0 || idx + 1 >= state.queue.length) {
      return null;
    }
    const next = state.queue[idx + 1];
    if (!isValidRemoteTrack(next)) return null;
    if (canonicalTrackKey(next) === currentKey) return null;
    return next;
  }

  private cancelPending(reason: string): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.nextTrackTimer !== null) {
      clearTimeout(this.nextTrackTimer);
      this.nextTrackTimer = null;
    }
    if (this.inFlight) {
      const prev = this.inFlight;
      this.inFlight = null;
      this.generation++;
      prev.controller.abort();
      this.onEvent?.({ type: 'cancelled', key: prev.key, reason });
    }
  }

  private scheduleNextTrackWarmup(currentKey: string): void {
    if (this.disposed || this.desktopPlaying || this.nextTrackTimer !== null) return;
    const next = this.latestNextTrack;
    if (!next) return;
    const nextKey = canonicalTrackKey(next);
    if (this.cache.hasFresh(nextKey)) return;

    this.nextTrackTimer = setTimeout(() => {
      this.nextTrackTimer = null;
      if (this.disposed || this.desktopPlaying || this.pendingTrackKey !== currentKey) return;
      const latestNext = this.latestNextTrack;
      if (!latestNext) return;
      const latestNextKey = canonicalTrackKey(latestNext);
      if (this.cache.hasFresh(latestNextKey)) return;
      if (this.now() < this.backoffUntil) return;
      void this.executePrefetch(latestNext, latestNextKey, true);
    }, this.nextTrackDelayMs);
    this.nextTrackTimer.unref?.();
  }

  private async executePrefetch(track: ConnectTrack, key: string, isNextTrack: boolean): Promise<void> {
    if (this.disposed || this.desktopPlaying) return;
    if (!isNextTrack && this.pendingTrackKey !== key) return;
    if (this.cache.hasFresh(key)) {
      if (!isNextTrack) this.scheduleNextTrackWarmup(key);
      return;
    }
    if (this.now() < this.backoffUntil) return;

    const gen = ++this.generation;
    const controller = new AbortController();
    this.inFlight = { key, gen, controller };
    this.onEvent?.({ type: 'started', key, isNextTrack });

    try {
      const result = await this.resolveStream(connectTrackToStreamTrack(track), controller.signal);
      if (this.disposed || gen !== this.generation || controller.signal.aborted) {
        return;
      }
      this.inFlight = null;

      if (!result || !result.streamUrl) {
        this.recordFailure(key, new Error(result?.error || 'Empty stream result'));
        return;
      }

      if (result.preview) {
        this.consecutiveFailures = 0;
        this.backoffUntil = 0;
        return;
      }

      this.cache.set(key, result);
      this.consecutiveFailures = 0;
      this.backoffUntil = 0;
      this.onEvent?.({ type: 'warmed', key, isNextTrack });

      if (!isNextTrack && this.pendingTrackKey === key) {
        this.scheduleNextTrackWarmup(key);
      }
    } catch (err) {
      if (this.disposed || gen !== this.generation || controller.signal.aborted || isAbortError(err)) {
        return;
      }
      this.inFlight = null;
      this.recordFailure(key, err);
    }
  }

  private recordFailure(key: string, err: unknown): void {
    this.consecutiveFailures += 1;
    const rateLimited = isRateLimitError(err);
    const exponent = Math.min(6, this.consecutiveFailures - 1);
    const delayMs = Math.min(this.maxBackoffMs, this.baseBackoffMs * (2 ** exponent));
    this.backoffUntil = this.now() + delayMs;
    const message = err instanceof Error ? err.message : String(err);
    this.onEvent?.({ type: 'backoff', key, delayMs, rateLimited, error: message });
  }
}
