import type { AcousticAuditResult, AcousticAuditVerdict } from './acousticAudit';

export const auditLabels = {
  genuineHiRes: 'Genuine Hi-Res',
  genuineCd: 'Genuine CD',
  upscaledLossy: 'Upscaled Lossy',
  transcoded: 'Transcoded',
  highQualityLossy: 'High Quality Lossy',
  errors: 'Error',
} as const;

export const MIN_AUDIT_CONCURRENCY = 2;
export const MAX_AUDIT_CONCURRENCY = 4;
export const DEFAULT_AUDIT_CONCURRENCY = 2;

export type AuditCategory = keyof typeof auditLabels;
export type AuditSummary = Record<AuditCategory, number>;
export type AuditFile = {
  path: string;
  verdict: AcousticAuditVerdict | 'ERROR';
  category: AuditCategory;
  cutoffHz?: number;
  cached?: boolean;
  error?: string;
};

export type BatchAuditSummary = {
  totalTracks: number;
  authenticLossless: number;
  upsampledOrTranscoded: number;
  lossyOrDowngraded: number;
  inconclusive: number;
  failedCount: number;
  genuineLosslessRatio: number;
  minCutoffHz: number | null;
  maxCutoffHz: number | null;
  medianCutoffHz: number | null;
};

export type DownloadAuditResult = {
  results: AuditFile[];
  summary: AuditSummary;
  batchSummary: BatchAuditSummary;
  cancelled: boolean;
};

export const flaggedCategories = ['upscaledLossy', 'transcoded', 'errors'] as const;

export type BatchAuditSummaryInput =
  | AuditFile
  | AcousticAuditResult
  | {
      verdict?: AcousticAuditVerdict | 'ERROR' | null;
      cutoffHz?: number | null;
      error?: unknown;
      report?: AcousticAuditResult | null;
    }
  | null
  | undefined;

export function clampAuditConcurrency(maxParallel?: number | null): number {
  if (typeof maxParallel !== 'number' || !Number.isFinite(maxParallel)) {
    return DEFAULT_AUDIT_CONCURRENCY;
  }
  return Math.min(MAX_AUDIT_CONCURRENCY, Math.max(MIN_AUDIT_CONCURRENCY, Math.trunc(maxParallel)));
}

export function createEmptyAuditSummary(): AuditSummary {
  return {
    genuineHiRes: 0,
    genuineCd: 0,
    upscaledLossy: 0,
    transcoded: 0,
    highQualityLossy: 0,
    errors: 0,
  };
}

function normalizeHz(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return value === 0 ? 0 : value;
}

/**
 * Aggregates batch offline acoustic audit entries into a summary matching
 * ArchiveTune Core (Wave 16B) and Android (Wave 13E).
 */
export function summarizeBatchAudit(items: Iterable<BatchAuditSummaryInput>): BatchAuditSummary {
  let totalTracks = 0;
  let authenticLossless = 0;
  let upsampledOrTranscoded = 0;
  let lossyOrDowngraded = 0;
  let inconclusive = 0;
  let failedCount = 0;
  const cutoffs: number[] = [];

  for (const item of items) {
    totalTracks++;
    if (!item) {
      failedCount++;
      continue;
    }

    const hasError = 'error' in item && Boolean(item.error);
    const report = 'report' in item ? item.report : undefined;
    const verdict = hasError
      ? 'ERROR'
      : ('verdict' in item && item.verdict !== undefined ? item.verdict : report?.verdict);

    if (!verdict || verdict === 'ERROR') {
      failedCount++;
      continue;
    }

    switch (verdict) {
      case 'TRUE_LOSSLESS':
      case 'VERIFIED_LOSSLESS':
        authenticLossless++;
        break;
      case 'UPSCALED_LOSSY':
      case 'SUSPECTED_TRANSCODE':
      case 'SUSPECTED_FAKE':
        upsampledOrTranscoded++;
        break;
      case 'HIGH_QUALITY_LOSSY':
        lossyOrDowngraded++;
        break;
      default:
        inconclusive++;
        break;
    }

    const rawCutoff = 'cutoffHz' in item && item.cutoffHz !== undefined
      ? item.cutoffHz
      : report?.cutoffHz;
    const cutoff = normalizeHz(rawCutoff);
    if (cutoff !== null) cutoffs.push(cutoff);
  }

  cutoffs.sort((a, b) => a - b);
  let minCutoffHz: number | null = null;
  let maxCutoffHz: number | null = null;
  let medianCutoffHz: number | null = null;
  if (cutoffs.length > 0) {
    minCutoffHz = cutoffs[0];
    maxCutoffHz = cutoffs[cutoffs.length - 1];
    const mid = Math.floor(cutoffs.length / 2);
    medianCutoffHz = cutoffs.length % 2 === 1
      ? cutoffs[mid]
      : (cutoffs[mid - 1] + cutoffs[mid]) * 0.5;
  }

  return {
    totalTracks,
    authenticLossless,
    upsampledOrTranscoded,
    lossyOrDowngraded,
    inconclusive,
    failedCount,
    genuineLosslessRatio: totalTracks === 0 ? 0 : Math.min(1, Math.max(0, authenticLossless / totalTracks)),
    minCutoffHz,
    maxCutoffHz,
    medianCutoffHz,
  };
}

export function auditCategory(report?: Pick<AcousticAuditResult, 'verdict' | 'bitDepth' | 'sampleRate'> | null): AuditCategory {
  switch (report?.verdict) {
    case 'TRUE_LOSSLESS':
    case 'VERIFIED_LOSSLESS':
      return (report.bitDepth ?? 0) > 16 || report.sampleRate > 48000 ? 'genuineHiRes' : 'genuineCd';
    case 'UPSCALED_LOSSY': return 'upscaledLossy';
    case 'SUSPECTED_FAKE':
    case 'SUSPECTED_TRANSCODE': return 'transcoded';
    case 'HIGH_QUALITY_LOSSY': return 'highQualityLossy';
    default: return 'errors';
  }
}

export function formatAuditSummary(summary: AuditSummary): string {
  return (Object.keys(auditLabels) as AuditCategory[]).map(key =>
    `${summary[key]} ${auditLabels[key]}${key === 'errors' && summary[key] !== 1 ? 's' : ''}`
  ).join(' · ');
}
