import { loadAtNapi } from './archivetuneCore';
import { parentPort } from 'node:worker_threads';
import { analyzeAutoMixFeatures, computeSpectrogram, runAcousticAuditFft } from './audioDsp';
import { auditNativeAudioFile, nativePcmSpectrogram } from './nativeAcousticAudit';
import type { AudioDspRequest, AudioDspResponse } from './audioDspClient';

const port = parentPort;
if (!port) throw new Error('Audio DSP requires a worker thread');

port.on('message', ({ id, job }: AudioDspRequest) => {
  try {
    if (job.kind === 'audit-batch') {
      const batch = loadAtNapi()?.auditFilesBatch?.(job.paths, job.maxParallel);
      const result = batch?.results.map((file, i) =>
        file.path === job.paths[i] && !file.error ? file.report ?? null : null) ?? null;
      port.postMessage({ id, result } satisfies AudioDspResponse);
      return;
    }
    if (job.kind === 'audit-file') {
      port.postMessage({ id, result: auditNativeAudioFile(job.filePath, job.verdictOnly) } satisfies AudioDspResponse);
      return;
    }
    const { samples, sampleRate } = job;
    const result = job.kind === 'audit'
      ? runAcousticAuditFft(samples, sampleRate)
      : analyzeAutoMixFeatures(samples, sampleRate, job.fftSize);
    if (job.kind === 'audit' && !job.verdictOnly && 'verdict' in result) {
      result.spectrogram = nativePcmSpectrogram(samples, sampleRate, job.startSec)
        ?? computeSpectrogram(samples, sampleRate, job.startSec);
    }
    port.postMessage({ id, result } satisfies AudioDspResponse);
  } catch (error) {
    port.postMessage({ id, error: String(error) } satisfies AudioDspResponse);
  }
});
