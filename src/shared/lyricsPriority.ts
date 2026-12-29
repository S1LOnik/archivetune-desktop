export const lyricsProviders = ['Lyrics Archive', 'Spotify', 'YouLyPlus', 'BetterLyrics', 'Paxsenix', 'LRCLIB', 'SimpMusic', 'Kugou', 'QQ Music', 'NetEase'] as const;
export type LyricsProvider = typeof lyricsProviders[number];

type Match = { synced: unknown[]; plain: string; hasWordSync: boolean; providerDurationSec?: number };
export type ProviderRequest<T> = [LyricsProvider, () => Promise<T | null>];

export async function chooseLyrics<T extends Match>(
  requests: ProviderRequest<T>[], preferred: LyricsProvider, karaoke: boolean, duration: number, timeoutMs = 8000,
): Promise<T | null> {
  const ordered = [...requests].sort(([a], [b]) => Number(b === preferred) - Number(a === preferred));
  const read = async ([, fetch]: ProviderRequest<T>) => {
    try {
      const match = await fetch();
      return match && (match.synced.length || match.plain.trim()) ? match : null;
    } catch { return null; }
  };
  if (!karaoke) {
    const deadline = Date.now() + timeoutMs;
    for (const request of ordered) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) return null;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        read(request),
        new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), remaining); }),
      ]).finally(() => {
        if (timer !== undefined) clearTimeout(timer);
      });
      if (result) return result;
    }
    return null;
  }

  // Resolve early only when all higher-ranked sources have answered. On timeout
  // scan the completed slots in the same order, ignoring subsequent arrivals.
  return new Promise(resolve => {
    const slots: (T | null | undefined)[] = new Array(ordered.length).fill(undefined);
    const finish = (expired: boolean) => {
      let fallback: T | null = null;
      for (const match of slots) {
        if (match === undefined && !expired) return;
        if (!match) continue;
        const seconds = match.providerDurationSec;
        if (seconds && duration > 0 && Math.abs(seconds - duration) > Math.max(5, duration * 0.04)) continue;
        if (match.synced.length && match.hasWordSync) {
          clearTimeout(timer);
          resolve(match);
          return;
        }
        fallback ??= match;
      }
      clearTimeout(timer);
      resolve(fallback);
    };
    const timer = setTimeout(() => finish(true), timeoutMs);
    ordered.forEach((request, i) => void read(request).then(result => {
      slots[i] = result;
      finish(false);
    }));
    finish(false);
  });
}
