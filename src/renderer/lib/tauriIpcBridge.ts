/**
 * Renderer IPC bridge adapter for the Tauri v2 shell scaffold.
 *
 * Mirrors the full `window.electronAPI` contract declared in `src/main/preload.ts`
 * and `src/renderer/types/electron.d.ts` without importing `@tauri-apps/api`
 * (which is not yet installed in `package.json`). When running inside Electron,
 * `window.electronAPI` is already injected by the preload script and this module
 * is a strict no-op.
 */

import type { LyricsFetchResult } from '../types/electron';

interface TauriEventPayload<T = unknown> {
  event: string;
  id: number;
  payload: T;
}

interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  transformCallback?: (callback: (response: unknown) => void, once?: boolean) => number;
}

function getTauriInternals(): TauriInternals | null {
  const internals = (window as Window & { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  return internals && typeof internals.invoke === 'function' ? internals : null;
}

function detectPlatform(): string {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent.toLowerCase() : '';
  if (ua.includes('win')) return 'win32';
  if (ua.includes('mac')) return 'darwin';
  return 'linux';
}

function invokeCmd<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = getTauriInternals();
  if (!internals) {
    return Promise.reject(new Error(`Tauri runtime unavailable for command: ${cmd}`));
  }
  return internals.invoke<T>(cmd, args);
}

function invokeChannel<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  return invokeCmd<T>('ipc_invoke', { channel, args });
}

function sendChannel(channel: string, ...args: unknown[]): void {
  void invokeChannel(channel, ...args).catch(() => {
    // Fire-and-forget IPC mirrors ipcRenderer.send semantics.
  });
}

function subscribeEvent<T = unknown>(channel: string, cb: (payload: T) => void): () => void {
  const internals = getTauriInternals();
  if (!internals || typeof internals.transformCallback !== 'function') {
    return () => {};
  }

  let disposed = false;
  let unlistenId: number | null = null;
  const handler = internals.transformCallback((raw) => {
    if (disposed) return;
    const envelope = raw as TauriEventPayload<T> | undefined;
    cb(envelope && 'payload' in envelope ? envelope.payload : (raw as T));
  });

  void internals
    .invoke<number>('plugin:event|listen', {
      event: channel,
      target: { kind: 'Any' },
      handler,
    })
    .then((eventId) => {
      if (disposed) {
        void internals.invoke('plugin:event|unlisten', { event: channel, eventId }).catch(() => {});
        return;
      }
      unlistenId = eventId;
    })
    .catch(() => {
      // Unported event channels stay inert until backend emitters are wired.
    });

  return () => {
    disposed = true;
    if (unlistenId !== null) {
      const id = unlistenId;
      unlistenId = null;
      void internals.invoke('plugin:event|unlisten', { event: channel, eventId: id }).catch(() => {});
    }
  };
}

export function createTauriElectronAPI(): Window['electronAPI'] {
  const api: Window['electronAPI'] = {
    platform: detectPlatform(),
    updater: {
      getState: () => invokeChannel('updater:getState'),
      check: () => invokeChannel('updater:check'),
      install: () => invokeChannel('updater:install'),
      restart: () => invokeChannel('updater:restart'),
      onState: (cb) => subscribeEvent('updater:state', cb),
    },

    minimize: () => {
      void invokeCmd('window_minimize').catch(() => {});
    },
    maximize: () => {
      void invokeCmd('window_maximize').catch(() => {});
    },
    close: () => {
      void invokeCmd('window_close').catch(() => {});
    },
    onMediaShortcut: (cb) => subscribeEvent('shortcut:media', cb),
    updateDiscordPresence: (trackInfo) => invokeChannel('desktop:updatePresence', trackInfo),
    onMediaSeek: (cb) => subscribeEvent('shortcut:seek', cb),
    openExternal: (url) => {
      void invokeCmd('shell_open_external', { url }).catch(() => {});
    },

    desktop: {
      updatePlaybackMode: (mode) => sendChannel('desktop:updatePlaybackMode', mode),
      onPlaybackMode: (cb) => subscribeEvent('desktop:playbackMode', cb),
      updateLyrics: (trackId, lines, alignment) =>
        sendChannel('desktop:updateLyrics', trackId, lines, alignment),
      updatePosition: (position, seeked = false, trackId) =>
        sendChannel('desktop:updatePosition', position, seeked, trackId),
      updatePresence: (trackInfo) => invokeChannel('desktop:updatePresence', trackInfo),
      listenBrainzNowPlaying: (trackInfo) =>
        invokeChannel('desktop:listenBrainzNowPlaying', trackInfo),
      listenBrainzScrobble: (trackInfo) => invokeChannel('desktop:listenBrainzScrobble', trackInfo),
      toggleLocalApi: (enabled) => invokeChannel('desktop:toggleLocalApi', enabled),
      readArtworkThumbnail: (imageUrl) => invokeChannel('desktop:readArtworkThumbnail', imageUrl),
      getWallpaperTheme: () => invokeChannel('desktop:getWallpaperTheme'),
      onWallpaperThemeChanged: (cb) => subscribeEvent('desktop:wallpaperThemeChanged', cb),
      setCloseToTray: (enabled) => invokeChannel('desktop:setCloseToTray', enabled),
      setWaybarExport: (enabled) => invokeChannel('desktop:setWaybarExport', enabled),
      getLyricsDemand: () => invokeChannel('desktop:getLyricsDemand'),
      onLyricsDemand: (cb) => subscribeEvent('desktop:lyricsDemand', cb),
      getWaybarPath: () => invokeChannel('desktop:getWaybarPath'),
    },

    db: {
      getInitialState: () => invokeChannel('db:getInitialState'),
      getHydratedState: () => invokeChannel('db:getHydratedState'),
      onHydrated: (cb) => subscribeEvent('db:hydrated', cb),
      updateSettings: (partial) => invokeChannel('db:updateSettings', partial),
      saveQueueState: (queueState) => invokeChannel('db:saveQueueState', queueState),
      saveHistory: (history) => invokeChannel('db:saveHistory', history),
      saveLocalLibrary: (directories, localTracks) =>
        invokeChannel('db:saveLocalLibrary', directories, localTracks),
      toggleLike: (track) => invokeChannel('db:toggleLike', track),
      upsertLikedBatch: (tracks, replaceAll) =>
        invokeChannel('db:upsertLikedBatch', tracks, replaceAll),
      savePlaylist: (playlist) => invokeChannel('db:savePlaylist', playlist),
      deletePlaylist: (playlistId) => invokeChannel('db:deletePlaylist', playlistId),
      toggleBlockArtist: (artistName) => invokeChannel('db:toggleBlockArtist', artistName),
      recordStats: (track, seconds) => invokeChannel('db:recordStats', track, seconds),
      getStats: () => invokeChannel('db:getStats'),
      resetStats: () => invokeChannel('db:resetStats'),
      exportBackup: () => invokeChannel('db:exportBackup'),
      importBackup: () => invokeChannel('db:importBackup'),
      getLyricsAlignment: (trackId) => invokeChannel('db:getLyricsAlignment', trackId),
      saveLyricsAlignment: (record) => invokeChannel('db:saveLyricsAlignment', record),
      deleteLyricsAlignment: (trackId) => invokeChannel('db:deleteLyricsAlignment', trackId),
    },

    playbackCache: {
      isPinned: (id) => invokeChannel('cache:isPinned', id),
      pinMix: (id, tracks) => invokeChannel('cache:pinMix', id, tracks),
      previewTrip: (request) => invokeChannel('cache:previewTrip', request),
      info: () => invokeChannel('cache:info'),
      configure: (limitMB) => invokeChannel('cache:configure', limitMB),
      clear: () => invokeChannel('cache:clear'),
    },

    offline: {
      list: () => invokeChannel('offline:list'),
      find: (id) => invokeChannel('offline:find', id),
      save: (track) => invokeChannel('offline:save', track),
      remove: (id) => invokeChannel('offline:remove', id),
      auditStatus: () => invokeChannel('offline:auditStatus'),
      auditDownloadsBatch: (paths, maxParallel, options) =>
        invokeChannel('offline:auditDownloadsBatch', paths, maxParallel, options),
      startAudit: () => invokeChannel('offline:startAudit'),
      cancelAudit: () => invokeChannel('offline:cancelAudit'),
    },

    sonic: {
      list: () => invokeChannel('sonic:list'),
      plan: (start, end, minutes) => invokeChannel('sonic:plan', start, end, minutes),
    },

    smartDjBackground: {
      preAnalyze: (ids) => invokeChannel('smartDjBackground:preAnalyze', ids),
      setPaused: (paused) => invokeChannel('smartDjBackground:setPaused', paused),
      status: () => invokeChannel('smartDjBackground:status'),
      setEnabled: (enabled) => invokeChannel('smartDjBackground:setEnabled', enabled),
    },

    player: {
      play: (url, meta) => invokeChannel('player:play', url, meta),
      prebufferNext: (nextData) => invokeChannel('player:prebufferNext', nextData),
      pause: () => invokeChannel('player:pause'),
      resume: () => invokeChannel('player:resume'),
      stop: () => invokeChannel('player:stop'),
      seek: (seconds) => invokeChannel('player:seek', seconds),
      setVolume: (vol) => invokeChannel('player:setVolume', vol),
      setSpeed: (speed) => invokeChannel('player:setSpeed', speed),
      setNormalization: (enabled) => invokeChannel('player:setNormalization', enabled),
      setDsp: (opts) => invokeChannel('player:setDsp', opts),
      setCrossfade: (seconds) => invokeChannel('player:setCrossfade', seconds),
      setSmartDjAutomix: (enabled) => invokeChannel('player:setSmartDjAutomix', enabled),
      setAutomixConfig: (opts) => invokeChannel('player:setAutomixConfig', opts),
      setEqualizer: (config) => invokeChannel('player:setEqualizer', config),
      getAudioDevices: () => invokeChannel('player:getAudioDevices'),
      setAudioDevice: (device) => invokeChannel('player:setAudioDevice', device),
      setSleepTimer: (minutes, afterTrack = false) =>
        invokeChannel('player:setSleepTimer', minutes, afterTrack),
      setAbLoop: (a, b) => invokeChannel('player:setAbLoop', a, b),
      auditQuality: (urlOrPath) => invokeChannel('player:auditQuality', urlOrPath),
      downloadTrack: (track) => invokeChannel('player:downloadTrack', track),
      getStatus: () => invokeChannel('player:getStatus'),
      onRecovery: (cb) => subscribeEvent('player:recovery', cb),
      onProgress: (cb) => subscribeEvent('player:progress', cb),
      onEnded: (cb) => subscribeEvent('player:ended', cb),
      onError: (cb) => subscribeEvent('player:error', cb),
      onRemoteCommand: (cb) => subscribeEvent('player:remoteCommand', cb),
      onAutomixTransition: (cb) => subscribeEvent('player:automixTransition', cb),
      onAutomixPlan: (cb) => subscribeEvent('player:automixPlan', cb),
      onSmartToast: (cb) => subscribeEvent('player:smartToast', cb),
      onSleepTimerUpdate: (cb) => subscribeEvent('player:sleepTimerUpdate', cb),
    },

    ytmusic: {
      search: (query) => invokeChannel('ytmusic:search', query),
      searchAll: (query) => invokeChannel('ytmusic:searchAll', query),
      getSuggestions: (query) => invokeChannel('ytmusic:getSuggestions', query),
      getStreamUrl: (videoId) => invokeChannel('ytmusic:getStreamUrl', videoId),
      preResolve: (videoId) => invokeChannel('ytmusic:preResolve', videoId),
      getHome: (chipParams, forceRefresh) => invokeChannel('ytmusic:getHome', chipParams, forceRefresh),
      getExplore: () => invokeChannel('ytmusic:getExplore'),
      getCategory: (category, forceRefresh) => invokeChannel('ytmusic:getCategory', category, forceRefresh),
      getAlbum: (albumId) => invokeChannel('ytmusic:getAlbum', albumId),
      getArtist: (artistId) => invokeChannel('ytmusic:getArtist', artistId),
      getPlaylist: (playlistId) => invokeChannel('ytmusic:getPlaylist', playlistId),
      getSuggested: (videoId) => invokeChannel('ytmusic:getSuggested', videoId),
    },

    providers: {
      musicStatus: () => invokeChannel('providers:musicStatus'),
      configureMusic: (id, token, country) =>
        invokeChannel('providers:configureMusic', id, token, country),
      appleEntities: (query) => invokeChannel('providers:appleEntities', query),
      searchMulti: (query, source) => invokeChannel('providers:searchMulti', query, source),
      resolveUniversal: (track, forceSource, options) =>
        invokeChannel('providers:resolveUniversal', track, forceSource, options),
      findAlternatives: (track) => invokeChannel('providers:findAlternatives', track),
      checkLatencies: () => invokeChannel('providers:checkLatencies'),
    },

    recognition: {
      recognizeLive: (mode = 'system') => invokeChannel('recognition:recognizeLive', mode),
      pickAndRecognizeFile: () => invokeChannel('recognition:pickAndRecognizeFile'),
      recognizeFile: (filePath) => invokeChannel('recognition:recognizeFile', filePath),
      getHistory: () => invokeChannel('recognition:getHistory'),
      clearHistory: () => invokeChannel('recognition:clearHistory'),
      topGlobal: (limit = 25) => invokeChannel('recognition:topGlobal', limit),
      onStatus: (cb) => subscribeEvent('recognition:status', cb),
    },

    together: {
      getState: () => invokeChannel('together:getState'),
      createRoom: (displayName, port) => invokeChannel('together:createRoom', displayName, port),
      joinRoom: (url, displayName, code) => invokeChannel('together:joinRoom', url, displayName, code),
      leaveRoom: () => invokeChannel('together:leaveRoom'),
      ready: (revision) => invokeChannel('together:ready', revision),
      syncHostState: (update) => invokeChannel('together:syncHostState', update),
      sendChat: (text, senderName) => invokeChannel('together:sendChat', text, senderName),
      onState: (cb) => subscribeEvent('together:state', cb),
      onSyncPlayback: (cb) => subscribeEvent('together:syncPlayback', cb),
    },

    playlists: {
      importFromUrl: (rawUrl, customName) =>
        invokeChannel('playlists:importFromUrl', rawUrl, customName),
      importFromFile: () => invokeChannel('playlists:importFromFile'),
      export: (playlistId, format) => invokeChannel('playlists:export', playlistId, format),
      onUpdated: (cb) => subscribeEvent('playlists:updated', cb),
    },

    spotify: {
      nativeStatus: () => invokeChannel('spotify:nativeStatus'),
      nativeConnect: () => invokeChannel('spotify:nativeConnect'),
      nativeDisable: () => invokeChannel('spotify:nativeDisable'),
      getStatus: () => invokeChannel('spotify:getStatus'),
      login: () => invokeChannel('spotify:login'),
      connectManual: (spDc) => invokeChannel('spotify:connectManual', spDc),
      disconnect: () => invokeChannel('spotify:disconnect'),
      getLikedSongs: (limit, offset) => invokeChannel('spotify:getLikedSongs', limit, offset),
      getPlaylists: (limit) => invokeChannel('spotify:getPlaylists', limit),
      getPlaylistTracks: (playlistId) => invokeChannel('spotify:getPlaylistTracks', playlistId),
      getSavedAlbums: (limit) => invokeChannel('spotify:getSavedAlbums', limit),
      getFollowedArtists: (limit) => invokeChannel('spotify:getFollowedArtists', limit),
      getTopTracks: (limit) => invokeChannel('spotify:getTopTracks', limit),
      toggleLike: (spotifyTrackId, like) => invokeChannel('spotify:toggleLike', spotifyTrackId, like),
      search: (query, limit) => invokeChannel('spotify:search', query, limit),
      searchPlaylists: (query, limit) => invokeChannel('spotify:searchPlaylists', query, limit),
      resolveTrack: (track) => invokeChannel('spotify:resolveTrack', track),
      getPersonalizedHome: (forceRefresh) => invokeChannel('spotify:getPersonalizedHome', forceRefresh),
    },

    ytmAuth: {
      getStatus: () => invokeChannel('ytmAuth:getStatus'),
      login: () => invokeChannel('ytmAuth:login'),
      connectManualCookie: (cookie) => invokeChannel('ytmAuth:connectManualCookie', cookie),
      switchAccount: (accountId) => invokeChannel('ytmAuth:switchAccount', accountId),
      toggleSync: (enabled) => invokeChannel('ytmAuth:toggleSync', enabled),
      logout: (accountId) => invokeChannel('ytmAuth:logout', accountId),
      getLikedSongs: (mergeIntoLibrary = false) =>
        invokeChannel('ytmAuth:getLikedSongs', mergeIntoLibrary),
      getLibraryPlaylists: () => invokeChannel('ytmAuth:getLibraryPlaylists'),
      getSubscriptions: () => invokeChannel('ytmAuth:getSubscriptions'),
      setLike: (videoId, like) => invokeChannel('ytmAuth:setLike', videoId, like),
    },

    soundcloud: {
      getStatus: () => invokeChannel('soundcloud:getStatus'),
      login: () => invokeChannel('soundcloud:login'),
      connectManual: (token) => invokeChannel('soundcloud:connectManual', token),
      logout: () => invokeChannel('soundcloud:logout'),
      refreshClientId: () => invokeChannel('soundcloud:refreshClientId'),
      getLikedTracks: (limit) => invokeChannel('soundcloud:getLikedTracks', limit),
      getPlaylists: (limit) => invokeChannel('soundcloud:getPlaylists', limit),
      getFollowingFeed: (limit) => invokeChannel('soundcloud:getFollowingFeed', limit),
      getGenreCharts: (genre, limit) => invokeChannel('soundcloud:getGenreCharts', genre, limit),
      toggleLike: (scTrackId, like) => invokeChannel('soundcloud:toggleLike', scTrackId, like),
    },

    tagEditor: {
      read: (filePath) => invokeChannel('tagEditor:read', filePath),
      pickCover: () => invokeChannel('tagEditor:pickCover'),
      write: (filePath, tags) => invokeChannel('tagEditor:write', filePath, tags),
    },

    library: {
      health: (tracks) => invokeChannel('library:health', tracks),
      scan: (dir) => invokeChannel('library:scan', dir),
      addDirectory: () => invokeChannel('dialog:openDirectory'),
      addFiles: () => invokeChannel('dialog:openFiles'),
      getMetadata: (filePath) => invokeChannel('library:getMetadata', filePath),
    },

    lyrics: {
      get: (title, artist, duration, trackId, spotifyId, isrc, preview) => {
        const id = preview ? crypto.randomUUID() : undefined;
        const unsubscribe = preview && id ? subscribeEvent(`lyrics:preview:${id}`, preview) : undefined;
        return invokeChannel<LyricsFetchResult>('lyrics:get', title, artist, duration, trackId, spotifyId, isrc, id).finally(
          () => unsubscribe?.(),
        );
      },
      importArchive: () => invokeChannel('lyrics:importArchive'),
      exportArchive: () => invokeChannel('lyrics:exportArchive'),
      searchCandidates: (query) => invokeChannel('lyrics:searchCandidates', query),
      setOverlayOpen: (open) => sendChannel('lyrics:setOverlayOpen', open),
      updateAlignment: (trackId, patch) => invokeChannel('lyrics:updateAlignment', trackId, patch),
      resetAlignment: (trackId) => invokeChannel('lyrics:resetAlignment', trackId),
      realign: (trackId, force = true) => invokeChannel('lyrics:realign', trackId, force),
      onAlignmentUpdated: (cb) => subscribeEvent('lyrics:alignmentUpdated', cb),
      onUpdated: (cb) => subscribeEvent('lyrics:updated', cb),
    },

    canvas: {
      get: (track) => invokeChannel('canvas:get', track),
    },

    scrobble: {
      configure: (apiKey, apiSecret, sessionKey) =>
        invokeChannel('scrobble:configure', apiKey, apiSecret, sessionKey),
      updateNowPlaying: (track) => invokeChannel('scrobble:nowPlaying', track),
      scrobble: (track) => invokeChannel('scrobble:scrobble', track),
    },

    connect: {
      getStatus: () => invokeChannel('connect:getStatus'),
      updateSettings: (patch) => invokeChannel('connect:updateSettings', patch),
      regeneratePin: () => invokeChannel('connect:regeneratePin'),
      unpairDevice: (deviceId) => invokeChannel('connect:unpairDevice', deviceId),
      updateLocalState: (state) => invokeChannel('connect:updateLocalState', state),
      updateLiveSync: (patch) => sendChannel('connect:updateLiveSync', patch),
      sendCommand: (targetDeviceId, action, value, track) =>
        invokeChannel('connect:sendCommand', targetDeviceId, action, value, track),
      transferPlayback: (targetDeviceId, playImmediately = true) =>
        invokeChannel('connect:transferPlayback', targetDeviceId, playImmediately),
      syncStatsHint: () => invokeChannel('connect:syncStatsHint'),
      onStatusChanged: (cb) => subscribeEvent('connect:statusChanged', cb),
      onStatsUpdated: (cb) => subscribeEvent('connect:statsUpdated', cb),
    },

    stats: {
      recordEvent: (event) => invokeChannel('stats:recordEvent', event),
      getSummary: () => invokeChannel('stats:getSummary'),
    },
  };

  void invokeCmd<string>('get_platform')
    .then((platform) => {
      if (typeof platform === 'string' && platform.length > 0) {
        api.platform = platform;
      }
    })
    .catch(() => {});

  return api;
}

export function installTauriBridgeIfNeeded(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.electronAPI) return false;
  if (!getTauriInternals()) return false;
  window.electronAPI = createTauriElectronAPI();
  return true;
}
