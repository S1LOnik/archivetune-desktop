import { app, BrowserWindow, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  DESKTOP_LATEST_RELEASE_API,
  DESKTOP_REPOSITORY_URL,
  type UpdateState,
} from '../shared/desktopUpdater';
import { compareVersions, parseDesktopRelease, selectLinuxAsset, type DesktopRelease } from './desktopReleases';
import { buildCheckoutUpdate, findInstalledTarball, installAppImage, installTarball } from './desktopUpdateInstall';

export async function relaunchUpdatedTarball() {
  if (process.platform !== 'linux' || !app.isPackaged || process.env.APPIMAGE) return false;
  const executable = await findInstalledTarball(app.getPath('userData'), app.getVersion());
  if (!executable) return false;
  app.relaunch({ execPath: executable, args: process.argv.slice(1) });
  app.quit();
  return true;
}

export function setupDesktopUpdater(mainWindow: () => BrowserWindow | null, manifestVersion: string) {
  const gitRoot = path.resolve(__dirname, '../..');
  const gitCheckout = !app.isPackaged && existsSync(path.join(gitRoot, '.git'));
  const linuxPackage = process.platform === 'linux' && app.isPackaged;
  const appImage = linuxPackage ? process.env.APPIMAGE : undefined;
  const format = appImage ? 'AppImage' : 'tar.gz';
  // Electron falls back to its own version when launched with the legacy JS entry point.
  const electronVersion = app.getVersion();
  const currentVersion = process.defaultApp && (!electronVersion || electronVersion === process.versions.electron)
    ? manifestVersion
    : electronVersion;
  const userAgent = `ArchiveTune-Desktop/${currentVersion} (${DESKTOP_REPOSITORY_URL})`;
  let latest: DesktopRelease | null = null;
  let restartExecutable: string | undefined;
  let state: UpdateState = {
    currentVersion, release: null, available: false, canInstall: false, phase: 'idle',
  };

  function publish(patch: Partial<UpdateState>) {
    state = { ...state, ...patch };
    const window = mainWindow();
    if (window && !window.isDestroyed()) window.webContents.send('updater:state', state);
  }

  async function check() {
    if (state.phase === 'checking' || state.phase === 'installing' || state.phase === 'ready') return;
    latest = null;
    publish({ phase: 'checking', available: false, canInstall: false, message: undefined, progress: undefined });
    try {
      const response = await fetch(DESKTOP_LATEST_RELEASE_API, {
        headers: {
          'User-Agent': userAgent,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
        redirect: 'error',
        signal: AbortSignal.timeout(12_000),
      });
      if (response.status === 404) throw new Error('GitHub не нашёл опубликованный релиз ArchiveTune Desktop.');
      if (response.status === 429 || (response.status === 403 && response.headers.get('x-ratelimit-remaining') === '0')) {
        throw new Error('Достигнут лимит запросов GitHub. Повторите проверку позже.');
      }
      if (!response.ok) throw new Error(`GitHub вернул ошибку HTTP ${response.status}.`);
      latest = parseDesktopRelease(await response.json());
      const { version, title, notes, url } = latest;
      const available = compareVersions(version, currentVersion) > 0;
      const asset = linuxPackage && selectLinuxAsset(latest, process.arch, format);
      publish({ phase: 'checked', available, canInstall: available && (gitCheckout || Boolean(asset)),
        release: { version, title, notes, url } });
    } catch (error) {
      const message = error instanceof Error && error.name === 'TimeoutError'
        ? 'GitHub не ответил вовремя. Повторите проверку.'
        : error instanceof TypeError ? 'Не удалось подключиться к GitHub. Проверьте подключение к интернету.'
          : error instanceof Error ? error.message : String(error);
      publish({ phase: 'error', message });
    }
  }

  async function install() {
    if ((state.phase !== 'checked' && state.phase !== 'error') || !state.canInstall || !latest) return;
    const release = latest;
    publish({ phase: 'installing', message: undefined, progress: undefined });
    const report = (message: string, progress?: number) => publish({ message, progress });
    try {
      if (gitCheckout) {
        await buildCheckoutUpdate(gitRoot, release, report);
      } else {
        const asset = selectLinuxAsset(release, process.arch, format);
        if (!asset) throw new Error('Для этой установки нет подходящего файла релиза.');
        restartExecutable = appImage
          ? await installAppImage(await realpath(appImage), asset, userAgent, report)
          : await installTarball(app.getPath('userData'), release.version, asset, userAgent, report);
      }
      publish({ phase: 'ready', message: 'Обновление готово. Перезапустите ArchiveTune.', progress: undefined });
    } catch (error) {
      console.error('Desktop update failed:', error);
      const detail = error instanceof Error ? error.message.trim() : String(error);
      publish({ phase: 'error', message: detail.split('\n').slice(-5).join('\n').slice(0, 750), progress: undefined });
    }
  }

  function authorize(event: IpcMainInvokeEvent) {
    const contents = mainWindow()?.webContents;
    if (!contents || event.sender !== contents || event.senderFrame !== contents.mainFrame) {
      throw new Error('Updates can only be managed from the main ArchiveTune window.');
    }
  }

  ipcMain.handle('updater:getState', event => {
    authorize(event);
    return state;
  });
  ipcMain.handle('updater:check', event => {
    authorize(event);
    return check();
  });
  ipcMain.handle('updater:install', event => {
    authorize(event);
    return install();
  });
  ipcMain.handle('updater:restart', event => {
    authorize(event);
    if (state.phase !== 'ready') return;
    if (restartExecutable) {
      app.relaunch({ execPath: restartExecutable, args: process.argv.slice(1) });
    } else {
      app.relaunch();
    }
    app.quit();
  });

  void check();
}
