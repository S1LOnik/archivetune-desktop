import type { SmartStreamResolution } from './providers';
import type { DownloadedAudio, DownloadFormat } from '../shared/downloadAudio';

const containers: Record<string, string> = { vorbis: 'ogg', opus: 'opus', aac: 'm4a', flac: 'flac', mp3: 'mp3', wav: 'wav' };

export function downloadExtension(format: DownloadFormat, codec?: string): string {
  return format === 'original' ? containers[codec ?? ''] ?? 'mka' : format;
}

export function downloadedAudio(stream: SmartStreamResolution, extension: string, codec?: string): DownloadedAudio {
  const format = extension.toUpperCase();
  const audio = codec?.toUpperCase();
  return {
    actualSource: stream.actualSource,
    qualityLabel: stream.qualityLabel,
    savedFormat: audio && audio !== format ? `${format} (${audio})` : format,
    lossless: stream.lossless && (codec === 'flac' || codec === 'wav' || codec === 'alac'),
  };
}

export async function saveResolvedAudio<T>(
  resolve: (excludedSources: string[]) => Promise<SmartStreamResolution>,
  save: (url: string, headers: Record<string, string> | undefined, stream: SmartStreamResolution) => Promise<T>,
): Promise<{ value: T; stream: SmartStreamResolution } | undefined> {
  let excluded: string[] = [];
  while (true) {
    const stream = await resolve(excluded);
    if (!stream.streamUrl || stream.preview || excluded.includes(stream.actualSource)) return undefined;
    try {
      return { value: await save(stream.streamUrl, stream.headers, stream), stream };
    } catch (error) {
      if (stream.actualSource === 'local' || (error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
      excluded = [...excluded, stream.actualSource];
    }
  }
}
