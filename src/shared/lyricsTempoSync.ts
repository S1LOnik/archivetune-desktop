/**
 * Shared helpers for Sped-Up / Slowed Lyrics Tempo Sync (Level 1 + TS fallback for Level 2).
 *
 * Used by main process (`lyrics.ts`, `db.ts`, `archivetuneCore.ts`),
 * renderer (`NowPlayingOverlay.tsx`, `usePlayer.ts`), and unit tests.
 */

export const TEMPO_MIN = 0.65;
export const TEMPO_MAX = 1.60;
export const MISMATCH_MIN_REL = 0.05;
export const MISMATCH_MAX_REL = 0.40;
export const MIN_DURATION_GUARD_SEC = 35;
export const MIN_SYNCED_LINES_GUARD = 4;

export interface LyricWordLike {
  text: string;
  startTime: number;
  endTime: number;
}

export interface LyricLineLike {
  time: number;
  endTime?: number;
  text: string;
  translation?: string;
  romanization?: string;
  words?: LyricWordLike[];
}

export type AlignmentSource = 'none' | 'level1' | 'level2' | 'manual';

export interface LyricsAlignmentRecord {
  trackId: string;
  tempoRatio: number;
  offsetMs: number;
  alignmentSource: AlignmentSource;
  confidence?: number;
  lyricsVersionKey?: string;
  updatedAt: number;
}

export interface LyricsAlignIntervalMs {
  startMs: number;
  endMs: number;
}

export interface LyricsAlignResult {
  tempoRatio: number;
  offsetMs: number;
  confidence: number;
}

export interface Level1EstimateInput {
  title: string;
  artist?: string;
  lines: readonly LyricLineLike[];
  trackDurationSec?: number;
  providerDurationSec?: number;
  savedAlignment?: LyricsAlignmentRecord | null;
}

export interface Level1EstimateResult {
  tempoRatio: number;
  offsetMs: number;
  alignmentSource: AlignmentSource;
  confidence: number;
  isTempoVariant: boolean;
  isMetadataVariant: boolean;
  lyricsDurationMs: number;
  trackDurationMs: number;
  needsLevel2Refinement: boolean;
}

const SPED_UP_RE =
  /\b(?:sped[\s_-]*up|speed[\s_-]*up|nightcore)\b|(?:\(|\[|\-|\s)(?:1\.[1-9]\d*x|x1\.[1-9]\d*)(?:\)|\]|$)/i;
const SLOWED_RE =
  /\b(?:slowed(?:\s*(?:&|\+|and)?\s*reverb)?|slowed\s+down|daycore|chopped\s*(?:&|\+|and)\s*screwed)\b|(?:\(|\[|\-|\s)(?:0\.[6-9]\d*x|x0\.[6-9]\d*)(?:\)|\]|$)/i;

export function clampTempoRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1.0;
  const clamped = Math.min(TEMPO_MAX, Math.max(TEMPO_MIN, ratio));
  return Math.round(clamped * 1000) / 1000;
}

export function detectTempoVariantMetadata(title: string, artist?: string): {
  isVariant: boolean;
  direction: 'sped_up' | 'slowed' | 'none';
} {
  const haystack = `${title || ''} ${artist || ''}`.trim();
  if (!haystack) return { isVariant: false, direction: 'none' };
  if (SPED_UP_RE.test(haystack)) return { isVariant: true, direction: 'sped_up' };
  if (SLOWED_RE.test(haystack)) return { isVariant: true, direction: 'slowed' };
  return { isVariant: false, direction: 'none' };
}

export function estimateLyricsSpanSec(lines: readonly LyricLineLike[]): number {
  if (!lines || lines.length === 0) return 0;
  let maxSec = 0;
  for (const line of lines) {
    if (Number.isFinite(line.time) && line.time > maxSec) {
      maxSec = line.time;
    }
    if (typeof line.endTime === 'number' && Number.isFinite(line.endTime) && line.endTime > maxSec) {
      maxSec = line.endTime;
    }
    if (Array.isArray(line.words)) {
      for (const w of line.words) {
        if (Number.isFinite(w.endTime) && w.endTime > maxSec) maxSec = w.endTime;
      }
    }
  }
  return maxSec;
}

export function scaleTimestampMs(origMs: number, tempoRatio: number, offsetMs: number): number {
  const safeTempo = Number.isFinite(tempoRatio) && tempoRatio > 0 ? clampTempoRatio(tempoRatio) : 1.0;
  const safeOffset = Number.isFinite(offsetMs) ? offsetMs : 0;
  return Math.max(0, Math.round(origMs / safeTempo + safeOffset));
}

export function scaleTimestampSec(origSec: number, tempoRatio: number, offsetMs: number): number {
  if (!Number.isFinite(origSec)) return 0;
  return scaleTimestampMs(Math.round(origSec * 1000), tempoRatio, offsetMs) / 1000;
}

/**
 * Convert playback position into lyrics lookup time using the unified offset sign:
 * positive `offsetMs` delays lyrics (matches `scaleTimestampMs`), negative advances them.
 */
export function effectiveLyricPositionSec(positionSec: number, offsetMs: number): number {
  const safePos = Number.isFinite(positionSec) ? positionSec : 0;
  const safeOffset = Number.isFinite(offsetMs) ? offsetMs : 0;
  return safePos - safeOffset / 1000;
}

/**
 * Binary-search the last lyric line whose timestamp is `<= posSec + lookaheadSec`.
 * Assumes `lines` is sorted in non-decreasing order by `time`.
 */
export function findActiveLyricIndex(
  lines: readonly LyricLineLike[],
  posSec: number,
  lookaheadSec = 0
): number {
  if (!lines || lines.length === 0) return -1;
  const target = posSec + lookaheadSec;
  let lo = 0;
  let hi = lines.length - 1;
  let active = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].time <= target) {
      active = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return active;
}

export function scaleLyricsLines<T extends LyricLineLike>(
  lines: readonly T[],
  tempoRatio: number,
  offsetMs: number
): T[] {
  const safeTempo = clampTempoRatio(tempoRatio);
  const safeOffset = Number.isFinite(offsetMs) ? Math.round(offsetMs) : 0;
  if (Math.abs(safeTempo - 1.0) < 0.0005 && safeOffset === 0) {
    return lines.map((line) => ({
      ...line,
      words: line.words ? line.words.map((w) => ({ ...w })) : undefined,
    }));
  }

  return lines.map((line) => {
    const scaledTime = scaleTimestampSec(line.time, safeTempo, safeOffset);
    const scaledEndTime =
      typeof line.endTime === 'number' && Number.isFinite(line.endTime)
        ? Math.max(scaledTime, scaleTimestampSec(line.endTime, safeTempo, safeOffset))
        : undefined;
    const scaledWords = Array.isArray(line.words)
      ? line.words.map((w) => {
          const st = scaleTimestampSec(w.startTime, safeTempo, safeOffset);
          const et = Math.max(st, scaleTimestampSec(w.endTime, safeTempo, safeOffset));
          return { ...w, startTime: st, endTime: et };
        })
      : undefined;

    return {
      ...line,
      time: scaledTime,
      ...(scaledEndTime !== undefined ? { endTime: scaledEndTime } : {}),
      ...(scaledWords ? { words: scaledWords } : {}),
    };
  });
}

/**
 * Compute Level 1 tempo scaling strictly with guards against partial/short snippets
 * and unrelated/wrong track matches.
 */
export function computeLevel1TempoSync(input: Level1EstimateInput): Level1EstimateResult {
  const {
    title,
    artist,
    lines,
    trackDurationSec = 0,
    providerDurationSec = 0,
    savedAlignment = null,
  } = input;

  const meta = detectTempoVariantMetadata(title, artist);
  const trackDurationMs = Math.max(0, Math.round(trackDurationSec * 1000));
  const spanSec = estimateLyricsSpanSec(lines);
  const effectiveLyricsSec =
    providerDurationSec >= MIN_DURATION_GUARD_SEC ? providerDurationSec : spanSec;
  const lyricsDurationMs = Math.max(0, Math.round(effectiveLyricsSec * 1000));

  // Respect saved manual or Level 2 alignment immediately
  if (
    savedAlignment &&
    (savedAlignment.alignmentSource === 'manual' || savedAlignment.alignmentSource === 'level2')
  ) {
    return {
      tempoRatio: clampTempoRatio(savedAlignment.tempoRatio),
      offsetMs: Math.round(savedAlignment.offsetMs || 0),
      alignmentSource: savedAlignment.alignmentSource,
      confidence: savedAlignment.confidence ?? (savedAlignment.alignmentSource === 'manual' ? 1 : 0.8),
      isTempoVariant:
        meta.isVariant ||
        Math.abs(savedAlignment.tempoRatio - 1.0) >= 0.03 ||
        Math.abs(savedAlignment.offsetMs) >= 250,
      isMetadataVariant: meta.isVariant,
      lyricsDurationMs,
      trackDurationMs,
      needsLevel2Refinement: false,
    };
  }

  const enoughLines = lines.length >= MIN_SYNCED_LINES_GUARD;
  const validTrackDur = trackDurationSec >= MIN_DURATION_GUARD_SEC;
  const validLyricsDur = effectiveLyricsSec >= MIN_DURATION_GUARD_SEC;
  const spanWideEnough =
    lines.length >= MIN_SYNCED_LINES_GUARD &&
    spanSec - Math.max(0, lines[0]?.time ?? 0) >= 25;

  if (!enoughLines || !validTrackDur || !validLyricsDur || !spanWideEnough) {
    if (savedAlignment && savedAlignment.alignmentSource === 'level1') {
      return {
        tempoRatio: clampTempoRatio(savedAlignment.tempoRatio),
        offsetMs: Math.round(savedAlignment.offsetMs || 0),
        alignmentSource: 'level1',
        confidence: savedAlignment.confidence ?? 0.5,
        isTempoVariant: meta.isVariant || Math.abs(savedAlignment.tempoRatio - 1.0) >= 0.05,
        isMetadataVariant: meta.isVariant,
        lyricsDurationMs,
        trackDurationMs,
        needsLevel2Refinement: meta.isVariant,
      };
    }
    return {
      tempoRatio: 1.0,
      offsetMs: 0,
      alignmentSource: 'none',
      confidence: 0,
      isTempoVariant: meta.isVariant,
      isMetadataVariant: meta.isVariant,
      lyricsDurationMs,
      trackDurationMs,
      needsLevel2Refinement: meta.isVariant && lines.length >= 2,
    };
  }

  const rawRatio = effectiveLyricsSec / trackDurationSec;
  const relDiff = Math.abs(rawRatio - 1.0);

  // Wrong-track / partial-lyrics guard: reject > 45% mismatch (or > 40% without metadata tag)
  const maxRelAllowed = meta.isVariant ? 0.5 : MISMATCH_MAX_REL;
  const minRelRequired = meta.isVariant ? 0.03 : MISMATCH_MIN_REL;

  // Guard partial snippet where lyrics start late or span far too short when untagged
  const isWrongOrPartial = relDiff > maxRelAllowed || rawRatio < 0.55 || rawRatio > 1.75;

  if (isWrongOrPartial) {
    return {
      tempoRatio: 1.0,
      offsetMs: 0,
      alignmentSource: 'none',
      confidence: 0,
      isTempoVariant: meta.isVariant,
      isMetadataVariant: meta.isVariant,
      lyricsDurationMs,
      trackDurationMs,
      needsLevel2Refinement: meta.isVariant,
    };
  }

  const matchesDirection =
    !meta.isVariant ||
    (meta.direction === 'sped_up' && rawRatio >= 1.0) ||
    (meta.direction === 'slowed' && rawRatio <= 1.0);

  if (relDiff >= minRelRequired && matchesDirection) {
    const tempoRatio = clampTempoRatio(rawRatio);
    return {
      tempoRatio,
      offsetMs: 0,
      alignmentSource: 'level1',
      confidence: meta.isVariant ? 0.85 : 0.72,
      isTempoVariant: true,
      isMetadataVariant: meta.isVariant,
      lyricsDurationMs,
      trackDurationMs,
      needsLevel2Refinement: true,
    };
  }

  // Metadata explicitly tags sped-up/slowed even if duration wasn't mismatched enough
  if (meta.isVariant) {
    const defaultRatio = meta.direction === 'sped_up' ? 1.15 : meta.direction === 'slowed' ? 0.85 : 1.0;
    const est = savedAlignment?.tempoRatio ?? (relDiff >= 0.02 && matchesDirection ? clampTempoRatio(rawRatio) : defaultRatio);
    return {
      tempoRatio: clampTempoRatio(est),
      offsetMs: Math.round(savedAlignment?.offsetMs ?? 0),
      alignmentSource: relDiff >= 0.02 && matchesDirection ? 'level1' : 'none',
      confidence: 0.45,
      isTempoVariant: true,
      isMetadataVariant: true,
      lyricsDurationMs,
      trackDurationMs,
      needsLevel2Refinement: true,
    };
  }

  return {
    tempoRatio: 1.0,
    offsetMs: 0,
    alignmentSource: 'none',
    confidence: 1.0,
    isTempoVariant: false,
    isMetadataVariant: false,
    lyricsDurationMs,
    trackDurationMs,
    needsLevel2Refinement: false,
  };
}

export function extractLyricIntervalsMs(
  lines: readonly LyricLineLike[],
  trackDurationMs = 0
): LyricsAlignIntervalMs[] {
  const sorted = [...lines]
    .filter((l) => Number.isFinite(l.time) && l.time >= 0)
    .sort((a, b) => a.time - b.time);

  const out: LyricsAlignIntervalMs[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const line = sorted[i];
    if (!line.text || !line.text.trim()) continue;
    const startMs = Math.max(0, Math.round(line.time * 1000));
    let endMs = 0;
    if (typeof line.endTime === 'number' && Number.isFinite(line.endTime) && line.endTime > line.time) {
      endMs = Math.round(line.endTime * 1000);
    } else if (i + 1 < sorted.length) {
      const nextStartMs = Math.round(sorted[i + 1].time * 1000);
      endMs = Math.min(nextStartMs, startMs + 5500);
    } else {
      const fallbackEnd = trackDurationMs > startMs ? Math.min(trackDurationMs, startMs + 3500) : startMs + 3500;
      endMs = fallbackEnd;
    }
    if (endMs <= startMs) endMs = startMs + 1200;
    out.push({ startMs, endMs });
  }
  return out;
}

/**
 * Pure TypeScript fallback for `alignLyricsToAudio` when `at_napi.node` is unavailable.
 * Mirrors the Rust 300-3400 Hz vocal-envelope coarse-to-fine alignment.
 */
export function alignLyricsToAudioFallback(
  samples: Float32Array,
  sampleRate: number,
  intervals: readonly LyricsAlignIntervalMs[],
  trackDurationMs: number,
  initialTempoRatio?: number
): LyricsAlignResult {
  const fallbackTempo = clampTempoRatio(initialTempoRatio ?? 1.0);
  if (!samples || samples.length === 0 || !sampleRate || sampleRate < 1000 || intervals.length === 0) {
    return { tempoRatio: fallbackTempo, offsetMs: 0, confidence: 0 };
  }

  // Simple 1-pole HPF (300 Hz) + LPF (3400 Hz) over mono samples, then 20 ms hop envelope
  const dt = 1 / sampleRate;
  const rcHp = 1 / (2 * Math.PI * 300);
  const alphaHp = rcHp / (rcHp + dt);
  const rcLp = 1 / (2 * Math.PI * 3400);
  const alphaLp = dt / (rcLp + dt);

  const hopSamples = Math.max(1, Math.round(sampleRate * 0.02));
  const frameRate = sampleRate / hopSamples;
  const numFrames = Math.floor(samples.length / hopSamples);
  if (numFrames < 25) {
    return { tempoRatio: fallbackTempo, offsetMs: 0, confidence: 0 };
  }

  const rawEnv = new Float64Array(numFrames);
  let prevIn = 0;
  let prevHp = 0;
  let prevLp = 0;

  for (let f = 0; f < numFrames; f++) {
    let sumSq = 0;
    const base = f * hopSamples;
    for (let k = 0; k < hopSamples; k++) {
      const x = samples[base + k];
      const hp = alphaHp * (prevHp + x - prevIn);
      prevIn = x;
      prevHp = hp;
      const lp = prevLp + alphaLp * (hp - prevLp);
      prevLp = lp;
      sumSq += lp * lp;
    }
    rawEnv[f] = Math.sqrt(sumSq / hopSamples);
  }

  // Smooth over 5 frames + normalize
  const env = new Float64Array(numFrames);
  let meanEnv = 0;
  let maxEnv = 0;
  for (let f = 0; f < numFrames; f++) {
    let acc = 0;
    let cnt = 0;
    for (let d = -2; d <= 2; d++) {
      const idx = f + d;
      if (idx >= 0 && idx < numFrames) {
        acc += rawEnv[idx];
        cnt++;
      }
    }
    const v = acc / cnt;
    env[f] = v;
    meanEnv += v;
    if (v > maxEnv) maxEnv = v;
  }
  if (maxEnv <= 1e-6) {
    return { tempoRatio: fallbackTempo, offsetMs: 0, confidence: 0 };
  }
  meanEnv /= numFrames;
  let stdEnv = 0;
  for (let f = 0; f < numFrames; f++) {
    env[f] = Math.min(1, env[f] / (maxEnv * 0.85));
  }

  // Build prefix sum of normalized envelope
  let meanNorm = 0;
  for (let f = 0; f < numFrames; f++) meanNorm += env[f];
  meanNorm /= numFrames;
  for (let f = 0; f < numFrames; f++) {
    const dv = env[f] - meanNorm;
    stdEnv += dv * dv;
  }
  stdEnv = Math.sqrt(stdEnv / numFrames);
  if (stdEnv < 1e-5) {
    return { tempoRatio: fallbackTempo, offsetMs: 0, confidence: 0 };
  }

  const pref = new Float64Array(numFrames + 1);
  for (let f = 0; f < numFrames; f++) {
    pref[f + 1] = pref[f] + env[f];
  }

  const maxLineEnd = intervals.reduce((m, iv) => Math.max(m, iv.endMs), 0);
  const centerTempo = clampTempoRatio(
    initialTempoRatio ?? (maxLineEnd > 0 && trackDurationMs > 0 ? maxLineEnd / trackDurationMs : 1.0)
  );

  const scoreCandidate = (tempo: number, offsetMs: number): number => {
    let activeFrames = 0;
    let sumY = 0;
    for (const iv of intervals) {
      const sMs = iv.startMs / tempo + offsetMs;
      const eMs = iv.endMs / tempo + offsetMs;
      if (eMs <= 0) continue;
      const f0 = Math.max(0, Math.round((sMs / 1000) * frameRate));
      const f1 = Math.min(numFrames, Math.round((eMs / 1000) * frameRate));
      if (f1 > f0) {
        activeFrames += f1 - f0;
        sumY += pref[f1] - pref[f0];
      }
    }
    if (activeFrames < 10 || activeFrames >= numFrames - 10) return -1;
    const p = activeFrames / numFrames;
    const meanActive = sumY / activeFrames;
    const corr = ((meanActive - meanNorm) * Math.sqrt(p * (1 - p))) / stdEnv;
    return corr - Math.abs(offsetMs) * 1.5e-6;
  };

  let bestTempo = centerTempo;
  let bestOffset = 0;
  let bestScore = -1e9;

  // Stage 1: Coarse
  const tMin1 = Math.max(TEMPO_MIN, centerTempo - 0.14);
  const tMax1 = Math.min(TEMPO_MAX, centerTempo + 0.14);
  for (let t = tMin1; t <= tMax1 + 1e-6; t += 0.01) {
    for (let o = -8000; o <= 8000; o += 200) {
      const s = scoreCandidate(t, o);
      if (s > bestScore) {
        bestScore = s;
        bestTempo = t;
        bestOffset = o;
      }
    }
  }

  // Stage 2: Medium
  for (let t = Math.max(TEMPO_MIN, bestTempo - 0.015); t <= Math.min(TEMPO_MAX, bestTempo + 0.015) + 1e-6; t += 0.002) {
    for (let o = bestOffset - 300; o <= bestOffset + 300; o += 40) {
      const s = scoreCandidate(t, o);
      if (s > bestScore) {
        bestScore = s;
        bestTempo = t;
        bestOffset = o;
      }
    }
  }

  // Stage 3: Fine
  for (let t = Math.max(TEMPO_MIN, bestTempo - 0.004); t <= Math.min(TEMPO_MAX, bestTempo + 0.004) + 1e-6; t += 0.001) {
    for (let o = bestOffset - 50; o <= bestOffset + 50; o += 10) {
      const s = scoreCandidate(t, o);
      if (s > bestScore) {
        bestScore = s;
        bestTempo = t;
        bestOffset = o;
      }
    }
  }

  return {
    tempoRatio: clampTempoRatio(bestTempo),
    offsetMs: Math.round(bestOffset),
    confidence: Math.round(Math.max(0, Math.min(1, bestScore * 1.25)) * 1000) / 1000,
  };
}
