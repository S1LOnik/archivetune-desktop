import { parentPort } from 'node:worker_threads';
import { analyzeAutoMixFeatures, computeSpectrogram, runAcousticAuditFft } from './audioDsp';
import { auditNativeAudioFile, nativePcmSpectrogram } from './nativeAcousticAudit';
import type { AudioDspRequest, AudioDspResponse } from './audioDspClient';

const port = parentPort;
if (!port) throw new Error('Audio DSP requires a worker thread');

port.on('message', ({ id, job }: AudioDspRequest) => {
  try {
    if (job.kind === 'audit-file') {
      port.postMessage({ id, result: auditNativeAudioFile(job.filePath) } satisfies AudioDspResponse);
      return;
    }
    const { samples, sampleRate } = job;
    const result = job.kind === 'audit'
      ? {
          ...runAcousticAuditFft(samples, sampleRate),
          spectrogram: nativePcmSpectrogram(samples, sampleRate, job.startSec)
            ?? computeSpectrogram(samples, sampleRate, job.startSec),
        }
      : analyzeAutoMixFeatures(samples, sampleRate, job.fftSize);
    port.postMessage({ id, result } satisfies AudioDspResponse);
  } catch (error) {
    port.postMessage({ id, error: String(error) } satisfies AudioDspResponse);
  }
});
