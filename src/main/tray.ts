/**
 * tray.ts — System Tray & Close-to-Tray Background Mode
 */

import { Tray, Menu, nativeImage } from 'electron';

export interface TrayTrackMeta {
  title: string;
  artist: string;
}

export interface TrayCallbacks {
  onToggleWindow: () => void;
  onPlayPause: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSleepTimer: (value: number | 'track' | null) => void;
  onQuit: () => void;
}

let trayCreated = false;

export class TrayService {
  private tray: Tray | null = null;
  private track: TrayTrackMeta | null = null;
  private isPlaying = false;

  constructor(private iconPath: string, private callbacks: TrayCallbacks) {}

  start(): boolean {
    if (this.tray) return true;
    if (trayCreated) return false;
    try {
      let img = this.iconPath ? nativeImage.createFromPath(this.iconPath) : nativeImage.createEmpty();
      if (!img.isEmpty()) {
        img = img.resize({ width: 22, height: 22 });
      }
      this.tray = new Tray(img);
      trayCreated = true;
      this.tray.setToolTip('ArchiveTune');
      this.tray.on('click', () => this.callbacks.onToggleWindow());
      this.rebuildMenu();
      return true;
    } catch (err) {
      console.warn('Tray initialization failed:', err);
      this.tray = null;
      return false;
    }
  }

  isActive(): boolean {
    return this.tray !== null;
  }

  updateTrack(track: TrayTrackMeta | null, isPlaying: boolean): void {
    this.track = track;
    this.isPlaying = isPlaying;
    if (this.tray) {
      this.tray.setToolTip(
        track ? `ArchiveTune — ${track.artist} - ${track.title}` : 'ArchiveTune'
      );
      this.rebuildMenu();
    }
  }

  updatePlayback(isPlaying: boolean): void {
    if (this.isPlaying === isPlaying) return;
    this.isPlaying = isPlaying;
    this.rebuildMenu();
  }

  destroy(): void {
    if (this.tray) {
      try {
        this.tray.destroy();
      } catch {
        // ignore
      }
      this.tray = null;
      trayCreated = false;
    }
  }

  private rebuildMenu(): void {
    if (!this.tray) return;

    const trackLabel = this.track
      ? `${this.isPlaying ? '▶' : '⏸'} ${this.track.title} — ${this.track.artist}`
      : 'ArchiveTune — Idle';

    const menu = Menu.buildFromTemplate([
      { label: trackLabel.slice(0, 64), enabled: false },
      { type: 'separator' },
      {
        label: this.isPlaying ? 'Pause' : 'Play',
        click: () => this.callbacks.onPlayPause(),
      },
      {
        label: 'Next Track',
        click: () => this.callbacks.onNext(),
      },
      {
        label: 'Previous Track',
        click: () => this.callbacks.onPrevious(),
      },
      { type: 'separator' },
      {
        label: 'Sleep Timer',
        submenu: [
          { label: 'Off', click: () => this.callbacks.onSleepTimer(null) },
          { label: '15 Minutes', click: () => this.callbacks.onSleepTimer(15) },
          { label: '30 Minutes', click: () => this.callbacks.onSleepTimer(30) },
          { label: '60 Minutes', click: () => this.callbacks.onSleepTimer(60) },
          { label: 'End of Song', click: () => this.callbacks.onSleepTimer('track') },
        ],
      },
      { type: 'separator' },
      {
        label: 'Show / Hide ArchiveTune',
        click: () => this.callbacks.onToggleWindow(),
      },
      {
        label: 'Quit',
        click: () => this.callbacks.onQuit(),
      },
    ]);

    this.tray.setContextMenu(menu);
  }
}
