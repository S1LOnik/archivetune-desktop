import { createHash } from 'node:crypto';
import { app, BrowserWindow, ipcMain, dialog, shell, globalShortcut } from 'electron';
import path from 'path';
import fs from 'fs';
import { version } from '../../package.json';
import { relaunchUpdatedTarball, setupDesktopUpdater } from './desktopUpdater';
import { setupDatabaseIPC, getDb, ensureHeavyStateLoadedSync, flushDb, saveDbImmediate, setGlobalHotkeysChangedHook, setMprisEnabledChangedHook, hydrateHeavyStateAsync } from './db';
import { setupPlayerIPC, playerInstance } from './player';
import { cleanupStaleMpvSockets, unlinkPidSockets } from './processCleanup';
import { shutdownNativeSpotify } from './spotifyNative';
import { stopLocalAudioAnalysis } from './localAudioAnalysis';
import { setupYTMusicIPC } from './ytmusic';
import { setupProvidersIPC, resolveUniversalStream } from './providers';
import { setupLibraryIPC } from './library';
import { applyLiveLyricsSync, notifyLyricsTrackReady, prefetchLyricsArchive, readLiveLyricsSync, setupLyricsIPC } from './lyrics';
import { setupCanvasIPC } from './canvas';
import { setupScrobbleIPC } from './scrobble';
import { setupSpotifyIPC, getValidSpotifyTokenOrNull } from './spotify';
import { setupYouTubeAuthIPC } from './youtubeAuth';
import { setupSoundCloudAuthIPC } from './soundcloudAuth';
import { setupTagEditorIPC } from './tagEditor';
import { desktopIntegration } from './desktop';
import { setupTogetherIPC, togetherManager } from './together';
import { setupPlaylistsIoIPC } from './playlists_io';
import { MprisService, type MprisTrack } from './mpris';
import { TrayService } from './tray';
import { StatsStore } from './statsStore';
import { ConnectServer } from './connectServer';
import { ConnectPrefetcher } from './connectPrefetch';
import { getMergedRemoteHistory } from './remoteHistory';
import type { ConnectServerStatus, ConnectStatsSongMeta, LivePlaybackPatch, LocalSnapshot, LocalUpdate, RemoteAction, ConnectTrack } from '../shared/connectProtocol';
import {
  applyMprisMirrorState,
  deriveMprisQueueCapabilities,
  repeatToMprisLoopStatus,
  resolveMprisControlDispatch,
  resolveMprisMirrorState,
  type MprisControlCommand,
  type MprisLoopStatus,
  type MprisMirrorSnapshot,
  type MprisPlaybackState,
} from '../shared/mprisMirror';
import {
  cleanupWaybar,
  getWaybarJsonPath,
  setWaybarEnabled,
  updateWaybarPlayback,
  updateWaybarTrack,
} from './waybar';

// Enable smooth Wayland/X11 GPU rendering on Linux (with user fallback setting)
const isMac = process.platform === 'darwin';
if (isMac) {
  // Finder launches the app without the paths configured by the user's shell.
  const executablePaths = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  process.env.PATH = [...new Set([...executablePaths, '/opt/homebrew/bin', '/usr/local/bin'])].join(path.delimiter);
}

const initialSettings = getDb().settings;
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled');
if (process.platform === 'linux') {
  if (
    !app.commandLine.hasSwitch('password-store') &&
    !/\bkde\b/i.test(process.env.XDG_CURRENT_DESKTOP || '')
  ) {
    app.commandLine.appendSwitch('password-store', 'gnome-libsecret');
  }
  app.commandLine.appendSwitch('force-color-profile', 'srgb');
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  app.commandLine.appendSwitch('enable-features', 'WaylandWindowDecorations,VaapiVideoDecodeLinuxGL');
  if (!initialSettings.hardwareAcceleration) {
    app.disableHardwareAcceleration();
    app.commandLine.appendSwitch('disable-gpu');
  }
}

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}
cleanupStaleMpvSockets();

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let closeToTray = true;
let mprisService: MprisService | null = null;
let trayService: TrayService | null = null;
let connectPrefetcher: ConnectPrefetcher | null = null;
let statsStore: StatsStore | null = null;
let connectServer: ConnectServer | null = null;
let latestLocalTrack: MprisTrack | null = null;
let latestLocalPlayback: MprisPlaybackState = { isPlaying: false, positionSec: 0, durationSec: 0 };
let latestLocalMode: { loopStatus: MprisLoopStatus; shuffle: boolean; canGoNext: boolean; canGoPrevious: boolean } = {
  loopStatus: 'None',
  shuffle: false,
  canGoNext: false,
  canGoPrevious: false,
};
let latestConnectStatus: ConnectServerStatus | null = null;
let lastMprisSnapshot: MprisMirrorSnapshot | null = null;
let remoteMprisTick: NodeJS.Timeout | null = null;
const isDev = process.env.NODE_ENV === 'development';

function getCurrentMprisMirrorState(nowMs = Date.now()) {
  const status = latestConnectStatus ?? connectServer?.getStatus() ?? null;
  return resolveMprisMirrorState({
    localDeviceId: status?.deviceId,
    activeDeviceId: status?.activeDeviceId,
    remoteStates: status?.states,
    devices: status?.devices,
    localTrack: latestLocalTrack,
    localPlayback: latestLocalPlayback,
    nowMs,
  });
}

function stopRemoteMprisTick() {
  if (remoteMprisTick) {
    clearInterval(remoteMprisTick);
    remoteMprisTick = null;
  }
}

function syncMprisFromState(nowMs = Date.now()) {
  const next = getCurrentMprisMirrorState(nowMs);
  lastMprisSnapshot = applyMprisMirrorState(mprisService, lastMprisSnapshot, next, nowMs);
  if (next.mode === 'remote' && next.remoteState) {
    const loopStatus = repeatToMprisLoopStatus(next.remoteState.repeatMode);
    const caps = deriveMprisQueueCapabilities(
      next.remoteState.queue?.length ?? 0,
      next.remoteState.currentIndex ?? 0,
      next.remoteState.repeatMode
    );
    mprisService?.updatePlaybackMode(loopStatus, Boolean(next.remoteState.shuffle));
    mprisService?.updateQueueCapabilities(caps.canGoNext, caps.canGoPrevious);
  } else {
    mprisService?.updatePlaybackMode(latestLocalMode.loopStatus, latestLocalMode.shuffle);
    mprisService?.updateQueueCapabilities(latestLocalMode.canGoNext, latestLocalMode.canGoPrevious);
  }
  if (next.mode === 'remote' && next.isPlaying) {
    if (!remoteMprisTick) {
      remoteMprisTick = setInterval(() => {
        syncMprisFromState();
      }, 1000);
    }
  } else {
    stopRemoteMprisTick();
  }
}

function dispatchMprisControl(command: MprisControlCommand) {
  const nowMs = Date.now();
  const state = getCurrentMprisMirrorState(nowMs);
  const dispatch = resolveMprisControlDispatch(state, command, nowMs);
  if (dispatch.target === 'remote') {
    connectServer?.sendCommandFromDesktop(dispatch.deviceId, dispatch.action, dispatch.value);
    return;
  }
  sendRemoteCommand(dispatch.command, dispatch.value);
}

function sendRemoteCommand(type: string, value?: unknown) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('player:remoteCommand', { type, value });
  }
}

function toggleMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createWindow();
    return;
  }
  if (mainWindow.isVisible()) {
    mainWindow.hide();
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}

let cachedIconPath: string | null = null;
function resolveIconPath(): string {
  if (cachedIconPath) return cachedIconPath;
  const candidates = [
    path.join(__dirname, '../../assets/icon.png'),
    path.join(process.resourcesPath, 'assets/icon.png'),
    path.join(app.getAppPath(), 'assets/icon.png'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedIconPath = candidate;
      return candidate;
    }
  }
  return '';
}

function isSafeExternalUrl(raw: string): boolean {
  if (typeof raw !== 'string') return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function createWindow(): void {
  const iconPath = resolveIconPath();

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 620,
    minHeight: 600,
    show: true,
    frame: isMac,
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    transparent: process.platform === 'linux',
    backgroundColor: process.platform === 'linux' ? '#00000000' : '#141218',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false, // Required for streaming audio & video canvas URLs
    },
    icon: iconPath || undefined,
  });

  let shown = false;
  const showWindow = () => {
    if (!shown && mainWindow && !mainWindow.isDestroyed()) {
      shown = true;
      mainWindow.show();
    }
  };

  mainWindow.once('ready-to-show', showWindow);
  setTimeout(showWindow, 150);

  mainWindow.webContents.on('will-navigate', (e) => {
    e.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`Renderer failed to load: [${code}] ${desc} at ${url}`);
  });
  mainWindow.on('close', (e) => {
    if (!isQuitting && (isMac || (closeToTray && trayService?.isActive()) || getDb().settings.closeToTray)) {
      e.preventDefault();
      mainWindow?.hide();
    }
  });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173').catch(() => {
      mainWindow?.loadFile(path.join(__dirname, '../renderer/index.html'));
    });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (!mainWindow.isVisible()) mainWindow.show();
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

process.on('uncaughtException', (err) => {
  console.error('ArchiveTune Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('ArchiveTune Unhandled Rejection:', reason);
});

app.whenReady().then(async () => {
  if (await relaunchUpdatedTarball()) return;
  setupDesktopUpdater(() => mainWindow, version);
  createWindow();

  const iconPath = resolveIconPath();

  mprisService = new MprisService({
    onPlay: () => dispatchMprisControl({ type: 'play' }),
    onPause: () => dispatchMprisControl({ type: 'pause' }),
    onPlayPause: () => dispatchMprisControl({ type: 'playPause' }),
    onStop: () => dispatchMprisControl({ type: 'stop' }),
    onNext: () => dispatchMprisControl({ type: 'next' }),
    onPrevious: () => dispatchMprisControl({ type: 'previous' }),
    onSeek: (offset) => dispatchMprisControl({ type: 'seekRelative', offsetSeconds: offset }),
    onSetPosition: (pos) => dispatchMprisControl({ type: 'setPosition', positionSeconds: pos }),
    onSetVolume: (vol) => dispatchMprisControl({ type: 'setVolume', volume: vol }),
    onSetLoopStatus: (loopStatus) => dispatchMprisControl({ type: 'setLoopStatus', loopStatus }),
    onSetShuffle: (shuffle) => dispatchMprisControl({ type: 'setShuffle', shuffle }),
    onRaise: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    },
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });
  if (getDb().settings.mprisEnabled !== false) {
    mprisService.start();
  }
  setMprisEnabledChangedHook((enabled) => {
    if (enabled) mprisService?.start();
    else mprisService?.stop();
  });

  trayService = new TrayService(iconPath, {
    onToggleWindow: () => toggleMainWindow(),
    onPlayPause: () => sendRemoteCommand('playPause'),
    onNext: () => sendRemoteCommand('next'),
    onPrevious: () => sendRemoteCommand('previous'),
    onSleepTimer: (val) => sendRemoteCommand('sleepTimer', val),
    onQuit: () => {
      isQuitting = true;
      app.quit();
    },
  });
  trayService.start();

  // Register all IPC subsystems
  setupDatabaseIPC(track => { void prefetchLyricsArchive(track).catch(() => {}); });
  setupPlayerIPC(mainWindow ?? undefined, {
    onTrackStart: (meta) => {
      const track = {
        id: meta.id || 'unknown',
        title: meta.title || 'Unknown Title',
        artist: meta.artist || 'Unknown Artist',
        album: meta.album,
        thumbnail: meta.thumbnail,
        duration: meta.duration || 0,
      };
      const status = playerInstance.getStatus();
      latestLocalTrack = track;
      latestLocalPlayback = { isPlaying: status.isPlaying, positionSec: status.position, durationSec: track.duration };
      syncMprisFromState();
      updateWaybarTrack(track);
      trayService?.updateTrack(track, status.isPlaying);
      notifyLyricsTrackReady(meta.id);
    },
    onTrackStop: () => {
      latestLocalTrack = null;
      latestLocalPlayback = { isPlaying: false, positionSec: 0, durationSec: 0 };
      syncMprisFromState();
      trayService?.updateTrack(null, false);
      updateWaybarTrack(null);
      notifyLyricsTrackReady();
    },
    onProgressUpdate: (info) => {
      latestLocalPlayback = {
        isPlaying: info.isPlaying,
        positionSec: info.position,
        durationSec: info.duration,
      };
      if (latestLocalTrack && info.duration > 0 && latestLocalTrack.duration !== info.duration) {
        latestLocalTrack = { ...latestLocalTrack, duration: info.duration };
      }
      syncMprisFromState();
      updateWaybarPlayback(info.isPlaying, info.position, info.duration, getDb().settings.lyricsOffset);
      trayService?.updatePlayback(info.isPlaying);
    },
    onSeek: (seconds) => {
      latestLocalPlayback = { ...latestLocalPlayback, positionSec: seconds };
      if (getCurrentMprisMirrorState().mode === 'local') {
        mprisService?.emitSeeked(seconds);
      }
    },
    onVolumeChange: (vol) => {
      if (getCurrentMprisMirrorState().mode === 'local') {
        mprisService?.updateVolume(vol);
      }
    },
  });
  setupYTMusicIPC();
  setupProvidersIPC();
  setupLibraryIPC();
  let liveTrackId: string | undefined;
  let globalLyricsOffset: number | undefined;
  setupLyricsIPC(payload => {
    if (payload.trackId !== liveTrackId || !connectServer?.isDesktopActive()) return;
    connectServer?.updateDesktopLiveSync({
      lyrics: {
        trackId: payload.trackId, offsetMs: payload.offsetMs + getDb().settings.lyricsOffset,
        tempoRatio: payload.tempoRatio, tempoMode: payload.alignmentSource,
      },
    });
  });
  setupCanvasIPC(getValidSpotifyTokenOrNull);
  setupScrobbleIPC();
  setupSpotifyIPC();
  setupYouTubeAuthIPC();
  setupSoundCloudAuthIPC();
  setupTagEditorIPC();
  setupTogetherIPC(mainWindow ?? undefined);
  setupPlaylistsIoIPC(mainWindow ?? undefined);

  if (mainWindow) {
    desktopIntegration.init(mainWindow);
    desktopIntegration.setupIPC();
    setGlobalHotkeysChangedHook(() => desktopIntegration.refreshGlobalShortcuts());
  }

  void hydrateHeavyStateAsync()
    .then((state) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('db:hydrated', state);
      }
    })
    .catch(() => {});

  // ArchiveTune Connect & Unified Listening Stats
  const userDataDir = app.getPath('userData');
  statsStore = new StatsStore(userDataDir, 'desktop');
  connectServer = new ConnectServer(userDataDir, statsStore, {
    onStatusChange: (status) => {
      latestConnectStatus = status;
      syncMprisFromState();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('connect:statusChanged', status);
      }
    },
    onStatsUpdated: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('connect:statsUpdated');
      }
    },
    onRemoteCommand: (cmd) => {
      switch (cmd.action) {
        case 'play':
          sendRemoteCommand('play');
          break;
        case 'pause':
          sendRemoteCommand('pause');
          break;
        case 'toggle_play':
          sendRemoteCommand('playPause');
          break;
        case 'next':
          sendRemoteCommand('next');
          break;
        case 'previous':
          sendRemoteCommand('previous');
          break;
        case 'seek':
          if (typeof cmd.value === 'number') {
            sendRemoteCommand('setPosition', cmd.value / 1000);
          }
          break;
        case 'set_volume':
          if (typeof cmd.value === 'number') {
            sendRemoteCommand('setVolume', cmd.value);
          }
          break;
        case 'set_repeat':
          sendRemoteCommand('setRepeat', cmd.value);
          break;
        case 'set_shuffle':
          sendRemoteCommand('setShuffle', cmd.value);
          break;
        case 'jump_to_index':
          sendRemoteCommand('jumpToIndex', cmd.value);
          break;
        case 'add_to_queue':
          sendRemoteCommand('addToQueue', cmd.track);
          break;
        case 'play_next':
          sendRemoteCommand('playNext', cmd.track);
          break;
      }
    },
    onPauseForHandoff: (msg) => {
      sendRemoteCommand('pauseForHandoff', msg);
    },
    localCopy: async (track, expected) => {
      // Only open indexed paths. Peers can supply metadata and a digest, never a path.
      for (const candidate of ensureHeavyStateLoadedSync().localTracks) {
        if (candidate.source !== 'local' || !candidate.path || !path.isAbsolute(candidate.path)) continue;
        if (candidate.id !== track.id && (!expected || candidate.title.toLowerCase() !== track.title.toLowerCase())) continue;
        try {
          const digest = createHash('sha256');
          for await (const chunk of fs.createReadStream(candidate.path)) digest.update(chunk);
          const hash = digest.digest('hex');
          if (!expected || hash === expected.toLowerCase()) return { id: candidate.id, hash };
        } catch {
          // A library entry can disappear between scanning and playback.
        }
      }
      return undefined;
    },
    onAssumePlayback: (msg) => {
      sendRemoteCommand('assumePlayback', msg);
    },
    onLiveSync: ({ patch, revision }) => {
      if (patch.lyrics) applyLiveLyricsSync(patch.lyrics);
      sendRemoteCommand('connectLiveSync', { patch, revision });
    },
    onRemotePlaybackState: (remoteStates, desktopState) => {
      connectPrefetcher?.onPlaybackSnapshot(remoteStates, desktopState);
    },
  });
  connectPrefetcher = new ConnectPrefetcher({
    resolveStream: (track, signal) =>
      resolveUniversalStream(track, undefined, [], { priority: 'prebuffer', signal }),
  });
  connectServer.start().catch((err) => {
    console.error('[ConnectServer] Failed to start:', err);
  });

  ipcMain.handle('connect:getStatus', () => connectServer?.getStatus() ?? null);
  ipcMain.handle('connect:updateSettings', (_e, patch) => connectServer?.updateSettings(patch ?? {}));
  ipcMain.handle('connect:regeneratePin', () => connectServer?.regeneratePin() ?? null);
  ipcMain.handle('connect:unpairDevice', (_e, deviceId: string) => {
    connectServer?.unpairDevice(deviceId);
    return { ok: true };
  });
  let localState: LocalSnapshot | undefined;
  let localRevision = -1;
  ipcMain.handle(
    'connect:updateLocalState',
    (_e, { revision, ...update }: LocalUpdate) => {
      if ('queue' in update) {
        localState = update;
        localRevision = revision;
      } else {
        if (!localState || revision !== localRevision) return false;
        localState = { ...localState, positionMs: update.positionMs, updatedAtMs: update.updatedAtMs };
      }
      const state = localState;
      connectServer?.updateDesktopState(state);
      const id = connectServer?.isDesktopActive() ? state.currentTrack?.id : undefined;
      const offset = getDb().settings.lyricsOffset;
      if (id && (id !== liveTrackId || offset !== globalLyricsOffset)) {
        connectServer?.updateDesktopLiveSync({ lyrics: readLiveLyricsSync(id) });
      }
      liveTrackId = id;
      globalLyricsOffset = offset;
      return true;
    }
  );
  ipcMain.on('connect:updateLiveSync', (_e, patch: LivePlaybackPatch) => connectServer?.updateDesktopLiveSync(patch));
  ipcMain.on(
    'desktop:updatePlaybackMode',
    (_e, mode: { shuffle?: boolean; repeat?: string; queueLength?: number; queueIndex?: number }) => {
      const loopStatus = repeatToMprisLoopStatus(mode?.repeat);
      const shuffle = Boolean(mode?.shuffle);
      const queueCaps =
        typeof mode?.queueLength === 'number' && typeof mode?.queueIndex === 'number'
          ? deriveMprisQueueCapabilities(mode.queueLength, mode.queueIndex, mode.repeat)
          : { canGoNext: latestLocalMode.canGoNext, canGoPrevious: latestLocalMode.canGoPrevious };
      latestLocalMode = {
        loopStatus,
        shuffle,
        canGoNext: queueCaps.canGoNext,
        canGoPrevious: queueCaps.canGoPrevious,
      };
      if (getCurrentMprisMirrorState().mode === 'local') {
        mprisService?.updatePlaybackMode(loopStatus, shuffle);
        mprisService?.updateQueueCapabilities(queueCaps.canGoNext, queueCaps.canGoPrevious);
      }
    }
  );
  ipcMain.handle(
    'connect:sendCommand',
    (_e, targetDeviceId: string, action: RemoteAction, value?: unknown, track?: ConnectTrack | null) =>
      connectServer?.sendCommandFromDesktop(
        targetDeviceId,
        action,
        value as number | boolean | string | null | undefined,
        track
      ) ?? { ok: false, error: 'NOT_READY' }
  );
  ipcMain.handle(
    'connect:transferPlayback',
    (_e, targetDeviceId: string, playImmediately = true) =>
      connectServer?.awaitDesktopTransfer(targetDeviceId, playImmediately) ?? {
        ok: false,
        error: 'NOT_READY',
      }
  );
  ipcMain.handle('connect:syncStatsHint', async () => {
    connectServer?.sendStatsSyncHint();
    await getMergedRemoteHistory(true).catch(() => []);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('connect:statsUpdated');
    }
    return { ok: true };
  });

  ipcMain.handle(
    'stats:recordEvent',
    (
      _e,
      input: {
        eventUuid: string;
        songId: string;
        timestampMs: number;
        playTimeMs: number;
        songMeta: ConnectStatsSongMeta;
      }
    ) => {
      const res = statsStore?.recordLocalEvent(input) ?? { accepted: false, updated: false };
      if ((res.accepted || res.updated) && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('connect:statsUpdated');
      }
      return res;
    }
  );
  ipcMain.handle('stats:getSummary', async () => {
    if (!statsStore) return null;
    const remoteItems = await getMergedRemoteHistory().catch(() => []);
    return statsStore.getUnifiedSummary(connectServer?.getDeviceLookup(), remoteItems);
  });

  // Desktop integration IPC
  ipcMain.handle('desktop:setCloseToTray', (_e, enabled: boolean) => {
    closeToTray = Boolean(enabled);
    return { ok: true };
  });
  ipcMain.handle('desktop:setWaybarExport', (_e, enabled: boolean) => {
    setWaybarEnabled(Boolean(enabled));
    return { ok: true };
  });
  ipcMain.handle('desktop:getWaybarPath', () => getWaybarJsonPath());

  // Window control handlers
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });
  ipcMain.on('window:close', () => {
    if (isMac || getDb().settings.closeToTray) {
      mainWindow?.hide();
    } else {
      isQuitting = true;
      mainWindow?.close();
    }
  });

  ipcMain.handle('dialog:openDirectory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
    });
    return result.filePaths[0] ?? null;
  });

  ipcMain.handle('dialog:openFiles', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openFile', 'multiSelections'],
      filters: [
        {
          name: 'Audio',
          extensions: ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus', 'wma'],
        },
      ],
    });
    return result.filePaths;
  });

  ipcMain.on('shell:openExternal', (_event, url: string) => {
    if (isSafeExternalUrl(url)) {
      void shell.openExternal(url);
    }
  });

  app.on('activate', () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) mainWindow.show();
  });
});

let flushed = false;
let flushing = false;
let signalShuttingDown = false;

function cleanupBeforeExit(): void {
  stopLocalAudioAnalysis();
  stopRemoteMprisTick();
  connectPrefetcher?.dispose();
  connectServer?.stop();
  statsStore?.flush();
  mprisService?.stop();
  trayService?.destroy();
  cleanupWaybar();
  playerInstance.shutdown();
  shutdownNativeSpotify();
  togetherManager.leaveRoom();
  desktopIntegration.destroy();
}

function forceCleanupOnExit(): void {
  playerInstance.forceKillAll();
  shutdownNativeSpotify();
  unlinkPidSockets(process.pid);
}

function handleTerminationSignal(): void {
  if (signalShuttingDown) {
    forceCleanupOnExit();
    app.exit(0);
    return;
  }
  signalShuttingDown = true;
  isQuitting = true;
  cleanupBeforeExit();
  try {
    if (app.isReady()) globalShortcut.unregisterAll();
  } catch { /* ignore */ }

  const waitForChildren = new Promise<void>(resolve => {
    if (!playerInstance.hasRunningChildren()) {
      resolve();
      return;
    }
    const started = Date.now();
    const check = setInterval(() => {
      if (!playerInstance.hasRunningChildren() || Date.now() - started >= 250) {
        clearInterval(check);
        resolve();
      }
    }, 20);
    check.unref();
  });

  const flushWithTimeout = Promise.race([
    flushDb(),
    new Promise<void>(resolve => {
      const t = setTimeout(resolve, 1000);
      t.unref();
    }),
  ]);

  void Promise.allSettled([flushWithTimeout, waitForChildren]).finally(() => {
    forceCleanupOnExit();
    app.exit(0);
  });
}

for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  process.on(sig, () => handleTerminationSignal());
}

process.on('exit', () => {
  forceCleanupOnExit();
});

app.on('before-quit', () => {
  if (isQuitting && flushing) return;
  isQuitting = true;
  cleanupBeforeExit();
});

app.on('will-quit', event => {
  if (flushed) return;
  event.preventDefault();
  if (flushing) return;
  flushing = true;
  cleanupBeforeExit();
  globalShortcut.unregisterAll();
  void flushDb().finally(() => {
    flushed = true;
    app.quit();
  });
});

app.on('window-all-closed', () => {
  if (closeToTray && trayService?.isActive() && !isQuitting) {
    return;
  }
  if (!isQuitting) saveDbImmediate();
  playerInstance.shutdown();
  shutdownNativeSpotify();
  togetherManager.leaveRoom();
  desktopIntegration.destroy();
  if (process.platform !== 'darwin') app.quit();
});
