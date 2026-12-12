import { statSync } from 'node:fs';

export function audioFileStamp(filePath: string) {
  try {
    const stat = statSync(filePath);
    if (stat.isFile()) return {
      identity: JSON.stringify([filePath, stat.ino, stat.size, stat.mtimeMs]),
      fileMtime: stat.mtimeMs,
    };
  } catch { /* The file may have been removed from the cache. */ }
}

export function localAudioIdentity(filePath: string): string | undefined {
  return audioFileStamp(filePath)?.identity;
}
