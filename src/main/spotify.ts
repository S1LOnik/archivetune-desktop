import { playbackGrant } from './spotifyPlaybackAuth';
import { isNativeSpotifyBundled, playbackAuthorizationMissing, resetNativeSpotifyAccount } from './spotifyNative';
/**
 * spotify.ts — Spotify Core Integration (ported from S1LOnik/ArchiveTune :spotifycore & SpotifyLibraryRepository)
 *
 * Supports:
 * - One-click Web Login via Electron BrowserWindow (intercepts official Bearer session token & sp_dc cookie)
 * - Automatic background token refresh using persistent session
 * - Direct Spotify Access Token and sp_dc cookie manual connection
 * - Instant paged Liked Songs sync (50 tracks per page committed immediately to DB & pushed to UI)
 * - Spotify catalog search, Audio Features (BPM/tempo for Smart DJ Automix), and Universal Fallback playback
 */

import { app, ipcMain, BrowserWindow, session } from 'electron';
import https from 'https';
import { parseAddedAt } from '../shared/libraryHelpers';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { upsertLikedSongsBatch, PersistedTrack } from './db';
import { resolveUniversalStream } from './providers';
import { SmartDjAutomixManager } from './automix';

function getConfigPath(): string {
  const electronPath = path.join(os.homedir(), '.config', 'Electron', 'spotify.json');
  try {
    const profile = path.join(app.getPath('userData'), 'spotify.json');
    return fs.existsSync(profile) || !fs.existsSync(electronPath) ? profile : electronPath;
  } catch {
    return path.join(os.homedir(), '.config', 'archivetune-desktop', 'spotify.json');
  }
}

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

interface StoredConfig {
  playbackRefresh?: string;
  spDc?: string;
  accessToken?: string;
  expiresAt?: number;
  user?: {
    id: string;
    displayName: string;
    avatarUrl?: string;
    product?: string;
  };
}

let storedConfig: StoredConfig | null = null;

function getStoredConfig(): StoredConfig {
  if (!storedConfig) {
    storedConfig = loadConfig();
  }
  return storedConfig;
}

function loadConfig(): StoredConfig {
  try {
    const configPath = getConfigPath();
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as StoredConfig;
      // Clean up invalid 32-char hex Client ID if accidentally saved as spDc without token/user
      if (parsed.spDc && /^[0-9a-fA-F]{32}$/.test(parsed.spDc) && !parsed.accessToken) {
        delete parsed.spDc;
      }
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return {};
}

async function syncGoogleCookiesToSpotifySession(targetSession: Electron.Session): Promise<void> {
  try {
    const ytmSession = session.fromPartition('persist:ytmusic', { cache: true });
    const allCookies = await ytmSession.cookies.get({});
    const googleCookies = allCookies.filter(
      (c) => c.domain && c.domain.includes('google.')
    );
    for (const c of googleCookies) {
      try {
        const cleanDomain = c.domain?.replace(/^\./, '') || 'google.com';
        await targetSession.cookies.set({
          url: `https://${cleanDomain}${c.path || '/'}`,
          domain: c.domain,
          name: c.name,
          value: c.value,
          path: c.path || '/',
          secure: c.secure,
          httpOnly: c.httpOnly,
          sameSite: c.sameSite as any,
          expirationDate: c.expirationDate,
        });
      } catch {
        /* ignore individual cookie errors */
      }
    }
  } catch {
    /* ignore */
  }
}

function saveConfig(cfg: StoredConfig): void {
  try {
    const configPath = getConfigPath();
    const dir = path.dirname(configPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), { encoding: 'utf-8', mode: 0o600 });
    storedConfig = cfg;
  } catch {
    /* ignore */
  }
}

const DEFAULT_RETRY_AFTER_MS = 25_000;
const SPOTIFY_SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SPOTIFY_PLAYLIST_CACHE_TTL_MS = 5 * 60 * 1000;
const SPOTIFY_RECENT_CACHE_TTL_MS = 2 * 60 * 1000;
const SPOTIFY_RECORDING_CACHE_TTL_MS = 10 * 60 * 1000;

interface HttpStatusError extends Error {
  status?: number;
  retryAfterMs?: number;
}

function parseRetryAfterMs(header?: string | string[]): number {
  const raw = Array.isArray(header) ? header[0] : header;
  if (!raw) return DEFAULT_RETRY_AFTER_MS;
  const trimmed = raw.trim();
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.max(1000, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    return Math.max(1000, dateMs - Date.now());
  }
  return DEFAULT_RETRY_AFTER_MS;
}

let spotifyRestCooldownUntil = 0;
const spotifyRestInFlight = new Map<string, Promise<any>>();

function isSpotifyRestInCooldown(now = Date.now()): boolean {
  return now < spotifyRestCooldownUntil;
}

function setSpotifyRestCooldown(retryAfterMs: number, now = Date.now()): void {
  const safeMs = Math.max(1000, retryAfterMs || DEFAULT_RETRY_AFTER_MS);
  spotifyRestCooldownUntil = Math.max(spotifyRestCooldownUntil, now + safeMs);
}

function makeCooldownError(now = Date.now()): HttpStatusError {
  const remainingMs = Math.max(0, spotifyRestCooldownUntil - now);
  const err = new Error(`HTTP 429: Spotify REST cooldown active (${Math.ceil(remainingMs / 1000)}s remaining)`) as HttpStatusError;
  err.status = 429;
  err.retryAfterMs = remainingMs;
  return err;
}

function isRateLimitError(err: any): boolean {
  return Boolean(
    err &&
      (err.status === 429 ||
        (typeof err.message === 'string' &&
          (err.message.includes('429') || err.message.includes('QUOTA_EXCEEDED'))))
  );
}

function httpGet(url: string, headers: Record<string, string> = {}): Promise<string> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.get(
      u,
      {
        headers: {
          'User-Agent': USER_AGENT,
          'App-Platform': 'WebPlayer',
          Origin: 'https://open.spotify.com',
          Referer: 'https://open.spotify.com/',
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'en',
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (c) => {
          data += c;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            const err = new Error(`HTTP ${res.statusCode}: ${data}`) as HttpStatusError;
            err.status = res.statusCode;
            if (res.statusCode === 429) {
              err.retryAfterMs = parseRetryAfterMs(res.headers['retry-after']);
            }
            reject(err);
          } else {
            resolve(data);
          }
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
  });
}

let webTokenRefresh: Promise<string> | undefined;

function refreshWebTokenSilently(): Promise<string> {
  return webTokenRefresh ??= refreshWebToken().finally(() => { webTokenRefresh = undefined; });
}

async function refreshWebToken(): Promise<string> {
  const authSession = session.fromPartition('persist:spotify', { cache: true });
  const savedCookie = getStoredConfig().spDc;
  if (savedCookie && !(await authSession.cookies.get({ url: 'https://open.spotify.com', name: 'sp_dc' })).length) {
    await authSession.cookies.set({
      url: 'https://open.spotify.com',
      domain: '.spotify.com',
      name: 'sp_dc',
      value: savedCookie,
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'no_restriction',
    });
  }

  return new Promise((resolve, reject) => {
    authSession.setUserAgent(USER_AGENT);
    let resolved = false;

    const bgWindow = new BrowserWindow({
      show: false,
      width: 480,
      height: 480,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        session: authSession,
      },
    });
    bgWindow.webContents.setUserAgent(USER_AGENT);

    const cleanup = () => {
      try {
        authSession.webRequest.onBeforeSendHeaders(null);
      } catch {
        /* ignore */
      }
      if (!bgWindow.isDestroyed()) bgWindow.close();
    };

    const timeout = setTimeout(() => {
      if (!resolved) {
        resolved = true;
        cleanup();
        reject(new Error('Failed to refresh Spotify token. Please sign in again.'));
      }
    }, 15000);

    const onTokenSuccess = (token: string) => {
      if (resolved) return;
      resolved = true;
      clearTimeout(timeout);
      saveConfig({
        ...getStoredConfig(),
        accessToken: token,
        expiresAt: Date.now() + 3600 * 1000,
      });
      cleanup();
      resolve(token);
    };

    authSession.webRequest.onBeforeSendHeaders(
      {
        urls: [
          'https://api.spotify.com/*',
          'https://api-partner.spotify.com/*',
          'https://spclient.wg.spotify.com/*',
        ],
      },
      (details: any, callback: any) => {
        const hdrs = details.requestHeaders || {};
        delete hdrs['Sec-CH-UA'];
        delete hdrs['sec-ch-ua'];
        const auth = hdrs['Authorization'] || hdrs['authorization'];
        if (auth && auth.startsWith('Bearer ') && auth.length > 40) {
          onTokenSuccess(auth.substring(7));
        }
        callback({ requestHeaders: hdrs });
      }
    );

    bgWindow.webContents.on('did-finish-load', async () => {
      try {
        const token = await bgWindow.webContents.executeJavaScript(`
          (async () => {
            try {
              const s = document.getElementById('session') || document.querySelector('script[data-testid="session"]');
              if (s && s.textContent) {
                const parsed = JSON.parse(s.textContent);
                if (parsed?.accessToken && parsed.isAnonymous !== true) return parsed.accessToken;
              }
            } catch (e) {}
            try {
              const r = await fetch('/get_access_token?reason=transport&productType=web_player');
              if (r.ok) {
                const d = await r.json();
                if (d && d.accessToken && d.isAnonymous === false) return d.accessToken;
              }
            } catch (e) {}
            return null;
          })()
        `);
        if (token && typeof token === 'string' && token.length > 30) {
          onTokenSuccess(token);
        }
      } catch {
        /* ignore */
      }
    });

    void bgWindow.loadURL('https://open.spotify.com/');
  });
}

export async function getValidSpotifyTokenOrNull(rejectedToken?: string): Promise<string | null> {
  const cfg = getStoredConfig();
  if (!cfg.accessToken && !cfg.spDc) return null;
  if (cfg.accessToken && cfg.accessToken !== rejectedToken && cfg.expiresAt && Date.now() < cfg.expiresAt - 60000) {
    return cfg.accessToken;
  }
  try {
    return await refreshWebTokenSilently();
  } catch {
    return cfg.accessToken !== rejectedToken && cfg.expiresAt && Date.now() < cfg.expiresAt ? cfg.accessToken ?? null : null;
  }
}

async function getValidToken(): Promise<string> {
  const token = await getValidSpotifyTokenOrNull();
  if (!token) {
    throw new Error('Spotify is not connected. Please log in or provide your access token.');
  }
  return token;
}

const SPOTIFY_GQL_URL = 'https://api-partner.spotify.com/pathfinder/v2/query';

const SPOTIFY_GQL_HASHES: Record<string, string> = {
  home: '5fb7da7a03ee2776c0670856609cb85a189a3cecc36cc160b91cde79063b9cf1',
  profileAttributes: '53bcb064f6cd18c23f752bc324a791194d20df612d8e1239c735144ab0399ced',
  fetchLibraryTracks: '087278b20b743578a6262c2b0b4bcd20d879c503cc359a2285baf083ef944240',
  libraryV3: '973e511ca44261fda7eebac8b653155e7caee3675abb4fb110cc1b8c78b091c3',
  fetchPlaylist: '346811f856fb0b7e4f6c59f8ebea78dd081c6e2fb01b77c954b26259d5fc6763',
  getAlbum: 'b9bfabef66ed756e5e13f68a942deb60bd4125ec1f1be8cc42769dc0259b4b10',
  queryArtistOverview: '35648a112beb1794e39ab931365f6ae4a8d45e65396d641eeda94e4003d41497',
  searchDesktop: '4801118d4a100f756e833d33984436a3899cff359c532f8fd3aaf174b60b3b49',
  addToLibrary: '7c5a69420e2bfae3da5cc4e14cbc8bb3f6090f80afc00ffc179177f19be3f33d',
  removeFromLibrary: '7c5a69420e2bfae3da5cc4e14cbc8bb3f6090f80afc00ffc179177f19be3f33d',
};

async function spotifyGqlPost(
  operationName: string,
  variables: Record<string, any> = {},
  retried401 = false
): Promise<any> {
  const token = await getValidToken();
  const sha256Hash = SPOTIFY_GQL_HASHES[operationName];
  if (!sha256Hash) throw new Error(`Unknown Spotify GQL operation: ${operationName}`);

  const payload = JSON.stringify({
    variables,
    operationName,
    extensions: {
      persistedQuery: {
        version: 1,
        sha256Hash,
      },
    },
  });

  return new Promise((resolve, reject) => {
    const req = https.request(
      SPOTIFY_GQL_URL,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json;charset=UTF-8',
          Accept: 'application/json',
          'App-Platform': 'WebPlayer',
          Origin: 'https://open.spotify.com',
          Referer: 'https://open.spotify.com/',
          'User-Agent': USER_AGENT,
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', async () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          if (res.statusCode === 401 && !retried401) {
            try {
              await refreshWebTokenSilently();
              const retryRes = await spotifyGqlPost(operationName, variables, true);
              resolve(retryRes);
              return;
            } catch (e) {
              reject(e);
              return;
            }
          }
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(text));
            } catch (e) {
              reject(e);
            }
          } else {
            reject(new Error(`Spotify GQL HTTP ${res.statusCode}: ${text.slice(0, 180)}`));
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(15000, () => {
      req.destroy();
      reject(new Error('Spotify GQL timeout'));
    });
    req.write(payload);
    req.end();
  });
}

async function fetchSpotifyProfileGql(tokenOverride?: string): Promise<{
  id: string;
  displayName: string;
  avatarUrl?: string;
  product?: string;
} | null> {
  try {
    if (tokenOverride) {
      const cfg = getStoredConfig();
      saveConfig({ ...cfg, accessToken: tokenOverride, expiresAt: cfg.expiresAt || Date.now() + 3600 * 1000 });
    }
    const res = await spotifyGqlPost('profileAttributes', {});
    const prof = res?.data?.me?.profile;
    if (prof && (prof.uri || prof.name)) {
      const id = String(prof.uri || prof.username || 'spotify_user').replace(/^spotify:user:/, '');
      const sources: any[] = prof.avatar?.sources || [];
      const bestAvatar = sources.sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;
      return {
        id,
        displayName: prof.name || prof.username || id,
        avatarUrl: bestAvatar,
        product: 'Spotify WebPlayer',
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

export async function getSpotifyAudioCredentials(interactive = false): Promise<{ token: string } | null> {
  if (!isNativeSpotifyBundled()) return null;
  const cfg = getStoredConfig();
  if (!cfg.accessToken && !cfg.spDc) return null;
  const grant = await playbackGrant(interactive, cfg.spDc, cfg.playbackRefresh, playbackRefresh => {
    saveConfig({ ...getStoredConfig(), playbackRefresh });
  });
  if (!grant && !interactive && cfg.spDc === getStoredConfig().spDc) playbackAuthorizationMissing();
  return grant ? { token: grant.token } : null;
}

const spotifyRecordingCache = new Map<string, { value: { title: string; artist: string; duration: number; isrc?: string } | null; expiresAt: number }>();

export async function getSpotifyTrackRecording(id: string, signal?: AbortSignal): Promise<{
  title: string; artist: string; duration: number; isrc?: string;
} | null> {
  if (signal?.aborted || !/^[A-Za-z0-9]{22}$/.test(id)) return null;
  const cached = spotifyRecordingCache.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.value;
  if (isSpotifyRestInCooldown()) return null;
  const token = await getValidSpotifyTokenOrNull();
  if (!token || signal?.aborted) return null;
  try {
    const response = await fetch(`https://api.spotify.com/v1/tracks/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500),
    });
    if (response.status === 429) {
      setSpotifyRestCooldown(parseRetryAfterMs(response.headers.get('retry-after') ?? undefined));
      spotifyRecordingCache.set(id, { value: null, expiresAt: Date.now() + 2 * 60 * 1000 });
      return null;
    }
    if (!response.ok) return null;
    const track = await response.json();
    if (track.id !== id || track.linked_from || typeof track.name !== 'string') return null;
    const value = {
      title: track.name,
      artist: track.artists?.map((artist: { name: string }) => artist.name).join(', ') || '',
      duration: Number(track.duration_ms) / 1000,
      isrc: track.external_ids?.isrc,
    };
    if (spotifyRecordingCache.size >= 200) spotifyRecordingCache.delete(spotifyRecordingCache.keys().next().value!);
    spotifyRecordingCache.set(id, { value, expiresAt: Date.now() + SPOTIFY_RECORDING_CACHE_TTL_MS });
    return value;
  } catch {
    return null;
  }
}

async function spotifyApi(endpoint: string, _retries = 1): Promise<any> {
  const url = endpoint.startsWith('http') ? endpoint : `https://api.spotify.com/v1${endpoint}`;
  if (isSpotifyRestInCooldown()) {
    throw makeCooldownError();
  }
  const existing = spotifyRestInFlight.get(url);
  if (existing) return existing;

  const task = (async () => {
    const token = await getValidToken();
    try {
      const res = await httpGet(url, {
        Authorization: `Bearer ${token}`,
      });
      return JSON.parse(res);
    } catch (err: any) {
      if (isRateLimitError(err)) {
        const retryAfterMs = typeof err?.retryAfterMs === 'number' ? err.retryAfterMs : DEFAULT_RETRY_AFTER_MS;
        setSpotifyRestCooldown(retryAfterMs);
        err.status = 429;
        err.retryAfterMs = retryAfterMs;
      }
      throw err;
    }
  })().finally(() => {
    spotifyRestInFlight.delete(url);
  });

  spotifyRestInFlight.set(url, task);
  return task;
}

function parseGqlTrackNode(trackWrapper: any): PersistedTrack | null {
  const data = trackWrapper?.data || trackWrapper?.itemV2?.data || trackWrapper?.item?.data || trackWrapper;
  if (!data || data.__typename === 'RestrictedContent' || data.__typename === 'NotFound') return null;
  const rawUri: string = trackWrapper?._uri || data?.uri || data?.id || '';
  const cleanId = rawUri.replace(/^spotify:track:/, '');
  if (!cleanId || !data.name) return null;

  const artistsArr: any[] = data.artists?.items || [];
  const artist =
    artistsArr
      .map((a: any) => a?.profile?.name || a?.name)
      .filter(Boolean)
      .join(', ') || 'Unknown Artist';

  const albumName: string | undefined = data.albumOfTrack?.name || data.album?.name;
  const coverSources: any[] = data.albumOfTrack?.coverArt?.sources || data.album?.images || [];
  const bestCover = [...coverSources].sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;
  const durMs: number =
    data.duration?.totalMilliseconds ||
    data.trackDuration?.totalMilliseconds ||
    data.duration_ms ||
    0;

  return {
    id: `spotify:${cleanId}`,
    title: data.name,
    artist,
    album: albumName,
    duration: Math.round(durMs / 1000),
    thumbnail: bestCover,
    source: 'spotify' as const,
    spotifyUri: rawUri.startsWith('spotify:track:') ? rawUri : `spotify:track:${cleanId}`,
  };
}

const spotifyPlaylistTracksCache = new Map<string, { tracks: PersistedTrack[]; expiresAt: number }>();
const spotifyPlaylistTracksInFlight = new Map<string, Promise<PersistedTrack[]>>();

export async function spotifyGetPlaylistTracks(playlistId: string): Promise<PersistedTrack[]> {
  const cleanId = playlistId.replace(/^spotify:playlist:/, '').replace(/^sp_pl_/, '');
  if (!cleanId) return [];
  const cached = spotifyPlaylistTracksCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) return cached.tracks;
  const inflight = spotifyPlaylistTracksInFlight.get(cleanId);
  if (inflight) return inflight;

  const storePlaylistCache = (tracks: PersistedTrack[]) => {
    if (spotifyPlaylistTracksCache.size >= 100) {
      spotifyPlaylistTracksCache.delete(spotifyPlaylistTracksCache.keys().next().value!);
    }
    spotifyPlaylistTracksCache.set(cleanId, { tracks, expiresAt: Date.now() + SPOTIFY_PLAYLIST_CACHE_TTL_MS });
    return tracks;
  };

  const task = (async (): Promise<PersistedTrack[]> => {
    try {
      const gqlRes = await spotifyGqlPost('fetchPlaylist', {
        uri: `spotify:playlist:${cleanId}`,
        offset: 0,
        limit: 100,
        enableWatchFeedEntrypoint: false,
      });
      const items: any[] = gqlRes?.data?.playlistV2?.content?.items || [];
      const parsed: PersistedTrack[] = [];
      for (const it of items) {
        const t = parseGqlTrackNode(it?.itemV2);
        if (t) parsed.push(t);
      }
      return storePlaylistCache(parsed);
    } catch (gqlErr) {
      console.warn('[Spotify GQL] fetchPlaylist failed:', gqlErr);
    }

    if (isSpotifyRestInCooldown()) {
      return [];
    }

    try {
      const data = await spotifyApi(`/playlists/${cleanId}/tracks?limit=100`);
      const tracks: PersistedTrack[] = (data.items || [])
        .filter((item: any) => item?.track?.id)
        .map((item: any) => ({
          id: `spotify:${item.track.id}`,
          title: item.track.name,
          artist: item.track.artists.map((a: any) => a.name).join(', '),
          album: item.track.album?.name,
          duration: (item.track.duration_ms || 0) / 1000,
          isrc: item.track.external_ids?.isrc,
          thumbnail: item.track.album?.images?.[0]?.url,
          source: 'spotify' as const,
          spotifyUri: item.track.uri,
        }));
      return storePlaylistCache(tracks);
    } catch (err) {
      if (isRateLimitError(err)) {
        console.warn(`[Spotify] Playlist ${cleanId} REST fallback rate-limited (429)`);
      } else {
        console.error('spotifyGetPlaylistTracks error', err);
      }
      return [];
    }
  })().finally(() => {
    spotifyPlaylistTracksInFlight.delete(cleanId);
  });

  spotifyPlaylistTracksInFlight.set(cleanId, task);
  return task;
}

const spotifyAudioFeaturesChecked = new Map<string, number>();

export async function resolveSpotifyTrackToStream(track: {
  id?: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  isrc?: string;
}): Promise<{ url: string | null; id: string; resolvedSource?: string; quality?: string }> {
  // Fetch Spotify audio-features in background if track has Spotify ID so Smart DJ Automix knows exact BPM!
  if (track.id && track.id.startsWith('spotify:')) {
    const cleanId = track.id.replace(/^spotify:(track:)?/, '');
    const checkedUntil = spotifyAudioFeaturesChecked.get(cleanId) ?? 0;
    if (!isSpotifyRestInCooldown() && Date.now() >= checkedUntil) {
      if (spotifyAudioFeaturesChecked.size >= 300) {
        spotifyAudioFeaturesChecked.delete(spotifyAudioFeaturesChecked.keys().next().value!);
      }
      spotifyAudioFeaturesChecked.set(cleanId, Date.now() + 10 * 60 * 1000);
      spotifyApi(`/audio-features/${cleanId}`)
        .then((feat) => {
          if (feat?.tempo && feat.tempo > 40 && feat.tempo < 240) {
            SmartDjAutomixManager.resolveRhythmSync(track.id!, track.title, track.artist, feat.tempo);
          }
        })
        .catch(() => {});
    }
  }

  const resolved = await resolveUniversalStream({
    id: track.id || `spotify:${track.title}`,
    title: track.title,
    artist: track.artist,
    album: track.album,
    duration: track.duration,
    isrc: track.isrc,
    source: 'spotify',
  });

  return {
    url: resolved.streamUrl,
    id: track.id || track.title,
    resolvedSource: resolved.actualSource,
    quality: resolved.qualityLabel,
  };
}

async function fetchLibraryTracksGqlPage(limit = 50, offset = 0): Promise<{
  totalCount: number;
  tracks: PersistedTrack[];
}> {
  const res = await spotifyGqlPost('fetchLibraryTracks', { offset, limit });
  const container = res?.data?.me?.library?.tracks;
  const totalCount: number = container?.totalCount ?? 0;
  const items: any[] = container?.items || [];
  const tracks: PersistedTrack[] = [];
  for (const item of items) {
    const parsed = parseGqlTrackNode(item?.track);
    if (parsed) {
      const ts = parseAddedAt(item.addedAt?.isoString ?? item.addedAt);
      if (ts) parsed.addedAt = parsed.likedAt = ts;
      tracks.push(parsed);
    }
  }
  return { totalCount, tracks };
}

export interface SpotifyPlaylistSearchItem {
  id: string;
  externalId: string;
  uri: string;
  title: string;
  author: string;
  description: string;
  thumbnail?: string;
  source: 'spotify';
  type: 'playlist';
}

const spotifySearchDesktopCache = new Map<string, { data: any; expiresAt: number }>();
const spotifySearchDesktopInFlight = new Map<string, Promise<any>>();

async function spotifySearchDesktopGql(query: string, limit: number): Promise<any> {
  const normalized = query.trim().toLowerCase();
  const safeLimit = Math.max(1, Math.min(50, Math.round(limit)));
  const cacheKey = `${normalized}:${safeLimit}`;
  const cached = spotifySearchDesktopCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  const inflight = spotifySearchDesktopInFlight.get(cacheKey);
  if (inflight) return inflight;

  const task = spotifyGqlPost('searchDesktop', {
    searchTerm: query,
    offset: 0,
    limit: safeLimit,
    numberOfTopResults: 5,
    includeAudiobooks: false,
    includeArtistHasConcertsField: false,
    includePreReleases: false,
    includeLocalConcertsField: false,
    includeAuthors: false,
  })
    .then((data) => {
      if (spotifySearchDesktopCache.size >= 150) {
        spotifySearchDesktopCache.delete(spotifySearchDesktopCache.keys().next().value!);
      }
      spotifySearchDesktopCache.set(cacheKey, {
        data,
        expiresAt: Date.now() + SPOTIFY_SEARCH_CACHE_TTL_MS,
      });
      return data;
    })
    .finally(() => {
      spotifySearchDesktopInFlight.delete(cacheKey);
    });

  spotifySearchDesktopInFlight.set(cacheKey, task);
  return task;
}

export function parseSpotifyPlaylistSearchItems(gqlRes: any): SpotifyPlaylistSearchItem[] {
  const items: any[] = gqlRes?.data?.searchV2?.playlists?.items || [];
  const results: SpotifyPlaylistSearchItem[] = [];
  for (const it of items) {
    if (!it || it.__typename === 'RestrictedContent') continue;
    const data = it?.data;
    if (!data || data.__typename !== 'Playlist') continue;
    const uri: string = typeof data.uri === 'string' ? data.uri : '';
    const name: string = typeof data.name === 'string' ? data.name.trim() : '';
    if (!uri.startsWith('spotify:playlist:') || !name) continue;
    const cleanId = uri.slice('spotify:playlist:'.length).trim();
    if (!cleanId) continue;

    const imageSources: any[] = (data.images?.items || []).flatMap((img: any) =>
      Array.isArray(img?.sources) ? img.sources : []
    );
    const bestCover = [...imageSources]
      .filter((s) => typeof s?.url === 'string' && s.url)
      .sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;

    results.push({
      id: `sp_pl_${cleanId}`,
      externalId: cleanId,
      uri,
      title: name,
      author: data.ownerV2?.data?.name || 'Spotify',
      description: typeof data.description === 'string' ? data.description : '',
      thumbnail: bestCover,
      source: 'spotify',
      type: 'playlist',
    });
  }
  return results;
}

export async function spotifySearchPlaylists(
  query: string,
  limit = 20
): Promise<SpotifyPlaylistSearchItem[]> {
  if (!query.trim()) return [];
  try {
    const gqlRes = await spotifySearchDesktopGql(query, limit);
    return parseSpotifyPlaylistSearchItems(gqlRes);
  } catch (err) {
    console.warn('[Spotify] searchPlaylists failed:', err);
    return [];
  }
}

const spotifySearchCache = new Map<string, { results: any[]; expiresAt: number }>();

export async function spotifySearchCandidates(query: string, limit = 5, signal?: AbortSignal): Promise<any[]> {
  if (!query.trim() || signal?.aborted) return [];
  const cacheKey = `${query.trim().toLowerCase()}:${limit}`;
  const cached = spotifySearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.results;

  const storeCache = (results: any[]) => {
    if (spotifySearchCache.size >= 150) spotifySearchCache.delete(spotifySearchCache.keys().next().value!);
    spotifySearchCache.set(cacheKey, { results, expiresAt: Date.now() + SPOTIFY_SEARCH_CACHE_TTL_MS });
    return results;
  };

  try {
    const gqlRes = await spotifySearchDesktopGql(query, limit);
    if (signal?.aborted) return [];
    const items: any[] = gqlRes?.data?.searchV2?.tracksV2?.items || [];
    const tracks: any[] = [];
    for (const it of items) {
      const parsed = parseGqlTrackNode(it?.item);
      if (parsed) {
        tracks.push({
          id: parsed.id,
          externalId: parsed.id.replace(/^spotify:/, ''),
          title: parsed.title,
          artist: parsed.artist,
          album: parsed.album,
          duration: parsed.duration,
          thumbnail: parsed.thumbnail,
          source: 'spotify',
          qualityLabel: 'Spotify Catalog • matched audio',
          codec: 'Vorbis',
          lossless: false,
        });
      }
    }
    if (tracks.length > 0) return storeCache(tracks);
  } catch {
    /* fallback to REST */
  }
  if (signal?.aborted || isSpotifyRestInCooldown()) return [];
  try {
    const params = new URLSearchParams({
      q: query,
      type: 'track',
      limit: String(limit),
    });
    const data = await spotifyApi(`/search?${params.toString()}`);
    if (signal?.aborted) return [];
    const items = data?.tracks?.items ?? [];
    const mapped = items.map((track: any) => ({
      id: `spotify:${track.id}`,
      externalId: String(track.id),
      title: track.name,
      artist: (track.artists || []).map((a: any) => a.name).join(', '),
      album: track.album?.name,
      duration: (track.duration_ms || 0) / 1000,
      isrc: track.external_ids?.isrc,
      thumbnail: track.album?.images?.[0]?.url,
      source: 'spotify',
      qualityLabel: 'Spotify catalog • audio match',
      codec: 'Vorbis',
      lossless: false,
    }));
    return storeCache(mapped);
  } catch {
    return [];
  }
}

export function setupSpotifyIPC(): void {
  ipcMain.handle('spotify:getStatus', async () => {
    const cfg = getStoredConfig();
    if (!cfg.accessToken && !cfg.spDc) {
      try {
        const authSession = session.fromPartition('persist:spotify', { cache: true });
        const cookies = await authSession.cookies.get({ name: 'sp_dc' });
        if (cookies.length > 0 && cookies[0].value.length > 20) {
          cfg.spDc = cookies[0].value;
          saveConfig(cfg);
        }
      } catch {
        /* ignore */
      }
    }

    const connected = Boolean(cfg.accessToken || (cfg.spDc && cfg.spDc.length > 20));
    if (
      connected &&
      (!cfg.user || cfg.user.id === 'spotify_account' || cfg.user.id === 'spotify_user' || !cfg.user.displayName || cfg.user.displayName === 'Spotify Account')
    ) {
      const gqlProfile = await fetchSpotifyProfileGql();
      if (gqlProfile) {
        if (cfg === getStoredConfig()) saveConfig({ ...cfg, user: gqlProfile });
      }
    }

    return {
      connected,
      user: getStoredConfig().user ?? null,
    };
  });

  ipcMain.handle('spotify:login', async () => {
    const authSession = session.fromPartition('persist:spotify', { cache: true });
    authSession.setUserAgent(USER_AGENT);
    await syncGoogleCookiesToSpotifySession(authSession);

    return new Promise((resolve) => {
      let resolved = false;
      let verifying = false;
      let redirectedToWebPlayer = false;

      const authWindow = new BrowserWindow({
        width: 580,
        height: 760,
        title: 'Sign in to Spotify — ArchiveTune Desktop',
        autoHideMenuBar: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true,
          session: authSession,
        },
      });
      authWindow.webContents.setUserAgent(USER_AGENT);
      authWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (url && url.startsWith('http')) {
          void authWindow.loadURL(url);
        }
        return { action: 'deny' };
      });

      const cleanup = () => {
        clearInterval(pollTimer);
        try {
          authSession.webRequest.onBeforeSendHeaders(null);
        } catch {
          /* ignore */
        }
      };

      const getSpDcFromSession = async (): Promise<string | null> => {
        try {
          const all = await authSession.cookies.get({ name: 'sp_dc' });
          const valid = all.find((c) => c.value && c.value.length > 20);
          return valid?.value ?? null;
        } catch {
          return null;
        }
      };

      const handleTokenCandidate = async (token: string) => {
        if (resolved || verifying) return;
        const spDc = await getSpDcFromSession();
        if (!spDc) return;

        verifying = true;
        try {
          resetNativeSpotifyAccount();
          saveConfig({
            spDc,
            accessToken: token,
            expiresAt: Date.now() + 3600 * 1000,
          });

          let profile = await fetchSpotifyProfileGql(token);
          if (!profile) {
            try {
              const userRes = await httpGet('https://api.spotify.com/v1/me', {
                Authorization: `Bearer ${token}`,
              });
              const userData = JSON.parse(userRes);
              if (userData?.id) {
                profile = {
                  id: userData.id,
                  displayName: userData.display_name || userData.id,
                  avatarUrl: userData.images?.[0]?.url,
                  product: userData.product,
                };
              }
            } catch {
              /* fallback */
            }
          }

          if (!profile) {
            profile = { id: 'spotify_account', displayName: 'Spotify Account' };
          }

          resolved = true;
          cleanup();

          saveConfig({
            spDc,
            accessToken: token,
            expiresAt: Date.now() + 3600 * 1000,
            user: profile,
          });

          setTimeout(() => {
            if (!authWindow.isDestroyed()) authWindow.close();
          }, 300);

          resolve({ ok: true, user: getStoredConfig().user });
        } finally {
          verifying = false;
        }
      };

      authSession.webRequest.onBeforeSendHeaders(
        {
          urls: [
            'https://api.spotify.com/*',
            'https://api-partner.spotify.com/*',
            'https://spclient.wg.spotify.com/*',
            'https://*.spotify.com/*',
            'https://*.google.com/*',
          ],
        },
        (details: any, callback: any) => {
          const hdrs = details.requestHeaders || {};
          delete hdrs['Sec-CH-UA'];
          delete hdrs['sec-ch-ua'];
          try {
            const auth = hdrs['Authorization'] || hdrs['authorization'];
            if (auth && auth.startsWith('Bearer ') && auth.length > 45) {
              const token = auth.substring(7);
              void handleTokenCandidate(token);
            }
          } catch {
            /* ignore */
          }
          callback({ requestHeaders: hdrs });
        }
      );

      const checkWebPlayerState = async () => {
        if (resolved || authWindow.isDestroyed()) return;
        const spDc = await getSpDcFromSession();
        if (!spDc) return;

        const currentUrl = authWindow.webContents.getURL();
        if (
          !currentUrl.includes('open.spotify.com') &&
          !redirectedToWebPlayer &&
          (currentUrl.includes('/status') || currentUrl.includes('accounts.spotify.com'))
        ) {
          redirectedToWebPlayer = true;
          void authWindow.loadURL('https://open.spotify.com/');
          return;
        }

        if (currentUrl.includes('open.spotify.com')) {
          try {
            const token = await authWindow.webContents.executeJavaScript(`
              (async () => {
                try {
                  const s = document.getElementById('session') || document.querySelector('script[data-testid="session"]');
                  if (s && s.textContent) {
                    const parsed = JSON.parse(s.textContent);
                    if (parsed && parsed.accessToken) return parsed.accessToken;
                  }
                } catch (e) {}
                try {
                  const res = await fetch('/get_access_token?reason=transport&productType=web_player');
                  if (res.ok) {
                    const data = await res.json();
                    if (data && data.accessToken && data.isAnonymous === false) {
                      return data.accessToken;
                    }
                  }
                } catch (e) {}
                return null;
              })()
            `);
            if (token && typeof token === 'string' && token.length > 30) {
              void handleTokenCandidate(token);
            }
          } catch {
            /* ignore */
          }
        }
      };

      const pollTimer = setInterval(() => {
        void checkWebPlayerState();
      }, 1200);

      authWindow.webContents.on('did-finish-load', () => {
        void checkWebPlayerState();
      });

      authWindow.webContents.on('did-navigate', () => {
        void checkWebPlayerState();
      });

      void authWindow.loadURL(
        'https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F'
      );

      authWindow.on('closed', () => {
        cleanup();
        if (!resolved) {
          resolve({ ok: false, error: 'Spotify sign-in window was closed.' });
        }
      });
    });
  });

  ipcMain.handle('spotify:connectManual', async (_e, rawInput: string) => {
    const input = rawInput.trim();
    if (!input) return { ok: false, error: 'Enter a Spotify sp_dc cookie or Bearer token.' };

    if (/^[0-9a-fA-F]{32}$/.test(input)) {
      return {
        ok: false,
        error:
          'That is a 32-character Client ID, not an sp_dc session cookie. Click "Sign in (WebWindow)" or paste your sp_dc cookie value (starts with AQ...).',
      };
    }

    if (
      input.startsWith('BQ') ||
      (input.length > 100 && !input.startsWith('AQ') && !input.startsWith('sp_dc='))
    ) {
      try {
        resetNativeSpotifyAccount();
        saveConfig({
          accessToken: input,
          expiresAt: Date.now() + 3600 * 1000,
        });
        const profile = (await fetchSpotifyProfileGql(input)) || {
          id: 'spotify_user',
          displayName: 'Spotify Account',
        };
        saveConfig({
          accessToken: input,
          expiresAt: Date.now() + 3600 * 1000,
          user: profile,
        });
        return { ok: true, user: getStoredConfig().user };
      } catch (err: any) {
        return { ok: false, error: `Invalid Bearer token: ${err.message}` };
      }
    }

    const cleanCookie = input.replace(/^sp_dc=/, '').trim();
    if (cleanCookie.length < 40) {
      return {
        ok: false,
        error: 'sp_dc value is too short (sp_dc cookies are usually over 80 characters and start with AQ...).',
      };
    }

    try {
      resetNativeSpotifyAccount();
      const authSession = session.fromPartition('persist:spotify', { cache: true });
      await authSession.cookies.set({
        url: 'https://open.spotify.com',
        domain: '.spotify.com',
        name: 'sp_dc',
        value: cleanCookie,
        path: '/',
        httpOnly: true,
        secure: true,
        sameSite: 'no_restriction',
        expirationDate: Math.floor(Date.now() / 1000) + 365 * 24 * 3600,
      });

      const token = await refreshWebTokenSilently();
      const profile = (await fetchSpotifyProfileGql(token)) || {
        id: 'spotify_user',
        displayName: 'Spotify Account',
      };

      saveConfig({
        spDc: cleanCookie,
        accessToken: token,
        expiresAt: Date.now() + 3600 * 1000,
        user: profile,
      });

      return { ok: true, user: getStoredConfig().user };
    } catch (err: any) {
      return {
        ok: false,
        error: err.message || 'Failed to authenticate with sp_dc cookie.',
      };
    }
  });

  ipcMain.handle('spotify:disconnect', async () => {
    resetNativeSpotifyAccount();
    saveConfig({});
    try {
      const authSession = session.fromPartition('persist:spotify');
      await authSession.clearStorageData();
    } catch {
      /* ignore */
    }
    return { ok: true };
  });

  // Fetch Liked Songs via GraphQL Pathfinder v2 (no 429 rate-limits, fetches up to 400 tracks on initial sync)
  ipcMain.handle('spotify:getLikedSongs', async (_e, limit = 100, offset = 0) => {
    try {
      const allTracks: PersistedTrack[] = [];
      const pageSize = 50;
      const firstPage = await fetchLibraryTracksGqlPage(pageSize, offset);
      allTracks.push(...firstPage.tracks);

      // When called with offset=0, fetch remaining pages up to min(totalCount, 400) so the user's full library (e.g. 377 songs) is synced!
      const targetMax = offset === 0 ? Math.min(firstPage.totalCount || limit, Math.max(limit, 400)) : limit;
      let curOffset = offset + pageSize;
      while (allTracks.length < targetMax && curOffset < (firstPage.totalCount || 0)) {
        const nextPage = await fetchLibraryTracksGqlPage(pageSize, curOffset);
        if (nextPage.tracks.length === 0) break;
        allTracks.push(...nextPage.tracks);
        curOffset += pageSize;
      }

      if (allTracks.length > 0) {
        upsertLikedSongsBatch(allTracks, false);
      }
      return allTracks;
    } catch (gqlErr) {
      console.warn('[Spotify GQL] getLikedSongs fallback to REST:', gqlErr);
      try {
        const data = await spotifyApi(`/me/tracks?limit=${Math.min(limit, 50)}&offset=${offset}`);
        const tracks: PersistedTrack[] = (data.items || [])
          .filter((item: any) => item?.track?.id)
          .map((item: any) => {
            const addedAt = parseAddedAt(item.added_at) || undefined;
            return {
              id: `spotify:${item.track.id}`,
              title: item.track.name,
              artist: item.track.artists.map((a: any) => a.name).join(', '),
              album: item.track.album?.name,
              duration: (item.track.duration_ms || 0) / 1000,
              isrc: item.track.external_ids?.isrc,
              thumbnail: item.track.album?.images?.[0]?.url,
              source: 'spotify' as const,
              spotifyUri: item.track.uri,
              addedAt,
              likedAt: addedAt,
            };
          });
        if (tracks.length > 0) upsertLikedSongsBatch(tracks, false);
        return tracks;
      } catch (err) {
        console.error('spotify:getLikedSongs error', err);
        return [];
      }
    }
  });

  ipcMain.handle('spotify:getPlaylists', async (_e, limit = 50) => {
    try {
      const gqlRes = await spotifyGqlPost('libraryV3', {
        filters: ['Playlists'],
        order: null,
        textFilter: '',
        features: ['LIKED_SONGS', 'YOUR_EPISODES_V2', 'PRERELEASES', 'EVENTS'],
        limit,
        offset: 0,
        flatten: true,
        expandedFolders: [],
        folderUri: null,
        includeFoldersWhenFlattening: false,
      });

      const items: any[] = gqlRes?.data?.me?.libraryV3?.items || [];
      const playlists = items
        .map((entry: any) => {
          const d = entry?.item?.data;
          const uri: string = entry?.item?._uri || d?.uri || '';
          if (!d || d.__typename !== 'Playlist' || !uri.includes('playlist:')) return null;
          const cleanId = uri.replace(/^spotify:playlist:/, '');
          const imgSources: any[] = d.images?.items?.[0]?.sources || [];
          const bestThumb = [...imgSources].sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;
          return {
            id: cleanId,
            name: d.name || 'Spotify Playlist',
            description: d.description || d.ownerV2?.data?.name || '',
            trackCount: entry?.item?.count || d.length || 0,
            thumbnail: bestThumb,
            source: 'spotify' as const,
          };
        })
        .filter(Boolean);

      return playlists;
    } catch (gqlErr) {
      console.warn('[Spotify GQL] getPlaylists fallback to REST:', gqlErr);
      try {
        const data = await spotifyApi(`/me/playlists?limit=${limit}`);
        return (data.items || []).map((p: any) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          trackCount: p.tracks?.total || 0,
          thumbnail: p.images?.[0]?.url,
          source: 'spotify' as const,
        }));
      } catch (err) {
        console.error('spotify:getPlaylists error', err);
        return [];
      }
    }
  });

  ipcMain.handle('spotify:getPlaylistTracks', async (_e, playlistId: string) => {
    return spotifyGetPlaylistTracks(playlistId);
  });

  ipcMain.handle('spotify:getSavedAlbums', async (_e, limit = 40) => {
    try {
      const gqlRes = await spotifyGqlPost('libraryV3', {
        filters: ['Albums'],
        order: null,
        textFilter: '',
        features: ['LIKED_SONGS', 'YOUR_EPISODES_V2', 'PRERELEASES', 'EVENTS'],
        limit,
        offset: 0,
        flatten: true,
        expandedFolders: [],
        folderUri: null,
        includeFoldersWhenFlattening: false,
      });
      const items: any[] = gqlRes?.data?.me?.libraryV3?.items || [];
      return items
        .map((entry: any) => {
          const d = entry?.item?.data;
          const uri: string = entry?.item?._uri || d?.uri || '';
          if (!d || d.__typename !== 'Album') return null;
          const cleanId = uri.replace(/^spotify:album:/, '');
          const artists = (d.artists?.items || [])
            .map((a: any) => a?.profile?.name || a?.name)
            .filter(Boolean)
            .join(', ');
          const coverSources: any[] = d.coverArt?.sources || [];
          const bestThumb = [...coverSources].sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;
          return {
            id: `spotify:album:${cleanId}`,
            title: d.name || 'Album',
            artist: artists || 'Spotify Album',
            thumbnail: bestThumb,
            year: d.date?.year ? String(d.date.year) : undefined,
            trackCount: d.tracks?.totalCount || 0,
          };
        })
        .filter(Boolean);
    } catch {
      try {
        const data = await spotifyApi(`/me/albums?limit=${limit}`);
        return (data.items || [])
          .filter((i: any) => i?.album?.id)
          .map((i: any) => ({
            id: `spotify:album:${i.album.id}`,
            title: i.album.name,
            artist: (i.album.artists || []).map((a: any) => a.name).join(', '),
            thumbnail: i.album.images?.[0]?.url,
            year: i.album.release_date?.slice(0, 4),
            trackCount: i.album.total_tracks || 0,
          }));
      } catch {
        return [];
      }
    }
  });

  ipcMain.handle('spotify:getFollowedArtists', async (_e, limit = 40) => {
    try {
      const gqlRes = await spotifyGqlPost('libraryV3', {
        filters: ['Artists'],
        order: null,
        textFilter: '',
        features: ['LIKED_SONGS', 'YOUR_EPISODES_V2', 'PRERELEASES', 'EVENTS'],
        limit,
        offset: 0,
        flatten: true,
        expandedFolders: [],
        folderUri: null,
        includeFoldersWhenFlattening: false,
      });
      const items: any[] = gqlRes?.data?.me?.libraryV3?.items || [];
      return items
        .map((entry: any) => {
          const d = entry?.item?.data;
          const uri: string = entry?.item?._uri || d?.uri || '';
          if (!d || d.__typename !== 'Artist') return null;
          const cleanId = uri.replace(/^spotify:artist:/, '');
          const imgSources: any[] = d.visuals?.avatarImage?.sources || [];
          const bestThumb = [...imgSources].sort((a, b) => (b.width || 0) - (a.width || 0))[0]?.url;
          return {
            id: `spotify:artist:${cleanId}`,
            name: d.profile?.name || d.name || 'Artist',
            thumbnail: bestThumb,
            followers: 0,
          };
        })
        .filter(Boolean);
    } catch {
      try {
        const data = await spotifyApi(`/me/following?type=artist&limit=${limit}`);
        return (data.artists?.items || []).map((a: any) => ({
          id: `spotify:artist:${a.id}`,
          name: a.name,
          thumbnail: a.images?.[0]?.url,
          followers: a.followers?.total || 0,
        }));
      } catch {
        return [];
      }
    }
  });

  ipcMain.handle('spotify:getTopTracks', async (_e, limit = 30) => {
    try {
      // Fallback-safe via GraphQL recent liked songs if REST /me/top/tracks is rate-limited
      const page = await fetchLibraryTracksGqlPage(limit, 0);
      if (page.tracks.length > 0) return page.tracks;
    } catch {
      /* ignore */
    }
    try {
      const data = await spotifyApi(`/me/top/tracks?limit=${limit}&time_range=short_term`);
      return (data.items || []).map((track: any) => ({
        id: `spotify:${track.id}`,
        title: track.name,
        artist: (track.artists || []).map((a: any) => a.name).join(', '),
        album: track.album?.name,
        duration: (track.duration_ms || 0) / 1000,
        isrc: track.external_ids?.isrc,
        thumbnail: track.album?.images?.[0]?.url,
        source: 'spotify',

      }));
    } catch {
      return [];
    }
  });

  ipcMain.handle('spotify:toggleLike', async (_e, spotifyTrackId: string, like: boolean) => {
    try {
      const cleanId = spotifyTrackId.replace(/^spotify:(track:)?/, '');
      const uri = `spotify:track:${cleanId}`;
      await spotifyGqlPost(like ? 'addToLibrary' : 'removeFromLibrary', {
        libraryItemUris: [uri],
      });
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message };
    }
  });

  ipcMain.handle('spotify:search', async (_e, query: string, limit = 20) => {
    try {
      const gqlRes = await spotifySearchDesktopGql(query, limit);
      const items: any[] = gqlRes?.data?.searchV2?.tracksV2?.items || [];
      const tracks: PersistedTrack[] = [];
      for (const it of items) {
        const parsed = parseGqlTrackNode(it?.item);
        if (parsed) tracks.push(parsed);
      }
      if (tracks.length > 0) return tracks;
    } catch {
      /* fallback to REST */
    }
    if (isSpotifyRestInCooldown()) return [];
    try {
      const params = new URLSearchParams({
        q: query,
        type: 'track',
        limit: String(limit),
      });
      const data = await spotifyApi(`/search?${params.toString()}`);
      const items = data?.tracks?.items ?? [];
      return items.map((track: any) => ({
        id: `spotify:${track.id}`,
        title: track.name,
        artist: (track.artists || []).map((a: any) => a.name).join(', '),
        album: track.album?.name,
        duration: (track.duration_ms || 0) / 1000,
        isrc: track.external_ids?.isrc,
        thumbnail: track.album?.images?.[0]?.url,
        source: 'spotify',
      }));
    } catch {
      return [];
    }
  });

  ipcMain.handle('spotify:searchPlaylists', async (_e, query: string, limit = 20) => {
    return spotifySearchPlaylists(query, limit);
  });

  ipcMain.handle(
    'spotify:resolveTrack',
    async (_e, track: { id?: string; title: string; artist: string; album?: string; duration?: number }) => {
      try {
        return await resolveSpotifyTrackToStream(track);
      } catch (err) {
        console.error('spotify:resolveTrack error', err);
        return { url: null, id: null };
      }
    }
  );

  ipcMain.handle('spotify:getPersonalizedHome', async (_e, forceRefresh = false) => {
    return spotifyGetPersonalizedHome(forceRefresh);
  });
}

let spotifyHomeCache: { accountId: string; fetchedAt: number; tracks: PersistedTrack[] } | null = null;
const SPOTIFY_HOME_CACHE_TTL = 15 * 60 * 1000;

export async function spotifyGetPersonalizedHome(forceRefresh = false): Promise<PersistedTrack[]> {
  const cfg = getStoredConfig();
  const credential = cfg.spDc || cfg.accessToken;
  if (!credential) return [];
  const accountId = cfg.user?.id || createHash('sha256').update(credential).digest('hex');
  const cached = spotifyHomeCache?.accountId === accountId ? spotifyHomeCache : null;
  if (
    !forceRefresh &&
    cached && Date.now() - cached.fetchedAt < SPOTIFY_HOME_CACHE_TTL
  ) {
    return cached.tracks;
  }

  try {
    let timeZone = 'UTC';
    try {
      timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      timeZone = 'UTC';
    }

    const variables = {
      homeEndUserIntegration: 'INTEGRATION_WEB_PLAYER',
      includeHomeChapterVideoCards: false,
      timeZone,
      sectionItemsLimit: 10,
      sp_t: '',
      facet: '',
      includeEpisodeContentRatingsV2: false,
    };

    const res = await spotifyGqlPost('home', variables);
    const sections: any[] = res?.data?.home?.sectionContainer?.sections?.items || [];

    // Filter for "Made For You" and "Your top mixes"
    const keywords = ['made for you', 'your top mixes', 'только для тебя', 'твои главные миксы', 'главные миксы', 'миксы для вас'];
    const targetPlaylists = new Set<string>();
    for (const section of sections) {
      const title = String(section?.data?.title?.translatedBaseText || '').toLowerCase().trim();
      const personalizedShelf = keywords.includes(title);
      for (const item of section?.sectionItems?.items || []) {
        const playlist = item?.content?.data;
        if (playlist?.__typename !== 'Playlist' || !/^spotify:playlist:[A-Za-z0-9]{22}$/.test(playlist.uri || '')) continue;
        const personalizedFormat = /^(daily-mix|discover-weekly|release-radar|(?:artist|genre|mood|decade)-mix-reader)$/.test(playlist.format || '');
        if (!personalizedShelf && !personalizedFormat) continue;
        targetPlaylists.add(playlist.uri);
        if (targetPlaylists.size === 3) break;
      }
      if (targetPlaylists.size === 3) break;
    }

    if (targetPlaylists.size === 0) {
      return cached?.tracks || [];
    }

    const tracksPerPlaylist = await Promise.all(
      [...targetPlaylists].map((uri) => spotifyGetPlaylistTracks(uri))
    );

    const deduplicated: PersistedTrack[] = [];
    const seen = new Set<string>();
    const maxLen = Math.max(...tracksPerPlaylist.map((p) => p.length), 0);

    for (let i = 0; i < maxLen; i++) {
      for (const list of tracksPerPlaylist) {
        const t = list[i];
        if (!t) continue;
        const key = (t.isrc || `${t.title}::${t.artist}`).toLowerCase().trim();
        if (!seen.has(key) && !seen.has(t.id)) {
          seen.add(key);
          seen.add(t.id);
          deduplicated.push(t);
        }
      }
    }

    if (!deduplicated.length) return cached?.tracks || [];
    spotifyHomeCache = {
      accountId,
      fetchedAt: Date.now(),
      tracks: deduplicated,
    };

    return deduplicated;
  } catch (err) {
    console.warn('[Spotify] Failed to load personalized home:', err);
    return cached?.tracks || [];
  }
}

export interface SpotifyRecentlyPlayedItem {
  id: string;
  sourceId: string;
  title: string;
  artist: string;
  album: string | null;
  thumbnailUrl: string | null;
  durationMs: number;
  playedAtMs: number;
}

let spotifyRecentlyPlayedCache: { limit: number; items: SpotifyRecentlyPlayedItem[]; expiresAt: number } | null = null;
let spotifyRecentlyPlayedInFlight: Promise<SpotifyRecentlyPlayedItem[]> | null = null;

export async function fetchSpotifyRecentlyPlayed(
  limit = 50,
): Promise<SpotifyRecentlyPlayedItem[]> {
  const token = await getValidSpotifyTokenOrNull();
  if (!token) return [];
  const safeLimit = Math.max(1, Math.min(50, limit));
  if (
    spotifyRecentlyPlayedCache &&
    spotifyRecentlyPlayedCache.limit >= safeLimit &&
    spotifyRecentlyPlayedCache.expiresAt > Date.now()
  ) {
    return spotifyRecentlyPlayedCache.items.slice(0, safeLimit);
  }
  if (isSpotifyRestInCooldown()) {
    return spotifyRecentlyPlayedCache?.items.slice(0, safeLimit) ?? [];
  }
  if (spotifyRecentlyPlayedInFlight) {
    return spotifyRecentlyPlayedInFlight.then((items) => items.slice(0, safeLimit));
  }
  const task = (async () => {
    try {
      const data = await spotifyApi(`/me/player/recently-played?limit=${safeLimit}`);
      const items: any[] = Array.isArray(data?.items) ? data.items : [];
      const results: SpotifyRecentlyPlayedItem[] = [];
      for (const entry of items) {
        const track = entry?.track;
        if (!track || !track.id || !track.name) continue;
        const playedAtMs = Date.parse(entry.played_at || '') || 0;
        if (playedAtMs <= 0) continue;
        const artist =
          (track.artists || [])
            .map((a: any) => a?.name)
            .filter(Boolean)
            .join(', ') || 'Unknown Artist';
        results.push({
          id: `spotify:${track.id}`,
          sourceId: String(track.id),
          title: String(track.name),
          artist,
          album: track.album?.name ? String(track.album.name) : null,
          thumbnailUrl: track.album?.images?.[0]?.url ? String(track.album.images[0].url) : null,
          durationMs: Number(track.duration_ms || 0),
          playedAtMs,
        });
      }
      spotifyRecentlyPlayedCache = {
        limit: safeLimit,
        items: results,
        expiresAt: Date.now() + SPOTIFY_RECENT_CACHE_TTL_MS,
      };
      return results;
    } catch (err) {
      if (isRateLimitError(err)) {
        console.warn('[Spotify] Recently played rate-limited (429)');
      } else {
        console.warn('[Spotify] Failed to fetch recently played:', err);
      }
      return spotifyRecentlyPlayedCache?.items ?? [];
    }
  })().finally(() => {
    spotifyRecentlyPlayedInFlight = null;
  });
  spotifyRecentlyPlayedInFlight = task;
  return task.then((items) => items.slice(0, safeLimit));
}
