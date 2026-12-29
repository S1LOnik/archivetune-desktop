import { useEffect, useRef, useState } from 'react';
import {
  createPlaybackClockAnchor,
  samplePlaybackClockPosition,
  syncPlaybackClockAnchor,
  type PlaybackClockAnchor,
  type PlaybackClockInput,
} from '../../shared/lyricsPlaybackClock';

export interface SmoothPlaybackPositionOptions extends PlaybackClockInput {
  /** Only run the rAF loop while lyrics (or another high-rate consumer) are visible. */
  active: boolean;
  /** Minimum interval between React state updates while advancing (0 = every frame). */
  minIntervalMs?: number;
}

const getNowMs = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

export function useSmoothPlaybackPosition({
  trackId,
  positionSec,
  durationSec,
  isPlaying,
  isBuffering = false,
  playbackSpeed = 1,
  active,
  minIntervalMs = 0,
}: SmoothPlaybackPositionOptions): number {
  const anchorRef = useRef<PlaybackClockAnchor>(
    createPlaybackClockAnchor(
      { trackId, positionSec, durationSec, isPlaying, isBuffering, playbackSpeed },
      getNowMs(),
    ),
  );
  const lastEmitRef = useRef<number>(0);
  const [smoothPositionSec, setSmoothPositionSec] = useState<number>(() =>
    samplePlaybackClockPosition(anchorRef.current, getNowMs()),
  );

  useEffect(() => {
    const nowMs = getNowMs();
    const nextAnchor = syncPlaybackClockAnchor(
      anchorRef.current,
      { trackId, positionSec, durationSec, isPlaying, isBuffering, playbackSpeed },
      nowMs,
    );
    anchorRef.current = nextAnchor;
    lastEmitRef.current = nowMs;
    const sampled = samplePlaybackClockPosition(nextAnchor, nowMs);
    setSmoothPositionSec((prev) => (Math.abs(prev - sampled) > 1e-4 ? sampled : prev));
  }, [trackId, positionSec, durationSec, isPlaying, isBuffering, playbackSpeed]);

  useEffect(() => {
    if (!active || !trackId || !isPlaying || isBuffering) return;
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') return;

    let rafId = 0;
    const tick = () => {
      const nowMs = getNowMs();
      if (minIntervalMs <= 0 || nowMs - lastEmitRef.current >= minIntervalMs) {
        lastEmitRef.current = nowMs;
        const sampled = samplePlaybackClockPosition(anchorRef.current, nowMs);
        setSmoothPositionSec((prev) => (Math.abs(prev - sampled) > 1e-4 ? sampled : prev));
      }
      rafId = window.requestAnimationFrame(tick);
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [active, trackId, isPlaying, isBuffering, minIntervalMs]);

  return active ? smoothPositionSec : positionSec;
}
