import { statSync } from 'node:fs';
import type { AcousticAuditResult, AcousticSpectrogram } from '../shared/acousticAudit';
import { loadAtNapi, type NativeSpectrogram } from './archivetuneCore';

const COLUMNS = 160;
const ROWS = 96;
const MAX_FILE_BYTES = 64 * 1024 * 1024;

function convertSpectrogram(spectrum: NativeSpectrogram, startSec: number, durationSec?: number): AcousticSpectrogram | undefined {
  const { width, height, minFreqHz, maxFreqHz, minDb, maxDb, layout, pixels, durationMs } = spectrum;
  if (layout !== 'row-major-top-to-bottom-high-to-low' || width !== COLUMNS || height !== ROWS ||
      pixels.length !== width * height) return;
  return {
    columns: width, rows: height, intensity: Uint8Array.from(pixels),
    minFreqHz, maxFreqHz, minDb, maxDb, startSec,
    endSec: startSec + (durationSec ?? Number(durationMs) / 1000),
  };
}

export function auditNativeAudioFile(filePath: string, verdictOnly = false): AcousticAuditResult | null {
  const addon = loadAtNapi();
  if (!addon?.auditAudioFile) return null;
  try {
    const stat = statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > MAX_FILE_BYTES) return null;
    const report = addon.auditAudioFile(filePath);
    let declaredLossless;
    if (/^(FLAC|PCM|ALAC)(?:\s|$)/i.test(report.codec ?? '')) declaredLossless = true;
    else if (/^(OPUS|VORBIS|AAC|MP3|MPEG)$/i.test(report.codec ?? '')) declaredLossless = false;
    let spectrogram;
    try {
      const native = verdictOnly ? undefined : addon.generateSpectrogram?.(filePath, COLUMNS, ROWS, 'Full');
      if (native) spectrogram = convertSpectrogram(native, 0);
    } catch {
      // Some formats expose metadata but need FFmpeg to decode PCM.
    }
    return { ...report, declaredLossless, spectrogram };
  } catch {
    return null;
  }
}

export function nativePcmSpectrogram(samples: Float32Array, sampleRate: number, startSec: number): AcousticSpectrogram | undefined {
  try {
    const native = loadAtNapi()?.generateSpectrogramFromPcm?.(samples, sampleRate, COLUMNS, ROWS, 'Full');
    if (native) return convertSpectrogram(native, startSec, samples.length / sampleRate);
  } catch {
    // The local FFT remains available when the addon cannot process the PCM.
  }
}
