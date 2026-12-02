import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { PlayerAPI, PlayerEnded, PlayerStatus } from '../player-api';

const player: PlayerAPI = {
  play: (track, id, position) => ipcRenderer.invoke('player:play', track, id, position),
  prepare: (id, next) => ipcRenderer.invoke('player:prepare', id, next),
  pause: (id) => ipcRenderer.invoke('player:pause', id),
  resume: (id) => ipcRenderer.invoke('player:resume', id),
  stop: (id) => ipcRenderer.invoke('player:stop', id),
  seek: (id, seconds) => ipcRenderer.invoke('player:seek', id, seconds),
  configure: (settings) => ipcRenderer.invoke('player:configure', settings),
  downloadTrack: (track) => ipcRenderer.invoke('player:downloadTrack', track),
  onProgress: (callback) => {
    const handler = (_event: IpcRendererEvent, status: PlayerStatus) => callback(status);
    ipcRenderer.on('player:progress', handler);
    return () => { ipcRenderer.removeListener('player:progress', handler); };
  },
  onEnded: (callback) => {
    const handler = (_event: IpcRendererEvent, ended: PlayerEnded) => callback(ended);
    ipcRenderer.on('player:ended', handler);
    return () => { ipcRenderer.removeListener('player:ended', handler); };
  },
};


/**
 * Expose a safe API to the renderer via contextBridge.
 * All IPC calls are wrapped here so renderer never needs nodeIntegration.
 */
contextBridge.exposeInMainWorld('electronAPI', {
  // Window controls
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),

  player,

  // YouTube Music Live
  ytmusic: {
    search: (query: string, requestId: number) => ipcRenderer.invoke('ytmusic:search', query, requestId),
    cancelSearch: (requestId: number) => ipcRenderer.send('ytmusic:cancelSearch', requestId),
    getStreamUrl: (videoId: string) => ipcRenderer.invoke('ytmusic:getStreamUrl', videoId),
    getHome: () => ipcRenderer.invoke('ytmusic:getHome'),
    getCategory: (category: string, forceRefresh = false) =>
      ipcRenderer.invoke('ytmusic:getCategory', category, forceRefresh),
    getArtist: (artistId: string) => ipcRenderer.invoke('ytmusic:getArtist', artistId),
    getAlbum: (albumId: string) => ipcRenderer.invoke('ytmusic:getAlbum', albumId),
    getPlaylist: (playlistId: string) => ipcRenderer.invoke('ytmusic:getPlaylist', playlistId),
    getSuggested: (videoId: string) => ipcRenderer.invoke('ytmusic:getSuggested', videoId),
  },

  // Spotify Integration (matching ArchiveTune SpotifyCore)
  spotify: {
    getStatus: () => ipcRenderer.invoke('spotify:getStatus'),
    login: () => ipcRenderer.invoke('spotify:login'),
    connectManual: (spDc: string) => ipcRenderer.invoke('spotify:connectManual', spDc),
    disconnect: () => ipcRenderer.invoke('spotify:disconnect'),
    getLikedSongs: (limit?: number, offset?: number) => ipcRenderer.invoke('spotify:getLikedSongs', limit, offset),
    getPlaylists: (limit?: number) => ipcRenderer.invoke('spotify:getPlaylists', limit),
    getPlaylistTracks: (playlistId: string) => ipcRenderer.invoke('spotify:getPlaylistTracks', playlistId),
    resolveTrack: (track: { title: string; artist: string }) => ipcRenderer.invoke('spotify:resolveTrack', track),
  },

  // Local Library
  library: {
    scan: (dirPath: string) => ipcRenderer.invoke('library:scan', dirPath),
    addDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),
    addFiles: () => ipcRenderer.invoke('dialog:openFiles'),
    getMetadata: (filePath: string) => ipcRenderer.invoke('library:getMetadata', filePath),
  },

  // Lyrics
  lyrics: {
    get: (title: string, artist: string, duration: number) =>
      ipcRenderer.invoke('lyrics:get', title, artist, duration),
  },

  // Scrobbling
  scrobble: {
    configure: (apiKey: string, apiSecret: string, sessionKey: string) =>
      ipcRenderer.invoke('scrobble:configure', apiKey, apiSecret, sessionKey),
    updateNowPlaying: (track: object) => ipcRenderer.invoke('scrobble:nowPlaying', track),
    scrobble: (track: object) => ipcRenderer.invoke('scrobble:scrobble', track),
  },

  // Shell
  openExternal: (url: string) => ipcRenderer.send('shell:openExternal', url),
});
