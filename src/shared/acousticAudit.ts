export type AcousticAuditVerdict =
  | 'TRUE_LOSSLESS'
  | 'UPSCALED_LOSSY'
  | 'SUSPECTED_FAKE'
  | 'VERIFIED_LOSSLESS'
  | 'HIGH_QUALITY_LOSSY'
  | 'SUSPECTED_TRANSCODE'
  | 'UNKNOWN';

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
      summary = `Высокочастотный спектр сохраняется до ${cutoffKhz} без признаков lossy-среза.`;
    } else if (isFake) {
      summary = `Резкий спектральный срез около ${cutoffKhz} — вероятный транскод из сжатого формата.`;
    } else {
      summary = `Спектральный спад зафиксирован около ${cutoffKhz} (roll-off ${rollOffKhz}).`;
    }
  }

  const hasCodec = typeof raw.codec === 'string' && raw.codec.trim().length > 0;
  const codecOrStreamTitle = hasCodec ? 'Кодек / Контейнер' : 'Анализ спектра';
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
  const rollOffTitle = bitrateKbps !== null ? 'Битрейт / Roll-Off' : 'Roll-Off / ВЧ энергия';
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
