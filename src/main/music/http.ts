import type { MultiTrackCandidate } from '../providers';

export type Song = MultiTrackCandidate & { preview?: string; streamUrl?: string };
export type Audio = { url: string; codec: string; lossless: boolean; qualityLabel: string; preview?: boolean };
export interface Adapter {
  search(query: string, limit: number, signal?: AbortSignal): Promise<Song[]>;
  lookup(id: string, signal?: AbortSignal): Promise<Song | null>;
  stream(song: Song, signal?: AbortSignal): Promise<Audio | null>;
}

// Keep credentials on the original HTTPS endpoint and discard error bodies.
export async function request<T>(url: string, signal?: AbortSignal, options: RequestInit = {}): Promise<T | null> {
  const timeout = AbortSignal.timeout(6000);
  try {
    const response = await fetch(url, {
      ...options, redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (response.ok) return await response.json() as T;
    await response.body?.cancel();
  } catch { /* An unavailable source must allow the next provider to run. */ }
  return null;
}

export function httpsUrl(value?: string) {
  return typeof value === 'string' && /^https:\/\//i.test(value) && URL.canParse(value) ? value : undefined;
}

export function providerTitle(title?: string, version?: string): string {
  const name = title || 'Unknown';
  if (!version || name.toLowerCase().includes(version.toLowerCase())) return name;
  return `${name} (${version.replace(/^[([]|[)\]]$/g, '')})`;
}
