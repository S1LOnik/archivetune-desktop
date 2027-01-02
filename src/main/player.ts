/**
 * player.ts — Dual-Deck mpv IPC Audio Engine with Real AutoMix, DSP Chain,
 *             SponsorBlock, Audio Device Picker, Sleep Timer & FFmpeg Audio Tagger
 */

import { driftCorrection } from './roomClock';
import { observeStream, streamQuality } from './streamQuality';
import { ipcMain, BrowserWindow, app } from 'electron';
import { execFile, ChildProcess } from 'child_process';
import net from 'net';
import path from 'path';
import fs from 'fs';
import os from 'os';
import https from 'https';
import { promisify } from 'util';
import { isMusicSource } from '../shared/musicSources';
import { extractValidYouTubeVideoId, shouldEmitPlayerEnded } from '../shared/playerHelpers';
import {
  normalizationFilter, sampleRamps,
  AutoMixAnalysis,
  AutoMixPlan,
  AutoMixPlanner,
  SmartDjAutomixManager,
  analyzeAudioForAutomix,
  auditTrackAcousticQuality,
} from './automix';
import { getDb, updateSettings, type TrackLevels } from './db';
import { resolveUniversalStream, cancelPlaybackResolution, cancelPrebufferResolution, invalidateUniversalResolutionCache } from './providers';
import { STREAM_USER_AGENT, ytmusicInvalidateStreamCache } from './ytmusic';
import { getWarmedStreamCache } from './warmedStreamCache';
import { setupOfflineIPC } from './offline';
import {
  isChildProcessAlive,
  killChildProcessesSync,
  spawnWithParentDeathSig,
  unlinkPidSockets,
} from './processCleanup';
import { downloadedAudio, downloadExtension, saveResolvedAudio } from './downloadRouting';
import type { DownloadFormat } from '../shared/downloadAudio';
import type { SmartStreamResolution } from './providers';
import { getPlaybackCache, setupPlaybackCacheIPC } from './playbackCache';
import { setupLocalAudioAnalysisIPC, smartDjPreAnalyzer } from './localAudioAnalysis';
import { setupNativeSpotifyIPC } from './spotifyNative';
import { getSpotifyAudioCredentials } from './spotify';

export { shouldEmitPlayerEnded };

export interface PlayerHooks {
  onTrackStart?: (meta: TrackPlayMeta) => void;
  onTrackStop?: () => void;
  onProgressUpdate?: (info: { position: number; duration: number; isPlaying: boolean }) => void;
  onSeek?: (seconds: number) => void;
  onVolumeChange?: (volume: number) => void;
}

export interface PlayerStatus {
  isPlaying: boolean;
  position: number;
  duration: number;
  volume: number;
  speed: number;
  pitchSemitones: number;
  currentUrl: string | null;
  currentTrackId: string | null;
  activeDeck: 'A' | 'B';
  standbyPrepared?: boolean;
  standbyTrackId?: string | null;
  automixing: boolean;
  automixPlan?: AutoMixPlan | null;
  sleepRemainingSec: number | null;
  sleepAfterTrack: boolean;
}

interface TrackPlayMeta {
  generation?: number;
  id: string;
  title?: string;
  artist?: string;
  album?: string;
  bpm?: number;
  duration?: number;
  source?: string;
  originalSource?: string;
  spotifyUri?: string;
  spotifyId?: string;
  resolvedVideoId?: string;
  isrc?: string;
  badge?: string;
  lossless?: boolean;
  thumbnail?: string;
  headers?: Record<string, string>;
  strictSource?: boolean;
  startSec?: number;
  autoPlay?: boolean;
}

function playingVideoId(meta: TrackPlayMeta) {
  if (meta.source && meta.source !== 'youtube') return undefined;
  return extractValidYouTubeVideoId(meta.resolvedVideoId) ?? extractValidYouTubeVideoId(meta.id);
}

interface NextQueueTrackData {
  url: string;
  meta: TrackPlayMeta;
  headers?: Record<string, string>;
}

interface DeckInstance {
  id: 'A' | 'B';
  proc: ChildProcess | null;
  ipcPath: string;
  bassCut: boolean;
  lowpassHz?: number;
  currentUrl: string | null;
  currentTrackId: string | null;
  position: number;
  duration: number;
  paused: boolean;
  persistentSocket: net.Socket | null;
  pendingRequests: Map<number, { resolve: (val: any) => void; timer: NodeJS.Timeout }>;
  nextReqId: number;
  socketBuffer: string;
  pendingLoad?: (error?: string) => void;
  pendingSeekPosition?: number | null;
  prepared?: boolean;
}

const EQ_BAND_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

export const EQ_PRESETS: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Bass Boost': [7, 5.5, 4, 2, 0, 0, 0, 0, 0.5, 1],
  Vocal: [-2, -1.5, 0, 2.5, 4.5, 4.5, 3, 1.5, 0, -1],
  Electronic: [5, 4, 1.5, 0, -2, 1, 2.5, 4, 5, 4.5],
  Rock: [4.5, 3, 1.5, -1, -1.5, 1, 3, 4, 4.5, 4],
  Acoustic: [3.5, 2.5, 1.5, 0.5, 2, 2, 3, 3.5, 2.5, 1.5],
  Harman: [4, 3, 1.5, 0, -0.5, 0.5, 2.5, 3, 2, 1],
};

function createSocketPath(deckId: 'A' | 'B'): string {
  return process.platform === 'win32'
    ? `\\\\.\\pipe\\archivetune-mpv-${process.pid}-${deckId}`
    : path.join(os.tmpdir(), `at-${process.pid}-${deckId}.sock`);
}

function createEmptyDeck(id: 'A' | 'B'): DeckInstance {
  return {
    id,
    proc: null,
    ipcPath: createSocketPath(id),
    bassCut: false,
    currentUrl: null,
    currentTrackId: null,
    position: 0,
    duration: 0,
    paused: true,
    persistentSocket: null,
    pendingRequests: new Map(),
    nextReqId: 1,
    socketBuffer: '',
    pendingSeekPosition: null,
  };
}

class DualDeckMpvPlayer {
  private decks: Record<'A' | 'B', DeckInstance> = {
    A: createEmptyDeck('A'),
    B: createEmptyDeck('B'),
  };
  private activeDeckId: 'A' | 'B' = 'A';
  private volume = 0.85;
  private currentSpeed = 1.0;
  private pitchSemitones = 0;
  private normalizationEnabled = false;
  private bassBoostDb = 0;
  private stereoWidener = 0;
  private silenceSkipEnabled = false;
  private crossfadeDurationSec = 6;
  private smartDjEnabled = true;
  private gaplessAlbum = true;
  private automixMode: 'auto' | 'dj_blend' | 'filter_ride' | 'equal_power' | 'gapless' = 'auto';
  private audioDevice = 'auto';
  private eqConfig = { enabled: false, bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], preset: 'Flat' };

  private activeMeta: TrackPlayMeta | null = null;
  private playbackRevision = 0;
  private recoveryRevision: number | null = null;
  private prebufferRevision = 0;
  private failedSources = new Set<string>();
  private analysisTimer: NodeJS.Timeout | null = null;
  private analysisController: AbortController | null = null;
  private prebufferAnalysisController: AbortController | null = null;
  private isShuttingDown = false;
  private forceKillTimer: NodeJS.Timeout | null = null;
  private standbyIdleTimer: NodeJS.Timeout | null = null;
  private static readonly STANDBY_IDLE_MS = 45_000;
  private levelsCacheSource: unknown = null;
  private levelsCacheLen = -1;
  private levelsCache = new Map<string, TrackLevels>();

  private getTrackLevels(id?: string | null): TrackLevels | undefined {
    if (!id) return undefined;
    const tracks = getDb().localTracks;
    if (tracks !== this.levelsCacheSource || tracks.length !== this.levelsCacheLen) {
      const next = new Map<string, TrackLevels>();
      for (const track of tracks) {
        if (track.levels) next.set(track.id, track.levels);
      }
      this.levelsCache = next;
      this.levelsCacheSource = tracks;
      this.levelsCacheLen = tracks.length;
    }
    return this.levelsCache.get(id);
  }

  private clearStandbyIdleTimer(): void {
    if (this.standbyIdleTimer) {
      clearTimeout(this.standbyIdleTimer);
      this.standbyIdleTimer = null;
    }
  }

  private scheduleStandbyIdleShutdown(): void {
    this.clearStandbyIdleTimer();
    const standby = this.getStandbyDeck();
    if (this.isShuttingDown || !standby.proc) return;
    this.standbyIdleTimer = setTimeout(() => {
      this.standbyIdleTimer = null;
      if (this.isShuttingDown || this.isAutomixing) return;
      const currentStandby = this.getStandbyDeck();
      if (!currentStandby.prepared && currentStandby.proc) {
        this.shutdownDeck(currentStandby);
      }
    }, DualDeckMpvPlayer.STANDBY_IDLE_MS);
    this.standbyIdleTimer.unref?.();
  }

  private shutdownDeck(deck: DeckInstance): void {
    if (!this.isShuttingDown && deck === this.getActiveDeck()) return;
    this.ramps.delete(deck);
    deck.pendingLoad?.('Standby deck shut down');
    deck.pendingLoad = undefined;
    for (const pending of deck.pendingRequests.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    deck.pendingRequests.clear();
    if (deck.persistentSocket) {
      try { deck.persistentSocket.destroy(); } catch { /* ignore */ }
      deck.persistentSocket = null;
    }
    deck.socketBuffer = '';
    deck.prepared = false;
    deck.paused = true;
    deck.currentUrl = null;
    deck.currentTrackId = null;
    deck.position = 0;
    deck.duration = 0;
    deck.pendingSeekPosition = null;
    deck.bassCut = false;
    deck.lowpassHz = undefined;
    const proc = deck.proc;
    deck.proc = null;
    if (proc) {
      killChildProcessesSync([proc], 'SIGTERM');
    }
    if (process.platform !== 'win32' && fs.existsSync(deck.ipcPath)) {
      try { fs.unlinkSync(deck.ipcPath); } catch { /* ignore */ }
    }
  }

  private cancelAnalysis(includePrebuffer = false): void {
    if (this.analysisTimer) {
      clearTimeout(this.analysisTimer);
      this.analysisTimer = null;
    }
    this.analysisController?.abort();
    this.analysisController = null;
    if (includePrebuffer) {
      this.prebufferAnalysisController?.abort();
      this.prebufferAnalysisController = null;
    }
  }

  private notifyRecovery(
    revision: number,
    trackId: string | undefined,
    state: { loading: boolean; error?: string; source?: string; badge?: string; lossless?: boolean; spotifyId?: string; resolvedVideoId?: string }
  ): void {
    if (revision !== this.playbackRevision) return;
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('player:recovery', { ...state, trackId, revision, generation: this.activeMeta?.generation });
    }
  }

  private async recoverStream(revision: number, position: number): Promise<{ ok: boolean; error?: string }> {
    const meta = this.activeMeta;
    const trackId = meta?.id;
    if (!meta || !meta.title || !meta.artist || meta.source === 'local' || meta.strictSource || this.recoveryRevision === revision) {
      if (revision === this.playbackRevision && this.recoveryRevision !== revision) {
        this.notifyRecovery(revision, trackId, { loading: false, error: 'Audio stream unavailable' });
      }
      return { ok: false, error: 'Audio stream unavailable' };
    }
    this.recoveryRevision = revision;
    this.notifyRecovery(revision, trackId, { loading: true });
    const resumeAnalysis = smartDjPreAnalyzer.pause();
    try {
      const resolveOpts = {
        id: meta.id, title: meta.title, artist: meta.artist, album: meta.album,
        videoId: playingVideoId(meta),
        duration: meta.duration, source: meta.originalSource || meta.source || 'youtube',
        spotifyUri: meta.spotifyUri, isrc: meta.isrc,
      };
      let refreshYouTube = meta.source === 'youtube' && (resolveOpts.source === 'youtube' || resolveOpts.source === 'spotify' || isMusicSource(resolveOpts.source)) &&
        !this.failedSources.has('youtube');
      if (refreshYouTube) {
        ytmusicInvalidateStreamCache(playingVideoId(meta) ?? meta.id, this.getActiveDeck().currentUrl ?? undefined);
      } else {
        this.failedSources.add(meta.source || 'youtube');
      }

      while (revision === this.playbackRevision) {
        const replacement = await resolveUniversalStream(resolveOpts, refreshYouTube ? 'youtube' : undefined,
          [...this.failedSources], { priority: 'playback', recovery: true });
        if (revision !== this.playbackRevision) return { ok: false, error: 'Playback cancelled' };
        if (replacement.streamUrl && !this.failedSources.has(replacement.actualSource)) {
          const badge = `${replacement.actualSource.toUpperCase()} • ${replacement.qualityLabel}`;
          const result = await this.playAttempt(replacement.streamUrl, {
            ...meta, originalSource: resolveOpts.source, source: replacement.actualSource,
            headers: replacement.headers, spotifyId: replacement.spotifyId,
            resolvedVideoId: replacement.resolvedVideoId, badge, lossless: replacement.lossless,
          });
          if (revision !== this.playbackRevision) return { ok: false, error: 'Playback cancelled' };
          if (result.ok) {
            if (position > 1) await this.seek(position);
            this.notifyRecovery(revision, trackId, { loading: false, source: replacement.actualSource,
              badge, lossless: replacement.lossless, spotifyId: replacement.spotifyId,
              resolvedVideoId: replacement.resolvedVideoId });
            return { ok: true };
          }
          this.failedSources.add(replacement.actualSource);
        } else if (!refreshYouTube) {
          throw new Error('Available sources could not recover playback');
        }
        if (refreshYouTube) {
          this.failedSources.add('youtube');
          refreshYouTube = false;
        }
      }
      return { ok: false, error: 'Playback cancelled' };
    } catch (error: any) {
      if (revision === this.playbackRevision) {
        this.getActiveDeck().paused = true;
        this.notifyRecovery(revision, trackId, { loading: false, error: error.message });
      }
      return { ok: false, error: error.message };
    } finally {
      if (this.recoveryRevision === revision) this.recoveryRevision = null;
      resumeAnalysis();
    }
  }
  private nextPrepared: NextQueueTrackData | null = null;
  private isAutomixing = false;
  private resumeAnalysisAfterAutomix?: () => void;
  private queuedGapless = false;
  private readonly ramps = new Map<DeckInstance, string>();
  private automixInterval: NodeJS.Timeout | null = null;
  private currentPlan: AutoMixPlan | null = null;

  private mainWindow: BrowserWindow | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private pollingProgress = false;
  private currentAnalysis: AutoMixAnalysis | null = null;
  private nextAnalysis: AutoMixAnalysis | null = null;

  // SponsorBlock
  private sponsorSegments: Array<{ start: number; end: number; category: string }> = [];
  private lastSkippedSponsorEnd = -1;

  // Sleep Timer
  private sleepTimerEndMs: number | null = null;
  private sleepAfterTrack = false;
  private sleepInterval: NodeJS.Timeout | null = null;

  // A-B Looper + AudioCompressor + Exponential Volume
  private abLoopA: number | null = null;
  private abLoopB: number | null = null;
  private compressorEnabled = false;
  private exponentialVolume = true;

  constructor() {
    const settings = getDb().settings;
    this.volume = Math.max(0, Math.min(1, settings.volume ?? 0.85));
    this.currentSpeed = settings.bitPerfect ? 1 : settings.speed ?? 1.0;
    this.pitchSemitones = settings.pitchSemitones ?? 0;
    this.normalizationEnabled = settings.normalization ?? false;
    this.bassBoostDb = settings.bassBoost ?? 0;
    this.stereoWidener = settings.stereoWidener ?? 0;
    this.silenceSkipEnabled = settings.silenceSkip ?? false;
    this.compressorEnabled = settings.audioCompressor ?? false;
    this.exponentialVolume = settings.exponentialVolume ?? true;
    this.crossfadeDurationSec = settings.crossfade ?? 6;
    this.smartDjEnabled = settings.smartDjAutomix ?? true;
    this.gaplessAlbum = settings.gaplessAlbum ?? true;
    this.automixMode = settings.automixMode ?? 'auto';
    this.audioDevice = settings.audioDevice ?? 'auto';
    this.eqConfig = {
      enabled: settings.eqEnabled ?? false,
      bands: Array.isArray(settings.eqBands) && settings.eqBands.length === 10 ? [...settings.eqBands] : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      preset: settings.eqPreset ?? 'Flat',
    };
  }

  public setWindow(win: BrowserWindow | null): void {
    this.mainWindow = win;
  }

  private emitToast(message: string, kind: 'info' | 'upgrade' | 'fallback' | 'sponsorblock' | 'automix' = 'info'): void {
    if (!getDb().settings.showSmartSwitchToasts) return;
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('player:smartToast', { message, kind, timestamp: Date.now() });
    }
  }

  private getActiveDeck(): DeckInstance {
    return this.decks[this.activeDeckId];
  }

  private getStandbyDeck(): DeckInstance {
    return this.decks[this.activeDeckId === 'A' ? 'B' : 'A'];
  }

  private connectPersistentSocket(deck: DeckInstance): Promise<boolean> {
    if (deck.persistentSocket && !deck.persistentSocket.destroyed) return Promise.resolve(true);
    deck.socketBuffer = '';
    for (const req of deck.pendingRequests.values()) {
      clearTimeout(req.timer);
      req.resolve(null);
    }
    deck.pendingRequests.clear();

    return new Promise((resolve) => {
      let isSettled = false;
      const sock = net.createConnection(deck.ipcPath);
      deck.persistentSocket = sock;

      deck.socketBuffer = '';
      this.observations.delete(deck);
      sock.on('connect', () => {
        if (deck.persistentSocket !== sock) return resolve(false);
        this.properties.forEach((name, id) => {
          sock.write(JSON.stringify({ command: ['observe_property', id, name] }) + '\n');
        });
        if (!isSettled) {
          isSettled = true;
          resolve(true);
        }
      });

      sock.on('data', (chunk) => {
        if (deck.persistentSocket !== sock) return;
        deck.socketBuffer += chunk.toString();
        const lines = deck.socketBuffer.split('\n');
        deck.socketBuffer = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const parsed = JSON.parse(line);
            if (parsed.event === 'start-file') this.observations.delete(deck);
            if (parsed.event === 'property-change' && this.properties.includes(parsed.name)) {
              const observation = this.observation(deck);
              observation.values.set(parsed.name, parsed.data);
              observation.dirty = true;
            }
            if (parsed.event === 'file-loaded') deck.pendingLoad?.();
            if (parsed.event === 'end-file' && parsed.reason === 'eof') {
              if (deck === this.getActiveDeck() && this.queuedGapless && this.nextPrepared && this.activeMeta) {
                this.queuedGapless = false;
                const next = this.nextPrepared;
                const previous = this.buildAudioFilterString(false, undefined, deck.currentTrackId);
                deck.currentUrl = next.url;
                deck.currentTrackId = next.meta.id;
                deck.position = 0;
                deck.duration = next.meta.duration || 0;
                this.observations.delete(deck);
                if (previous !== this.buildAudioFilterString(false, undefined, deck.currentTrackId))
                  void this.applyFiltersToDeck(deck);
                this.finishTransition(this.activeMeta, next, this.playbackRevision);
              } else this.handleNaturalEnd(deck);
            }
            if (parsed.event === 'end-file' && parsed.reason === 'error') {
              if (deck.pendingLoad) deck.pendingLoad(parsed.file_error || 'mpv could not open the audio stream');
              else if (deck === this.getActiveDeck() && !deck.paused && this.recoveryRevision !== this.playbackRevision) {
                deck.paused = true;
                void this.recoverStream(this.playbackRevision, deck.position);
              }
            }
            if (typeof parsed.request_id === 'number') {
              const req = deck.pendingRequests.get(parsed.request_id);
              if (req) {
                clearTimeout(req.timer);
                deck.pendingRequests.delete(parsed.request_id);
                req.resolve(parsed.data !== undefined ? parsed.data : parsed.error === 'success' ? true : null);
              }
            }
          } catch { /* wait for more chunks */ }
        }
      });

      sock.on('error', () => {
        if (deck.persistentSocket !== sock) return resolve(false);
        deck.persistentSocket = null;
        for (const req of deck.pendingRequests.values()) {
          clearTimeout(req.timer);
          req.resolve(null);
        }
        deck.pendingRequests.clear();
        if (!isSettled) {
          isSettled = true;
          resolve(false);
        }
      });

      sock.on('close', () => {
        if (deck.persistentSocket !== sock) return resolve(false);
        deck.persistentSocket = null;
        for (const req of deck.pendingRequests.values()) {
          clearTimeout(req.timer);
          req.resolve(null);
        }
        deck.pendingRequests.clear();
        if (!isSettled) {
          isSettled = true;
          resolve(false);
        }
      });
    });
  }

  private async sendDeckCommand(deck: DeckInstance, cmd: unknown[]): Promise<any> {
    if (cmd[0] === 'loadfile' && cmd[2] !== 'append') this.observations.delete(deck);
    if (!deck.proc || deck.proc.killed) return null;

    if (!deck.persistentSocket || deck.persistentSocket.destroyed) {
      await this.connectPersistentSocket(deck);
    }

    return new Promise((resolve) => {
      if (!deck.proc || deck.proc.killed) return resolve(null);

      const sock = deck.persistentSocket;
      if (!sock || sock.destroyed) return resolve(null);

      const reqId = deck.nextReqId++;
      if (deck.nextReqId > 1000000) deck.nextReqId = 1;

      const timer = setTimeout(() => {
        deck.pendingRequests.delete(reqId);
        resolve(null);
      }, 3000);

      deck.pendingRequests.set(reqId, { resolve, timer });

      try {
        sock.write(JSON.stringify({ command: cmd, request_id: reqId }) + '\n');
      } catch {
        clearTimeout(timer);
        deck.pendingRequests.delete(reqId);
        resolve(null);
      }
    });
  }

  private async loadDeckStream(
    deck: DeckInstance, url: string, headers?: Record<string, string>
  ): Promise<void> {
    const revision = this.playbackRevision;
    const preparation = this.prebufferRevision;
    await this.sendDeckCommand(deck, ['set_property', 'http-header-fields',
      Object.entries(headers || {}).map(([name, value]) => `${name}: ${value}`)]);
    if (revision !== this.playbackRevision || deck.currentUrl !== url ||
        (deck !== this.getActiveDeck() && preparation !== this.prebufferRevision)) throw new Error('Playback cancelled');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish('Audio stream loading timed out'), 20000);
      const finish = (error?: string) => {
        clearTimeout(timer);
        if (deck.pendingLoad === finish) deck.pendingLoad = undefined;
        if (error) reject(new Error(error));
        else resolve();
      };
      deck.pendingLoad?.('Playback superseded by another track');
      deck.pendingLoad = finish;
      void this.sendDeckCommand(deck, ['loadfile', url, 'replace']).then((result) => {
        if (result === null) finish('mpv rejected the load command');
      });
    });
  }

  private buildAudioFilterString(bassCut = false, lowpassHz?: number, id?: string | null): string {
    if (getDb().settings.bitPerfect) return '';
    const filters: string[] = [];

    // 1. Pitch Shift without changing speed (or standard speed/pitch)
    if (this.pitchSemitones !== 0) {
      const pitchRatio = Math.pow(2, this.pitchSemitones / 12);
      filters.push(`lavfi=[asetrate=44100*${pitchRatio.toFixed(4)},aresample=44100,atempo=${(1 / pitchRatio).toFixed(4)}]`);
    }

    // 2. Skip Silence
    if (this.silenceSkipEnabled) {
      filters.push('lavfi=[silenceremove=start_periods=1:start_silence=0.1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.45:stop_threshold=-45dB]');
    }

    // 3. Automix Bass Swap HPF + Filter Ride LPF
    if (bassCut) filters.push('lavfi=[highpass=f=220:p=2]');
    if (lowpassHz && lowpassHz < 19000) filters.push(`lavfi=[lowpass=f=${Math.max(400, lowpassHz)}]`);

    // 4. Bass Boost
    if (this.bassBoostDb > 0.2) {
      filters.push(`lavfi=[bass=g=${this.bassBoostDb.toFixed(1)}:f=95:w=0.6]`);
    }

    // 5. Stereo Widener
    if (this.stereoWidener > 0.05) {
      const m = (1 + this.stereoWidener * 1.4).toFixed(2);
      filters.push(`lavfi=[extrastereo=m=${m}]`);
    }

    // 6. 10-band Parametric Equalizer
    if (this.eqConfig.enabled) {
      const eqParts = EQ_BAND_FREQS.flatMap((freq, idx) => {
        const gain = Math.max(-12, Math.min(12, this.eqConfig.bands[idx] ?? 0));
        if (!Number.isFinite(gain) || Number(gain.toFixed(1)) === 0) return [];
        return `equalizer=f=${freq}:t=q:w=1.41:g=${gain.toFixed(1)}`;
      }).join(',');
      if (eqParts) filters.push(`lavfi=[${eqParts}]`);
    }

    // 7. Loudness Normalization & Audio Compressor (pear-desktop port)
    if (this.compressorEnabled) {
      filters.push('lavfi=[acompressor=threshold=-18dB:ratio=3:attack=20:release=250:makeup=2]');
    }

    if (this.normalizationEnabled) {
      const s = getDb().settings;
      const normFilter = normalizationFilter(this.getTrackLevels(id), {
        mode: s.replayGainMode ?? 'track',
        targetLoudnessLufs: s.targetLoudnessLufs ?? -14,
        preampDb: s.replayGainPreampDb ?? 0,
        preventClipping: s.replayGainPreventClipping ?? true,
        fallbackGainDb: s.replayGainFallbackGainDb ?? 0,
        dynamicNormalization: s.dynamicNormalization ?? false,
      });
      if (normFilter) filters.push(normFilter);
    }
    return filters.join(',');
  }

  private async applyFiltersToDeck(deck: DeckInstance): Promise<void> {
    const afStr = [this.buildAudioFilterString(deck.bassCut, deck.lowpassHz, deck.currentTrackId),
      this.ramps.get(deck)].filter(Boolean).join(',');
    await this.sendDeckCommand(deck, ['set_property', 'af', afStr]);
  }

  private async ensureDeckSpawned(deck: DeckInstance): Promise<void> {
    if (this.isShuttingDown) return;
    if (deck.proc && !deck.proc.killed) return;
    if (process.platform !== 'win32' && fs.existsSync(deck.ipcPath)) {
      try { fs.unlinkSync(deck.ipcPath); } catch { /* ignore */ }
    }

    const args = [
      '--no-video',
      '--idle=yes', '--gapless-audio=yes', '--prefetch-playlist=yes',
      `--input-ipc-server=${deck.ipcPath}`,
      `--volume=${this.mpvVolume()}`,
      `--speed=${this.currentSpeed}`,
      '--audio-display=no',
      '--cache=yes',
      '--demuxer-max-bytes=50MiB',
      '--demuxer-max-back-bytes=25MiB',
      '--demuxer-readahead-secs=20',
      '--audio-buffer=0.2',
      '--network-timeout=15',
      '--stream-lavf-o=reconnect=1,reconnect_streamed=1,reconnect_delay_max=5',
      '--force-seekable=yes',
      '--ytdl-format=bestaudio/best',
      `--user-agent=${STREAM_USER_AGENT}`,
      '--really-quiet',
    ];
    if (this.audioDevice && this.audioDevice !== 'auto') {
      args.push(`--audio-device=${this.audioDevice}`);
    }

    const af = this.buildAudioFilterString(deck.bassCut);
    if (af) args.push(`--af=${af}`);

    const proc = spawnWithParentDeathSig('mpv', args, { stdio: 'ignore', detached: false });
    deck.proc = proc;
    const clearProcess = () => {
      if (deck.proc !== proc) return;
      deck.proc = null;
      deck.persistentSocket?.destroy();
      deck.persistentSocket = null;
    };
    proc.once('exit', clearProcess);
    proc.once('error', (err) => {
      console.warn('[Player] Could not start mpv:', err.message);
      clearProcess();
    });

    // Fast socket connection loop (retry every 10ms instead of 50ms polling + 80ms sleep)
    const startTime = Date.now();
    while (!this.isShuttingDown && deck.proc === proc && Date.now() - startTime < 4000) {
      if (process.platform === 'win32' || fs.existsSync(deck.ipcPath)) {
        const ok = await this.connectPersistentSocket(deck);
        if (ok) break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  private sponsorRevision = 0;
  private async loadSponsorBlockSegments(meta: TrackPlayMeta): Promise<void> {
    const revision = ++this.sponsorRevision;
    const videoId = playingVideoId(meta);
    this.sponsorSegments = [];
    this.lastSkippedSponsorEnd = -1;
    const settings = getDb().settings;
    if (!settings.sponsorBlockEnabled || !videoId) return;

    const cats = JSON.stringify(settings.sponsorBlockCategories || ['sponsor', 'intro', 'outro', 'music_offtopic']);
    const url = `https://sponsor.ajay.app/api/skipSegments?videoID=${encodeURIComponent(videoId)}&categories=${encodeURIComponent(cats)}`;
    https.get(url, { headers: { 'User-Agent': 'ArchiveTune-Desktop/2.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return; }
      const chunks: Buffer[] = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          if (revision !== this.sponsorRevision || meta !== this.activeMeta) return;
          const arr = JSON.parse(Buffer.concat(chunks).toString('utf-8'));
          if (Array.isArray(arr)) {
            this.sponsorSegments = arr
              .filter((x: any) => Array.isArray(x.segment) && x.segment.length === 2)
              .map((x: any) => ({ start: x.segment[0], end: x.segment[1], category: x.category || 'segment' }));
          }
        } catch { /* ignore */ }
      });
    }).on('error', () => {});
  }

  public async play(url: string, meta: TrackPlayMeta): Promise<{ ok: boolean; error?: string }> {
    const resumeAnalysis = smartDjPreAnalyzer.pause();
    try { return await this.playNewTrack(url, meta); }
    finally { resumeAnalysis(); }
  }

  private async playNewTrack(url: string, meta: TrackPlayMeta): Promise<{ ok: boolean; error?: string }> {
    const revision = ++this.playbackRevision;
    ++this.prebufferRevision;
    this.cancelAnalysis(true);
    cancelPrebufferResolution();
    getPlaybackCache().cancel();
    this.failedSources.clear();
    const result = await this.playAttempt(url, meta);
    if (result.ok || revision !== this.playbackRevision) return result;
    if (meta.strictSource) return result;
    return this.recoverStream(revision, 0);
  }

  private async playAttempt(url: string, meta: TrackPlayMeta): Promise<{ ok: boolean; error?: string }> {
    const revision = this.playbackRevision;
    try {
      this.clearGapless();
      this.cancelAutomix();
      this.currentAnalysis = null;
      this.nextAnalysis = null;
      this.currentPlan = null;

      let active = this.getActiveDeck();
      const standby = this.getStandbyDeck();
      const prepared = standby.prepared && standby.currentTrackId === meta.id &&
        (standby.currentUrl === url || meta.source === 'spotify');
      if (prepared) {
        await this.sendDeckCommand(active, ['stop']);
        if (revision !== this.playbackRevision) throw new Error('Playback cancelled');
        active.paused = true;
        this.activeDeckId = standby.id;
        active = standby;
        active.prepared = false;
        this.scheduleStandbyIdleShutdown();
      } else if (standby.proc) {
        standby.prepared = false;
        await this.sendDeckCommand(standby, ['stop']);
        if (revision !== this.playbackRevision) throw new Error('Playback cancelled');
        this.scheduleStandbyIdleShutdown();
      }
      this.nextPrepared = null;

      await this.ensureDeckSpawned(active);
      if (revision !== this.playbackRevision) throw new Error('Playback cancelled');
      active.currentUrl = url;
      active.currentTrackId = meta.id;
      const startSec = typeof meta.startSec === 'number' && meta.startSec > 0 ? meta.startSec : 0;
      const autoPlay = meta.autoPlay !== false;
      active.position = startSec;
      active.pendingSeekPosition = startSec > 0 ? startSec : null;
      active.duration = meta.duration || 0;
      active.paused = !autoPlay;
      active.bassCut = false;
      active.lowpassHz = undefined;
      this.activeMeta = meta;
      this.sponsorSegments = [];

      // Pipeline deck properties without sequential awaiting
      void this.sendDeckCommand(active, ['set_property', 'volume', this.mpvVolume()]);
      void this.sendDeckCommand(active, ['set_property', 'speed', this.currentSpeed]);
      void this.applyFiltersToDeck(active);
      if (!prepared) await this.loadDeckStream(active, url, meta.headers);
      if (revision !== this.playbackRevision) throw new Error('Playback cancelled');
      if (typeof active.pendingSeekPosition === 'number' && active.pendingSeekPosition > 0) {
        await this.sendDeckCommand(active, ['set_property', 'time-pos', active.pendingSeekPosition]);
        if (revision !== this.playbackRevision) throw new Error('Playback cancelled');
        active.position = active.pendingSeekPosition;
        active.pendingSeekPosition = null;
      }
      // Explicitly set pause state immediately after loadfile so network streams start/pause cleanly
      await this.sendDeckCommand(active, ['set_property', 'pause', active.paused]);
      if (revision !== this.playbackRevision) throw new Error('Playback cancelled');

      // Emit an immediate initial progress snapshot instead of waiting 250ms for the first poll tick
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        this.mainWindow.webContents.send('player:progress', {
          generation: meta.generation,
          trackId: active.currentTrackId,
          position: active.position,
          duration: active.duration,
          isPlaying: !active.paused,
          automixing: this.isAutomixing,
          revision,
        });
      }

      // Defer background BPM/Spectrum analysis so ffmpeg never contends with mpv or Spotify stream startup
      if (this.smartDjEnabled) {
        this.cancelAnalysis(false);
        this.analysisTimer = setTimeout(() => {
          this.analysisTimer = null;
          if (revision !== this.playbackRevision || this.getActiveDeck().paused) return;
          const controller = new AbortController();
          this.analysisController = controller;
          const resumeAnalysis = smartDjPreAnalyzer.pause();
          analyzeAudioForAutomix(meta.id, url, meta.duration || 180, controller.signal)
            .then((res) => {
              if (revision === this.playbackRevision && this.activeMeta?.id === meta.id && res) {
                this.currentAnalysis = res;
                this.recomputePlan();
              }
            })
            .catch(() => {})
            .finally(() => {
              if (this.analysisController === controller) this.analysisController = null;
              resumeAnalysis();
            });
        }, 3000);
      }
      this.loadSponsorBlockSegments(meta).catch(() => {});
      this.startProgressUpdates();
      return { ok: true };
    } catch (err: any) {
      if (revision === this.playbackRevision) {
        const cache = getWarmedStreamCache();
        const key = { id: meta.id, source: meta.originalSource || meta.source };
        if (cache.get(key)?.result.streamUrl === url) cache.delete(key);
        invalidateUniversalResolutionCache({ id: meta.id, spotifyId: meta.spotifyId }, url);
        const failedDeck = this.getActiveDeck();
        failedDeck.paused = true;
        if (meta.source === 'youtube') ytmusicInvalidateStreamCache(playingVideoId(meta) ?? meta.id, url);
        failedDeck.currentUrl = null;
        failedDeck.currentTrackId = null;
      }
      return { ok: false, error: err?.message || 'mpv play error' };
    }
  }

  public async prebufferNext(nextData: NextQueueTrackData | null): Promise<{ ok: boolean }> {
    if (!nextData || !getDb().settings.prebufferNextTrack) return this.prepareNext(nextData);
    const resumeAnalysis = smartDjPreAnalyzer.pause();
    try { return await this.prepareNext(nextData); }
    finally { resumeAnalysis(); }
  }

  private async prepareNext(nextData: NextQueueTrackData | null): Promise<{ ok: boolean }> {
    if (this.isAutomixing) this.cancelAutomix();
    const revision = ++this.prebufferRevision;
    this.prebufferAnalysisController?.abort();
    this.prebufferAnalysisController = null;
    this.clearGapless();
    this.nextPrepared = nextData;
    if (!nextData) this.currentPlan = null;
    this.nextAnalysis = null;
    const standby = this.getStandbyDeck();
    standby.prepared = false;
    if (!nextData || !getDb().settings.prebufferNextTrack) {
      this.clearStandbyIdleTimer();
      this.shutdownDeck(standby);
      return { ok: true };
    }

    this.recomputePlan();
    const active = this.getActiveDeck();
    if (this.currentPlan?.style === 'GAPLESS' && !this.sleepAfterTrack && active.proc &&
        !Object.keys(nextData.headers ?? {}).length && !Object.keys(this.activeMeta?.headers ?? {}).length) {
      this.queuedGapless = true;
      const result = await this.sendDeckCommand(active, ['loadfile', nextData.url, 'append']);
      if (revision !== this.prebufferRevision) return { ok: false };
      if (result !== null) {
        this.clearStandbyIdleTimer();
        this.shutdownDeck(standby);
        return { ok: true };
      }
      this.queuedGapless = false;
    }
    this.clearStandbyIdleTimer();
    await this.ensureDeckSpawned(standby);
    if (revision !== this.prebufferRevision || standby !== this.getStandbyDeck()) return { ok: false };
    standby.position = 0;
    standby.duration = nextData.meta.duration || 0;
    standby.currentUrl = nextData.url;
    standby.currentTrackId = nextData.meta.id;
    standby.paused = true;
    standby.bassCut = false;
    standby.lowpassHz = undefined;

    await this.sendDeckCommand(standby, ['set_property', 'pause', true]);
    if (revision !== this.prebufferRevision || standby !== this.getStandbyDeck()) return { ok: false };
    await this.sendDeckCommand(standby, ['set_property', 'volume', 0]);
    if (revision !== this.prebufferRevision || standby !== this.getStandbyDeck()) return { ok: false };
    try {
      await this.loadDeckStream(standby, nextData.url, nextData.headers);
      if (revision !== this.prebufferRevision || standby !== this.getStandbyDeck()) return { ok: false };
      await this.sendDeckCommand(standby, ['set_property', 'pause', true]);
      if (revision !== this.prebufferRevision || standby !== this.getStandbyDeck()) return { ok: false };
      await this.sendDeckCommand(standby, ['set_property', 'time-pos', 0]);
      if (revision !== this.prebufferRevision || standby !== this.getStandbyDeck()) return { ok: false };
      if (this.nextPrepared === nextData && standby.currentUrl === nextData.url) standby.prepared = true;
    } catch {
      return { ok: false };
    }

    if (this.smartDjEnabled) {
      const controller = new AbortController();
      this.prebufferAnalysisController = controller;
      const resumeAnalysis = smartDjPreAnalyzer.pause();
      analyzeAudioForAutomix(nextData.meta.id, nextData.url, nextData.meta.duration || 180, controller.signal)
        .then((res) => {
          if (revision === this.prebufferRevision && this.nextPrepared?.meta.id === nextData.meta.id && res) {
            this.nextAnalysis = res;
            this.recomputePlan();
          }
        })
        .catch(() => {})
        .finally(() => {
          if (this.prebufferAnalysisController === controller) this.prebufferAnalysisController = null;
          resumeAnalysis();
        });
    }
    return { ok: true };
  }

  private recomputePlan(): void {
    if (!this.activeMeta || !this.nextPrepared) return;
    const durMs = (this.getActiveDeck().duration || this.activeMeta.duration || 180) * 1000;
    const sameAlbum =
      Boolean(this.gaplessAlbum) &&
      Boolean(this.activeMeta.album) &&
      this.activeMeta.album === this.nextPrepared.meta.album &&
      this.activeMeta.artist === this.nextPrepared.meta.artist;

    this.currentPlan = AutoMixPlanner.plan({
      current: this.currentAnalysis,
      next: this.nextAnalysis,
      outDurationMs: durMs,
      fallbackFadeMs: this.crossfadeDurationSec * 1000,
      minFadeMs: this.smartDjEnabled ? 2500 : 0,
      gaplessAlbum: sameAlbum,
      preferredStyle: this.smartDjEnabled ? this.automixMode : 'equal_power',
    });

    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('player:automixPlan', this.currentPlan);
    }
  }

  private clearGapless(): void {
    if (this.queuedGapless) void this.sendDeckCommand(this.getActiveDeck(), ['playlist-clear']);
    this.queuedGapless = false;
  }

  private handleNaturalEnd(deck: DeckInstance): void {
    if (this.queuedGapless) return;
    if (deck !== this.getActiveDeck() || deck.paused || deck.pendingLoad) return;
    if (this.isAutomixing && this.nextPrepared && this.activeMeta) {
      this.promoteStandby(this.activeMeta, this.nextPrepared);
      return;
    }
    deck.paused = true;
    this.publishProgress(deck);
    const endedTrackId = deck.currentTrackId;
    const revision = this.playbackRevision;
    if (this.sleepAfterTrack) {
      this.sleepAfterTrack = false;
      this.emitSleepUpdate();
      return;
    }
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('player:ended', { trackId: endedTrackId, revision, generation: this.activeMeta?.generation });
    }
  }

  private readonly properties = ['time-pos', 'duration', 'core-idle', 'eof-reached', 'cache-speed', 'paused-for-cache'];
  private readonly observations = new WeakMap<DeckInstance, {
    values: Map<string, unknown>; dirty: boolean; reconcileAt: number;
  }>();

  private observation(deck: DeckInstance) {
    let state = this.observations.get(deck);
    if (!state) {
      state = { values: new Map(), dirty: false, reconcileAt: Date.now() + 5000 };
      this.observations.set(deck, state);
    }
    return state;
  }

  private publishProgress(deck: DeckInstance): void {
    if (deck.currentTrackId) playerHooks.onProgressUpdate?.({
      position: deck.position, duration: deck.duration, isPlaying: !deck.paused,
    });
  }

  private startProgressUpdates(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(async () => {
      const deck = this.getActiveDeck();
      if (!deck.proc || !deck.currentTrackId || deck.paused || deck.pendingLoad || this.pollingProgress) return;

      const revision = this.playbackRevision;
      const trackId = deck.currentTrackId;
      const isCurrent = () => revision === this.playbackRevision
        && deck === this.getActiveDeck()
        && trackId === deck.currentTrackId
        && !deck.paused;

      const state = this.observation(deck);
      const reconcile = Date.now() >= state.reconcileAt;
      if (!state.dirty && !reconcile) return;
      this.pollingProgress = true;
      try {
        if (reconcile) {
          state.reconcileAt = Date.now() + 5000;
          // Never let a slow reconciliation overwrite a newer notification.
          await Promise.all(this.properties.map(async name => {
            const previous = state.values.get(name);
            const value = await this.sendDeckCommand(deck, ['get_property', name]);
            if (value !== null && previous === state.values.get(name)) state.values.set(name, value);
          }));
        }
        if (!isCurrent() || this.observations.get(deck) !== state) return;
        state.dirty = false;
        const [pos, dur, idle, eof, speed, buffering] = this.properties.map(name => state.values.get(name));
        if (typeof buffering === 'boolean' && /^https?:\/\/(?!localhost[:/]|127\.0\.0\.1[:/])/i.test(deck.currentUrl ?? '')) {
          observeStream(`${revision}:${trackId}`, buffering, typeof speed === 'number' ? speed : undefined);
        }
        if (typeof pos === 'number') {
          deck.position = pos;
        } else if (reconcile && !deck.paused) {
          // Unstick any paused-for-cache or initial stalled state
          await this.sendDeckCommand(deck, ['set_property', 'pause', false]);
          if (!isCurrent()) return;
        }
        if (typeof dur === 'number' && dur > 0) deck.duration = dur;

        // SponsorBlock auto-skip check
        if (this.sponsorSegments.length > 0 && typeof pos === 'number') {
          const hit = this.sponsorSegments.find((s) => pos >= s.start && pos < s.end - 0.15);
          if (hit && Math.abs(hit.end - this.lastSkippedSponsorEnd) > 0.5) {
            this.lastSkippedSponsorEnd = hit.end;
            await this.sendDeckCommand(deck, ['set_property', 'time-pos', hit.end]);
            if (!isCurrent()) return;
            deck.position = hit.end;
            this.emitToast(`SponsorBlock: skipped (${hit.category})`, 'sponsorblock');
          }
        }

        // A-B Looper check
        if (
          this.abLoopA !== null &&
          this.abLoopB !== null &&
          this.abLoopB > this.abLoopA + 0.5 &&
          typeof pos === 'number' &&
          pos >= this.abLoopB
        ) {
          await this.sendDeckCommand(deck, ['set_property', 'time-pos', this.abLoopA]);
          if (!isCurrent()) return;
          deck.position = this.abLoopA;
        }

        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.webContents.send('player:progress', {
            generation: this.activeMeta?.generation,
            trackId: deck.currentTrackId,
            position: deck.position,
            duration: deck.duration,
            isPlaying: !deck.paused,
            automixing: this.isAutomixing,
          });
        }
        this.publishProgress(deck);

        // Check Automix / Crossfade trigger
        const effectiveFadeSec = this.currentPlan ? this.currentPlan.fadeMs / 1000 : this.crossfadeDurationSec;
        const audibleEndSec =
          this.currentPlan && deck.duration > 5
            ? Math.max(deck.duration * 0.55, this.currentPlan.transitionEndMs / 1000)
            : SmartDjAutomixManager.getAudibleEndMs(deck.currentTrackId || '', deck.duration * 1000) / 1000;

        const triggerPointSec = Math.max(1, audibleEndSec - effectiveFadeSec);

        if (
          !this.isAutomixing &&
          this.nextPrepared && this.getStandbyDeck().prepared && !this.sleepAfterTrack &&
          effectiveFadeSec > 0.2 && !getDb().settings.bitPerfect &&
          deck.duration > 8 &&
          deck.position >= triggerPointSec - 0.65 * this.currentSpeed
        ) {
          void this.beginDualDeckAutomix().catch((error) => {
            if (isCurrent()) this.cancelAutomix();
            console.warn('Automix failed:', error);
          });
          return;
        }

        if (eof === true || (idle === true && buffering !== true && deck.duration > 1 && deck.position >= deck.duration - 1.5)) this.handleNaturalEnd(deck);
      } finally {
        this.pollingProgress = false;
      }
    }, 250);
  }

  private async beginDualDeckAutomix(): Promise<void> {
    if (!this.nextPrepared || !this.activeMeta || this.isAutomixing) return;
    if (this.sleepAfterTrack) return;

    const revision = this.playbackRevision;
    this.isAutomixing = true;
    this.resumeAnalysisAfterAutomix = smartDjPreAnalyzer.pause();
    const outDeck = this.getActiveDeck();
    const inDeck = this.getStandbyDeck();
    const outMeta = this.activeMeta;
    const inData = this.nextPrepared;

    const plan =
      this.currentPlan ||
      AutoMixPlanner.plan({
        current: this.currentAnalysis,
        next: this.nextAnalysis,
        outDurationMs: (outDeck.duration || 180) * 1000,
        fallbackFadeMs: this.crossfadeDurationSec * 1000,
        preferredStyle: this.smartDjEnabled ? this.automixMode : 'equal_power',
      });

    this.emitToast(`Automix: ${plan.reason}`, 'automix');

    const valid = () => revision === this.playbackRevision && this.isAutomixing && this.nextPrepared === inData;
    if (!inDeck.prepared || inDeck.currentUrl !== inData.url) {
      this.cancelAutomix();
      return;
    }
    const now = await this.sendDeckCommand(outDeck, ['get_property', 'time-pos']);
    if (!valid()) return;
    if (typeof now !== 'number') { this.handleNaturalEnd(outDeck); return; }
    const start = Math.max(now, plan.transitionStartMs / 1000);
    const cue = plan.incomingCueMs / 1000;
    const rate = plan.incomingPlaybackRate;
    const ramps = sampleRamps(start, cue, plan.fadeMs, rate);
    this.ramps.set(outDeck, ramps.outgoing);
    this.ramps.set(inDeck, ramps.incoming);
    inDeck.bassCut = plan.bassSwap;
    await Promise.all([
      this.applyFiltersToDeck(outDeck), this.applyFiltersToDeck(inDeck),
      this.sendDeckCommand(inDeck, ['set_property', 'speed', this.currentSpeed * rate]),
      this.sendDeckCommand(inDeck, ['set_property', 'volume', this.mpvVolume()]),
      this.sendDeckCommand(inDeck, ['set_property', 'time-pos', cue]),
    ]);
    if (!valid()) return;
    // Only transport and ownership depend on IPC. PCM gain never depends on timer ticks.
    let busy = false;
    let nextCheck = 0;
    const tick = async () => {
      if (busy || performance.now() < nextCheck || this.automixInterval !== interval) return;
      if (!valid()) return;
      busy = true;
      try {
        const pos = await this.sendDeckCommand(outDeck, ['get_property', 'time-pos']);
        if (!valid()) return;
        if (typeof pos === 'number') {
          const remaining = (inDeck.paused ? start : ramps.endSec) - pos;
          nextCheck = performance.now() + Math.min(100, remaining * 1000 / this.currentSpeed - 12);
          if (pos < start) return;
        }
        if (inDeck.paused) {
          inDeck.paused = false;
          await this.sendDeckCommand(inDeck, ['set_property', 'pause', false]);
        }
        if (!valid() || (typeof pos === 'number' && pos < ramps.endSec)) return;
        this.promoteStandby(outMeta, inData);
      } finally {
        busy = false;
      }
    };
    const interval = setInterval(() => void tick().catch(() => { if (valid()) this.cancelAutomix(); }), 4);
    this.automixInterval = interval;
  }

  // The ramp timer and mpv EOF race. Commit ownership synchronously so only
  // the winner can advance, even when the last timestamp is short of the ramp.
  private promoteStandby(outMeta: TrackPlayMeta, next: NextQueueTrackData): void {
    const incoming = this.getStandbyDeck();
    const values = this.observation(incoming).values;
    const position = values.get('time-pos');
    const duration = values.get('duration');
    if (typeof position === 'number') incoming.position = position;
    if (typeof duration === 'number' && duration > 0) incoming.duration = duration;
    const outgoing = this.getActiveDeck();
    outgoing.paused = true;
    // EOF may arrive before the first timestamp query installs the ramps.
    if (!this.ramps.size) {
      void this.sendDeckCommand(outgoing, ['stop']);
      void this.applyFiltersToDeck(incoming);
      void this.sendDeckCommand(incoming, ['set_property', 'speed', this.currentSpeed]);
    }
    incoming.prepared = false;
    this.activeDeckId = incoming.id;
    this.cancelAutomix();
    if (incoming.paused) {
      incoming.paused = false;
      void this.sendDeckCommand(incoming, ['set_property', 'volume', this.mpvVolume()]);
      void this.sendDeckCommand(incoming, ['set_property', 'pause', false]);
    }
    this.finishTransition(outMeta, next, this.playbackRevision);
  }

  private finishTransition(outMeta: TrackPlayMeta, inData: NextQueueTrackData, revision: number): void {
    const deck = this.getActiveDeck();
    this.activeMeta = { ...inData.meta, headers: inData.headers, generation: outMeta.generation };
    this.failedSources.clear();
    this.currentAnalysis = this.nextAnalysis;
    this.nextPrepared = null;
    this.nextAnalysis = null;
    this.currentPlan = null;
    this.loadSponsorBlockSegments(this.activeMeta).catch(() => {});

    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send('player:automixTransition', {
        generation: outMeta.generation,
        position: deck.position,
        duration: deck.duration,
        track: { ...inData.meta, source: inData.meta.originalSource },
        fromTrackId: outMeta.id,
        nextTrackId: inData.meta.id,
        spotifyId: inData.meta.spotifyId,
        resolvedVideoId: inData.meta.resolvedVideoId,
        source: inData.meta.source,
        badge: inData.meta.badge,
        lossless: inData.meta.lossless,
        revision,
      });
    }
    playerHooks.onTrackStart?.(this.activeMeta);
  }

  private cancelAutomix(): void {
    if (this.automixInterval) {
      clearInterval(this.automixInterval);
      this.automixInterval = null;
    }
    if (this.ramps.size) {
      this.ramps.clear();
      const standby = this.getStandbyDeck();
      standby.paused = true;
      standby.prepared = false;
      void this.sendDeckCommand(standby, ['stop']);
      const active = this.getActiveDeck();
      active.bassCut = false;
      void this.applyFiltersToDeck(active);
      void this.sendDeckCommand(active, ['set_property', 'speed', this.currentSpeed]);
    }
    this.isAutomixing = false;
    this.resumeAnalysisAfterAutomix?.();
    this.resumeAnalysisAfterAutomix = undefined;
    if (!this.nextPrepared) this.scheduleStandbyIdleShutdown();
  }

  public async pause(): Promise<void> {
    const d = this.getActiveDeck();
    // An accepted load must finish installing metadata and progress polling, even when paused.
    if (!d.pendingLoad) ++this.playbackRevision;
    ++this.prebufferRevision;
    this.cancelAnalysis(false);
    cancelPrebufferResolution();
    this.cancelAutomix();
    d.paused = true;
    this.publishProgress(d);
    await this.sendDeckCommand(d, ['set_property', 'pause', true]);
  }

  public async resume(): Promise<void> {
    const d = this.getActiveDeck();
    d.paused = false;
    this.publishProgress(d);
    await this.sendDeckCommand(d, ['set_property', 'pause', false]);
  }

  public async stop(): Promise<void> {
    getPlaybackCache().cancel();
    ++this.playbackRevision;
    ++this.prebufferRevision;
    this.cancelAnalysis(true);
    cancelPlaybackResolution();
    this.cancelAutomix();
    this.clearGapless();
    playerHooks.onTrackStop?.();
    this.clearStandbyIdleTimer();
    this.nextPrepared = null;
    this.activeMeta = null;
    this.currentPlan = null;
    const active = this.getActiveDeck();
    const standby = this.getStandbyDeck();
    this.shutdownDeck(standby);
    active.pendingLoad?.('Playback cancelled');
    active.paused = true;
    active.position = 0;
    active.pendingSeekPosition = null;
    active.prepared = false;
    active.currentUrl = null;
    active.currentTrackId = null;
    await this.sendDeckCommand(active, ['stop']);
  }

  public async seek(sec: number): Promise<void> {
    if (!Number.isFinite(sec)) return;
    this.cancelAutomix();
    const d = this.getActiveDeck();
    d.position = Math.max(0, sec);
    playerHooks.onSeek?.(d.position);
    if (d.pendingLoad) {
      d.pendingSeekPosition = d.position;
      return;
    }
    await this.sendDeckCommand(d, ['set_property', 'time-pos', d.position]);
  }

  private mpvVolume(fadeGain = 1): number {
    const gain = this.exponentialVolume ? this.volume ** 1.35 : this.volume;
    // mpv cubes its volume property to obtain amplitude. Apply fades in the amplitude domain.
    return 100 * Math.cbrt(gain * fadeGain);
  }

  public async setVolume(vol0to1: number): Promise<void> {
    if (!Number.isFinite(vol0to1)) return;
    this.volume = Math.max(0, Math.min(1, vol0to1));
    if (this.isAutomixing) await this.sendDeckCommand(this.getStandbyDeck(), ['set_property', 'volume', this.mpvVolume()]);
    await this.sendDeckCommand(this.getActiveDeck(), ['set_property', 'volume', this.mpvVolume()]);
  }

  public setAbLoop(a: number | null, b: number | null): { a: number | null; b: number | null } {
    this.abLoopA = a;
    this.abLoopB = b;
    return { a: this.abLoopA, b: this.abLoopB };
  }

  public async roomPosition(id: string): Promise<number | null> {
    const deck = this.getActiveDeck();
    if (deck.currentTrackId !== id || deck.paused || deck.pendingLoad) return null;
    const pos = await this.sendDeckCommand(deck, ['get_property', 'time-pos']);
    return deck === this.getActiveDeck() && deck.currentTrackId === id && typeof pos === 'number' ? pos : null;
  }

  private correctionTimer?: NodeJS.Timeout;
  public resetRoomSpeed(): void {
    if (!this.correctionTimer) return;
    clearTimeout(this.correctionTimer);
    this.correctionTimer = undefined;
    void this.sendDeckCommand(this.getActiveDeck(), ['set_property', 'speed', this.currentSpeed]);
  }

  public correctRoomDrift(error: number, local: number): void {
    if (!Number.isFinite(error) || this.isAutomixing) return;
    const { seek, rate } = driftCorrection(error);
    if (seek || rate === 1) this.resetRoomSpeed();
    if (seek || getDb().settings.bitPerfect) {
      if (seek) void this.seek(local + error);
      return;
    }
    if (rate === 1) return;
    clearTimeout(this.correctionTimer);
    this.correctionTimer = setTimeout(() => this.resetRoomSpeed(), 1600);
    void this.sendDeckCommand(this.getActiveDeck(), ['set_property', 'speed', this.currentSpeed * rate]);
  }

  public async setSpeed(speed: number): Promise<void> {
    this.currentSpeed = getDb().settings.bitPerfect ? 1 : Math.max(0.5, Math.min(2.0, speed));
    await this.sendDeckCommand(this.getActiveDeck(), ['set_property', 'speed', this.currentSpeed]);
  }

  public async setDspOptions(opts: {
    bitPerfect?: boolean;
    pitchSemitones?: number;
    bassBoost?: number;
    stereoWidener?: number;
    normalization?: boolean;
    replayGainMode?: 'off' | 'track' | 'album';
    targetLoudnessLufs?: number;
    replayGainPreampDb?: number;
    replayGainPreventClipping?: boolean;
    replayGainFallbackGainDb?: number;
    dynamicNormalization?: boolean;
    silenceSkip?: boolean;
    audioCompressor?: boolean;
    exponentialVolume?: boolean;
  }): Promise<void> {
    if (opts.bitPerfect !== undefined) {
      this.cancelAutomix();
      updateSettings({ bitPerfect: opts.bitPerfect });
      await this.setSpeed(getDb().settings.speed ?? 1);
    }
    const settingsPatch: Partial<ReturnType<typeof getDb>['settings']> = {};
    if (opts.pitchSemitones !== undefined) this.pitchSemitones = opts.pitchSemitones;
    if (opts.bassBoost !== undefined) this.bassBoostDb = opts.bassBoost;
    if (opts.stereoWidener !== undefined) this.stereoWidener = opts.stereoWidener;
    if (opts.normalization !== undefined) {
      this.normalizationEnabled = opts.normalization;
      settingsPatch.normalization = opts.normalization;
    }
    if (opts.replayGainMode !== undefined) settingsPatch.replayGainMode = opts.replayGainMode;
    if (opts.targetLoudnessLufs !== undefined) settingsPatch.targetLoudnessLufs = opts.targetLoudnessLufs;
    if (opts.replayGainPreampDb !== undefined) settingsPatch.replayGainPreampDb = opts.replayGainPreampDb;
    if (opts.replayGainPreventClipping !== undefined) settingsPatch.replayGainPreventClipping = opts.replayGainPreventClipping;
    if (opts.replayGainFallbackGainDb !== undefined) settingsPatch.replayGainFallbackGainDb = opts.replayGainFallbackGainDb;
    if (opts.dynamicNormalization !== undefined) settingsPatch.dynamicNormalization = opts.dynamicNormalization;
    if (Object.keys(settingsPatch).length > 0) updateSettings(settingsPatch);
    if (opts.silenceSkip !== undefined) this.silenceSkipEnabled = opts.silenceSkip;
    if (opts.audioCompressor !== undefined) this.compressorEnabled = opts.audioCompressor;
    if (opts.exponentialVolume !== undefined) {
      this.exponentialVolume = opts.exponentialVolume;
      await this.setVolume(this.volume);
    }
    await this.applyFiltersToDeck(this.getActiveDeck());
    const standby = this.getStandbyDeck();
    if (standby.prepared) await this.applyFiltersToDeck(standby);
  }

  public async setEqualizer(config: { enabled: boolean; bands: number[]; preset?: string }): Promise<void> {
    this.eqConfig = {
      enabled: config.enabled,
      bands: config.bands.slice(0, 10),
      preset: config.preset || 'Custom',
    };
    await this.applyFiltersToDeck(this.getActiveDeck());
    updateSettings({ eqEnabled: this.eqConfig.enabled, eqBands: this.eqConfig.bands, eqPreset: this.eqConfig.preset });
  }

  public setAutomixConfig(opts: { crossfade?: number; smartDjAutomix?: boolean; gaplessAlbum?: boolean; automixMode?: any }): void {
    if (opts.crossfade !== undefined) this.crossfadeDurationSec = Math.max(0, Math.min(20, opts.crossfade));
    if (opts.smartDjAutomix !== undefined) this.smartDjEnabled = opts.smartDjAutomix;
    if (opts.gaplessAlbum !== undefined) this.gaplessAlbum = opts.gaplessAlbum;
    if (opts.automixMode !== undefined) this.automixMode = opts.automixMode;
    this.recomputePlan();
  }

  public async setAudioDevice(device: string): Promise<void> {
    this.audioDevice = device || 'auto';
    updateSettings({ audioDevice: this.audioDevice });
    await this.sendDeckCommand(this.getActiveDeck(), ['set_property', 'audio-device', this.audioDevice]);
  }

  public listAudioDevices(): Promise<Array<{ id: string; description: string }>> {
    return new Promise((resolve) => {
      execFile('mpv', ['--audio-device=help'], { timeout: 5000 }, (_err, stdout) => {
        const lines = (stdout || '').split('\n');
        const devices: Array<{ id: string; description: string }> = [{ id: 'auto', description: 'System Default (Auto)' }];
        for (const line of lines) {
          const m = line.match(/^\s+'([^']+)'\s+\((.+)\)$/);
          if (m) devices.push({ id: m[1], description: m[2] });
        }
        resolve(devices);
      });
    });
  }

  // Sleep Timer
  private emitSleepUpdate(): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      const rem = this.sleepTimerEndMs ? Math.max(0, Math.round((this.sleepTimerEndMs - Date.now()) / 1000)) : null;
      this.mainWindow.webContents.send('player:sleepTimerUpdate', {
        remainingSec: rem,
        afterTrack: this.sleepAfterTrack,
      });
    }
  }

  public setSleepTimer(minutes: number | null, afterTrack = false): void {
    if (this.sleepInterval) {
      clearInterval(this.sleepInterval);
      this.sleepInterval = null;
    }
    if (afterTrack) this.clearGapless();
    this.sleepAfterTrack = afterTrack;
    this.sleepTimerEndMs = minutes && minutes > 0 ? Date.now() + minutes * 60 * 1000 : null;
    this.emitSleepUpdate();

    if (this.sleepTimerEndMs) {
      this.sleepInterval = setInterval(async () => {
        if (!this.sleepTimerEndMs) return;
        const remMs = this.sleepTimerEndMs - Date.now();
        if (remMs <= 8000 && remMs > 0) {
          await this.sendDeckCommand(this.getActiveDeck(), ['set_property', 'volume', this.mpvVolume(remMs / 8000)]);
        }
        if (remMs <= 0) {
          clearInterval(this.sleepInterval!);
          this.sleepInterval = null;
          this.sleepTimerEndMs = null;
          await this.pause();
          await this.sendDeckCommand(this.getActiveDeck(), ['set_property', 'volume', this.mpvVolume()]);
          this.emitToast('Sleep timer: playback paused', 'info');
        }
        this.emitSleepUpdate();
      }, 1000);
    }
  }

  public getStatus(): PlayerStatus {
    const d = this.getActiveDeck();
    const standby = this.getStandbyDeck();
    return {
      isPlaying: !d.paused,
      position: d.position,
      duration: d.duration,
      volume: this.volume,
      speed: this.currentSpeed,
      pitchSemitones: this.pitchSemitones,
      currentUrl: d.currentUrl,
      currentTrackId: d.currentTrackId,
      activeDeck: this.activeDeckId,
      standbyPrepared: standby.prepared,
      standbyTrackId: standby.prepared ? standby.currentTrackId : null,
      automixing: this.isAutomixing,
      automixPlan: this.currentPlan,
      sleepRemainingSec: this.sleepTimerEndMs ? Math.max(0, Math.round((this.sleepTimerEndMs - Date.now()) / 1000)) : null,
      sleepAfterTrack: this.sleepAfterTrack,
    };
  }

  public prewarm(): void {
    void this.ensureDeckSpawned(this.decks[this.activeDeckId]);
  }

  public hasRunningChildren(): boolean {
    return isChildProcessAlive(this.decks.A.proc) || isChildProcessAlive(this.decks.B.proc);
  }

  public forceKillAll(): void {
    this.isShuttingDown = true;
    this.clearStandbyIdleTimer();
    if (this.forceKillTimer) {
      clearTimeout(this.forceKillTimer);
      this.forceKillTimer = null;
    }
    for (const id of ['A', 'B'] as const) {
      const d = this.decks[id];
      if (d.persistentSocket) {
        try { d.persistentSocket.destroy(); } catch { /* ignore */ }
        d.persistentSocket = null;
      }
    }
    killChildProcessesSync([this.decks.A.proc, this.decks.B.proc], 'SIGKILL');
    this.decks.A.proc = null;
    this.decks.B.proc = null;
    if (process.platform !== 'win32') {
      for (const id of ['A', 'B'] as const) {
        const d = this.decks[id];
        if (fs.existsSync(d.ipcPath)) {
          try { fs.unlinkSync(d.ipcPath); } catch { /* ignore */ }
        }
      }
      unlinkPidSockets(process.pid);
    }
  }

  public shutdown(): void {
    this.isShuttingDown = true;
    this.clearStandbyIdleTimer();
    this.cancelAutomix();
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.sleepInterval) {
      clearInterval(this.sleepInterval);
      this.sleepInterval = null;
    }
    for (const id of ['A', 'B'] as const) {
      const d = this.decks[id];
      if (d.persistentSocket) {
        try { d.persistentSocket.destroy(); } catch { /* ignore */ }
        d.persistentSocket = null;
      }
    }
    const signaled = killChildProcessesSync([this.decks.A.proc, this.decks.B.proc], 'SIGTERM');
    if (signaled > 0 && !this.forceKillTimer) {
      this.forceKillTimer = setTimeout(() => {
        this.forceKillTimer = null;
        this.forceKillAll();
      }, 250);
      this.forceKillTimer.unref();
    }
    if (process.platform !== 'win32') {
      for (const id of ['A', 'B'] as const) {
        const d = this.decks[id];
        if (fs.existsSync(d.ipcPath)) {
          try { fs.unlinkSync(d.ipcPath); } catch { /* ignore */ }
        }
      }
      unlinkPidSockets(process.pid);
    }
  }
}

export const playerInstance = new DualDeckMpvPlayer();

let playerHooks: PlayerHooks = {};

export function setupPlayerIPC(win?: BrowserWindow, hooks: PlayerHooks = {}): void {
  setupLocalAudioAnalysisIPC(() => playerInstance.getStatus().isPlaying);
  playerHooks = hooks;
  setupOfflineIPC((track, excluded) => resolveUniversalStream(track, undefined, excluded, { priority: 'download' }));
  setupPlaybackCacheIPC();
  setupNativeSpotifyIPC(getSpotifyAudioCredentials);
  if (win) playerInstance.setWindow(win);
  playerInstance.prewarm();
  ipcMain.handle('player:play', async (_e, url: string, meta: TrackPlayMeta) => {
    const res = await playerInstance.play(url, meta);
    if (res.ok && playerInstance.getStatus().currentTrackId === meta?.id) {
      playerHooks.onTrackStart?.(meta);
    }
    return res;
  });
  ipcMain.handle('player:prebufferNext', (_e, nextData: NextQueueTrackData | null) => playerInstance.prebufferNext(nextData));
  ipcMain.handle('player:pause', () => playerInstance.pause());
  ipcMain.handle('player:resume', () => playerInstance.resume());
  ipcMain.handle('player:stop', () => playerInstance.stop());
  ipcMain.handle('player:seek', (_e, sec: number) => playerInstance.seek(sec));
  ipcMain.handle('player:setVolume', async (_e, vol: number) => {
    const res = await playerInstance.setVolume(vol);
    playerHooks.onVolumeChange?.(vol);
    return res;
  });
  ipcMain.handle('player:setSpeed', (_e, speed: number) => playerInstance.setSpeed(speed));
  ipcMain.handle('player:setNormalization', (_e, enabled: boolean) => playerInstance.setDspOptions({ normalization: enabled }));
  ipcMain.handle('player:setDsp', (_e, opts: any) => playerInstance.setDspOptions(opts));
  ipcMain.handle('player:setCrossfade', (_e, sec: number) => playerInstance.setAutomixConfig({ crossfade: sec }));
  ipcMain.handle('player:setSmartDjAutomix', (_e, enabled: boolean) => playerInstance.setAutomixConfig({ smartDjAutomix: enabled }));
  ipcMain.handle('player:setAutomixConfig', (_e, opts: any) => playerInstance.setAutomixConfig(opts));
  ipcMain.handle('player:setEqualizer', (_e, cfg: any) => playerInstance.setEqualizer(cfg));
  ipcMain.handle('player:getAudioDevices', () => playerInstance.listAudioDevices());
  ipcMain.handle('player:setAudioDevice', (_e, dev: string) => playerInstance.setAudioDevice(dev));
  ipcMain.handle('player:setSleepTimer', (_e, minutes: number | null, afterTrack = false) => playerInstance.setSleepTimer(minutes, afterTrack));
  ipcMain.handle('player:setAbLoop', (_e, a: number | null, b: number | null) => playerInstance.setAbLoop(a, b));
  ipcMain.handle('player:getStatus', () => ({
    ...playerInstance.getStatus(),
    quality: streamQuality(getDb().settings.audioQualityMode),
  }));
  ipcMain.handle('player:auditQuality', async (_e, urlOrPath?: string) => {
    const target = urlOrPath || playerInstance.getStatus().currentUrl;
    if (!target) return null;
    try {
      return await auditTrackAcousticQuality(target);
    } catch {
      return null;
    }
  });

  const runFile = promisify(execFile);
  const encoders = {
    mp3: ['-c:a', 'libmp3lame', '-b:a', '320k'],
    flac: ['-c:a', 'flac'],
    opus: ['-c:a', 'libopus', '-b:a', '192k'],
  };
  ipcMain.handle('player:downloadTrack', async (_event, track: {
    id: string; title: string; artist: string; album?: string; duration?: number;
    source?: string; path?: string; spotifyUri?: string; isrc?: string;
    format?: DownloadFormat; lrc?: string;
  }) => {
    const settings = getDb().settings;
    const requestedFormat = track.format ?? settings.downloadFormat;
    const format = requestedFormat === 'mp3' || requestedFormat === 'opus' || requestedFormat === 'flac'
      ? requestedFormat : 'original';
    const directory = settings.downloadPath || path.join(app.getPath('music'), 'ArchiveTune Downloads');
    const name = Array.from(`${track.artist} - ${track.title}`.replace(/[\\/:*?"<>|\x00-\x1f%]/g, '_')).slice(0, 75).join('').trim();
    let temporaryDir: string | undefined;
    try {
      const prefix = track.id.split(':', 1)[0];
      const knownSources = ['spotify', 'soundcloud', 'youtube', 'tidal', 'qobuz', 'deezer', 'jiosaavn', 'apple', 'yandex', 'vk', 'zvuk'];
      const source = track.source || (track.path && !track.path.startsWith('http') ? 'local' : knownSources.includes(prefix) ? prefix : 'youtube');
      await fs.promises.mkdir(directory, { recursive: true });
      temporaryDir = await fs.promises.mkdtemp(path.join(directory, '.archivetune-'));
      const scratch = temporaryDir;
      const options = { timeout: 180000 };
      const save = async (url: string, headers: Record<string, string> | undefined, stream: SmartStreamResolution) => {
        const audio = path.join(scratch, `audio.${downloadExtension(format, stream.codec)}`);
        const args = ['-nostdin', '-v', 'error', '-xerror', '-y'];
        if (/^https?:/i.test(url) && headers && Object.keys(headers).length) {
          args.push('-headers', Object.entries(headers).map(([key, value]) => `${key}: ${value}\r\n`).join(''));
        }
        args.push('-i', url, '-map', '0:a:0', '-vn');
        if (settings.embedMetadataAndLyrics) {
          args.push('-metadata', `title=${track.title}`, '-metadata', `artist=${track.artist}`);
          if (track.album) args.push('-metadata', `album=${track.album}`);
        }
        args.push(...(format === 'original' ? ['-c:a', 'copy'] : encoders[format]), audio);
        try {
          await runFile('ffmpeg', args, options);
          if (!(await fs.promises.stat(audio)).size) throw new Error('Downloaded audio file is empty');
          return audio;
        } catch (error) {
          await fs.promises.rm(audio, { force: true });
          throw error;
        }
      };
      let saved: { value: string; stream: SmartStreamResolution } | undefined;
      try {
        saved = await saveResolvedAudio(
          excluded => resolveUniversalStream({ ...track, source }, undefined, excluded, { priority: 'download' }),
          save,
        );
      } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
            return { ok: false, error: 'FFmpeg is not installed' };
          }
          return { ok: false, error: 'FFmpeg failed to save audio from the selected source' };
      }
      if (!saved) {
        const id = track.id.replace(/^youtube:/, '');
        if ((source !== 'youtube' && !track.id.startsWith('youtube:')) || !/^[A-Za-z0-9_-]{11}$/.test(id)) {
          return { ok: false, error: 'No downloadable audio stream found' };
        }
        const args = ['-f', 'bestaudio', '--no-playlist', '--print', 'after_move:filepath',
          '--no-simulate', '-o', path.join(scratch, 'audio.%(ext)s')];
        if (format !== 'original') args.push('-x', '--audio-format', format);
        if (format === 'mp3') args.push('--audio-quality', '320K');
        if (settings.embedMetadataAndLyrics) {
          args.push('--add-metadata');
          if (format !== 'original') args.push('--embed-thumbnail');
        }
        try {
          const { stdout } = await runFile('yt-dlp', [...args, '--', `https://www.youtube.com/watch?v=${id}`], options);
          const value = stdout.trim();
          if (path.dirname(value) !== scratch || !/^audio\.[a-z0-9]+$/i.test(path.basename(value))) {
            throw new Error('Unexpected YouTube download path');
          }
          saved = {
            value,
            stream: { streamUrl: null, actualSource: 'youtube', originalSource: source,
              qualityLabel: 'YouTube Audio', lossless: false, switched: false },
          };
        } catch (error) {
          return {
            ok: false,
            error: (error as NodeJS.ErrnoException).code === 'ENOENT'
              ? 'yt-dlp is not installed'
              : 'YouTube did not provide downloadable audio',
          };
        }
      }
      if (!(await fs.promises.stat(saved.value)).size) return { ok: false, error: 'Downloaded audio file is empty' };
      const extension = path.extname(saved.value).slice(1);
      let codec = format === 'original' ? saved.stream.codec : format;
      if (!codec) {
        const probe = await runFile('ffprobe', ['-v', 'error', '-select_streams', 'a:0',
          '-show_entries', 'stream=codec_name', '-of', 'default=nw=1:nk=1', saved.value], { timeout: 5000 }).catch(() => null);
        codec = probe?.stdout.trim() || undefined;
      }
      const attribution = downloadedAudio(saved.stream, extension, codec);
      const filePath = path.join(directory, `${name}.${extension}`);
      await fs.promises.rename(saved.value, filePath);
      if (track.lrc && settings.embedMetadataAndLyrics) {
        try {
          await fs.promises.writeFile(path.join(directory, `${name}.lrc`), track.lrc, 'utf8');
        } catch {
          return { ok: true, filePath, attribution, warning: 'Failed to save lyrics file' };
        }
      }
      return { ok: true, filePath, attribution };
    } catch {
      return { ok: false, error: 'Failed to write audio file to the downloads folder' };
    } finally {
      if (temporaryDir) await fs.promises.rm(temporaryDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
