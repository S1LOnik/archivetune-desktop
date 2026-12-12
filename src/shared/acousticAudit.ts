export type AcousticAuditVerdict =
  | 'TRUE_LOSSLESS'
  | 'UPSCALED_LOSSY'
  | 'SUSPECTED_FAKE'
  | 'VERIFIED_LOSSLESS'
  | 'HIGH_QUALITY_LOSSY'
  | 'SUSPECTED_TRANSCODE'
  | 'UNKNOWN';

export const acousticAuditFilters = ['All', 'Verified', 'Suspected', 'Lossy'] as const;
export type AcousticAuditFilter = typeof acousticAuditFilters[number];

export function acousticAuditCategory(verdict?: AcousticAuditVerdict): Exclude<AcousticAuditFilter, 'All'> | undefined {
  switch (verdict) {
    case 'TRUE_LOSSLESS':
    case 'VERIFIED_LOSSLESS': return 'Verified';
    case 'SUSPECTED_FAKE':
    case 'UPSCALED_LOSSY':
    case 'SUSPECTED_TRANSCODE': return 'Suspected';
    case 'HIGH_QUALITY_LOSSY': return 'Lossy';
    default: return undefined;
  }
}

export function matchesAcousticAuditFilter(filter: AcousticAuditFilter, verdict?: AcousticAuditVerdict): boolean {
  return filter === 'All' || acousticAuditCategory(verdict) === filter;
}

export interface AcousticSpectrogram {
  columns: number;
  rows: number;
  /** Rows run from high to low frequency. Columns advance in time. */
  intensity: Uint8Array;
  startSec: number;
  endSec: number;
  minFreqHz: number;
  maxFreqHz: number;
  minDb: number;
  maxDb: number;
}

export interface AcousticAuditPayload {
  verdict?: AcousticAuditVerdict | string;
  cutoffHz?: number;
  rollOffHz?: number;
  nyquistHz?: number;
  sampleRate?: number;
  highBandEnergyRatio?: number;
  isTrueLossless?: boolean;
  codec?: string;
  container?: string;
  bitDepth?: number;
  bitrateKbps?: number;
  declaredLossless?: boolean;
  summary?: string;
  reason?: string;
  confidence?: number;
}

export interface AcousticAuditResult extends AcousticAuditPayload {
  verdict: AcousticAuditVerdict;
  cutoffHz: number;
  rollOffHz: number;
  nyquistHz: number;
  sampleRate: number;
  highBandEnergyRatio: number;
  isTrueLossless: boolean;
  spectrogram?: AcousticSpectrogram;
}

export interface AcousticAuditViewModel {
  verdictLabel: string;
  summary: string;
  tone: 'lossless' | 'warning' | 'neutral';
  codecOrStreamTitle: string;
  codecOrStreamValue: string;
  sampleRateValue: string;
  cutoffValue: string;
  rollOffTitle: string;
  rollOffValue: string;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function formatKhz(hz: unknown, decimals = 1): string {
  const n = finiteOrNull(hz);
  return n !== null ? `${(n / 1000).toFixed(decimals)} kHz` : '—';
}

export function formatAcousticAuditViewModel(
  raw: AcousticAuditPayload | null | undefined,
): AcousticAuditViewModel | null {
  if (!raw || typeof raw !== 'object') return null;

  const verdict = typeof raw.verdict === 'string' && raw.verdict.trim() ? raw.verdict.trim() : 'UNKNOWN';
  const verdictLabel = verdict.replace(/_/g, ' ');

  const isLosslessOk = verdict === 'TRUE_LOSSLESS' || verdict === 'VERIFIED_LOSSLESS' || raw.isTrueLossless === true;
  const isFake = verdict === 'SUSPECTED_FAKE' || verdict === 'SUSPECTED_TRANSCODE';
  const tone: AcousticAuditViewModel['tone'] = isLosslessOk ? 'lossless'
    : isFake || verdict === 'UPSCALED_LOSSY' ? 'warning' : 'neutral';

  const cutoffKhz = formatKhz(raw.cutoffHz, 2);
  const rollOffKhz = formatKhz(raw.rollOffHz, 1);
  const sampleRateKhz = formatKhz(raw.sampleRate, 1);
  const nyquistKhz = formatKhz(raw.nyquistHz, 1);

  let summary = typeof raw.summary === 'string' ? raw.summary.trim() : '';
  if (!summary) {
    if (isLosslessOk) {
      summary = `High-frequency spectrum preserved up to ${cutoffKhz} with no signs of lossy cutoff.`;
    } else if (isFake) {
      summary = `Sharp spectral cutoff around ${cutoffKhz} — likely transcoded from a lossy source.`;
    } else {
      summary = `Spectral roll-off detected around ${cutoffKhz} (roll-off ${rollOffKhz}).`;
    }
  }

  const codec = typeof raw.codec === 'string' ? raw.codec.trim().toUpperCase() : '';
  const container = typeof raw.container === 'string' ? raw.container.trim().toUpperCase() : '';
  const codecOrStreamTitle = codec ? 'Codec / Container' : 'Spectrum Analysis';
  const declaration = raw.declaredLossless === undefined ? '' : raw.declaredLossless ? ' (Lossless)' : ' (Lossy)';
  const codecOrStreamValue = codec
    ? `${codec}${declaration}${container && container !== codec ? ` / ${container}` : ''}`
    : isLosslessOk
    ? 'PCM / FFT 4096 (True Lossless)'
    : isFake
    ? 'PCM / FFT 4096 (Suspected Transcode)'
    : 'PCM / FFT 4096 (Lossy Cutoff)';

  const bitDepth = finiteOrNull(raw.bitDepth);
  const sampleRateValue =
    bitDepth !== null && bitDepth > 0
      ? `${sampleRateKhz} • ${bitDepth}-bit`
      : nyquistKhz !== '—'
      ? `${sampleRateKhz} • Nyquist ${nyquistKhz}`
      : sampleRateKhz;

  const numericBitrate = finiteOrNull(raw.bitrateKbps);
  const bitrateKbps = numericBitrate && numericBitrate > 0 ? numericBitrate : null;
  const highBandRatio = finiteOrNull(raw.highBandEnergyRatio);
  const rollOffTitle = bitrateKbps !== null ? 'Bitrate / Roll-Off' : 'Roll-Off / HF Energy';
  const rollOffValue =
    bitrateKbps !== null
      ? `${bitrateKbps} kbps • ${rollOffKhz}`
      : highBandRatio !== null
      ? `${rollOffKhz} • ${(highBandRatio * 100).toFixed(3)}%`
      : rollOffKhz;

  return {
    verdictLabel,
    summary,
    tone,
    codecOrStreamTitle,
    codecOrStreamValue,
    sampleRateValue,
    cutoffValue: cutoffKhz,
    rollOffTitle,
    rollOffValue,
  };
}
