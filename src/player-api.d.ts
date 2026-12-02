export interface AudioTrack {
  id: string;
  title: string;
  artist: string;
  duration: number;
  source: 'youtube' | 'local' | 'spotify';
  path?: string;
}

export interface AudioSettings {
  volume: number;
  speed: number;
  normalization: boolean;
}

export type PlayerResult = { ok: true } | { ok: false; error: string };

export interface PlayerStatus {
  requestId: number;
  phase: 'loading' | 'playing' | 'paused' | 'ended' | 'error' | 'stopped';
  position: number;
  duration: number;
  error?: string;
}

export interface PlayerEnded {
  requestId: number;
  nextRequestId?: number;
}

export interface PlayerAPI {
  play(track: AudioTrack, requestId: number, position?: number): Promise<PlayerResult>;
  prepare(requestId: number, next: { track: AudioTrack; requestId: number } | null): Promise<PlayerResult>;
  pause(requestId: number): Promise<PlayerResult>;
  resume(requestId: number): Promise<PlayerResult>;
  stop(requestId: number): Promise<PlayerResult>;
  seek(requestId: number, seconds: number): Promise<PlayerResult>;
  configure(settings: Partial<AudioSettings>): Promise<PlayerResult>;
  onProgress(callback: (status: PlayerStatus) => void): () => void;
  onEnded(callback: (event: PlayerEnded) => void): () => void;
  downloadTrack(track: object): Promise<{ ok: boolean; path?: string; error?: string }>;
}
