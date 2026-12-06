import { contextBridge, ipcRenderer } from 'electron';

/**
 * Expose a safe API to the renderer via contextBridge.
 * All IPC calls are wrapped here so renderer never needs nodeIntegration.
 */
contextBridge.exposeInMainWorld('electronAPI', {
  // Window controls
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),

  // Player
  player: {
    play: (url: string, meta: object) => ipcRenderer.invoke('player:play', url, meta),
    pause: () => ipcRenderer.invoke('player:pause'),
    resume: () => ipcRenderer.invoke('player:resume'),
    stop: () => ipcRenderer.invoke('player:stop'),
    seek: (seconds: number) => ipcRenderer.invoke('player:seek', seconds),
    setVolume: (vol: number) => ipcRenderer.invoke('player:setVolume', vol),
    setSpeed: (speed: number) => ipcRenderer.invoke('player:setSpeed', speed),
    setNormalization: (enabled: boolean) => ipcRenderer.invoke('player:setNormalization', enabled),
    downloadTrack: (track: object) => ipcRenderer.invoke('player:downloadTrack', track),
    getStatus: () => ipcRenderer.invoke('player:getStatus'),
    onProgress: (cb: (info: object) => void) => {
      const handler = (_e: any, info: any) => cb(info);
      ipcRenderer.on('player:progress', handler);
      return () => ipcRenderer.removeListener('player:progress', handler);
    },
    onEnded: (cb: () => void) => {
      const handler = () => cb();
      ipcRenderer.on('player:ended', handler);
      return () => ipcRenderer.removeListener('player:ended', handler);
    },
    onError: (cb: (err: { reason?: string; fileError?: string }) => void) => {
      const handler = (_e: any, err: any) => cb(err);
      ipcRenderer.on('player:error', handler);
      return () => ipcRenderer.removeListener('player:error', handler);
    },
    onRemoteCommand: (cb: (cmd: { type: string; value?: unknown }) => void) => {
      const handler = (_e: any, cmd: any) => cb(cmd);
      ipcRenderer.on('player:remoteCommand', handler);
      return () => ipcRenderer.removeListener('player:remoteCommand', handler);
    },
  },

  // YouTube Music Live
  ytmusic: {
    search: (query: string) => ipcRenderer.invoke('ytmusic:search', query),
    getStreamUrl: (videoId: string, forceRefresh = false) =>
      ipcRenderer.invoke('ytmusic:getStreamUrl', videoId, forceRefresh),
    preResolve: (videoId: string) => ipcRenderer.invoke('ytmusic:preResolve', videoId),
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
    resolveTrack: (track: { title: string; artist: string; forceRefresh?: boolean }) =>
      ipcRenderer.invoke('spotify:resolveTrack', track),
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

  // Desktop integration (Tray, Waybar, Live Lyrics)
  desktop: {
    setCloseToTray: (enabled: boolean) => ipcRenderer.invoke('desktop:setCloseToTray', enabled),
    setWaybarExport: (enabled: boolean) => ipcRenderer.invoke('desktop:setWaybarExport', enabled),
    setActiveLyric: (line: string) => ipcRenderer.send('desktop:setActiveLyric', line),
    getWaybarPath: () => ipcRenderer.invoke('desktop:getWaybarPath'),
  },

  // ArchiveTune Connect
  connect: {
    getStatus: () => ipcRenderer.invoke('connect:getStatus'),
    updateSettings: (patch: object) => ipcRenderer.invoke('connect:updateSettings', patch),
    regeneratePin: () => ipcRenderer.invoke('connect:regeneratePin'),
    unpairDevice: (deviceId: string) => ipcRenderer.invoke('connect:unpairDevice', deviceId),
    updateLocalState: (state: object) => ipcRenderer.send('connect:updateLocalState', state),
    sendCommand: (targetDeviceId: string, action: string, value?: unknown, track?: object | null) =>
      ipcRenderer.invoke('connect:sendCommand', targetDeviceId, action, value, track),
    transferPlayback: (targetDeviceId: string, playImmediately = true) =>
      ipcRenderer.invoke('connect:transferPlayback', targetDeviceId, playImmediately),
    syncStatsHint: () => ipcRenderer.invoke('connect:syncStatsHint'),
    onStatusChanged: (cb: (status: object) => void) => {
      const handler = (_e: any, status: any) => cb(status);
      ipcRenderer.on('connect:statusChanged', handler);
      return () => ipcRenderer.removeListener('connect:statusChanged', handler);
    },
    onStatsUpdated: (cb: () => void) => {
      const handler = () => cb();
      ipcRenderer.on('connect:statsUpdated', handler);
      return () => ipcRenderer.removeListener('connect:statsUpdated', handler);
    },
  },

  // Unified Listening Stats
  stats: {
    recordEvent: (event: object) => ipcRenderer.invoke('stats:recordEvent', event),
    getSummary: () => ipcRenderer.invoke('stats:getSummary'),
  },

  // Shell
  openExternal: (url: string) => ipcRenderer.send('shell:openExternal', url),
});
