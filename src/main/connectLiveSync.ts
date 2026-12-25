import { defaultSourceOrder } from '../shared/musicSources';
import { normalizeIsrc } from '../shared/recordingVersion';
import type { ConnectTrack, LivePlaybackPatch, WsLiveSyncUpdateMessage } from '../shared/connectProtocol';

const SOURCES = new Set<string>([...defaultSourceOrder, 'local']);
const MODES = new Set(['none', 'level1', 'level2', 'manual']);
const FIELDS = ['queue', 'lyrics', 'volume'] as const;
type Field = typeof FIELDS[number];

function boundedNumber(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function trackText(value: unknown, max = 1024): value is string {
  return typeof value === 'string' && value.length <= max;
}

function cleanTrack(value: ConnectTrack): ConnectTrack | undefined {
  if (!value || !trackText(value.id) || !value.id || !trackText(value.title) || !trackText(value.artist) ||
      !SOURCES.has(value.source) || !boundedNumber(value.durationMs, 0, Number.MAX_SAFE_INTEGER)) return;
  const track: ConnectTrack = {
    id: value.id, title: value.title, artist: value.artist, source: value.source, durationMs: value.durationMs,
  };
  if (value.album === null || trackText(value.album)) track.album = value.album;
  if (value.thumbnailUrl === null || trackText(value.thumbnailUrl, 8192)) track.thumbnailUrl = value.thumbnailUrl;
  if (typeof value.videoId === 'string' && /^[a-zA-Z0-9_-]{11}$/.test(value.videoId)) {
    track.videoId = value.videoId;
    if (value.resolvedSource === 'youtube') track.resolvedSource = 'youtube';
  }
  const isrc = normalizeIsrc(value.isrc);
  if (isrc) track.isrc = isrc;
  if (trackText(value.spotifyUri, 256)) track.spotifyUri = value.spotifyUri;
  return track;
}

function sanitize(input: LivePlaybackPatch): LivePlaybackPatch {
  const patch: LivePlaybackPatch = {};
  if (boundedNumber(input?.volume, 0, 1)) patch.volume = input.volume;
  const queue = input?.queue;
  if (Array.isArray(queue?.tracks) && queue.tracks.length <= 200 &&
      Number.isInteger(queue.currentIndex) && queue.currentIndex >= -1 && queue.currentIndex < queue.tracks.length) {
    const tracks = queue.tracks.map(cleanTrack);
    if (tracks.every(track => track !== undefined)) patch.queue = { tracks, currentIndex: queue.currentIndex };
  }
  const lyrics = input?.lyrics;
  if (lyrics && trackText(lyrics.trackId) && lyrics.trackId && boundedNumber(lyrics.offsetMs, -600_000, 600_000) &&
      boundedNumber(lyrics.tempoRatio, 0.25, 4) && MODES.has(lyrics.tempoMode)) {
    patch.lyrics = { trackId: lyrics.trackId, offsetMs: lyrics.offsetMs, tempoRatio: lyrics.tempoRatio, tempoMode: lyrics.tempoMode };
  }
  return patch;
}

export class ConnectLiveSync {
  private state: LivePlaybackPatch = {};
  private revision = 0;
  private pending = new Map<Field, { originPeerId: string; patch: LivePlaybackPatch }>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private deliver: (update: WsLiveSyncUpdateMessage) => void, private debounceMs = 80) {}

  snapshot() {
    return { revision: this.revision, patch: { ...this.state } };
  }

  seed(originPeerId: string, patch: LivePlaybackPatch): void {
    const initial: LivePlaybackPatch = {};
    if (this.state.queue === undefined && !this.pending.has('queue')) initial.queue = patch.queue;
    if (this.state.volume === undefined && !this.pending.has('volume')) initial.volume = patch.volume;
    this.update(originPeerId, initial);
  }

  update(originPeerId: string, input: LivePlaybackPatch): void {
    const patch = sanitize(input);
    for (const field of FIELDS) {
      const value = patch[field];
      if (value === undefined) continue;
      const current = JSON.stringify(value);
      const pending = this.pending.get(field);
      if (JSON.stringify(this.state[field]) === current) {
        if (pending?.originPeerId === originPeerId) this.pending.delete(field);
      } else if (JSON.stringify(pending?.patch[field]) !== current) {
        this.pending.set(field, { originPeerId, patch: { [field]: value } });
      }
    }
    if (this.pending.size && !this.timer) this.timer = setTimeout(() => this.flush(), this.debounceMs);
  }

  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const pending = new Map<string, LivePlaybackPatch>();
    for (const { originPeerId, patch } of this.pending.values()) {
      pending.set(originPeerId, { ...pending.get(originPeerId), ...patch });
    }
    this.pending.clear();
    for (const [originPeerId, patch] of pending) {
      this.state = { ...this.state, ...patch };
      this.deliver({ type: 'live_sync_update', revision: ++this.revision, originPeerId, patch });
    }
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }
}
