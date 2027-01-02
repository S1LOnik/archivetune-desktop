/**
 * library.ts — Local Music Scanner powered by `music-metadata`
 *
 * Scans directories recursively for audio files (.mp3, .flac, .opus, .m4a, .wav, .ogg, .alac, .wv),
 * parses ID3/Vorbis/MP4/FLAC tags + ReplayGain + audio stream properties (codec, bitDepth, sampleRate, bitrate),
 * and caches extracted embedded cover artwork to userData/artwork-cache/<hash>.jpg.
 */

import { app, ipcMain } from 'electron';
import fs from 'fs/promises';
import { pathToFileURL } from 'url';
import { concurrencyLimit, sharePending } from './asyncWork';
import path from 'path';
import os from 'os';
import crypto from 'crypto';

const dynamicImport = new Function('specifier', 'return import(specifier)') as <T = any>(
  specifier: string
) => Promise<T>;

const AUDIO_EXTENSIONS = new Set([
  '.mp3', '.flac', '.wav', '.ogg', '.m4a', '.aac', '.opus', '.wma', '.ape', '.wv', '.alac', '.aiff',
]);

import { readLevels } from './automix';
import { resizeArtworkBuffer } from './artwork';

export interface TrackMeta {
  levels?: import('./db').TrackLevels;
  id: string;
  path: string;
  title: string;
  artist: string;
  album: string;
  albumArtist: string;
  genre?: string;
  trackNumber: number;
  duration: number;
  year: number;
  thumbnail?: string;
  format: string;
  codec?: string;
  bitrate?: number;
  sampleRate?: number;
  bitDepth?: number;
  lossless?: boolean;
  source: 'local';
}

function getArtworkCacheDir(): string {
  try {
    return path.join(app.getPath('userData'), 'artwork-cache');
  } catch {
    return path.join(os.tmpdir(), 'archivetune-artwork');
  }
}

const scan = sharePending<TrackMeta[]>();
const readTrack = sharePending<TrackMeta>();
const writeCover = sharePending<void>();
const parseSlot = concurrencyLimit(8);
const directorySlot = concurrencyLimit(4);

async function* audioFiles(dir: string): AsyncGenerator<string> {
  const entries = await directorySlot(() => fs.readdir(dir, { withFileTypes: true })).catch(() => []);
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* audioFiles(file);
    else if (entry.isFile() && AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) yield file;
  }
}

function metadataFor(file: string) {
  return readTrack(file, () => parseSlot(() => getMetadata(file)));
}

async function scanDirectory(dir: string): Promise<TrackMeta[]> {
  const results: TrackMeta[] = [];
  const batch: Promise<TrackMeta>[] = [];
  for await (const file of audioFiles(dir)) {
    batch.push(metadataFor(file));
    if (batch.length === 16) results.push(...await Promise.all(batch.splice(0)));
  }
  results.push(...await Promise.all(batch));
  return results;
}

async function getMetadata(filePath: string): Promise<TrackMeta> {
  const id = `local-${crypto.createHash('md5').update(filePath).digest('hex').slice(0, 14)}`;
  const ext = path.extname(filePath).slice(1).toUpperCase();
  const baseTitle = path.basename(filePath, path.extname(filePath));

  try {
    const mm = await dynamicImport<typeof import('music-metadata')>('music-metadata');
    const metadata = await mm.parseFile(filePath, { duration: true, skipCovers: false });
    const common = metadata.common;
    const format = metadata.format;

    let thumbnail: string | undefined;
    const pic = common.picture?.[0];
    if (pic && pic.data && pic.data.length > 0) {
      const cacheDir = getArtworkCacheDir();
      const picHash = crypto.createHash('md5').update(pic.data).digest('hex');
      const imgPath = path.join(cacheDir, `${picHash}-512.jpg`);
      try {
        await writeCover(imgPath, async () => {
          const existing = await fs.stat(imgPath).catch(() => null);
          if (existing && existing.size > 0) return;
          await fs.mkdir(cacheDir, { recursive: true });
          const resized = resizeArtworkBuffer(Buffer.from(pic.data), 512, 'jpeg', 85);
          const temp = imgPath + '.tmp';
          try {
            await fs.writeFile(temp, resized);
            await fs.rename(temp, imgPath);
          } finally {
            await fs.rm(temp, { force: true });
          }
        });
        thumbnail = pathToFileURL(imgPath).href;
      } catch { /* A read-only cache must not discard the parsed audio tags. */ }
    }

    return {
      id,
      levels: readLevels(metadata),
      path: filePath,
      title: common.title?.trim() || baseTitle,
      artist: common.artist?.trim() || common.albumartist?.trim() || 'Unknown Artist',
      album: common.album?.trim() || 'Unknown Album',
      albumArtist: common.albumartist?.trim() || common.artist?.trim() || 'Unknown Artist',
      genre: common.genre?.[0],
      trackNumber: common.track?.no ?? 0,
      duration: Math.round(format.duration ?? 0),
      year: common.year ?? 0,
      thumbnail,
      format: ext,
      codec: format.codec || ext,
      bitrate: format.bitrate ? Math.round(format.bitrate / 1000) : undefined,
      sampleRate: format.sampleRate,
      bitDepth: format.bitsPerSample,
      lossless: Boolean(format.lossless),
      source: 'local',
    };
  } catch {
    return {
      id,
      path: filePath,
      title: baseTitle,
      artist: 'Unknown Artist',
      album: 'Unknown Album',
      albumArtist: 'Unknown Artist',
      trackNumber: 0,
      duration: 0,
      year: 0,
      format: ext,
      source: 'local',
    };
  }
}

export function setupLibraryIPC(): void {
  ipcMain.handle('library:scan', async (_e, dirPath: string) => {
    if (!dirPath) return [];
    return scan(dirPath, () => scanDirectory(dirPath));
  });

  ipcMain.handle('library:getMetadata', (_e, filePath: string) => metadataFor(filePath));
}
