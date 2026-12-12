import type { SmartStreamResolution } from './providers';

export async function saveResolvedAudio<T>(
  resolve: (excludedSources: string[]) => Promise<SmartStreamResolution>,
  save: (url: string, headers?: Record<string, string>) => Promise<T>,
): Promise<T | undefined> {
  const stream = await resolve([]);
  if (!stream.streamUrl) return undefined;
  try {
    return await save(stream.streamUrl, stream.headers);
  } catch (error) {
    if (!['spotify', 'local'].includes(stream.actualSource) || (error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    const fallback = await resolve([stream.actualSource]);
    if (!fallback.streamUrl) return undefined;
    return save(fallback.streamUrl, fallback.headers);
  }
}
