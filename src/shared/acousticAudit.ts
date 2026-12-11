export type AcousticAuditVerdict =
  | 'TRUE_LOSSLESS'
  | 'UPSCALED_LOSSY'
  | 'SUSPECTED_FAKE'
  | 'VERIFIED_LOSSLESS'
  | 'HIGH_QUALITY_LOSSY'
  | 'SUSPECTED_TRANSCODE'
  | 'UNKNOWN';

export interface AcousticSpectrogram {
  columns: number;
  rows: number;
  /** Column-major values from -90 dBFS (0) to 0 dBFS (255), low frequencies first. */
  intensity: Uint8Array;
  startSec: number;
  endSec: number;
  nyquistHz: number;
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
  bitDepth?: number;
  bitrateKbps?: number;
  declaredLossless?: boolean;
  summary?: string;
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
  const tone: AcousticAuditViewModel['tone'] = isLosslessOk ? 'lossless' : isFake ? 'warning' : 'neutral';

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

  const hasCodec = typeof raw.codec === 'string' && raw.codec.trim().length > 0;
  const codecOrStreamTitle = hasCodec ? 'Codec / Container' : 'Spectrum Analysis';
  const codecOrStreamValue = hasCodec
    ? `${raw.codec!.trim().toUpperCase()} ${raw.declaredLossless ? '(Lossless)' : '(Lossy)'}`
    : isLosslessOk
    ? 'PCM / FFT 4096 (True Lossless)'
    : isFake
    ? 'PCM / FFT 4096 (Suspected Transcode)'
    : 'PCM / FFT 4096 (Lossy Cutoff)';

  const bitDepth = finiteOrNull(raw.bitDepth);
  const sampleRateValue =
    bitDepth !== null
      ? `${sampleRateKhz} • ${bitDepth}-bit`
      : nyquistKhz !== '—'
      ? `${sampleRateKhz} • Nyquist ${nyquistKhz}`
      : sampleRateKhz;

  const bitrateKbps = finiteOrNull(raw.bitrateKbps);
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
