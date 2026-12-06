import type { PlaybackState } from './connectProtocol';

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
  const maxDurMs = snapshot.currentTrack?.durationMs || Number.MAX_SAFE_INTEGER;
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
