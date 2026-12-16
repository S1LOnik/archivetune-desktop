export const MAX_EXTRAPOLATION_SEC = 0.65;

export interface PlaybackClockInput {
  trackId: string | null;
  positionSec: number;
  durationSec: number;
  isPlaying: boolean;
  isBuffering?: boolean;
  playbackSpeed?: number;
}

export interface PlaybackClockAnchor {
  trackId: string | null;
  anchorPositionSec: number;
  lastReportedPositionSec: number;
  anchorTimestampMs: number;
  durationSec: number;
  isPlaying: boolean;
  isBuffering: boolean;
  playbackSpeed: number;
}

export function clampPlaybackPosition(positionSec: number, durationSec: number): number {
  if (!Number.isFinite(positionSec)) return 0;
  const nonNegative = Math.max(0, positionSec);
  if (Number.isFinite(durationSec) && durationSec > 0) {
    return Math.min(durationSec, nonNegative);
  }
  return nonNegative;
}

export function normalizePlaybackSpeed(speed?: number): number {
  if (typeof speed === 'number' && Number.isFinite(speed) && speed > 0) {
    return Math.min(4, Math.max(0.25, speed));
  }
  return 1;
}

export function createPlaybackClockAnchor(
  input: PlaybackClockInput,
  nowMs: number,
): PlaybackClockAnchor {
  const clamped = clampPlaybackPosition(input.positionSec, input.durationSec);
  return {
    trackId: input.trackId,
    anchorPositionSec: clamped,
    lastReportedPositionSec: clamped,
    anchorTimestampMs: nowMs,
    durationSec: Number.isFinite(input.durationSec) && input.durationSec > 0 ? input.durationSec : 0,
    isPlaying: Boolean(input.isPlaying),
    isBuffering: Boolean(input.isBuffering),
    playbackSpeed: normalizePlaybackSpeed(input.playbackSpeed),
  };
}

export function samplePlaybackClockPosition(
  anchor: PlaybackClockAnchor,
  nowMs: number,
  maxExtrapolationSec = MAX_EXTRAPOLATION_SEC,
): number {
  if (!anchor.trackId || !anchor.isPlaying || anchor.isBuffering) {
    return clampPlaybackPosition(anchor.anchorPositionSec, anchor.durationSec);
  }
  const elapsedSec = Math.max(0, (nowMs - anchor.anchorTimestampMs) / 1000);
  const capSec = Number.isFinite(maxExtrapolationSec) && maxExtrapolationSec >= 0
    ? maxExtrapolationSec
    : MAX_EXTRAPOLATION_SEC;
  const advanceSec = Math.min(capSec, elapsedSec * anchor.playbackSpeed);
  return clampPlaybackPosition(anchor.anchorPositionSec + advanceSec, anchor.durationSec);
}

export function syncPlaybackClockAnchor(
  prev: PlaybackClockAnchor | null,
  input: PlaybackClockInput,
  nowMs: number,
  maxExtrapolationSec = MAX_EXTRAPOLATION_SEC,
): PlaybackClockAnchor {
  if (!prev || prev.trackId !== input.trackId) {
    return createPlaybackClockAnchor(input, nowMs);
  }

  const nextDuration = Number.isFinite(input.durationSec) && input.durationSec > 0 ? input.durationSec : 0;
  const nextPos = clampPlaybackPosition(input.positionSec, nextDuration);
  const nextPlaying = Boolean(input.isPlaying);
  const nextBuffering = Boolean(input.isBuffering);
  const nextSpeed = normalizePlaybackSpeed(input.playbackSpeed);

  const reportedPositionChanged = Math.abs(nextPos - prev.lastReportedPositionSec) > 1e-4;
  if (reportedPositionChanged) {
    return {
      trackId: input.trackId,
      anchorPositionSec: nextPos,
      lastReportedPositionSec: nextPos,
      anchorTimestampMs: nowMs,
      durationSec: nextDuration,
      isPlaying: nextPlaying,
      isBuffering: nextBuffering,
      playbackSpeed: nextSpeed,
    };
  }

  const wasAdvancing = prev.isPlaying && !prev.isBuffering;
  const willAdvance = nextPlaying && !nextBuffering;

  if (wasAdvancing && (!willAdvance || Math.abs(nextSpeed - prev.playbackSpeed) > 1e-4)) {
    const frozenPos = samplePlaybackClockPosition(prev, nowMs, maxExtrapolationSec);
    return {
      trackId: input.trackId,
      anchorPositionSec: clampPlaybackPosition(frozenPos, nextDuration),
      lastReportedPositionSec: prev.lastReportedPositionSec,
      anchorTimestampMs: nowMs,
      durationSec: nextDuration,
      isPlaying: nextPlaying,
      isBuffering: nextBuffering,
      playbackSpeed: nextSpeed,
    };
  }

  if (!wasAdvancing && willAdvance) {
    return {
      trackId: input.trackId,
      anchorPositionSec: clampPlaybackPosition(prev.anchorPositionSec, nextDuration),
      lastReportedPositionSec: prev.lastReportedPositionSec,
      anchorTimestampMs: nowMs,
      durationSec: nextDuration,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: nextSpeed,
    };
  }

  if (nextDuration !== prev.durationSec) {
    return {
      ...prev,
      anchorPositionSec: clampPlaybackPosition(prev.anchorPositionSec, nextDuration),
      durationSec: nextDuration,
      isPlaying: nextPlaying,
      isBuffering: nextBuffering,
      playbackSpeed: nextSpeed,
    };
  }

  return prev;
}
