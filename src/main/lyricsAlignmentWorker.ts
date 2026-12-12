import { parentPort, workerData } from 'node:worker_threads';
import { alignLyricsToAudioNative } from './archivetuneCore';

const args = workerData as Parameters<typeof alignLyricsToAudioNative>;
parentPort?.postMessage(alignLyricsToAudioNative(...args));
