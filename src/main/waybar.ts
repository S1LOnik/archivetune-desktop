/**
 * waybar.ts — Atomic Waybar / Hyprland JSON & Live Lyrics exporter
 *
 * Writes current track, playback progress, and active synced lyric line to
 * $XDG_RUNTIME_DIR/archivetune/waybar.json (and lyric.txt) for Waybar custom modules.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

export interface WaybarTrackMeta {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  thumbnail?: string;
}

export interface WaybarState {
  enabled: boolean;
  track: WaybarTrackMeta | null;
  isPlaying: boolean;
  position: number;
  duration: number;
  lyric: string;
}

const state: WaybarState = {
  enabled: true,
  track: null,
  isPlaying: false,
  position: 0,
  duration: 0,
  lyric: '',
};

let lastWriteMs = 0;

export function getWaybarDir(): string {
  const runtimeDir = process.env.XDG_RUNTIME_DIR || os.tmpdir();
  return path.join(runtimeDir, 'archivetune');
}

export function getWaybarJsonPath(): string {
  return path.join(getWaybarDir(), 'waybar.json');
}

function formatClock(sec: number): string {
  if (!sec || !Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function writeAtomic(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf-8');
  fs.renameSync(tmp, filePath);
}

export function flushWaybarStatus(force = false): void {
  if (!state.enabled) return;

  const now = Date.now();
  if (!force && now - lastWriteMs < 200) return;
  lastWriteMs = now;

  try {
    const dir = getWaybarDir();
    const jsonPath = path.join(dir, 'waybar.json');
    const lyricPath = path.join(dir, 'lyric.txt');

    if (!state.track) {
      const payload = {
        text: '',
        alt: 'stopped',
        tooltip: 'ArchiveTune — Stopped',
        class: 'stopped',
        percentage: 0,
        title: '',
        artist: '',
        album: '',
        lyric: '',
        position: 0,
        duration: 0,
        isPlaying: false,
      };
      writeAtomic(jsonPath, JSON.stringify(payload));
      writeAtomic(lyricPath, '');
      return;
    }

    const dur = state.duration > 0 ? state.duration : state.track.duration || 0;
    const pct = dur > 0 ? Math.min(100, Math.max(0, Math.round((state.position / dur) * 100))) : 0;
    const icon = state.isPlaying ? '▶' : '⏸';
    const baseText = `${icon} ${state.track.artist} - ${state.track.title}`;
    const text = state.lyric ? `${baseText}  ♪ ${state.lyric}` : baseText;

    const tooltipLines = [
      state.track.title,
      state.track.album ? `${state.track.artist} — ${state.track.album}` : state.track.artist,
      `${formatClock(state.position)} / ${formatClock(dur)}`,
    ];
    if (state.lyric) tooltipLines.push(`♪ ${state.lyric}`);

    const payload = {
      text,
      alt: state.isPlaying ? 'playing' : 'paused',
      tooltip: tooltipLines.join('\n'),
      class: state.isPlaying ? 'playing' : 'paused',
      percentage: pct,
      title: state.track.title,
      artist: state.track.artist,
      album: state.track.album || '',
      lyric: state.lyric,
      position: Math.round(state.position * 10) / 10,
      duration: Math.round(dur * 10) / 10,
      isPlaying: state.isPlaying,
    };

    writeAtomic(jsonPath, JSON.stringify(payload));
    writeAtomic(lyricPath, state.lyric || `${state.track.artist} - ${state.track.title}`);
  } catch {
    // Non-fatal: desktop bar export should never interrupt audio playback
  }
}

export function setWaybarEnabled(enabled: boolean): void {
  state.enabled = enabled;
  if (enabled) {
    flushWaybarStatus(true);
  }
}

export function updateWaybarTrack(track: WaybarTrackMeta | null): void {
  state.track = track;
  state.lyric = '';
  state.position = 0;
  state.duration = track?.duration ?? 0;
  flushWaybarStatus(true);
}

export function updateWaybarPlayback(isPlaying: boolean, position: number, duration: number): void {
  const statusChanged = state.isPlaying !== isPlaying;
  state.isPlaying = isPlaying;
  state.position = position;
  if (duration > 0) state.duration = duration;
  flushWaybarStatus(statusChanged);
}

export function updateWaybarLyric(lyric: string): void {
  if (state.lyric === lyric) return;
  state.lyric = lyric;
  flushWaybarStatus(true);
}

export function cleanupWaybar(): void {
  state.track = null;
  state.isPlaying = false;
  state.lyric = '';
  flushWaybarStatus(true);
}
