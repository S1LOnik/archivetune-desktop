export type QualityMode = 'manual' | 'max' | 'auto' | 'saver';
export type QualityTier = 'low' | 'standard' | 'high';
export interface QualityStatus {
  mode: QualityMode;
  tier: QualityTier | 'manual' | 'max';
  kbps: number | null;
  stalls: number;
  reason: string;
}

export const initialQuality = {
  tier: 'high' as QualityTier,
  kbps: null as number | null,
  stalls: 0,
  buffering: false,
  stream: '',
  lastSample: -Infinity,
  upgradeAfter: 0,
  healthySince: null as number | null,
  reason: 'Waiting for stream measurements',
};

type State = typeof initialQuality;
type Observation = { now: number; stream: string; buffering: boolean; bytesPerSecond?: number };

// Times are monotonic milliseconds. Zero reads are normal with a full cache.
export function SmartAutoQuality(previous: State, event: Observation): State {
  const { now, stream, buffering, bytesPerSecond } = event;
  const state = { ...previous, stream, buffering };
  const rate = (bytesPerSecond ?? 0) * 0.008;
  const fresh = rate > 0 && Number.isFinite(rate) && now - previous.lastSample >= 1000;
  if (fresh) {
    if (now - previous.lastSample > 30000) {
      state.healthySince = null;
      state.kbps = rate;
    } else {
      state.kbps = (previous.kbps ?? rate) * 0.75 + rate * 0.25;
    }
    state.lastSample = now;
  }
  if (buffering) {
    if (!previous.buffering || previous.stream !== stream) {
      state.stalls++;
      state.tier = state.tier === 'high' ? 'standard' : 'low';
    }
    state.healthySince = null;
    state.upgradeAfter = now + 45000;
    state.reason = 'Rebuffering detected';
    return state;
  }
  if (!fresh || state.kbps === null) return state;

  const limit = state.kbps < 220 ? 'low' : state.kbps < 1800 ? 'standard' : 'high';
  if (state.tier === 'high' && limit !== 'high' || state.tier === 'standard' && limit === 'low') {
    state.tier = limit;
    state.reason = 'Limited bandwidth';
    state.healthySince = null;
    state.upgradeAfter = now + 30000;
  } else if (state.tier === 'high') {
    state.reason = 'Bandwidth supports highest quality';
  } else {
    const threshold = state.tier === 'low' ? 400 : 3000;
    if (Math.min(rate, state.kbps) < threshold) {
      state.healthySince = null;
      state.reason = 'Waiting for more bandwidth';
    } else {
      state.healthySince ??= now;
      state.reason = 'Waiting for stable bandwidth';
      if (now >= state.upgradeAfter && now - state.healthySince >= 15000) {
        state.tier = state.tier === 'low' ? 'standard' : 'high';
        state.reason = 'Bandwidth recovered';
        state.healthySince = null;
        state.upgradeAfter = now + 30000;
      }
    }
  }
  return state;
}

export function qualityStatus(state: State, mode: QualityMode): QualityStatus {
  return {
    mode, kbps: state.kbps, stalls: state.stalls,
    tier: mode === 'saver' ? 'low' : mode === 'auto' ? state.tier : mode,
    reason: mode === 'saver' ? 'Data Saver selected' : mode === 'auto' ? state.reason : mode === 'max' ? 'Maximum quality selected' : 'Using provider preferences',
  };
}

export function rankAudio<T>(formats: T[], tier: QualityStatus['tier'], kbps: (format: T) => number): T[] {
  const cap = tier === 'low' ? 80 : tier === 'standard' ? 160 : Infinity;
  const available = formats.filter(f => kbps(f) > 0);
  const fitting = available.filter(f => kbps(f) <= cap);
  if (fitting.length) return fitting.sort((a, b) => kbps(b) - kbps(a));
  return available.length ? available.sort((a, b) => kbps(a) - kbps(b)) : formats;
}
