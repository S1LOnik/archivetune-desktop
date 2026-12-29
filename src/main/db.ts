import { defaultSourceOrder } from '../shared/musicSources';
import type { LyricsProvider } from '../shared/lyricsPriority';
import type { DownloadFormat } from '../shared/downloadAudio';
import {
  DEFAULT_THEME_COLOR_SOURCE,
  resolveThemeColorSource,
  type ThemeColorSource,
} from '../shared/themeColorSource';
/**
 * db.ts — Persistent Database & State Engine for ArchiveTune Desktop V2
 *
 * Provides transactional persistence across restarts (mirroring Android Room + DataStore):
 * - Multi-Source Routing & Quality Preferences (Tidal, Qobuz, Deezer, JioSaavn, Apple Music, YTM, SoundCloud, Spotify)
 * - Smart DJ Automix, Dual-Deck Crossfade & DSP Chain settings
 * - Local Library tracks, Liked Songs, Custom Playlists with Tags, Play History, Persistent Queue
 * - Detailed Listening Stats & Wrapped Telemetry
 * - Shazam Music Recognition History, Blocked Artists, Integration Tokens (Spotify/Last.fm/ListenBrainz)
 * - Full Backup / Restore (.json) + SQLite mirror (archivetune.db)
 */

import { app, dialog, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { Worker } from 'node:worker_threads';
import type { WriteRequest } from './dbWriter';
import { execFileSync } from 'child_process';
import { DEFAULT_LYRICS_GITHUB_REPO } from '../shared/lyricsArchiveConfig';
import {
  getLikedTimestamp,
  reconcileLikedTimestamps,
  sortLikedByAddedAt,
} from '../shared/libraryHelpers';
import {
  clampTempoRatio,
  type AlignmentSource,
  type LyricsAlignmentRecord,
} from '../shared/lyricsTempoSync';

export type PlayerStyleId =
  | 'flamingo'
  | 'v8_immersive'
  | 'v10_expressive'
  | 'bitchord'
  | 'simpmusic'
  | 'spatialflow'
  | 'tiktok'
  | 'classic';

export type AudioSourceId =
  | 'tidal'
  | 'qobuz'
  | 'deezer'
  | 'jiosaavn'
  | 'yandex'
  | 'vk'
  | 'zvuk'
  | 'apple'
  | 'youtube'
  | 'soundcloud'
  | 'spotify';

export type AutomixMode = 'auto' | 'dj_blend' | 'filter_ride' | 'equal_power' | 'gapless';

export interface Loudness {
  lufs?: number;
  replayGainDb?: number;
  truePeakDb?: number;
  samplePeak?: number;
}

export interface TrackLevels {
  track?: Loudness;
  album?: Loudness;
}

export interface PersistedTrack {
  levels?: TrackLevels;
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  duration: number;
  source: AudioSourceId | 'local';
  path?: string;
  spotifyUri?: string;
  isrc?: string;
  addedAt?: number;
  likedAt?: number;
  timestampEstimated?: boolean;
  codec?: string;
  bitrate?: number;
  sampleRate?: number;
  bitDepth?: number;
  lossless?: boolean;
  resolvedFrom?: string;
}

export interface PersistedPlaylist {
  id: string;
  name: string;
  description?: string;
  thumbnail?: string;
  source: 'local' | 'spotify' | 'youtube' | 'soundcloud' | 'imported';
  externalId?: string;
  tags?: string[];
  trackCount: number;
  tracks: PersistedTrack[];
  updatedAt: number;
}

export interface TrackListenStat {
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  source: string;
  count: number;
  totalSec: number;
  lastPlayedAt: number;
}

export interface ListeningStats {
  totalPlays: number;
  totalSeconds: number;
  tracks: Record<string, TrackListenStat>;
  dailyMinutes: Record<string, number>; // YYYY-MM-DD -> minutes
  hourlyCounts: number[]; // 24 buckets
}

export interface RecognitionHistoryItem {
  id: string;
  title: string;
  artist: string;
  album?: string;
  thumbnail?: string;
  timestamp: number;
  source: 'shazam';
}

export interface AppSettings {
  theme: 'dark' | 'light' | 'amoled';
  seedColor: string;
  themeColorSource: ThemeColorSource;
  dynamicColorFromArt: boolean;
  uiScale: number;
  playerStyle: PlayerStyleId;
  visualizerEnabled: boolean;
  visualizerStyle: 'bars' | 'wave' | 'circular';
  volume: number;
  speed: number;
  pitchSemitones: number; // -12 to +12
  repeat: 'none' | 'one' | 'all';
  shuffle: boolean;
  bitPerfect?: boolean;
  normalization: boolean;
  bassBoost: number; // 0 to 12 dB
  stereoWidener: number; // 0 to 1.0
  crossfade: number; // 0 to 20 seconds
  smartDjAutomix: boolean;
  smartDjBackgroundAnalysis: boolean;
  automixMode: AutomixMode;
  gaplessAlbum: boolean;
  silenceSkip: boolean;
  audioDevice: string; // 'auto' or specific mpv audio device name
  eqEnabled: boolean;
  eqPreset: string;
  eqBands: number[]; // 10 bands: 31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k

  // Smart Multi-Source Routing & Integrations
  preferredAudioSource: 'auto' | AudioSourceId;
  sourceOrder: AudioSourceId[];
  enabledSources: Record<AudioSourceId, boolean>;
  universalFallback: boolean;
  audioQualityMode: import('../shared/smartAutoQuality').QualityMode;
  autoUpgradeLossless: boolean;
  tidalQuality: 'HI_RES_LOSSLESS' | 'LOSSLESS' | 'HIGH';
  qobuzQuality: 'HI_RES_192' | 'LOSSLESS' | 'MP3_320';
  deezerQuality: 'FLAC' | 'MP3_320' | 'MP3_128';
  saavnQuality: '320' | '160';
  soundcloudQuality: 'OPUS_160' | 'MP3_128';
  musicCredentials?: Partial<Record<import('../shared/musicSources').MusicSource, string>>;
  appleStorefront?: string;
  tidalToken: string;
  qobuzToken: string;
  deezerArl: string;
  soundcloudToken: string;
  youtubeCookie: string;

  // SponsorBlock
  sponsorBlockEnabled: boolean;
  sponsorBlockCategories: string[];

  // Lyrics & Canvas
  canvasEnabled: boolean;
  lyricsOffset: number;
  lyricsFontSize: 'small' | 'medium' | 'large';
  lyricsWordByWord: boolean;
  lyricsRomanize: boolean;
  lyricsTranslate: boolean;
  lyricsTranslateLang: string;
  lyricsAudioAlignEnabled: boolean;
  lyricsPreferredProvider: LyricsProvider;
  lyricsPrioritizeWords: boolean;
  lyricsGithubEnabled: boolean;
  lyricsGithubRepo: string;

  // Downloads
  downloadFormat: DownloadFormat;
  downloadPath: string;
  playbackCacheMB: number;
  nativeSpotifyEnabled: boolean;
  embedMetadataAndLyrics: boolean;

  // Desktop & Social Integrations
  closeToTray: boolean;
  mprisEnabled: boolean;
  discordRpc: boolean;
  localApiEnabled: boolean;
  hardwareAcceleration: boolean;
  lastfmApiKey: string;
  lastfmSecret: string;
  lastfmSessionKey: string;
  listenBrainzEnabled: boolean;
  listenBrainzToken: string;

  // Notifications & Audio UX + Granular Customizations
  showSmartSwitchToasts: boolean;
  exponentialVolume: boolean;
  audioCompressor: boolean;
  aiContentFilter: boolean;
  poToken: string;
  webClientPoTokenEnabled: boolean;
  autoSwitchThreshold: number; // 70..98% match threshold for smart auto-switch
  preferLosslessOverExact: boolean;
  autoSyncSpotify: boolean;
  autoSyncYtm: boolean;
  autoSyncSc: boolean;
  autoRadioOnQueueEnd: boolean;
  prebufferNextTrack: boolean;
  compactTrackRows: boolean;
  ambientBackgroundBlur: boolean;
  reduceInterfaceMotion: boolean;
  interfaceMotionPreset: 'balanced' | 'snappy' | 'bouncy' | 'smooth';
  glassEffect: 'off' | 'soft' | 'full';
  replayGainMode: 'off' | 'track' | 'album';
  targetLoudnessLufs: number;
  keyboardShortcutsEnabled: boolean;
}

export interface SavedYouTubeAccount {
  id: string;
  name: string;
  email: string;
  channelHandle: string;
  avatarUrl?: string;
  cookie: string;
  visitorData?: string;
  dataSyncId?: string;
  ytmSync: boolean;
  addedAt: number;
}

export interface SoundCloudAccountState {
  oauthToken: string;
  user: {
    id: number;
    username: string;
    fullName?: string;
    avatarUrl?: string;
    followersCount?: number;
  } | null;
  scSyncEnabled: boolean;
}

export interface DatabaseSchema {
  version: number;
  settings: AppSettings;
  directories: string[];
  pinnedMixes: Record<string, string[]>;
  localTracks: PersistedTrack[];
  likedSongs: PersistedTrack[];
  playlists: PersistedPlaylist[];
  history: PersistedTrack[];
  blockedArtists: string[];
  recognitionHistory: RecognitionHistoryItem[];
  lyricsAlignments: Record<string, LyricsAlignmentRecord>;
  stats: ListeningStats;
  youtubeAuth: {
    activeAccountId: string | null;
    savedAccounts: SavedYouTubeAccount[];
  };
  soundcloudAuth: SoundCloudAccountState;
  queueState: {
    currentTrack: PersistedTrack | null;
    queue: PersistedTrack[];
    originalQueue: PersistedTrack[];
    queueIndex: number;
    position: number;
  };
}

function migrateSourceSettings(settings: Partial<AppSettings> = {}) {
  const order = Array.isArray(settings.sourceOrder) ? settings.sourceOrder : [];
  const enabledSources = { ...DEFAULT_SETTINGS.enabledSources };
  for (const id of DEFAULT_SOURCE_ORDER) {
    const enabled = settings.enabledSources?.[id];
    if (typeof enabled === 'boolean') enabledSources[id] = enabled;
  }
  return {
    enabledSources,
    sourceOrder: [...new Set([...order.filter(id => DEFAULT_SOURCE_ORDER.includes(id)), ...DEFAULT_SOURCE_ORDER])],
  };
}

export const DEFAULT_SOURCE_ORDER: AudioSourceId[] = [...defaultSourceOrder];

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  seedColor: '#cbb9f5',
  themeColorSource: DEFAULT_THEME_COLOR_SOURCE,
  dynamicColorFromArt: false,
  uiScale: 1.0,
  playerStyle: 'flamingo',
  visualizerEnabled: true,
  visualizerStyle: 'bars',
  volume: 0.85,
  speed: 1.0,
  pitchSemitones: 0,
  repeat: 'none',
  shuffle: false,
  normalization: false,
  bassBoost: 0,
  stereoWidener: 0,
  crossfade: 6,
  smartDjAutomix: true,
  smartDjBackgroundAnalysis: false,
  automixMode: 'auto',
  gaplessAlbum: true,
  silenceSkip: false,
  audioDevice: 'auto',
  eqEnabled: false,
  eqPreset: 'Flat',
  eqBands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],

  preferredAudioSource: 'auto',
  sourceOrder: [...DEFAULT_SOURCE_ORDER],
  enabledSources: {
    tidal: true,
    qobuz: true,
    deezer: true,
    jiosaavn: true,
    yandex: true, vk: true, zvuk: true, apple: true,
    youtube: true,
    soundcloud: true,
    spotify: true,
  },
  universalFallback: true,
  audioQualityMode: 'manual',
  autoUpgradeLossless: true,
  tidalQuality: 'LOSSLESS',
  qobuzQuality: 'LOSSLESS',
  deezerQuality: 'FLAC',
  saavnQuality: '320',
  soundcloudQuality: 'MP3_128',
  tidalToken: '',
  qobuzToken: '',
  deezerArl: '',
  soundcloudToken: '',
  youtubeCookie: '',

  sponsorBlockEnabled: true,
  sponsorBlockCategories: ['sponsor', 'intro', 'outro', 'selfpromo', 'music_offtopic'],

  canvasEnabled: true,
  lyricsOffset: 0,
  lyricsFontSize: 'medium',
  lyricsWordByWord: true,
  lyricsRomanize: true,
  lyricsTranslate: false,
  lyricsTranslateLang: 'en',
  lyricsAudioAlignEnabled: true,
  lyricsPreferredProvider: 'Lyrics Archive',
  lyricsPrioritizeWords: false,
  lyricsGithubEnabled: false,
  lyricsGithubRepo: DEFAULT_LYRICS_GITHUB_REPO,

  downloadFormat: 'original',
  downloadPath: '',
  playbackCacheMB: 512,
  nativeSpotifyEnabled: false,
  embedMetadataAndLyrics: true,

  closeToTray: false,
  mprisEnabled: true,
  discordRpc: true,
  localApiEnabled: false,
  hardwareAcceleration: true,
  lastfmApiKey: '',
  lastfmSecret: '',
  lastfmSessionKey: '',
  listenBrainzEnabled: false,
  listenBrainzToken: '',

  showSmartSwitchToasts: true,
  exponentialVolume: true,
  audioCompressor: false,
  aiContentFilter: false,
  poToken: '',
  webClientPoTokenEnabled: false,
  autoSwitchThreshold: 88,
  preferLosslessOverExact: true,
  autoSyncSpotify: true,
  autoSyncYtm: true,
  autoSyncSc: true,
  autoRadioOnQueueEnd: true,
  prebufferNextTrack: true,
  compactTrackRows: false,
  ambientBackgroundBlur: true,
  reduceInterfaceMotion: false,
  interfaceMotionPreset: 'balanced',
  glassEffect: 'full',
  replayGainMode: 'track',
  targetLoudnessLufs: -14,
  keyboardShortcutsEnabled: true,
};

const DEFAULT_STATS: ListeningStats = {
  totalPlays: 0,
  totalSeconds: 0,
  tracks: {},
  dailyMinutes: {},
  hourlyCounts: new Array(24).fill(0),
};

const DEFAULT_DB: DatabaseSchema = {
  version: 3,
  settings: { ...DEFAULT_SETTINGS },
  directories: [],
  pinnedMixes: {},
  localTracks: [],
  likedSongs: [],
  playlists: [],
  history: [],
  blockedArtists: [],
  recognitionHistory: [],
  lyricsAlignments: {},
  stats: { ...DEFAULT_STATS, hourlyCounts: new Array(24).fill(0) },
  youtubeAuth: {
    activeAccountId: null,
    savedAccounts: [],
  },
  soundcloudAuth: {
    oauthToken: '',
    user: null,
    scSyncEnabled: false,
  },
  queueState: {
    currentTrack: null,
    queue: [],
    originalQueue: [],
    queueIndex: -1,
    position: 0,
  },
};

let dbCache: DatabaseSchema | null = null;
let saveDebounceTimer: NodeJS.Timeout | null = null;
let sqliteSavePending = false;

function getDataDir(): string {
  if (process.env.ARCHIVETUNE_DATA_DIR) {
    return process.env.ARCHIVETUNE_DATA_DIR;
  }
  try {
    return app.getPath('userData');
  } catch {
    return path.join(os.homedir(), '.config', 'archivetune-desktop');
  }
}

export function __resetDbCacheForTests(): void {
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = null;
  sqliteSavePending = false;
  dbCache = null;
}

function hydrateAlignmentsFromSqlite(sqliteFile: string): Record<string, LyricsAlignmentRecord> {
  const out: Record<string, LyricsAlignmentRecord> = {};
  if (!fs.existsSync(sqliteFile)) return out;
  try {
    const columnsRaw = execFileSync(
      'sqlite3',
      ['-batch', '-noheader', sqliteFile, "SELECT lower(name) FROM pragma_table_info('lyrics_alignments');"],
      { encoding: 'utf-8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] },
    ).trim();
    const hasVersionKey = columnsRaw.split('\n').includes('lyrics_version_key');
    const query = hasVersionKey
      ? 'SELECT track_id, tempo_ratio, offset_ms, alignment_source, confidence, lyrics_version_key, updated_at FROM lyrics_alignments;'
      : 'SELECT track_id, tempo_ratio, offset_ms, alignment_source, confidence, updated_at FROM lyrics_alignments;';
    const raw = execFileSync(
      'sqlite3',
      ['-json', sqliteFile, query],
      { encoding: 'utf-8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    const rows = JSON.parse(raw || '[]');
    if (Array.isArray(rows)) {
      for (const row of rows) {
        if (!row?.track_id) continue;
        out[String(row.track_id)] = {
          trackId: String(row.track_id),
          tempoRatio: clampTempoRatio(Number(row.tempo_ratio ?? 1)),
          offsetMs: Math.round(Number(row.offset_ms ?? 0)),
          alignmentSource: (row.alignment_source as AlignmentSource) || 'none',
          confidence: row.confidence != null ? Number(row.confidence) : undefined,
          ...(typeof row.lyrics_version_key === 'string' && row.lyrics_version_key
            ? { lyricsVersionKey: row.lyrics_version_key }
            : {}),
          updatedAt: Number(row.updated_at || Date.now()),
        };
      }
    }
  } catch {
    // Table may not exist yet or sqlite3 CLI unavailable; safe to ignore.
  }
  return out;
}

function getDbJsonPath(): string {
  return path.join(getDataDir(), 'archivetune-state.json');
}

function getSqlitePath(): string {
  return path.join(getDataDir(), 'archivetune.db');
}

function restoreSettings(settings?: Partial<AppSettings>): AppSettings {
  const themeColorSource = resolveThemeColorSource(settings ?? {});
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    themeColorSource,
    dynamicColorFromArt: themeColorSource === 'song',
    ...migrateSourceSettings(settings ?? {}),
  };
}

export function getDb(): DatabaseSchema {
  if (dbCache) return dbCache;
  const jsonPath = getDbJsonPath();
  try {
    const tmp = jsonPath + '.tmp';
    if (fs.existsSync(tmp)) {
      try {
        const candidate = JSON.parse(fs.readFileSync(tmp, 'utf8'));
        if (candidate?.settings && Array.isArray(candidate.likedSongs) &&
            (!fs.existsSync(jsonPath) || fs.statSync(tmp).mtimeMs >= fs.statSync(jsonPath).mtimeMs)) {
          fs.renameSync(tmp, jsonPath);
        }
      } catch { /* An incomplete temporary file leaves the committed snapshot intact. */ }
    }
    if (fs.existsSync(jsonPath)) {
      const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
      dbCache = {
        ...DEFAULT_DB,
        ...raw,
        settings: restoreSettings(raw.settings),
        stats: {
          ...DEFAULT_STATS,
          ...(raw.stats || {}),
          hourlyCounts:
            Array.isArray(raw.stats?.hourlyCounts) && raw.stats.hourlyCounts.length === 24
              ? raw.stats.hourlyCounts
              : new Array(24).fill(0),
        },
        youtubeAuth: {
          ...DEFAULT_DB.youtubeAuth,
          ...(raw.youtubeAuth || {}),
          savedAccounts: Array.isArray(raw.youtubeAuth?.savedAccounts)
            ? raw.youtubeAuth.savedAccounts
            : [],
        },
        soundcloudAuth: {
          ...DEFAULT_DB.soundcloudAuth,
          ...(raw.soundcloudAuth || {}),
        },
        lyricsAlignments:
          raw.lyricsAlignments && typeof raw.lyricsAlignments === 'object'
            ? raw.lyricsAlignments
            : hydrateAlignmentsFromSqlite(getSqlitePath()),
        queueState: {
          ...DEFAULT_DB.queueState,
          ...(raw.queueState || {}),
        },
      };
      const loaded = dbCache!;
      const normalizedLiked = normalizeLikedTracks(loaded.likedSongs);
      if (hasLikedChanges(loaded.likedSongs, normalizedLiked)) {
        loaded.likedSongs = normalizedLiked;
        scheduleSaveDb(250, true);
      }
      return loaded;
    }
  } catch (err) {
    console.warn('[DB] Failed to read state JSON, using defaults:', err);
  }
  dbCache = JSON.parse(JSON.stringify(DEFAULT_DB));
  const sqliteAlignments = hydrateAlignmentsFromSqlite(getSqlitePath());
  if (Object.keys(sqliteAlignments).length > 0) {
    dbCache!.lyricsAlignments = sqliteAlignments;
  }
  return dbCache!;
}

let writer: Worker | undefined;
let revision = 0;
let pending: WriteRequest | undefined;
let active: Promise<void> | undefined;

function write(request: WriteRequest): Promise<void> {
  return new Promise((resolve, reject) => {
    const thread = writer ??= new Worker(path.join(__dirname, 'dbWriter.js'));
    const finish = (error?: Error) => {
      thread.off('error', fail);
      thread.off('exit', exit);
      thread.off('message', done);
      thread.unref();
      if (error) reject(error);
      else resolve();
    };
    const fail = (error: Error) => { writer = undefined; finish(error); };
    const exit = (code: number) => fail(new Error(`DB writer exited with code ${code}`));
    const done = (reply: { revision: number; error?: string }) => {
      if (reply.revision !== request.revision) return;
      finish(reply.error ? new Error(reply.error) : undefined);
    };
    thread.once('error', fail);
    thread.once('exit', exit);
    thread.on('message', done);
    thread.ref();
    try { thread.postMessage(request); } catch (error) { finish(error as Error); }
  });
}

async function drainWrites() {
  while (pending) {
    const request = pending;
    pending = undefined;
    try {
      await write(request);
    } catch (error) {
      console.error('[DB] Failed to save revision', request.revision, error);
    }
  }
  active = undefined;
}

function persistDb(updateSqlite: boolean): void {
  if (!dbCache) return;
  // Keep at most one snapshot in flight. A newer save subsumes all queued mutations.
  pending = { revision: ++revision, dir: getDataDir(), db: dbCache, mirror: updateSqlite || !!pending?.mirror };
  active ??= drainWrites();
}

export async function flushDb(): Promise<void> {
  saveDbImmediate();
  while (active) await active;
}

export function saveDbImmediate(): void {
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = null;
  sqliteSavePending = false;
  persistDb(true);
}

function scheduleSaveDb(delayMs: number, updateSqlite = true): void {
  sqliteSavePending ||= updateSqlite;
  if (saveDebounceTimer) clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => {
    saveDebounceTimer = null;
    const shouldUpdateSqlite = sqliteSavePending;
    sqliteSavePending = false;
    persistDb(shouldUpdateSqlite);
  }, delayMs);
}

export function pinMix(id: string, tracks: string[]): void {
  if (!id || !Array.isArray(tracks) || tracks.some(track => typeof track !== 'string' || !track))
    throw new Error('Invalid mix');
  const db = getDb();
  db.pinnedMixes = { ...db.pinnedMixes, [id]: [...new Set(tracks)] };
  if (!tracks.length) delete db.pinnedMixes[id];
  scheduleSaveDb(200, false);
}

export function updateSettings(partial: Partial<AppSettings>): AppSettings {
  const db = getDb();
  const nextThemeColorSource =
    partial.themeColorSource !== undefined || partial.dynamicColorFromArt !== undefined
      ? resolveThemeColorSource({
          themeColorSource: partial.themeColorSource,
          dynamicColorFromArt: partial.dynamicColorFromArt,
        })
      : db.settings.themeColorSource;
  db.settings = {
    ...db.settings,
    ...partial,
    themeColorSource: nextThemeColorSource,
    dynamicColorFromArt: nextThemeColorSource === 'song',
    enabledSources: partial.enabledSources
      ? { ...db.settings.enabledSources, ...partial.enabledSources }
      : db.settings.enabledSources,
  };
  scheduleSaveDb(120);
  return db.settings;
}

function likedTrackKey(track: Pick<PersistedTrack, 'id' | 'source'>): string {
  return `${track.source}:${track.id}`;
}

function collectReferenceTimestamps(tracks: readonly PersistedTrack[]): number[] {
  // Estimates must never become reference dates for another bulk import.
  return tracks.filter((t) => !t.timestampEstimated).map(getLikedTimestamp).filter((ts) => ts > 0);
}

function groupBySource(tracks: readonly PersistedTrack[]): Map<string, PersistedTrack[]> {
  const groups = new Map<string, PersistedTrack[]>();
  for (const track of tracks) {
    const src = track.source || 'unknown';
    const list = groups.get(src);
    if (list) list.push(track);
    else groups.set(src, [track]);
  }
  return groups;
}

function normalizeLikedTracks(
  tracks: readonly PersistedTrack[],
  previousByKey?: ReadonlyMap<string, PersistedTrack>,
  now = Date.now(),
): PersistedTrack[] {
  if (tracks.length === 0) return [];
  const referenceTimestamps = collectReferenceTimestamps(tracks);
  const reconciled: PersistedTrack[] = [];
  for (const sourceTracks of groupBySource(tracks).values()) {
    reconciled.push(
      ...reconcileLikedTimestamps(sourceTracks, {
        previousByKey,
        referenceTimestamps,
        now,
      }),
    );
  }
  return sortLikedByAddedAt(reconciled);
}

function hasLikedChanges(before: readonly PersistedTrack[], after: readonly PersistedTrack[]): boolean {
  if (before.length !== after.length) return true;
  for (let i = 0; i < before.length; i++) {
    const a = before[i];
    const b = after[i];
    if (
      a.id !== b.id ||
      a.source !== b.source ||
      a.addedAt !== b.addedAt ||
      a.likedAt !== b.likedAt ||
      Boolean(a.timestampEstimated) !== Boolean(b.timestampEstimated)
    ) {
      return true;
    }
  }
  return false;
}

export function upsertLikedSongsBatch(tracks: PersistedTrack[], replaceAll = false): PersistedTrack[] {
  const db = getDb();
  const now = Date.now();
  const previous = new Map(db.likedSongs.map((track) => [likedTrackKey(track), track]));

  if (replaceAll) {
    db.likedSongs = normalizeLikedTracks(tracks, previous, now);
  } else {
    // Reconcile per-platform tracks chronologically (mirroring Android SyncUtils)
    // and keep all platforms interleaved by date added.
    const sources = new Set(tracks.map((t) => t.source).filter(Boolean));
    if (sources.size === 1) {
      const src = Array.from(sources)[0];
      const otherTracks = db.likedSongs.filter((t) => t.source !== src);
      const otherRefs = collectReferenceTimestamps(otherTracks);
      const reconciledIncoming = reconcileLikedTimestamps(tracks, {
        previousByKey: previous,
        referenceTimestamps: otherRefs,
        now,
      });

      const combinedRefs = collectReferenceTimestamps([...reconciledIncoming, ...otherTracks]);
      const updatedOther: PersistedTrack[] = [];
      for (const otherGroup of groupBySource(otherTracks).values()) {
        const hasEstimated = otherGroup.some((t) => t.timestampEstimated);
        if (hasEstimated && combinedRefs.length > 0) {
          updatedOther.push(
            ...reconcileLikedTimestamps(otherGroup, {
              previousByKey: previous,
              referenceTimestamps: combinedRefs,
              now,
            }),
          );
        } else {
          updatedOther.push(...otherGroup);
        }
      }
      db.likedSongs = sortLikedByAddedAt([...reconciledIncoming, ...updatedOther]);
    } else {
      const merged = new Map<string, PersistedTrack>();
      for (const t of tracks) {
        merged.set(likedTrackKey(t), t);
      }
      for (const existing of db.likedSongs) {
        const key = likedTrackKey(existing);
        if (!merged.has(key)) merged.set(key, existing);
      }
      db.likedSongs = normalizeLikedTracks(Array.from(merged.values()), previous, now);
    }
  }
  saveDbImmediate();
  return db.likedSongs;
}

export function toggleLikeSong(track: PersistedTrack): { liked: boolean; likedSongs: PersistedTrack[] } {
  const db = getDb();
  const idx = db.likedSongs.findIndex((t) => t.id === track.id && t.source === track.source);
  const fallbackIdx = idx >= 0 ? idx : db.likedSongs.findIndex((t) => t.id === track.id);
  if (fallbackIdx >= 0) {
    db.likedSongs.splice(fallbackIdx, 1);
    saveDbImmediate();
    return { liked: false, likedSongs: db.likedSongs };
  }
  const now = Date.now();
  const nextTrack: PersistedTrack = { ...track, addedAt: now, likedAt: now };
  delete nextTrack.timestampEstimated;
  delete nextTrack.timestampEstimated;
  db.likedSongs = sortLikedByAddedAt([nextTrack, ...db.likedSongs]);
  saveDbImmediate();
  return { liked: true, likedSongs: db.likedSongs };
}

export function recordTrackPlayStats(track: PersistedTrack, secondsListened?: number): ListeningStats {
  const db = getDb();
  const sec = Math.max(0, Math.round(secondsListened ?? (track.duration > 0 ? Math.min(track.duration, 180) : 30)));
  const now = new Date();
  const dayKey = now.toISOString().slice(0, 10);
  const hour = now.getHours();

  db.stats.totalPlays += 1;
  db.stats.totalSeconds += sec;
  db.stats.dailyMinutes[dayKey] = (db.stats.dailyMinutes[dayKey] || 0) + Math.round(sec / 60);
  db.stats.hourlyCounts[hour] = (db.stats.hourlyCounts[hour] || 0) + 1;

  const existing = db.stats.tracks[track.id];
  db.stats.tracks[track.id] = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    thumbnail: track.thumbnail,
    source: track.source,
    count: (existing?.count || 0) + 1,
    totalSec: (existing?.totalSec || 0) + sec,
    lastPlayedAt: Date.now(),
  };

  scheduleSaveDb(500, false);
  return db.stats;
}

export function addRecognitionHistory(item: RecognitionHistoryItem): RecognitionHistoryItem[] {
  const db = getDb();
  db.recognitionHistory = [
    item,
    ...db.recognitionHistory.filter((x) => !(x.title === item.title && x.artist === item.artist)),
  ].slice(0, 100);
  saveDbImmediate();
  return db.recognitionHistory;
}

export const addRecognitionResult = addRecognitionHistory;
export const saveDb = saveDbImmediate;

export function getLyricsAlignment(trackId: string): LyricsAlignmentRecord | null {
  if (!trackId) return null;
  const db = getDb();
  return db.lyricsAlignments?.[trackId] ?? null;
}

export function saveLyricsAlignment(
  record: Omit<LyricsAlignmentRecord, 'updatedAt'> & { updatedAt?: number },
): LyricsAlignmentRecord {
  const db = getDb();
  if (!db.lyricsAlignments) db.lyricsAlignments = {};
  const normalized: LyricsAlignmentRecord = {
    trackId: record.trackId,
    tempoRatio: clampTempoRatio(record.tempoRatio),
    offsetMs: Math.round(record.offsetMs || 0),
    alignmentSource: record.alignmentSource,
    confidence: record.confidence,
    ...(record.lyricsVersionKey ? { lyricsVersionKey: record.lyricsVersionKey } : {}),
    updatedAt: record.updatedAt ?? Date.now(),
  };
  db.lyricsAlignments[record.trackId] = normalized;
  saveDbImmediate();
  return normalized;
}

export function deleteLyricsAlignment(trackId: string): boolean {
  if (!trackId) return false;
  const db = getDb();
  if (!db.lyricsAlignments || !(trackId in db.lyricsAlignments)) return false;
  delete db.lyricsAlignments[trackId];
  saveDbImmediate();
  return true;
}

export const SECRET_SETTING_KEYS = [
  'musicCredentials',
  'tidalToken',
  'qobuzToken',
  'deezerArl',
  'soundcloudToken',
  'youtubeCookie',
  'lastfmApiKey',
  'lastfmSecret',
  'lastfmSessionKey',
  'listenBrainzToken',
  'poToken',
] as const;

const MAX_BACKUP_BYTES = 32 * 1024 * 1024;

const BACKUP_ARRAY_KEYS = [
  'directories',
  'localTracks',
  'likedSongs',
  'playlists',
  'history',
  'blockedArtists',
  'recognitionHistory',
] as const;

const BACKUP_OBJECT_KEYS = [
  'pinnedMixes',
  'lyricsAlignments',
  'stats',
  'queueState',
] as const;

const BACKUP_ALLOWED_KEYS = new Set<string>([
  'version',
  'settings',
  ...BACKUP_ARRAY_KEYS,
  ...BACKUP_OBJECT_KEYS,
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function stripSecretSettings<T extends Partial<AppSettings>>(settings: T): Partial<AppSettings> {
  const clean: Record<string, unknown> = { ...settings };
  for (const key of SECRET_SETTING_KEYS) {
    delete clean[key];
  }
  return clean as Partial<AppSettings>;
}

function publicSettings<T extends Partial<AppSettings>>(settings: T) {
  return stripSecretSettings(settings);
}

function publicState() {
  const db = getDb();
  return {
    ...db,
    settings: publicSettings(db.settings),
    youtubeAuth: {
      activeAccountId: db.youtubeAuth.activeAccountId,
      savedAccounts: db.youtubeAuth.savedAccounts.map(({ cookie: _c, visitorData: _v, dataSyncId: _d, ...rest }) => ({
        ...rest,
        cookie: '',
      })),
    },
    soundcloudAuth: {
      ...db.soundcloudAuth,
      oauthToken: '',
    },
  };
}

function preserveLocalSecrets(
  imported: Partial<AppSettings>,
  current: AppSettings,
): Partial<AppSettings> {
  const merged: Record<string, unknown> = { ...restoreSettings(stripSecretSettings(imported)) };
  for (const key of SECRET_SETTING_KEYS) {
    if (key in current) {
      merged[key] = current[key];
    }
  }
  return merged as Partial<AppSettings>;
}

function validateBackupPayload(parsed: unknown): { ok: true; data: Partial<DatabaseSchema> } | { ok: false; error: string } {
  if (!isPlainObject(parsed)) {
    return { ok: false, error: 'Invalid backup file schema' };
  }
  if (!isPlainObject(parsed.settings)) {
    return { ok: false, error: 'Invalid backup file schema' };
  }
  if (parsed.version !== undefined && (typeof parsed.version !== 'number' || !Number.isFinite(parsed.version))) {
    return { ok: false, error: 'Invalid backup version' };
  }
  for (const key of BACKUP_ARRAY_KEYS) {
    if (parsed[key] !== undefined && !Array.isArray(parsed[key])) {
      return { ok: false, error: `Invalid backup field: ${key}` };
    }
  }
  for (const key of BACKUP_OBJECT_KEYS) {
    if (parsed[key] !== undefined && !isPlainObject(parsed[key])) {
      return { ok: false, error: `Invalid backup field: ${key}` };
    }
  }
  const filtered: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (BACKUP_ALLOWED_KEYS.has(key)) {
      filtered[key] = value;
    }
  }
  return { ok: true, data: filtered as Partial<DatabaseSchema> };
}

export function setupDatabaseIPC(onTrackLiked?: (track: PersistedTrack) => void): void {
  ipcMain.handle('db:getInitialState', () => {
    return publicState();
  });

  ipcMain.handle('db:updateSettings', (_e, partial: Partial<AppSettings>) => {
    if (!isPlainObject(partial)) return publicSettings(getDb().settings);
    const { musicCredentials: _ignored, ...safePartial } = partial;
    return publicSettings(updateSettings(safePartial));
  });

  ipcMain.handle('db:saveQueueState', (_e, queueState: DatabaseSchema['queueState']) => {
    const db = getDb();
    db.queueState = {
      currentTrack: queueState.currentTrack,
      queue: queueState.queue.slice(0, 500),
      originalQueue: queueState.originalQueue.slice(0, 500),
      queueIndex: queueState.queueIndex,
      position: queueState.position,
    };
    scheduleSaveDb(800, false);
    return true;
  });

  ipcMain.handle('db:saveHistory', (_e, history: PersistedTrack[]) => {
    const db = getDb();
    db.history = history.slice(0, 200);
    scheduleSaveDb(500, false);
    return true;
  });

  ipcMain.handle('db:saveLocalLibrary', (_e, directories: string[], localTracks: PersistedTrack[]) => {
    const db = getDb();
    db.directories = directories;
    db.localTracks = localTracks;
    saveDbImmediate();
    return true;
  });

  ipcMain.handle('db:toggleLike', (_e, track: PersistedTrack) => {
    const result = toggleLikeSong(track);
    if (result.liked) onTrackLiked?.(track);
    return result;
  });

  ipcMain.handle('db:upsertLikedBatch', (_e, tracks: PersistedTrack[], replaceAll = false) => {
    return upsertLikedSongsBatch(tracks, replaceAll);
  });

  ipcMain.handle('db:savePlaylist', (_e, playlist: PersistedPlaylist) => {
    const db = getDb();
    const idx = db.playlists.findIndex((p) => p.id === playlist.id);
    const existing = idx >= 0 ? db.playlists[idx] : null;
    const tracks =
      playlist.tracks && playlist.tracks.length > 0
        ? playlist.tracks
        : existing?.tracks && existing.tracks.length > 0
          ? existing.tracks
          : [];
    const trackCount =
      tracks.length > 0 ? tracks.length : playlist.trackCount || existing?.trackCount || 0;
    const updated = { ...playlist, tracks, trackCount, updatedAt: Date.now() };
    if (idx >= 0) db.playlists[idx] = updated;
    else db.playlists.unshift(updated);
    saveDbImmediate();
    return db.playlists;
  });

  ipcMain.handle('db:deletePlaylist', (_e, playlistId: string) => {
    const db = getDb();
    db.playlists = db.playlists.filter((p) => p.id !== playlistId);
    saveDbImmediate();
    return db.playlists;
  });

  ipcMain.handle('db:toggleBlockArtist', (_e, artistName: string) => {
    const db = getDb();
    const norm = artistName.trim().toLowerCase();
    if (!norm) return db.blockedArtists;
    if (db.blockedArtists.includes(norm)) {
      db.blockedArtists = db.blockedArtists.filter((a) => a !== norm);
    } else {
      db.blockedArtists.push(norm);
    }
    saveDbImmediate();
    return db.blockedArtists;
  });

  ipcMain.handle('db:recordStats', (_e, track: PersistedTrack, seconds?: number) => {
    return recordTrackPlayStats(track, seconds);
  });

  ipcMain.handle('db:getStats', () => {
    return getDb().stats;
  });

  ipcMain.handle('db:resetStats', () => {
    const db = getDb();
    db.stats = {
      totalPlays: 0,
      totalSeconds: 0,
      tracks: {},
      dailyMinutes: {},
      hourlyCounts: new Array(24).fill(0),
    };
    saveDbImmediate();
    return db.stats;
  });

  ipcMain.handle('db:getLyricsAlignment', (_e, trackId: string) => {
    return getLyricsAlignment(trackId);
  });

  ipcMain.handle(
    'db:saveLyricsAlignment',
    (
      _e,
      record: Omit<LyricsAlignmentRecord, 'updatedAt'> & { updatedAt?: number },
    ) => {
      return saveLyricsAlignment(record);
    },
  );

  ipcMain.handle('db:deleteLyricsAlignment', (_e, trackId: string) => {
    return deleteLyricsAlignment(trackId);
  });

  ipcMain.handle('db:exportBackup', async () => {
    const result = await dialog.showSaveDialog({
      title: 'Export ArchiveTune Backup',
      defaultPath: `archivetune-backup-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'ArchiveTune Backup JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return { ok: false, canceled: true };
    await fs.promises.writeFile(result.filePath, JSON.stringify(publicState(), null, 2), { encoding: 'utf-8', mode: 0o600 });
    return { ok: true, filePath: result.filePath };
  });

  ipcMain.handle('db:importBackup', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Import ArchiveTune Backup',
      properties: ['openFile'],
      filters: [{ name: 'ArchiveTune Backup JSON', extensions: ['json'] }],
    });
    if (result.canceled || result.filePaths.length === 0) return { ok: false, canceled: true };
    try {
      const stat = await fs.promises.stat(result.filePaths[0]);
      if (stat.size > MAX_BACKUP_BYTES) {
        return { ok: false, error: 'Backup file exceeds maximum allowed size (32 MB)' };
      }
      const parsed = JSON.parse(await fs.promises.readFile(result.filePaths[0], 'utf-8'));
      const validation = validateBackupPayload(parsed);
      if (!validation.ok) {
        return { ok: false, error: validation.error };
      }
      const cur = getDb();
      dbCache = {
        ...cur,
        ...validation.data,
        settings: preserveLocalSecrets(validation.data.settings!, cur.settings) as AppSettings,
        youtubeAuth: cur.youtubeAuth,
        soundcloudAuth: cur.soundcloudAuth,
      };
      saveDbImmediate();
      return { ok: true, state: publicState() };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Import failed' };
    }
  });
}
