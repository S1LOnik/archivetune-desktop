export interface RafScheduler {
  requestFrame: (callback: () => void) => number;
  cancelFrame: (id: number) => void;
}

export interface SelectionTracker {
  /** Schedule an rAF-throttled update; invokes callback only if the integer index changed. */
  schedule: (virtualIndex: number, count: number) => void;
  /** Synchronize immediately without waiting for the next animation frame. */
  syncNow: (virtualIndex: number, count: number) => void;
  /** Update tracked active indices silently without emitting callback (e.g., initial mount). */
  reset: (virtualIndex: number, realIndex: number) => void;
  /** Cancel any pending scheduled animation frame. */
  dispose: () => void;
}

export function normalizeRealIndex(virtualIndex: number, count: number): number {
  if (count <= 0) return 0;
  return ((virtualIndex % count) + count) % count;
}

function createDefaultScheduler(): RafScheduler {
  if (
    typeof globalThis.requestAnimationFrame === 'function' &&
    typeof globalThis.cancelAnimationFrame === 'function'
  ) {
    return {
      requestFrame: (cb) => globalThis.requestAnimationFrame(cb),
      cancelFrame: (id) => globalThis.cancelAnimationFrame(id),
    };
  }
  return {
    requestFrame: (cb) => Number(setTimeout(cb, 16)),
    cancelFrame: (id) => clearTimeout(id),
  };
}

/**
 * Throttles active carousel index notifications to at most once per animation frame
 * and suppresses duplicate callbacks whenever the integer index has not changed.
 */
export function createRafSelectionTracker(
  onIndexChange: (realIndex: number, virtualIndex: number) => void,
  scheduler: RafScheduler = createDefaultScheduler()
): SelectionTracker {
  let rafId: number | null = null;
  let lastVirtual = -1;
  let lastReal = -1;
  let pendingVirtual = 0;
  let pendingCount = 0;

  const commitIfChanged = (virtualIndex: number, count: number) => {
    if (count <= 0) return;
    const realIndex = normalizeRealIndex(virtualIndex, count);
    if (virtualIndex === lastVirtual && realIndex === lastReal) return;
    lastVirtual = virtualIndex;
    lastReal = realIndex;
    onIndexChange(realIndex, virtualIndex);
  };

  return {
    schedule(virtualIndex: number, count: number) {
      if (count <= 0) return;
      pendingVirtual = virtualIndex;
      pendingCount = count;
      if (rafId !== null) return;
      rafId = scheduler.requestFrame(() => {
        rafId = null;
        commitIfChanged(pendingVirtual, pendingCount);
      });
    },

    syncNow(virtualIndex: number, count: number) {
      if (rafId !== null) {
        scheduler.cancelFrame(rafId);
        rafId = null;
      }
      commitIfChanged(virtualIndex, count);
    },

    reset(virtualIndex: number, realIndex: number) {
      if (rafId !== null) {
        scheduler.cancelFrame(rafId);
        rafId = null;
      }
      lastVirtual = virtualIndex;
      lastReal = realIndex;
    },

    dispose() {
      if (rafId !== null) {
        scheduler.cancelFrame(rafId);
        rafId = null;
      }
    },
  };
}

export function normalizeWheelDelta(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  pageWidth: number
): number {
  const unit = deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, pageWidth) : 1;
  const primary = Math.abs(deltaX) > Math.abs(deltaY) ? deltaX : deltaY;
  return primary * unit;
}

export interface WheelGlideStep {
  position: number;
  settled: boolean;
}

/**
 * Computes smoothed horizontal follow speed (1/sec) based on delta shape:
 * fine high-frequency trackpad streams track almost 1:1 while coarse mouse-wheel
 * notches glide smoothly over multiple vsync frames.
 */
export function resolveWheelGlideSpeed(
  deltaX: number,
  deltaMode: number,
  normalizedDelta: number,
  elapsedMs: number
): number {
  const isTrackpadFineStream =
    deltaMode === 0 &&
    ((Math.abs(deltaX) > 0 && Math.abs(normalizedDelta) < 42) ||
      (Math.abs(normalizedDelta) < 30 && elapsedMs > 0 && elapsedMs < 36));
  return isTrackpadFineStream ? 52 : 20;
}

/**
 * Advances current scroll position toward accumulated wheel target using
 * framerate-independent exponential damping.
 */
export function stepWheelGlide(
  currentPosition: number,
  targetPosition: number,
  dtMs: number,
  glideSpeed = 20
): WheelGlideStep {
  const remaining = targetPosition - currentPosition;
  if (Math.abs(remaining) <= 0.35) {
    return { position: targetPosition, settled: true };
  }
  const dtSeconds = Math.min(0.05, Math.max(0.002, dtMs / 1000));
  const factor = 1 - Math.exp(-glideSpeed * dtSeconds);
  const nextPosition = currentPosition + remaining * factor;
  if (Math.abs(targetPosition - nextPosition) <= 0.35) {
    return { position: targetPosition, settled: true };
  }
  return { position: nextPosition, settled: false };
}
