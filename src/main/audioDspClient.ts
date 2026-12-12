import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { loadAtNapi } from './archivetuneCore';
import type { AcousticAuditReport } from './automix';
import type { AutoMixFeatures } from './audioDsp';

// A dedicated backing store transfers ownership to either DSP worker, even for short reads.
export function allocatePcmBuffer(seconds: number, rate: number) {
  const size = Math.ceil(seconds * rate) * Float32Array.BYTES_PER_ELEMENT;
  if (!Number.isSafeInteger(size) || size <= 0 || size > 64 * 1024 * 1024) return null;
  return new Uint8Array(size);
}

type AudioInput = { samples: Float32Array<ArrayBuffer>; sampleRate: number };
export type AudioDspJob =
  | { kind: 'audit-batch'; paths: string[]; maxParallel: number }
  | { kind: 'audit-file'; filePath: string; verdictOnly?: boolean }
  | (AudioInput & { kind: 'audit'; startSec: number; verdictOnly?: boolean })
  | (AudioInput & { kind: 'automix'; fftSize: number });

type Result = { 'audit-batch': (AcousticAuditReport | null)[] | null; 'audit-file': AcousticAuditReport | null; audit: AcousticAuditReport; automix: AutoMixFeatures };
export type AudioDspRequest = { id: number; job: AudioDspJob };
export type AudioDspResponse = { id: number; result: Result[keyof Result] } | { id: number; error: string };

let worker: Worker | undefined;
let nextId = 0;
const pending = new Map<number, (reply: AudioDspResponse) => void>();

function getWorker(): Worker {
  if (worker) return worker;

  const thread = new Worker(path.join(__dirname, 'audioDspWorker.js'));
  worker = thread;

  const fail = (error: Error) => {
    if (worker !== thread) return;
    worker = undefined;
    for (const [id, respond] of pending) respond({ id, error: error.message });
    pending.clear();
  };

  thread.on('error', fail);
  thread.on('exit', code => fail(new Error(`Audio DSP worker exited with code ${code}`)));
  thread.on('message', (reply: AudioDspResponse) => {
    const respond = pending.get(reply.id);
    pending.delete(reply.id);
    respond?.(reply);
    if (!pending.size) thread.unref();
  });

  return thread;
}

function runCancellableDsp<Job extends AudioDspJob>(job: Job, signal: AbortSignal): Promise<Result[Job['kind']]> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(path.join(__dirname, 'audioDspWorker.js'));
    let finished = false;
    const finish = (error?: unknown, result?: Result[Job['kind']]) => {
      if (finished) return;
      finished = true;
      signal.removeEventListener('abort', abort);
      void worker.terminate().then(
        () => {
          if (error || signal.aborted) reject(error ?? signal.reason);
          else resolve(result as Result[Job['kind']]);
        },
        reject,
      );
    };
    const abort = () => finish(signal.reason);
    worker.on('error', finish);
    worker.once('exit', code => finish(new Error(`Audio DSP worker exited with code ${code}`)));
    worker.once('message', (reply: AudioDspResponse) => {
      if ('error' in reply) finish(new Error(reply.error));
      else finish(undefined, reply.result as Result[Job['kind']]);
    });
    signal.addEventListener('abort', abort, { once: true });
    try {
      worker.postMessage({ id: 1, job } satisfies AudioDspRequest, 'samples' in job ? [job.samples.buffer] : []);
    } catch (error) { finish(error); }
  });
}

export function runAudioDsp<Job extends AudioDspJob>(job: Job, signal?: AbortSignal): Promise<Result[Job['kind']]> {
  // Keep the addon mapped while worker threads run its Rust thread-local destructors.
  if (job.kind === 'audit-batch' && !loadAtNapi()?.auditFilesBatch) {
    return Promise.resolve(null as Result[Job['kind']]);
  }
  if (job.kind === 'audit-file' || (job.kind === 'audit' && !job.verdictOnly)) {
    if (!loadAtNapi() && job.kind === 'audit-file') return Promise.resolve(null as Result[Job['kind']]);
  }
  if (signal) return runCancellableDsp(job, signal);
  return new Promise((resolve, reject) => {
    const thread = getWorker();
    const id = ++nextId;
    pending.set(id, reply => {
      if ('error' in reply) reject(new Error(reply.error));
      else resolve(reply.result as Result[Job['kind']]);
    });

    try {
      thread.ref();
      // The decoder provides a dedicated buffer. Transfer it without copying.
      thread.postMessage({ id, job } satisfies AudioDspRequest, 'samples' in job ? [job.samples.buffer] : []);
    } catch (error) {
      pending.delete(id);
      if (!pending.size) thread.unref();
      reject(error);
    }
  });
}
