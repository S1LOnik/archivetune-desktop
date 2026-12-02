import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { setupPlayerIPC } from './player';
import { setupYTMusicIPC } from './ytmusic';
import { setupLibraryIPC } from './library';
import { setupLyricsIPC } from './lyrics';
import { setupScrobbleIPC } from './scrobble';
import { setupSpotifyIPC } from './spotify';

// Ensure rock-solid stability and instant cold-boot across all Linux drivers (Intel/AMD/Nvidia).
if (process.platform === 'linux') {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer', 'false');
  app.commandLine.appendSwitch('ozone-platform-hint', 'auto');
  app.commandLine.appendSwitch('enable-features', 'WaylandWindowDecorations');
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

// Single instance lock to prevent duplicate conflicting instances
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  process.exit(0);
}

let mainWindow: BrowserWindow | null = null;
let cleanupPlayback = () => {};
let cancelSearch = () => {};
const isDev = process.env.NODE_ENV === 'development';

function cleanupRenderer() {
  cancelSearch();
  cleanupPlayback();
}

let cachedIconPath: string | null = null;
function resolveIconPath(): string {
  if (cachedIconPath) return cachedIconPath;
  const candidates = [
    path.join(__dirname, '../../assets/icon.png'),
    path.join(process.resourcesPath, 'assets/icon.png'),
    path.join(app.getAppPath(), 'assets/icon.png'),
    '/home/hariom_joshi/.local/share/icons/hicolor/256x256/apps/archivetune.png',
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      cachedIconPath = candidate;
      return candidate;
    }
  }
  return '';
}

function createWindow() {
  const iconPath = resolveIconPath();

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: true,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: '#141218',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
    icon: iconPath || undefined,
  });
  mainWindow = win;

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`Renderer failed to load: [${code}] ${desc} at ${url}`);
  });
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) cleanupRenderer();
  });
  win.webContents.on('render-process-gone', cleanupRenderer);
  win.on('closed', () => {
    mainWindow = null;
    cleanupRenderer();
  });

  const loadFile = () => win.loadFile(path.join(__dirname, '../renderer/index.html'));
  const load = isDev ? win.loadURL('http://localhost:5173').catch(() => {
    if (!win.isDestroyed()) return loadFile();
  }) : loadFile();
  void load.catch((error) => {
    if (!win.isDestroyed()) console.error('Could not open ArchiveTune:', error);
  });
}

function showMainWindow() {
  const win = mainWindow;
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.show();
  win.focus();
}

app.on('second-instance', showMainWindow);

// Crash resilience
app.on('child-process-gone', (_event, details) => {
  console.warn('Child process gone:', details.type, details.reason);
});

process.on('uncaughtException', (err) => {
  console.error('ArchiveTune Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
  console.error('ArchiveTune Unhandled Rejection:', reason);
});

app.whenReady().then(() => {
  // Register all IPC handlers
  cleanupPlayback = setupPlayerIPC(() => mainWindow?.webContents);
  cancelSearch = setupYTMusicIPC(() => mainWindow?.webContents);
  setupLibraryIPC();
  setupLyricsIPC();
  setupScrobbleIPC();
  setupSpotifyIPC();

  // Window control handlers
  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });
  ipcMain.on('window:close', () => mainWindow?.close());

  // File pickers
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
        { name: 'Audio', extensions: ['mp3', 'flac', 'wav', 'ogg', 'm4a', 'aac', 'opus', 'wma'] },
      ],
    });
    return result.filePaths;
  });

  // Open external URL in default browser
  ipcMain.on('shell:openExternal', (_event, url: string) => {
    const target = URL.canParse(url) ? new URL(url) : null;
    if (target && (target.protocol === 'https:' || target.protocol === 'http:')) {
      void shell.openExternal(target.href).catch((error) => console.error('Could not open link:', error));
    }
  });

  app.on('activate', () => {
    if (!mainWindow) createWindow();
    else showMainWindow();
  });
  createWindow();
});

app.on('before-quit', cleanupRenderer);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
