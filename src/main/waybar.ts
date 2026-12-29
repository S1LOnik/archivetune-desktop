/**
 * waybar.ts — Atomic Waybar / Hyprland JSON & Live Lyrics exporter
 *
 * Writes current track, playback progress, and active synced lyric line to
 * $XDG_RUNTIME_DIR/archivetune/waybar.json (and lyric.txt) for Waybar custom modules.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { effectiveLyricPositionSec } from '../shared/lyricsTempoSync';

export interface WaybarTrackMeta {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  thumbnail?: string;
}

export interface WaybarSyncedLine {
  time: number;
  endTime?: number;
  text: string;
}

export interface WaybarAlignmentInfo {
  tempoRatio: number;
  offsetMs: number;
  source: string;
}

export interface WaybarState {
  enabled: boolean;
  track: WaybarTrackMeta | null;
  isPlaying: boolean;
  position: number;
  duration: number;
  lyric: string;
  alignment: WaybarAlignmentInfo;
  syncedLyrics: WaybarSyncedLine[];
}

const DEFAULT_ALIGNMENT: WaybarAlignmentInfo = {
  tempoRatio: 1,
  offsetMs: 0,
  source: 'default',
};

const state: WaybarState = {
  enabled: true,
  track: null,
  isPlaying: false,
  position: 0,
  duration: 0,
  lyric: '',
  alignment: { ...DEFAULT_ALIGNMENT },
  syncedLyrics: [],
};

let lastWriteMs = 0;
let lyricsConsumerPinned = false;
let lyricsConsumerExpiresAt = 0;
let lyricsDemand = false;
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const demandListeners = new Set<(active: boolean) => void>();

export function onWaybarLyricsDemand(listener: (active: boolean) => void): () => void {
  demandListeners.add(listener);
  return () => demandListeners.delete(listener);
}

function refreshLyricsDemand(): void {
  if (expiryTimer) clearTimeout(expiryTimer);
  const remainingMs = lyricsConsumerExpiresAt - Date.now();
  expiryTimer = state.enabled && !lyricsConsumerPinned && remainingMs > 0
    ? setTimeout(refreshLyricsDemand, remainingMs).unref()
    : undefined;

  const active = isWaybarLyricsActive();
  if (active === lyricsDemand) return;
  lyricsDemand = active;
  if (!active) {
    state.lyric = '';
    updateWaybarLyricsSnapshot([], DEFAULT_ALIGNMENT);
  }
  for (const listener of demandListeners) listener(active);
}

export function setWaybarLyricsConsumerActive(active: boolean, ttlMs?: number): void {
  if (!active) {
    lyricsConsumerPinned = false;
    lyricsConsumerExpiresAt = 0;
  } else if (typeof ttlMs === 'number' && Number.isFinite(ttlMs) && ttlMs > 0) {
    lyricsConsumerExpiresAt = Math.max(lyricsConsumerExpiresAt, Date.now() + ttlMs);
  } else {
    lyricsConsumerPinned = true;
  }
  refreshLyricsDemand();
}

export function markWaybarLyricsRequested(ttlMs = 10_000): void {
  setWaybarLyricsConsumerActive(true, ttlMs);
}

export function isWaybarLyricsActive(nowMs = Date.now()): boolean {
  if (!state.enabled) return false;
  if (lyricsConsumerPinned) return true;
  return lyricsConsumerExpiresAt > nowMs;
}

export function getWaybarStateSnapshot() {
  return {
    enabled: state.enabled,
    track: state.track,
    isPlaying: state.isPlaying,
    position: state.position,
    duration: state.duration,
    lyric: state.lyric,
    alignment: { ...state.alignment },
    syncedLyrics: state.syncedLyrics,
  };
}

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
        tempoRatio: 1,
        lyricsOffsetMs: 0,
        alignmentSource: 'default',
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
      tempoRatio: state.alignment.tempoRatio,
      lyricsOffsetMs: state.alignment.offsetMs,
      alignmentSource: state.alignment.source,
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
  refreshLyricsDemand();
  if (enabled) {
    flushWaybarStatus(true);
  }
}

export function updateWaybarTrack(track: WaybarTrackMeta | null): void {
  state.track = track;
  state.lyric = '';
  state.alignment = { ...DEFAULT_ALIGNMENT };
  state.syncedLyrics = [];
  state.position = 0;
  state.duration = track?.duration ?? 0;
  if (lyricsDemand) updateWaybarLyricsSnapshot([], DEFAULT_ALIGNMENT);
  else flushWaybarStatus(true);
}

export function updateWaybarLyricsSnapshot(
  syncedLyrics: WaybarSyncedLine[],
  alignment?: Partial<WaybarAlignmentInfo>
): void {
  if (!isWaybarLyricsActive() && syncedLyrics.length > 0) return;
  state.syncedLyrics = Array.isArray(syncedLyrics) ? syncedLyrics : [];
  if (alignment) {
    state.alignment = {
      tempoRatio: typeof alignment.tempoRatio === 'number' && Number.isFinite(alignment.tempoRatio) ? alignment.tempoRatio : 1,
      offsetMs: typeof alignment.offsetMs === 'number' && Number.isFinite(alignment.offsetMs) ? alignment.offsetMs : 0,
      source: alignment.source || 'default',
    };
  }
  if (!state.enabled) return;
  try {
    const dir = getWaybarDir();
    writeAtomic(
      path.join(dir, 'lyrics.json'),
      JSON.stringify({
        trackId: state.track?.id ?? '',
        title: state.track?.title ?? '',
        artist: state.track?.artist ?? '',
        alignment: state.alignment,
        lines: state.syncedLyrics,
      })
    );
  } catch {
    // Non-fatal
  }
  flushWaybarStatus(true);
}

export function updateWaybarPlayback(isPlaying: boolean, position: number, duration: number, offsetMs = 0): void {
  const statusChanged = state.isPlaying !== isPlaying;
  state.isPlaying = isPlaying;
  state.position = position;
  if (duration > 0) state.duration = duration;
  let lyric = '';
  if (lyricsDemand && state.syncedLyrics.length) {
    const effectivePosition = effectiveLyricPositionSec(position, offsetMs);
    for (let i = state.syncedLyrics.length - 1; i >= 0; i--) {
      const line = state.syncedLyrics[i];
      if (line.time <= effectivePosition) {
        lyric = line.text;
        break;
      }
    }
  }
  const lyricChanged = state.lyric !== lyric;
  state.lyric = lyric;
  flushWaybarStatus(statusChanged || lyricChanged);
}

export function cleanupWaybar(): void {
  state.track = null;
  state.isPlaying = false;
  state.lyric = '';
  state.alignment = { ...DEFAULT_ALIGNMENT };
  state.syncedLyrics = [];
  lyricsConsumerPinned = false;
  lyricsConsumerExpiresAt = 0;
  refreshLyricsDemand();
  flushWaybarStatus(true);
}
