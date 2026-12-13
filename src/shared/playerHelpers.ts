import type { PlaybackState } from './connectProtocol';

export function resolvePlaybackDuration(
  playerSeconds: number,
  track: { id: string; duration: number } | null,
  remoteTrack?: PlaybackState['currentTrack'],
): number {
  if (remoteTrack) {
    const seconds = remoteTrack.durationMs / 1000;
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
    // A previous local track must not supply the length of a different remote song.
    if (remoteTrack.id !== track?.id) return 0;
  }
  if (Number.isFinite(playerSeconds) && playerSeconds > 0) return playerSeconds;
  return track && Number.isFinite(track.duration) && track.duration > 0 ? track.duration : 0;
}

/**
 * Determine the effective source of a track even if `source` was omitted or
 * serialized through Connect/History/Library.
 */
export function resolveTrackSourceType(
  track: { id?: string; source?: string; path?: string } | null | undefined
): 'local' | 'spotify' | 'youtube' {
  if (!track) return 'youtube';
  const id = track.id || '';
  if (
    track.source === 'local' ||
    Boolean(track.path) ||
    id.startsWith('/') ||
    id.startsWith('file://') ||
    /^[a-zA-Z]:\\/.test(id)
  ) {
    return 'local';
  }
  if (track.source === 'spotify' || id.startsWith('spotify:')) {
    return 'spotify';
  }
  return 'youtube';
}

export function getLocalTrackFileUrl(
  track: { id?: string; path?: string } | null | undefined
): string | null {
  const raw = track?.path || track?.id;
  if (!raw) return null;
  if (raw.startsWith('file://')) return raw;
  return `file://${raw.split('/').map(encodeURIComponent).join('/')}`;
}

export function extractYouTubeVideoId(id: string): string {
  return id.replace(/^(?:yt:|youtube:)/i, '').trim();
}

/**
 * Only emit `player:ended` when mpv reports `end-file` with `reason === 'eof'`.
 * `loadfile <url> replace` triggers `end-file` with `reason: 'stop'`, which must
 * NOT be treated as natural track completion (otherwise handed-off tracks skip).
 */
export function shouldEmitPlayerEnded(
  msg: { event?: string; reason?: string } | null | undefined
): boolean {
  return Boolean(msg && msg.event === 'end-file' && msg.reason === 'eof');
}

/**
 * Computes the compensated start position (in seconds) for a handoff snapshot
 * at the exact moment playback is about to start (after stream URL resolution).
 */
export function computeHandoffStartPositionSec(
  snapshot: PlaybackState | null | undefined,
  nowLocalMs = Date.now(),
  clockOffsetMs = 0
): number {
  if (!snapshot) return 0;
  if (!snapshot.isPlaying) {
    return Math.max(0, snapshot.positionMs / 1000);
  }
  const nowInSenderClock = nowLocalMs + clockOffsetMs;
  const elapsedMs = Math.max(0, nowInSenderClock - snapshot.updatedAtMs);
  const durationMs = snapshot.currentTrack?.durationMs ?? 0;
  const maxDurMs = durationMs > 0 ? durationMs : Number.MAX_SAFE_INTEGER;
  const effectiveMs = Math.min(maxDurMs, Math.max(0, snapshot.positionMs + elapsedMs));
  return effectiveMs / 1000;
}

/**
 * Lightweight debounce controller for high-frequency slider updates (seek/volume)
 * so dragging a slider does not flood IPC or WebSocket commands.
 */
export function createTrailingDebounce<T extends unknown[]>(
  delayMs: number,
  fn: (...args: T) => void
): {
  call: (...args: T) => void;
  flush: () => void;
  cancel: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pendingArgs: T | null = null;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pendingArgs = null;
  };

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (pendingArgs !== null) {
      const args = pendingArgs;
      pendingArgs = null;
      fn(...args);
    }
  };

  const call = (...args: T) => {
    pendingArgs = args;
    if (timer !== null) {
      clearTimeout(timer);
    }
    timer = setTimeout(() => {
      timer = null;
      if (pendingArgs !== null) {
        const execArgs = pendingArgs;
        pendingArgs = null;
        fn(...execArgs);
      }
    }, delayMs);
  };

  return { call, flush, cancel };
}
