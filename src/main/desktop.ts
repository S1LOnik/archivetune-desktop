/**
 * desktop.ts — Native Desktop Integration:
 * 1) Linux MPRIS2 D-Bus (`mpris-service`) for KDE Plasma / GNOME / Lockscreen Media Widget
 * 2) ListenBrainz Scrobbler (`submit-listens`)
 * 3) Discord Rich Presence over Local IPC Socket
 * 4) Global Media Keys + Tray + Close-to-Tray
 * 5) Optional Local HTTP Status/Control API (`127.0.0.1:26538`)
 */

import { app, BrowserWindow, globalShortcut, ipcMain, nativeImage } from 'electron';
import net from 'net';
import http from 'http';
import https from 'https';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { getDb, updateSettings } from './db';
import { toElectronAccelerator } from '../shared/hotkeys';
import { getWaybarStateSnapshot, markWaybarLyricsRequested, updateWaybarLyricsSnapshot } from './waybar';
import { readWallpaperPalette, WallpaperThemeWatcher } from './wallpaperTheme';

const DISCORD_CLIENT_ID = '1219655712830816306';

interface TrackPresenceInfo {
  id?: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  duration: number;
  position: number;
  isPlaying: boolean;
  source?: string;
  qualityLabel?: string;
}

class DiscordRpcClient {
  private socket: net.Socket | null = null;
  private handshakeDone = false;
  private lastConnectAttempt = 0;
  private connectBackoffMs = 1500;

  private encodePacket(op: number, payload: unknown): Buffer {
    const json = Buffer.from(JSON.stringify(payload), 'utf-8');
    const buf = Buffer.alloc(8 + json.length);
    buf.writeInt32LE(op, 0);
    buf.writeInt32LE(json.length, 4);
    json.copy(buf, 8);
    return buf;
  }

  private findIpcSocketPath(): string | null {
    if (process.platform === 'win32') return '\\\\.\\pipe\\discord-ipc-0';
    const xdg = process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`;
    const candidates = [
      path.join(xdg, 'discord-ipc-0'),
      path.join(xdg, 'app/com.discordapp.Discord/discord-ipc-0'),
      '/tmp/discord-ipc-0',
    ];
    for (const p of candidates) if (fs.existsSync(p)) return p;
    return null;
  }

  public connect(): void {
    if (this.socket && !this.socket.destroyed) return;
    const now = Date.now();
    if (now - this.lastConnectAttempt < this.connectBackoffMs) return;
    this.lastConnectAttempt = now;

    const sockPath = this.findIpcSocketPath();
    if (!sockPath) return;
    try {
      this.socket = net.createConnection(sockPath, () => {
        this.connectBackoffMs = 1500;
        this.socket?.write(this.encodePacket(0, { v: 1, client_id: DISCORD_CLIENT_ID }));
      });
      this.socket.on('data', () => { this.handshakeDone = true; });
      this.socket.on('error', () => {
        this.connectBackoffMs = Math.min(30000, this.connectBackoffMs * 2);
        this.disconnect();
      });
      this.socket.on('close', () => {
        this.handshakeDone = false;
        this.socket = null;
      });
    } catch {
      this.connectBackoffMs = Math.min(30000, this.connectBackoffMs * 2);
    }
  }

  public updateActivity(info: TrackPresenceInfo): void {
    if (!getDb().settings.discordRpc) return;
    if (!this.socket || this.socket.destroyed) {
      this.connect();
      return;
    }
    if (!this.handshakeDone) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const activity: Record<string, any> = {
      details: `${info.title}`.slice(0, 128),
      state: `by ${info.artist}${info.qualityLabel ? ` • ${info.qualityLabel}` : ''}`.slice(0, 128),
      type: 2,
      assets: {
        large_image: info.thumbnail || 'archivetune_logo',
        large_text: info.album || 'ArchiveTune Desktop',
        small_image: info.isPlaying ? 'play_icon' : 'pause_icon',
        small_text: info.isPlaying ? 'Listening' : 'Paused',
      },
    };
    if (info.isPlaying && info.duration > 0) {
      activity.timestamps = {
        start: Math.floor(nowSec - info.position),
        end: Math.floor(nowSec - info.position + info.duration),
      };
    }
    try {
      this.socket.write(this.encodePacket(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity }, nonce: `${Date.now()}` }));
    } catch { /* ignore */ }
  }

  public disconnect(): void {
    try { this.socket?.destroy(); } catch { /* ignore */ }
    this.socket = null;
    this.handshakeDone = false;
  }
}

function submitListenBrainz(listenType: 'playing_now' | 'single', info: TrackPresenceInfo): void {
  const settings = getDb().settings;
  if (!settings.listenBrainzEnabled || !settings.listenBrainzToken?.trim()) return;

  const payload = {
    listen_type: listenType,
    payload: [
      {
        ...(listenType === 'single' ? { listened_at: Math.floor(Date.now() / 1000) } : {}),
        track_metadata: {
          artist_name: info.artist,
          track_name: info.title,
          release_name: info.album || undefined,
          additional_info: {
            media_player: 'ArchiveTune Desktop V2',
            duration: Math.round(info.duration || 0),
          },
        },
      },
    ],
  };

  const bodyStr = JSON.stringify(payload);
  const req = https.request(
    'https://api.listenbrainz.org/1/submit-listens',
    {
      method: 'POST',
      headers: {
        Authorization: `Token ${settings.listenBrainzToken.trim()}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(bodyStr),
      },
    },
    (res) => res.resume()
  );
  req.on('error', () => {});
  req.write(bodyStr);
  req.end();
}

async function readArtworkThumbnail(urlOrPath: string): Promise<string | null> {
  if (!urlOrPath) return null;
  try {
    let image: Electron.NativeImage;
    if (/^https?:\/\//.test(urlOrPath)) {
      const response = await fetch(urlOrPath, {
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) ArchiveTune/2.0' },
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return null;
      image = nativeImage.createFromBuffer(Buffer.from(await response.arrayBuffer()));
    } else {
      const file = urlOrPath.startsWith('file://') ? fileURLToPath(urlOrPath) : urlOrPath;
      image = nativeImage.createFromBuffer(await fs.promises.readFile(file));
    }
    if (image.isEmpty()) return null;
    return image.resize({ width: 128, height: 128, quality: 'good' }).toDataURL();
  } catch {
    return null;
  }
}

export class DesktopIntegration {
  private mainWindow: BrowserWindow | null = null;
  private discord = new DiscordRpcClient();
  private mprisPlayer: any = null;
  private localApiServer: http.Server | null = null;
  private lastPresence: TrackPresenceInfo | null = null;
  private lyricsTrackId = '';
  private lyricsLrc = '';
  private wallpaperWatcher: WallpaperThemeWatcher | null = null;
  private registeredAccelerators: string[] = [];

  public init(win: BrowserWindow): void {
    this.mainWindow = win;
    this.refreshGlobalShortcuts();
    this.setupMpris();
    this.setupWallpaperWatcher();
    if (getDb().settings.discordRpc) this.discord.connect();
    if (getDb().settings.localApiEnabled) this.startLocalApiServer();
  }

  private setupWallpaperWatcher(): void {
    this.wallpaperWatcher?.destroy();
    this.wallpaperWatcher = new WallpaperThemeWatcher({
      onChange: (palette) => {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.webContents.send('desktop:wallpaperThemeChanged', palette);
        }
      },
    });
    this.wallpaperWatcher.start();
  }

  private setupMpris(): void {
    if (process.platform !== 'linux' || !getDb().settings.mprisEnabled) return;
    try {
      const MprisPlayer = require('mpris-service');
      this.mprisPlayer = MprisPlayer({
        name: 'archivetune',
        identity: 'ArchiveTune Desktop',
        desktopEntry: 'archivetune-desktop',
        supportedInterfaces: ['player'],
        supportedUriSchemes: ['file', 'https'],
        supportedMimeTypes: ['audio/mpeg', 'audio/flac', 'audio/ogg', 'audio/mp4'],
      });
      // dbus-next reports connection failures asynchronously, after construction.
      const player = this.mprisPlayer;
      player.on('error', (err: Error) => {
        if (this.mprisPlayer !== player) return;
        this.mprisPlayer = null;
        console.warn('[MPRIS] Session bus unavailable. Desktop media controls disabled.', err.message);
      });
      this.mprisPlayer.on('playpause', () => this.mainWindow?.webContents.send('shortcut:media', 'playPause'));
      this.mprisPlayer.canSeek = true;
      this.mprisPlayer.on('play', () => this.mainWindow?.webContents.send('shortcut:media', 'play'));
      this.mprisPlayer.on('seek', (offset: number) => this.mainWindow?.webContents.send('shortcut:seek', { offset: offset / 1e6 }));
      this.mprisPlayer.on('position', (event: { trackId: string; position: number }) => {
        if (event.trackId === this.mprisPlayer.metadata?.['mpris:trackid']) this.mainWindow?.webContents.send('shortcut:seek', { position: event.position / 1e6 });
      });
      this.mprisPlayer.on('pause', () => this.mainWindow?.webContents.send('shortcut:media', 'pause'));
      this.mprisPlayer.on('next', () => this.mainWindow?.webContents.send('shortcut:media', 'next'));
      this.mprisPlayer.on('previous', () => this.mainWindow?.webContents.send('shortcut:media', 'prev'));
      this.mprisPlayer.on('shuffle', (shuffle: boolean) => this.mainWindow?.webContents.send('desktop:playbackMode', { shuffle }));
      this.mprisPlayer.on('loopStatus', (loopStatus: string) => this.mainWindow?.webContents.send('desktop:playbackMode', { repeat: loopStatus === 'Track' ? 'one' : loopStatus === 'Playlist' ? 'all' : 'none' }));
      this.mprisPlayer.on('raise', () => {
        this.mainWindow?.show();
        this.mainWindow?.focus();
      });
      this.mprisPlayer.on('quit', () => {
        app.quit();
      });
    } catch (err) {
      console.warn('[MPRIS] Failed to initialize mpris-service:', err);
    }
  }

  public startLocalApiServer(): void {
    if (this.localApiServer) return;
    try {
      this.localApiServer = http.createServer((req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.method === 'GET' && req.url === '/api/v1/status') {
          const wb = getWaybarStateSnapshot();
          res.end(JSON.stringify({ ...(this.lastPresence || { isPlaying: false }), lyric: wb.lyric, alignment: wb.alignment }));
          return;
        }
        if (req.method === 'GET' && (req.url === '/api/v1/lyrics' || req.url === '/api/v1/waybar')) {
          markWaybarLyricsRequested();
          const wb = getWaybarStateSnapshot();
          res.end(JSON.stringify({
            track: wb.track,
            isPlaying: wb.isPlaying,
            position: wb.position,
            duration: wb.duration,
            lyric: wb.lyric,
            alignment: wb.alignment,
            lines: wb.syncedLyrics,
          }));
          return;
        }
        if (req.method === 'POST' && req.url?.startsWith('/api/v1/control/')) {
          const cmd = req.url.split('/').pop();
          if (cmd === 'playpause') this.mainWindow?.webContents.send('shortcut:media', 'playPause');
          if (cmd === 'next') this.mainWindow?.webContents.send('shortcut:media', 'next');
          if (cmd === 'prev') this.mainWindow?.webContents.send('shortcut:media', 'prev');
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Not found' }));
      });
      this.localApiServer.listen(26538, '127.0.0.1');
    } catch { /* ignore port conflict */ }
  }

  public stopLocalApiServer(): void {
    if (this.localApiServer) {
      try { this.localApiServer.close(); } catch { /* ignore */ }
      this.localApiServer = null;
    }
  }

  public refreshGlobalShortcuts(): void {
    for (const acc of this.registeredAccelerators) {
      try { globalShortcut.unregister(acc); } catch { /* ignore */ }
    }
    this.registeredAccelerators = [];

    const settings = getDb().settings;
    if (settings.keyboardShortcutsEnabled === false) return;

    const bindings: Array<[string | undefined, 'playPause' | 'next' | 'prev' | 'likeCurrent']> = [
      [settings.globalHotkeys?.globalPlayPause, 'playPause'],
      [settings.globalHotkeys?.globalNextTrack, 'next'],
      [settings.globalHotkeys?.globalPrevTrack, 'prev'],
      [settings.globalHotkeys?.globalLikeCurrent, 'likeCurrent'],
    ];

    const seen = new Set<string>();
    for (const [combo, action] of bindings) {
      if (!combo) continue;
      const accelerator = toElectronAccelerator(combo);
      if (!accelerator || seen.has(accelerator)) continue;
      seen.add(accelerator);
      try {
        const ok = globalShortcut.register(accelerator, () => {
          this.mainWindow?.webContents.send('shortcut:media', action);
        });
        if (ok) this.registeredAccelerators.push(accelerator);
      } catch {
        /* wayland portal handles media keys via MPRIS or invalid accelerator */
      }
    }
  }

  public updatePresence(info: TrackPresenceInfo): void {
    const prevId = this.lastPresence?.id;
    this.lastPresence = info;
    if (info.id && prevId && info.id !== prevId && this.lyricsTrackId !== info.id) {
      this.lyricsTrackId = '';
      this.lyricsLrc = '';
    }
    this.discord.updateActivity(info);

    if (this.mprisPlayer) {
      try {
        this.mprisPlayer.playbackStatus = info.isPlaying ? 'Playing' : 'Paused';
        this.mprisPlayer.getPosition = () => Math.round((this.lastPresence?.position || 0) * 1e6);
        this.mprisPlayer.metadata = {
          'mpris:trackid': this.mprisPlayer.objectPath(`track/${(info.id || '0').replace(/[^a-zA-Z0-9]/g, '')}`),
          'mpris:length': Math.round((info.duration || 0) * 1e6),
          'mpris:artUrl': info.thumbnail || '',
          'xesam:title': info.title || 'ArchiveTune',
          'xesam:album': info.album || 'ArchiveTune',
          'xesam:artist': [info.artist || 'Unknown'],
          ...(info.id && info.id === this.lyricsTrackId && this.lyricsLrc ? { 'xesam:asText': this.lyricsLrc } : {}),
        };
      } catch { /* ignore */ }
    }
  }

  public setupIPC(): void {
    ipcMain.on('desktop:updatePlaybackMode', (_e, mode: { shuffle: boolean; repeat: string }) => {
      if (!this.mprisPlayer) return;
      this.mprisPlayer.shuffle = Boolean(mode.shuffle);
      this.mprisPlayer.loopStatus = mode.repeat === 'one' ? 'Track' : mode.repeat === 'all' ? 'Playlist' : 'None';
    });
    ipcMain.on(
      'desktop:updateLyrics',
      (
        _e,
        trackId: string,
        lines: Array<{ time: number; endTime?: number; text: string }>,
        alignment?: { tempoRatio?: number; offsetMs?: number; source?: string }
      ) => {
        if (!trackId || !Array.isArray(lines)) return;
        // Reject late lyrics updates for superseded tracks so MPRIS xesam:asText never desyncs.
        if (this.lastPresence?.id && this.lastPresence.id !== trackId) return;
        this.lyricsTrackId = trackId;
        const cleanLines = lines
          .filter((line) => Number.isFinite(line.time) && typeof line.text === 'string')
          .map((line) => ({
            time: Math.max(0, Number(line.time)),
            ...(typeof line.endTime === 'number' && Number.isFinite(line.endTime) ? { endTime: Math.max(0, line.endTime) } : {}),
            text: line.text.replace(/[\r\n]/g, ' '),
          }));
        this.lyricsLrc = cleanLines
          .map((line) => {
            const hundredths = Math.max(0, Math.round(line.time * 100));
            const minutes = Math.floor(hundredths / 6000);
            const seconds = ((hundredths % 6000) / 100).toFixed(2).padStart(5, '0');
            return `[${String(minutes).padStart(2, '0')}:${seconds}]${line.text}`;
          })
          .join('\n');
        updateWaybarLyricsSnapshot(cleanLines, alignment);
        if (this.lastPresence?.id === trackId) this.updatePresence(this.lastPresence);
      }
    );
    ipcMain.on('desktop:updatePosition', (_e, position: number, seeked: boolean, trackId?: string) => {
      if (trackId && this.lastPresence?.id && this.lastPresence.id !== trackId) return;
      if (this.lastPresence && Number.isFinite(position)) {
        this.lastPresence.position = Math.max(0, position);
        if (seeked) this.mprisPlayer?.seeked(Math.round(this.lastPresence.position * 1e6));
      }
    });
    ipcMain.handle('desktop:updatePresence', (_e, info: TrackPresenceInfo) => this.updatePresence(info));
    ipcMain.handle('desktop:listenBrainzNowPlaying', (_e, info: TrackPresenceInfo) => {
      submitListenBrainz('playing_now', info);
      return true;
    });
    ipcMain.handle('desktop:listenBrainzScrobble', (_e, info: TrackPresenceInfo) => {
      submitListenBrainz('single', info);
      return true;
    });
    ipcMain.handle('desktop:readArtworkThumbnail', async (_e, imageUrl: string) => {
      return readArtworkThumbnail(imageUrl);
    });
    ipcMain.handle('desktop:getWallpaperTheme', () => {
      return this.wallpaperWatcher ? this.wallpaperWatcher.getCurrentPalette() : readWallpaperPalette();
    });
    ipcMain.handle('desktop:toggleLocalApi', (_e, enabled: boolean) => {
      updateSettings({ localApiEnabled: enabled });
      if (enabled) this.startLocalApiServer();
      else this.stopLocalApiServer();
      return enabled;
    });
  }

  public destroy(): void {
    for (const acc of this.registeredAccelerators) {
      try { globalShortcut.unregister(acc); } catch { /* ignore */ }
    }
    this.registeredAccelerators = [];
    this.discord.disconnect();
    this.stopLocalApiServer();
    this.wallpaperWatcher?.destroy();
    this.wallpaperWatcher = null;
  }
}

export const desktopIntegration = new DesktopIntegration();
