import type { AcousticAuditResult } from './acousticAudit';

export const auditLabels = {
  genuineHiRes: 'Genuine Hi-Res',
  genuineCd: 'Genuine CD',
  upscaledLossy: 'Upscaled Lossy',
  transcoded: 'Transcoded',
  highQualityLossy: 'High Quality Lossy',
  errors: 'Error',
} as const;

export type AuditCategory = keyof typeof auditLabels;
export type AuditSummary = Record<AuditCategory, number>;
export type AuditFile = { path: string; verdict: AcousticAuditResult['verdict'] | 'ERROR'; category: AuditCategory };
export type DownloadAuditResult = { results: AuditFile[]; summary: AuditSummary; cancelled: boolean };
export const flaggedCategories = ['upscaledLossy', 'transcoded', 'errors'] as const;

export function auditCategory(report?: AcousticAuditResult | null): AuditCategory {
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
