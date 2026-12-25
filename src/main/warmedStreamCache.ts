export interface TrackKeyInput {
  id: string;
  source?: string;
}

export interface WarmedStreamResult {
  qualityTier?: import('../shared/smartAutoQuality').QualityStatus['tier'];
  streamUrl: string | null;
  spotifyId?: string;
  headers?: Record<string, string>;
  actualSource: string;
  originalSource: string;
  qualityLabel: string;
  codec?: string;
  lossless: boolean;
  preview?: boolean;
  switched: boolean;
  switchedReason?: string;
  error?: string;
}

export interface WarmedStreamEntry {
  key: string;
  result: WarmedStreamResult;
  warmedAt: number;
  expiresAt: number;
}

export interface WarmedStreamCacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  now?: () => number;
}

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 128;

export function canonicalTrackKey(track: TrackKeyInput): string {
  const source = (track.source || 'youtube').trim().toLowerCase() || 'youtube';
  let rawId = (track.id || '').trim();
  if (source === 'spotify') {
    rawId = rawId.replace(/^spotify:track:/i, '').replace(/^spotify:/i, '');
  } else {
    const prefix = `${source}:`;
    if (rawId.toLowerCase().startsWith(prefix)) {
      rawId = rawId.slice(prefix.length);
    }
  }
  return `${source}:${rawId}`;
}

export class WarmedStreamCache {
  private readonly entries = new Map<string, WarmedStreamEntry>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly now: () => number;

  constructor(options: WarmedStreamCacheOptions = {}) {
    this.ttlMs = Math.max(1, options.ttlMs ?? DEFAULT_TTL_MS);
    this.maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
    this.now = options.now ?? (() => Date.now());
  }

  private resolveKey(trackOrKey: TrackKeyInput | string): string {
    return typeof trackOrKey === 'string' ? trackOrKey : canonicalTrackKey(trackOrKey);
  }

  get(trackOrKey: TrackKeyInput | string): WarmedStreamEntry | null {
    const key = this.resolveKey(trackOrKey);
    const entry = this.entries.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.entries.delete(key);
      return null;
    }
    // Refresh insertion order for LRU eviction.
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  hasFresh(trackOrKey: TrackKeyInput | string): boolean {
    return this.get(trackOrKey) !== null;
  }

  set(
    trackOrKey: TrackKeyInput | string,
    result: WarmedStreamResult,
    ttlMs?: number
  ): WarmedStreamEntry {
    const key = this.resolveKey(trackOrKey);
    const ts = this.now();
    const effectiveTtl = Math.max(1, ttlMs ?? this.ttlMs);
    const entry: WarmedStreamEntry = {
      key,
      result,
      warmedAt: ts,
      expiresAt: ts + effectiveTtl,
    };
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
    return entry;
  }

  delete(trackOrKey: TrackKeyInput | string): boolean {
    return this.entries.delete(this.resolveKey(trackOrKey));
  }

  clear(): void {
    this.entries.clear();
  }

  get size(): number {
    return this.entries.size;
  }
}

let sharedWarmedStreamCache: WarmedStreamCache | undefined;

export function getWarmedStreamCache(): WarmedStreamCache {
  if (!sharedWarmedStreamCache) {
    sharedWarmedStreamCache = new WarmedStreamCache();
  }
  return sharedWarmedStreamCache;
}
