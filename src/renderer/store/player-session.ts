import type { Track } from './index';

export interface PlayerSession {
  currentTrack: Track | null;
  queue: Track[];
  originalQueue: Track[];
  queueIndex: number;
  queueDetached: boolean;
  shuffle: boolean;
  repeat: 'none' | 'one' | 'all';
  volume: number;
  speed: number;
  normalization: boolean;
}

const STORAGE_KEY = 'archivetune.player.v1';

function readTrack(value: unknown): Track | null {
  if (typeof value !== 'object' || value === null) return null;
  const track = value as Partial<Track>;
  if (typeof track.id !== 'string' || typeof track.title !== 'string' || typeof track.artist !== 'string' ||
    (track.source !== 'youtube' && track.source !== 'spotify' && track.source !== 'local') ||
    (track.source === 'local' && typeof track.path !== 'string')) return null;
  return {
    id: track.id,
    title: track.title,
    artist: track.artist,
    source: track.source,
    duration: typeof track.duration === 'number' && Number.isFinite(track.duration) ? Math.max(0, track.duration) : 0,
    path: typeof track.path === 'string' ? track.path : undefined,
    album: typeof track.album === 'string' ? track.album : undefined,
    thumbnail: typeof track.thumbnail === 'string' ? track.thumbnail : undefined,
  };
}

export function readPlayerSession(storage: Pick<Storage, 'getItem'>): Partial<PlayerSession> {
  try {
    const data = JSON.parse(storage.getItem(STORAGE_KEY) ?? 'null');
    if (!data || !Array.isArray(data.queue)) return {};
    const entries: Array<Track | null> = data.queue.map(readTrack);
    const queue = entries.filter((entry): entry is Track => entry !== null);
    const order: Track[] = [];
    const seen = new Set<Track>();
    if (Array.isArray(data.originalOrder)) {
      for (const index of data.originalOrder) {
        const track = Number.isSafeInteger(index) ? entries[index] : null;
        if (track && !seen.has(track)) {
          order.push(track);
          seen.add(track);
        }
      }
    }
    const originalQueue = [...order, ...queue.filter((track) => !seen.has(track))];
    const index = Number.isSafeInteger(data.queueIndex)
      ? Math.min(entries.length - 1, Math.max(-1, data.queueIndex))
      : -1;
    const queueIndex = entries.slice(0, index + 1).filter(Boolean).length - 1;
    const queueDetached = data.queueDetached === true || index < 0 || !entries[index];
    return {
      currentTrack: readTrack(data.currentTrack),
      queue,
      originalQueue,
      queueIndex,
      queueDetached,
      shuffle: data.shuffle === true,
      repeat: data.repeat === 'one' || data.repeat === 'all' ? data.repeat : 'none',
      volume: Number.isFinite(data.volume) && data.volume >= 0 && data.volume <= 1 ? data.volume : 0.8,
      speed: Number.isFinite(data.speed) && data.speed >= 0.5 && data.speed <= 2 ? data.speed : 1,
      normalization: data.normalization === true,
    };
  } catch {
    return {};
  }
}

export function writePlayerSession(storage: Pick<Storage, 'setItem'>, state: PlayerSession) {
  try {
    const indexes = new Map(state.queue.map((track, index) => [track, index]));
    storage.setItem(STORAGE_KEY, JSON.stringify({
      currentTrack: state.currentTrack,
      queue: state.queue,
      originalOrder: state.originalQueue.map((track) => indexes.get(track)),
      queueIndex: state.queueIndex,
      queueDetached: state.queueDetached,
      shuffle: state.shuffle,
      repeat: state.repeat,
      volume: state.volume,
      speed: state.speed,
      normalization: state.normalization,
    }));
  } catch {
    // The active session remains usable when storage is disabled or full.
  }
}
