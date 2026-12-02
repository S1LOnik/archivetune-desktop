import { useEffect } from 'react';
import type { PlayerAPI } from '../../player-api';
import type { Track } from '../store';
import type { RequestResult } from '../../request-result';

type LibraryMetadata = Omit<Track, 'id' | 'source' | 'path'> & { path: string };
type YouTubeTrack = Omit<Track, 'source' | 'path'>;
import { registerPlayerEvents } from './player-controller';

declare global {
  interface Window {
    electronAPI: {
      player: PlayerAPI;
      ytmusic: {
        search: (query: string, requestId: number) => Promise<RequestResult<YouTubeTrack[]>>;
        cancelSearch: (requestId: number) => void;
        getStreamUrl: (videoId: string) => Promise<{ url: string; ok: boolean; error?: string }>;
        getHome: () => Promise<{ trending: Track[] }>;
        getCategory: (category: string, forceRefresh?: boolean) => Promise<RequestResult<YouTubeTrack[]>>;
        getSuggested: (videoId: string) => Promise<Track[]>;
        getAlbum: (albumId: string) => Promise<Track[]>;
        getPlaylist: (playlistId: string) => Promise<Track[]>;
      };
      spotify: {
        getStatus: () => Promise<{ connected: boolean; user?: any }>;
        login: () => Promise<{ ok: boolean; user?: any; error?: string }>;
        connectManual: (spDc: string) => Promise<{ ok: boolean; user?: any; error?: string }>;
        disconnect: () => Promise<{ ok: boolean }>;
        getLikedSongs: (limit?: number, offset?: number) => Promise<RequestResult<Track[]>>;
        getPlaylists: (limit?: number) => Promise<RequestResult<Array<{ id: string; name: string; description?: string; trackCount: number; thumbnail?: string }>>>;
        getPlaylistTracks: (playlistId: string) => Promise<RequestResult<Track[]>>;
        resolveTrack: (track: { title: string; artist: string }) => Promise<{ url: string | null; id: string | null }>;
      };
      library: {
        scan: (dir: string) => Promise<RequestResult<LibraryMetadata[]>>;
        addDirectory: () => Promise<string | null>;
        addFiles: () => Promise<string[]>;
        getMetadata: (path: string) => Promise<Track>;
      };
      lyrics: {
        get: (title: string, artist: string, duration: number) => Promise<{
          synced: Array<{ time: number; text: string }>;
          plain: string;
          source: string;
        }>;
      };
      scrobble: {
        configure: (apiKey: string, apiSecret: string, sessionKey: string) => Promise<{ ok: boolean }>;
        updateNowPlaying: (track: object) => Promise<{ ok: boolean }>;
        scrobble: (track: object) => Promise<{ ok: boolean }>;
      };
      minimize: () => void;
      maximize: () => void;
      close: () => void;
      openExternal: (url: string) => void;
    };
  }
}

export function usePlayerEvents() {
  useEffect(() => {
    const api = window.electronAPI;
    if (api) return registerPlayerEvents(api);
  }, []);
}
