/**
 * providers.ts — Multi-source search, latency monitoring and guarded audio routing
 *
 * Ports S1LOnik/ArchiveTune's UniversalFallbackMatrix.kt, LatencyServerMonitor,
 * TidalAudioProvider, QobuzAudioProvider, DeezerAudioProvider, AppleMusicCatalog,
 * JioSaavn & SoundCloud into an intelligent parallel routing engine.
 */

import { streamQuality } from './streamQuality';
import type { QualityStatus } from '../shared/smartAutoQuality';
import { ipcMain } from 'electron';
import https from 'https';
import http from 'http';
import crypto from 'crypto';
import { AudioSourceId, getDb } from './db';
import { TitleMatch } from './automix';
import { ytmusicSearchSongs, ytmusicSearchVideos, ytmusicGetStreamUrl, ytmusicGetLastStreamError, ytmusicInvalidateStreamCache, ytmusicGetTrackDuration, youtubeArtistName } from './ytmusic';
import { tryAutoRotateVpnForBotCheck } from './vpnAutoRotate';
import { getActiveYouTubeCookieHeader } from './youtubeAuth';
import { getSoundCloudClientId, getStoredSoundCloudToken } from './soundcloudAuth';
import { spotifySearchCandidates, getSpotifyAudioCredentials, getSpotifyTrackRecording } from './spotify';
import { resolveNativeSpotify, spotifyTrackId, isNativeSpotifyConnected, nativeSpotifyNeedsLogin, getNativeSpotifyLastError } from './spotifyNative';
import { getWarmedStreamCache } from './warmedStreamCache';
import { antiRemixGuard, normalizeIsrc, recordingVersionTokens, sameRecordingVersion } from '../shared/recordingVersion';
import { isSoundCloudTrackId, soundCloudTrackId } from '../shared/soundcloudTrackId';
import { extractValidYouTubeVideoId } from '../shared/playerHelpers';

import { available, isMusicSource, musicIds, type MusicSource } from '../shared/musicSources';
import { accountRevision, configureMusic, musicStatus } from './music/accounts';
import { apple, appleEntities } from './music/apple';
import { yandex } from './music/yandex';
import { vk } from './music/vk';
import { zvuk } from './music/zvuk';
import { providerTitle, type Adapter, type Song } from './music/http';

const adapters: Record<MusicSource, Adapter> = { apple, yandex, vk, zvuk };

export interface MultiTrackCandidate {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration: number;
  thumbnail?: string;
  source: AudioSourceId;
  qualityLabel: string;
  codec?: string;
  lossless?: boolean;
  matchScore?: number;
  externalId?: string;
  isrc?: string;
}

export interface ProviderLatencyInfo {
  source: AudioSourceId;
  name: string;
  latencyMs: number | null;
  status: 'healthy' | 'degraded' | 'offline';
  checkedAt: number;
}

export interface SmartStreamResolution {
  qualityTier?: QualityStatus['tier'];
  streamUrl: string | null;
  spotifyId?: string;
  resolvedVideoId?: string;
  headers?: Record<string, string>;
  actualSource: AudioSourceId | 'local';
  originalSource: string;
  qualityLabel: string;
  codec?: string;
  lossless: boolean;
  preview?: boolean;
  switched: boolean;
  switchedReason?: string;
  error?: string;
}

// ─── HTTP Helpers ─────────────────────────────────────────────────────────────

export function httpRequestJson<T = any>(url: string, opts?: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; signal?: AbortSignal }): Promise<T | null> {
  if (opts?.signal?.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const parsed = new URL(url);
      const mod = parsed.protocol === 'https:' ? https : http;
      const req = mod.request(
        parsed,
        {
          method: opts?.method || 'GET',
          headers: {
            'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
            Accept: 'application/json, text/plain, */*',
            ...(opts?.headers || {}),
          },
          signal: opts?.signal,
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            return httpRequestJson<T>(new URL(res.headers.location, url).toString(), opts).then(resolve);
          }
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            try {
              const txt = Buffer.concat(chunks).toString('utf-8');
              resolve(JSON.parse(txt) as T);
            } catch {
              resolve(null);
            }
          });
        }
      );
      req.on('error', () => resolve(null));
      req.setTimeout(opts?.timeoutMs ?? 8000, () => {
        req.destroy();
        resolve(null);
      });
      if (opts?.body) req.write(opts.body);
      req.end();
    } catch {
      resolve(null);
    }
  });
}

function httpRequestText(url: string, timeoutMs = 8000): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const req = https.get(
        url,
        { headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36' } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
        }
      );
      req.on('error', () => resolve(null));
      req.setTimeout(timeoutMs, () => {
        req.destroy();
        resolve(null);
      });
    } catch {
      resolve(null);
    }
  });
}

function measureLatency(url: string): Promise<number | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    try {
      const parsed = new URL(url);
      const req = https.request(
        parsed,
        { method: 'HEAD', headers: { 'User-Agent': 'ArchiveTune-Desktop/2.0' } },
        (res) => {
          res.resume();
          const elapsed = Date.now() - start;
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 500) {
            resolve(elapsed);
          } else {
            resolve(null);
          }
        }
      );
      req.on('error', () => resolve(null));
      req.setTimeout(3500, () => {
        req.destroy();
        resolve(null);
      });
      req.end();
    } catch {
      resolve(null);
    }
  });
}

// ─── 1. LatencyServerMonitor ──────────────────────────────────────────────────

const latencyCache = new Map<AudioSourceId, ProviderLatencyInfo>();

const HEALTH_ENDPOINTS: Array<{ source: AudioSourceId; name: string; url: string }> = [
  { source: 'tidal', name: 'Tidal Hi-Res', url: 'https://triton.squid.wtf/' },
  { source: 'qobuz', name: 'Qobuz Studio', url: 'https://dab.yeet.su/' },
  { source: 'deezer', name: 'Deezer HiFi', url: 'https://api.deezer.com/infos' },
  { source: 'jiosaavn', name: 'JioSaavn 320k', url: 'https://www.jiosaavn.com/' },
  { source: 'youtube', name: 'YouTube Music', url: 'https://music.youtube.com/generate_204' },
  { source: 'soundcloud', name: 'SoundCloud', url: 'https://api-v2.soundcloud.com/' },
  { source: 'yandex', name: 'Yandex Music', url: 'https://api.music.yandex.net/' },
  { source: 'vk', name: 'VK Music', url: 'https://api.vk.com/' },
  { source: 'zvuk', name: 'Zvuk', url: 'https://zvuk.com/' },
  { source: 'apple', name: 'Apple Music Catalog', url: 'https://itunes.apple.com/' },
  { source: 'spotify', name: 'Spotify', url: 'https://api.spotify.com/v1/' },
];

export async function checkAllProviderLatencies(): Promise<ProviderLatencyInfo[]> {
  const { enabledSources } = getDb().settings;
  const status = musicStatus();
  const endpoints = HEALTH_ENDPOINTS.filter(ep => enabledSources[ep.source] !== false && available(ep.source, status));
  const results = await Promise.all(
    endpoints.map(async (ep) => {
      const ms = await measureLatency(ep.url);
      const info: ProviderLatencyInfo = {
        source: ep.source,
        name: ep.name,
        latencyMs: ms,
        status: ms === null ? 'offline' : ms < 750 ? 'healthy' : 'degraded',
        checkedAt: Date.now(),
      };
      latencyCache.set(ep.source, info);
      return info;
    })
  );
  return results;
}

// ─── 2. TIDAL LOSSLESS PROVIDER ───────────────────────────────────────────────

const TIDAL_HIFI_ENDPOINTS = [
  'https://triton.squid.wtf',
  'https://wolf.qqdl.site',
  'https://hifi.pw',
];

export async function searchTidal(query: string, limit = 10, signal?: AbortSignal): Promise<MultiTrackCandidate[]> {
  for (const base of TIDAL_HIFI_ENDPOINTS) {
    const data = await httpRequestJson<any>(`${base}/search/?s=${encodeURIComponent(query)}`, { timeoutMs: 5500, signal });
    const items = data?.data?.items || data?.items || [];
    if (Array.isArray(items) && items.length > 0) {
      return items.slice(0, limit).map((item: any) => {
        const coverUuid = item.album?.cover;
        const thumbnail = coverUuid
          ? `https://resources.tidal.com/images/${String(coverUuid).replace(/-/g, '/')}/640x640.jpg`
          : undefined;
        return {
          id: `tidal:${item.id}`,
          externalId: String(item.id),
          isrc: item.isrc,
          title: providerTitle(item.title, item.version),
          artist: item.artist?.name || item.artists?.map((a: any) => a.name).join(', ') || 'Unknown',
          album: item.album?.title,
          duration: item.duration || 0,
          thumbnail,
          source: 'tidal' as const,
          qualityLabel: item.audioQuality === 'HI_RES_LOSSLESS' ? 'Tidal 24-bit FLAC' : 'Tidal FLAC',
          codec: 'FLAC',
          lossless: true,
        };
      });
    }
  }
  return [];
}

type ProviderAudio = { url: string; qualityLabel: string; codec?: string; lossless: boolean; preview?: boolean };

function audioCodec(...hints: unknown[]): string | undefined {
  for (const hint of hints) {
    if (typeof hint !== 'string') continue;
    if (/\bflac\b/i.test(hint)) return 'flac';
    if (/mp4a|\baac\b|\.m4a(?:[?#]|$)/i.test(hint)) return 'aac';
    if (/\bmp3\b|\baudio\/mpeg\b|MP3_/i.test(hint)) return 'mp3';
    if (/\bopus\b/i.test(hint)) return 'opus';
    if (/\bvorbis\b/i.test(hint)) return 'vorbis';
  }
  return undefined;
}

async function providerAudio(name: string, url: unknown, codec: string | undefined, losslessOnly: boolean, signal?: AbortSignal): Promise<ProviderAudio | null> {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || signal?.aborted) return null;
  if (!codec) {
    try {
      const probe = AbortSignal.timeout(1500);
      const response = await fetch(url, { headers: { Range: 'bytes=0-3' }, signal: signal ? AbortSignal.any([signal, probe]) : probe });
      // CDN responses can omit the codec. A native FLAC stream starts with fLaC.
      const reader = response.body?.getReader();
      try {
        if (response.ok) {
          const chunk = await reader?.read();
          if (Buffer.from(chunk?.value?.subarray(0, 4) ?? []).toString() === 'fLaC') codec = 'flac';
          else codec = audioCodec(response.headers.get('content-type'));
        }
      } finally {
        void reader?.cancel().catch(() => {});
      }
    } catch { /* Leave unverified format unlabeled. */ }
  }
  if (losslessOnly && codec !== 'flac') return null;
  const format = codec === 'opus' ? 'Opus' : codec === 'vorbis' ? 'Vorbis' : codec?.toUpperCase();
  return { url, qualityLabel: `${name} ${format ?? 'Audio'}`, codec, lossless: codec === 'flac' };
}

async function tidalAudio(trackId: string, preferredQuality?: string, losslessOnly = false, signal?: AbortSignal): Promise<ProviderAudio | null> {
  const cleanId = encodeURIComponent(trackId.replace(/^tidal:/, ''));
  const configuredQuality = preferredQuality || getDb().settings.tidalQuality || 'LOSSLESS';
  const quality = losslessOnly && configuredQuality === 'HIGH' ? 'LOSSLESS' : configuredQuality;
  const tryQualities = [...new Set([quality, ...(quality === 'HI_RES_LOSSLESS' ? ['LOSSLESS'] : []), 'HIGH'])]
    .filter(q => !losslessOnly || q === 'HI_RES_LOSSLESS' || q === 'LOSSLESS');
  for (const base of TIDAL_HIFI_ENDPOINTS) {
    for (const q of tryQualities) {
      if (signal?.aborted) return null;
      const response = await httpRequestJson<any>(`${base}/track/?id=${cleanId}&quality=${q}`, { timeoutMs: 6500, signal });
      const data = response?.data ?? response;
      if (losslessOnly && data?.audioQuality && !String(data.audioQuality).includes('LOSSLESS')) continue;
      let manifest: any;
      try {
        if (data?.manifest) manifest = JSON.parse(Buffer.from(data.manifest, 'base64').toString('utf-8'));
      } catch { /* DASH manifests may also carry a direct URL alongside them. */ }
      const url = manifest?.urls?.[0] ?? data?.OriginalTrackUrl ??
        (Array.isArray(data) ? data.find(entry => entry?.OriginalTrackUrl)?.OriginalTrackUrl : undefined);
      const codec = audioCodec(manifest?.codecs, manifest?.mimeType, data?.mimeType);
      const audio = await providerAudio('Tidal', url, codec, losslessOnly, signal);
      if (audio) return audio;
    }
  }
  return null;
}

export async function resolveTidalStream(trackId: string, preferredQuality?: string, losslessOnly = false): Promise<string | null> {
  return (await tidalAudio(trackId, preferredQuality, losslessOnly))?.url ?? null;
}

// ─── 3. QOBUZ STUDIO PROVIDER ─────────────────────────────────────────────────

const QOBUZ_ENDPOINTS = ['https://dab.yeet.su/api', 'https://qobuz.squid.wtf/api'];

export async function searchQobuz(query: string, limit = 8, signal?: AbortSignal): Promise<MultiTrackCandidate[]> {
  for (const base of QOBUZ_ENDPOINTS) {
    const data = await httpRequestJson<any>(`${base}/get-music?q=${encodeURIComponent(query)}&offset=0&type=track`, {
      timeoutMs: 5500, signal,
    });
    const tracks = data?.tracks?.items || data?.tracks || [];
    if (Array.isArray(tracks) && tracks.length > 0) {
      return tracks.slice(0, limit).map((t: any) => ({
        id: `qobuz:${t.id}`,
        externalId: String(t.id),
        isrc: t.isrc,
        title: providerTitle(t.title, t.version),
        artist: t.performer?.name || t.artist?.name || 'Unknown',
        album: t.album?.title,
        duration: t.duration || 0,
        thumbnail: t.album?.image?.large || t.album?.image?.small,
        source: 'qobuz' as const,
        qualityLabel: (t.maximum_bit_depth || 16) >= 24 ? 'Qobuz 24-bit FLAC' : 'Qobuz FLAC',
        codec: 'FLAC',
        lossless: true,
      }));
    }
  }
  return [];
}

async function qobuzAudio(trackId: string, losslessOnly = false, signal?: AbortSignal, quality = getDb().settings.qobuzQuality): Promise<ProviderAudio | null> {
  const cleanId = encodeURIComponent(trackId.replace(/^qobuz:/, ''));
  const qSetting = quality || 'LOSSLESS';
  const qualityCode = qSetting === 'HI_RES_192' ? '27' : qSetting === 'LOSSLESS' || losslessOnly ? '6' : '5';
  for (const base of QOBUZ_ENDPOINTS) {
    if (signal?.aborted) return null;
    const data = await httpRequestJson<any>(`${base}/download-music?track_id=${cleanId}&quality=${qualityCode}`, {
      timeoutMs: 6500, signal,
    });
    const format = Number(data?.format_id);
    const codec = audioCodec(data?.mime_type, data?.codec) ?? ([6, 7, 27].includes(format) ? 'flac' : format === 5 ? 'mp3' : undefined);
    const audio = await providerAudio('Qobuz', data?.url, codec, losslessOnly, signal);
    if (audio) return audio;
  }
  return null;
}

export async function resolveQobuzStream(trackId: string): Promise<string | null> {
  return (await qobuzAudio(trackId))?.url ?? null;
}

// ─── 4. DEEZER HIFI PROVIDER ──────────────────────────────────────────────────

const DEEZER_RESOLVERS = [
  'https://yesitworkssomehow-funny-deeza-api-and-yeah.hf.space/get_url',
  'https://api-number-2-poopo.onrender.com/get_url',
  'https://dzmedia-metrofuse.onrender.com/get_url',
];

export async function searchDeezer(query: string, limit = 10, signal?: AbortSignal): Promise<MultiTrackCandidate[]> {
  const data = await httpRequestJson<any>(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${limit}`, { signal });
  if (!Array.isArray(data?.data)) return [];
  return data.data.map(deezerCandidate);
}

function deezerCandidate(t: any): MultiTrackCandidate {
  return {
    id: `deezer:${t.id}`,
    externalId: String(t.id),
    isrc: t.isrc,
    title: providerTitle(t.title, t.title_version),
    artist: t.artist?.name || 'Unknown',
    album: t.album?.title,
    duration: t.duration || 0,
    thumbnail: t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium,
    source: 'deezer' as const,
    qualityLabel: getDb().settings.deezerQuality === 'FLAC' ? 'Deezer FLAC' : 'Deezer MP3 320k',
    codec: getDb().settings.deezerQuality === 'FLAC' ? 'FLAC' : 'MP3',
    lossless: getDb().settings.deezerQuality === 'FLAC',
  };
}

async function deezerAudio(trackId: string, losslessOnly = false, signal?: AbortSignal, quality = getDb().settings.deezerQuality): Promise<ProviderAudio | null> {
  const cleanId = encodeURIComponent(trackId.replace(/^deezer:/, ''));
  const format = losslessOnly ? 'FLAC' : quality || 'FLAC';
  for (const resolver of DEEZER_RESOLVERS) {
    if (signal?.aborted) return null;
    const res = await httpRequestJson<any>(`${resolver}?id=${cleanId}&format=${format}`, { timeoutMs: 6000, signal });
    const audio = await providerAudio('Deezer', res?.url, audioCodec(res?.format, res?.mimeType), losslessOnly, signal);
    if (audio) return audio;
  }
  if (losslessOnly || signal?.aborted) return null;
  const trackInfo = await httpRequestJson<any>(`https://api.deezer.com/track/${cleanId}`, { signal });
  if (trackInfo?.duration && trackInfo.duration <= 30 && trackInfo.preview) {
    return { url: trackInfo.preview, qualityLabel: 'Deezer MP3 Preview', codec: 'mp3', lossless: false, preview: true };
  }
  return null;
}

export async function resolveDeezerStream(trackId: string, losslessOnly = false): Promise<string | null> {
  return (await deezerAudio(trackId, losslessOnly))?.url ?? null;
}

// ─── 5. JIOSAAVN 320KBPS PROVIDER (Direct CDN M4A/AAC, No DRM) ─────────────────

function decryptSaavnMediaUrl(encryptedUrl: string): string | null {
  try {
    const key = Buffer.from('38346591', 'utf-8');
    const decipher = crypto.createDecipheriv('des-ecb', key, null);
    decipher.setAutoPadding(true);
    let decrypted = decipher.update(encryptedUrl, 'base64', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted.replace(/_96\.mp4/i, '_320.mp4').replace(/_160\.mp4/i, '_320.mp4').replace('http://', 'https://');
  } catch {
    return null;
  }
}

export async function searchJioSaavn(query: string, limit = 10, signal?: AbortSignal): Promise<MultiTrackCandidate[]> {
  const url = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&q=${encodeURIComponent(query)}&n=${limit}&p=1`;
  const data = await httpRequestJson<any>(url, { timeoutMs: 5500, signal });
  const results = data?.results || [];
  if (!Array.isArray(results)) return [];

  return results.map((s: any) => {
    const artist =
      s.more_info?.artistMap?.primary_artists?.map((a: any) => a.name).join(', ') ||
      s.primary_artists ||
      s.singers ||
      'Unknown';
    return {
      id: `jiosaavn:${s.id}`,
      externalId: String(s.id),
      title: String(s.song || s.title || 'Unknown').replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
      artist: String(artist).replace(/&quot;/g, '"').replace(/&amp;/g, '&'),
      album: s.album ? String(s.album).replace(/&quot;/g, '"') : undefined,
      duration: parseInt(s.duration || s.more_info?.duration || '0', 10),
      thumbnail: typeof s.image === 'string' ? s.image.replace('150x150', '500x500') : undefined,
      source: 'jiosaavn' as const,
      qualityLabel: 'JioSaavn 320k AAC',
      codec: 'AAC',
      lossless: false,
    };
  });
}

export async function resolveJioSaavnStream(trackId: string, quality = getDb().settings.saavnQuality, signal?: AbortSignal): Promise<string | null> {
  const cleanId = trackId.replace(/^jiosaavn:/, '');
  const url = `https://www.jiosaavn.com/api.php?__call=song.getDetails&_format=json&_marker=0&pids=${encodeURIComponent(cleanId)}`;
  const data = await httpRequestJson<any>(url, { timeoutMs: 5500, signal });
  const songObj = data?.songs?.[0] || data?.[cleanId];
  const enc = songObj?.more_info?.encrypted_media_url || songObj?.encrypted_media_url;
  if (enc) {
    const dec = decryptSaavnMediaUrl(enc);
    if (dec) {
      if (quality === '160') {
        return dec.replace('_320.mp4', '_160.mp4');
      }
      return dec;
    }
  }
  return null;
}

export const searchAppleMusic = (query: string, limit = 10) => apple.search(query, limit);

// ─── 7. SOUNDCLOUD API v2 PROVIDER ────────────────────────────────────────────

export async function searchSoundCloud(query: string, limit = 10, signal?: AbortSignal): Promise<MultiTrackCandidate[]> {
  const clientId = (await getSoundCloudClientId()) || 'fDoItMDbsbZz8dY16ZzARC3zd5C2iA67';
  const data = await httpRequestJson<any>(
    `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${clientId}&limit=${limit}`,
    { signal }
  );
  if (!data?.collection) return [];
  return data.collection.map((t: any) => ({
    id: `soundcloud:${t.id}`,
    externalId: String(t.id),
    title: t.title || 'Unknown',
    artist: t.user?.username || 'Unknown',
    duration: Math.round((t.duration || 0) / 1000),
    thumbnail: typeof t.artwork_url === 'string' ? t.artwork_url.replace('-large', '-t500x500') : t.user?.avatar_url,
    source: 'soundcloud' as const,
    qualityLabel: 'SoundCloud Stream',
    codec: 'Opus/MP3',
    lossless: false,
  }));
}

export async function resolveSoundCloudStream(trackId: string, signal?: AbortSignal): Promise<string | null> {
  const cleanId = soundCloudTrackId(trackId);
  if (!cleanId) return null;
  const clientId = (await getSoundCloudClientId()) || 'fDoItMDbsbZz8dY16ZzARC3zd5C2iA67';
  const headers: Record<string, string> = {};
  const userTok = getStoredSoundCloudToken().trim();
  if (userTok) headers.Authorization = userTok.startsWith('OAuth ') ? userTok : `OAuth ${userTok}`;

  const track = await httpRequestJson<any>(
    `https://api-v2.soundcloud.com/tracks/${encodeURIComponent(cleanId)}?client_id=${clientId}`,
    { headers, signal }
  );
  const transcodings: any[] = track?.media?.transcodings || [];
  const progressive =
    transcodings.find((t) => t.format?.protocol === 'progressive') ||
    transcodings.find((t) => t.format?.protocol === 'hls');
  if (!progressive?.url) return null;
  const streamMeta = await httpRequestJson<any>(`${progressive.url}?client_id=${clientId}`, { headers, signal });
  return streamMeta?.url || null;
}

// ─── 8. UNIVERSAL AUDIO FALLBACK & AUTO-UPGRADE ENGINE ────────────────────────

async function searchYouTube(query: string, limit: number, videos = false): Promise<MultiTrackCandidate[]> {
  const [songs, clips] = await Promise.all([
    ytmusicSearchSongs(query, limit).catch(() => []),
    videos ? ytmusicSearchVideos(query, limit).catch(() => []) : [],
  ]);
  return [...new Map([...clips, ...songs].map(song => [song.id, song])).values()].map(y => ({
    id: y.id, externalId: y.id, title: y.title, artist: y.artist, album: y.album,
    duration: y.duration, thumbnail: y.thumbnail, source: 'youtube', qualityLabel: 'YouTube Audio',
  }));
}

type Search = (query: string, limit: number) => Promise<MultiTrackCandidate[]>;
const searches: Record<AudioSourceId, Search> = {
  tidal: searchTidal, qobuz: searchQobuz, deezer: searchDeezer, jiosaavn: searchJioSaavn,
  soundcloud: searchSoundCloud, spotify: spotifySearchCandidates,
  youtube: searchYouTube,
  apple: apple.search, yandex: yandex.search, vk: vk.search, zvuk: zvuk.search,
};

export async function searchProviders(query: string, source: 'all' | AudioSourceId, alternativeFor?: StreamTrack) {
  if (!query.trim()) return [];
  const { enabledSources } = getDb().settings;
  const status = musicStatus();
  const ids = (Object.keys(searches) as AudioSourceId[]).filter(id =>
    (source === 'all' || source === id) && enabledSources[id] !== false && available(id, status));
  const results = await Promise.all(ids.map(id => {
    const limit = alternativeFor ? 5 : source !== 'all' ? 15 : id === 'youtube' ? 8 : 5;
    if (id === 'youtube' && alternativeFor && isSpotifyOrigin(alternativeFor)) return searchYouTube(query, limit, true);
    return searches[id](query, limit).catch(() => []);
  }));
  return results.flat();
}

export async function findAlternativeSources(input: StreamTrack): Promise<MultiTrackCandidate[]> {
  const track = matchingTrack(input);
  const [all, duration] = await Promise.all([
    searchProviders(sourceSearchQuery(track), 'all', track), sourceTrackDuration(track),
  ]);
  const scored: MultiTrackCandidate[] = [];

  for (const cand of all) {
    const score = candidateScore({ ...track, duration }, cand, !isMusicSource(cand.source) && cand.id === track.id);
    if (score) scored.push({ ...cand, matchScore: Math.round(score * 100) });
  }

  return scored.sort((a, b) => {
    if (Boolean(b.lossless) !== Boolean(a.lossless)) return b.lossless ? 1 : -1;
    return (b.matchScore || 0) - (a.matchScore || 0);
  });
}

type StreamTrack = {
  id: string;
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  source: string;
  path?: string;
  spotifyUri?: string;
  isrc?: string;
  videoId?: string;
  resolvedSource?: string;
};

function matchingTrack(track: StreamTrack): StreamTrack {
  return track.source === 'youtube' ? { ...track, artist: youtubeArtistName(track.artist) } : track;
}

function isSpotifyOrigin(track: StreamTrack): boolean {
  return track.source === 'spotify' || /^(spotify:|https:\/\/open\.spotify\.com\/)/.test(track.id);
}

// Keep recording names like "(Blue)" and version markers like "Nightcore".
function bridgeTitle(title: string): string {
  return TitleMatch.cleanTitle(title).replace(/\s*(?:[|–—-]\s*|[([{]\s*)(?:official\s+)?lyrics?(?:\s+video)?\s*[)\]}]?\s*$/iu, '').trim() || title;
}

// Parse "Artist - Title (Lyrics)" uploader-style YouTube titles into canonical metadata
// so cross-provider fallback doesn't search for channel names like "cold boy.".
function canonicalYouTubeMetadata(track: StreamTrack): { artist: string; title: string } | null {
  if (track.source !== 'youtube' || !track.title) return null;
  const cleaned = bridgeTitle(track.title);
  const match = cleaned.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (!match) return null;
  const artist = match[1].trim();
  const title = match[2].trim();
  if (!artist || !title || artist.length > 80) return null;
  return { artist, title };
}

function sourceSearchQuery(track: StreamTrack): string {
  if (isSpotifyOrigin(track)) return `${bridgeTitle(track.title)} ${track.artist}`.trim();
  const canonical = canonicalYouTubeMetadata(track);
  if (canonical) return `${canonical.title} ${canonical.artist}`.trim();
  const title = recordingVersionTokens(track).length ? track.title : TitleMatch.cleanTitle(track.title);
  return `${title} ${track.artist}`.trim();
}

async function sourceTrackDuration(track: StreamTrack, signal?: AbortSignal): Promise<number> {
  if (track.duration && track.duration > 0) return track.duration;
  if (signal?.aborted) return 0;
  const videoId = track.id.replace(/^youtube:/, '');
  if (track.source === 'youtube' && /^[\w-]{11}$/.test(videoId)) return ytmusicGetTrackDuration(videoId, signal).catch(() => 0);
  return 0;
}

function linkedSpotifyId(track: StreamTrack): string | undefined {
  return spotifyTrackId(track.spotifyUri) ||
    (isSpotifyOrigin(track)
      ? spotifyTrackId(track.id)
      : undefined);
}

function isrcCompatible(reference: StreamTrack, candidate: { isrc?: string }): boolean {
  const wanted = normalizeIsrc(reference.isrc);
  const found = normalizeIsrc(candidate.isrc);
  return !wanted || !found || wanted === found;
}

function findSpotifyLibraryId(track: StreamTrack, likedSongs: StreamTrack[]): string | undefined {
  if (!track.duration || !track.artist) return undefined;
  const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
  const title = normalize(track.title);
  const artist = normalize(track.artist);
  const looseTitle = TitleMatch.normalize(TitleMatch.cleanTitle(track.title));
  const looseArtist = TitleMatch.normalize(track.artist);
  const match = likedSongs.find(candidate => {
    if (candidate.source !== 'spotify' || !isrcCompatible(track, candidate) || !antiRemixGuard(track, candidate)) {
      return false;
    }
    const id = linkedSpotifyId(candidate);
    if (!id) return false;
    if (normalize(candidate.title) === title && normalize(candidate.artist) === artist) return true;
    return Boolean(looseTitle && looseArtist)
      && TitleMatch.normalize(TitleMatch.cleanTitle(candidate.title)) === looseTitle
      && TitleMatch.normalize(candidate.artist) === looseArtist;
  });
  return match && linkedSpotifyId(match);
}

// Below every accepted TitleMatch score (>= 0.74).
const VIDEO_BACKUP_SCORE = 0.7;

function candidateScore(track: StreamTrack, candidate: MultiTrackCandidate, original = false, allowDurationDrift = false): number {
  const artist = candidate.source === 'youtube' ? youtubeArtistName(candidate.artist) : candidate.artist;
  if (!artist || !isrcCompatible(track, candidate)) return 0;
  const scoreWith = (wantedTrack: StreamTrack, isStrictInput: boolean): number => {
    if (!wantedTrack.artist) return 0;
    const bridge = isSpotifyOrigin(wantedTrack) && (candidate.source === 'youtube' || candidate.source === 'soundcloud');
    const wantedTitle = bridge ? bridgeTitle(wantedTrack.title) : wantedTrack.title;
    const candidateTitle = bridge ? bridgeTitle(candidate.title) : candidate.title;
    const strict = isStrictInput || antiRemixGuard(wantedTrack, candidate);
    const key = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    // Lyric channels often put the recording credit in the video title.
    // Reserve these for last, behind matches with actual artist metadata.
    if (strict && bridge && candidate.source === 'youtube') {
      const credit = candidate.title.match(/^(.+?)\s*[-–—]\s*(.+?)\s*[-–—]\s*lyrics?\s*$/iu);
      if (credit && key(wantedTrack.artist) && key(wantedTitle) &&
          key(credit[1]) === key(wantedTrack.artist) && key(credit[2]) === key(wantedTitle)) return VIDEO_BACKUP_SCORE;
    }
    const softDriftAccepted = !strict && allowDurationDrift && candidate.source === 'spotify' &&
      Boolean(wantedTrack.duration) &&
      !recordingVersionTokens(wantedTrack).length && !normalizeIsrc(wantedTrack.isrc) &&
      sameRecordingVersion(wantedTrack, candidate) &&
      Math.abs((wantedTrack.duration ?? 0) - candidate.duration) > 2 &&
      Math.abs((wantedTrack.duration ?? 0) - candidate.duration) <= Math.min(4, (wantedTrack.duration ?? 0) * 0.05);
    if (!strict) {
      const delta = Math.abs((wantedTrack.duration ?? 0) - candidate.duration);
      // A lyric video may trim a few seconds. Only use it after strict matches,
      // with exact credits and title, never for catalog upgrades or unknown lengths.
      if (!softDriftAccepted && (!bridge || candidate.source !== 'youtube' || !wantedTrack.duration ||
        !(delta > 2 && delta <= Math.min(4, wantedTrack.duration * 0.05)) || !key(wantedTitle) || key(wantedTitle) !== key(candidateTitle) ||
        key(wantedTrack.artist) !== key(artist) || !sameRecordingVersion(wantedTrack, candidate))) return 0;
    }
    const result = TitleMatch.evaluate({
      wantedTitle, wantedArtists: [wantedTrack.artist], wantedAlbum: wantedTrack.album,
      wantedDurationMs: wantedTrack.duration ? wantedTrack.duration * 1000 : undefined,
      candidateTitle, candidateArtist: artist, candidateAlbum: candidate.album,
      candidateDurationMs: candidate.duration ? candidate.duration * 1000 : undefined,
    });
    if (!result.accepted) return 0;
    if (strict) return result.score;
    return softDriftAccepted && result.score >= 0.88 ? result.score : VIDEO_BACKUP_SCORE;
  };

  const directScore = scoreWith(track, original);
  if (directScore > 0 || candidate.source === 'youtube') return directScore;
  const canonical = canonicalYouTubeMetadata(track);
  if (!canonical) return 0;
  return scoreWith({ ...track, artist: canonical.artist, title: canonical.title }, original);
}

async function resolveBySourceId(
  source: AudioSourceId,
  track: StreamTrack,
  settings: ReturnType<typeof getDb>['settings'],
  manual = false,
  signal?: AbortSignal,
  losslessOnly = false,
  verifiedSpotifyId?: string,
  exactIsrc?: string,
  tier: QualityStatus['tier'] = 'manual',
  originSong?: Song | null,
  allowDurationDrift = false,
  onYouTubeBotCheck?: (videoId: string) => void,
): Promise<ProviderAudio & { actualSource?: AudioSourceId; headers?: Record<string, string>; spotifyId?: string; resolvedVideoId?: string } | null> {
  const query = sourceSearchQuery(track);
  const versioned = recordingVersionTokens(track).length > 0;

  const rankCandidates = (candidates: MultiTrackCandidate[], requireCloseMatch = false, duration = track.duration): MultiTrackCandidate[] => {
    const minScore = requireCloseMatch ? 0.86 : 0.72;
    return candidates
      .map(candidate => ({
        candidate,
        score: candidateScore({ ...track, duration }, candidate, false, allowDurationDrift),
      }))
      .filter(({ score }) => score >= minScore || (score === VIDEO_BACKUP_SCORE && !requireCloseMatch))
      .sort((a, b) => b.score - a.score)
      .map(({ candidate }) => candidate);
  };

  const pickBest = (candidates: MultiTrackCandidate[], requireCloseMatch = false, duration = track.duration): MultiTrackCandidate | null => {
    return rankCandidates(candidates, requireCloseMatch, duration)[0] ?? null;
  };

  if (isMusicSource(source)) {
    const adapter = adapters[source];
    const direct = track.id.startsWith(source + ':');
    const candidate = direct ? track : pickBest(await adapter.search(query, 8, signal));
    if (!candidate || signal?.aborted) return null;
    const id = candidate.id.slice(source.length + 1);
    const song = direct && originSong ? originSong : await adapter.lookup(id, signal);
    if (!song || signal?.aborted ||
        !candidateScore({ ...track, duration: track.duration || song.duration }, song)) return null;
    const audio = await adapter.stream(song, signal);
    return losslessOnly && !audio?.lossless ? null : audio;
  }

  if (source === 'tidal' || source === 'qobuz' || source === 'deezer') {
    const open = (id: string) => source === 'tidal' ? tidalAudio(id, settings.tidalQuality, losslessOnly, signal)
      : source === 'qobuz' ? qobuzAudio(id, losslessOnly, signal, settings.qobuzQuality) : deezerAudio(id, losslessOnly, signal, settings.deezerQuality);
    const search = source === 'tidal' ? searchTidal : source === 'qobuz' ? searchQobuz : searchDeezer;
    if (exactIsrc) {
      let candidates: MultiTrackCandidate[];
      if (source === 'deezer') {
        const match = await httpRequestJson<any>(`https://api.deezer.com/track/isrc:${exactIsrc}`, { signal });
        candidates = match?.id ? [deezerCandidate(match)] : [];
      } else {
        candidates = await search(exactIsrc, 12, signal);
      }
      const exact = (candidate: MultiTrackCandidate) =>
        normalizeIsrc(candidate.isrc) === exactIsrc && antiRemixGuard(track, candidate);
      let matches = candidates.filter(exact);
      if (!matches.length && source !== 'deezer' && !signal?.aborted) {
        matches = (await search(query, 12, signal)).filter(exact);
      }
      for (const match of matches) {
        const audio = await open(match.id);
        if (audio) return audio;
      }
      if (!signal?.aborted) {
        const fuzzy = rankCandidates(await search(query, 8, signal), false).slice(0, 3);
        for (const match of fuzzy) {
          if (signal?.aborted) return null;
          const audio = await open(match.id);
          if (audio) return audio;
        }
      }
    } else if (track.id.startsWith(`${source}:`)) {
      return open(track.id);
    } else {
      const matches = rankCandidates(await search(query, 8, signal), false).slice(0, 3);
      for (const match of matches) {
        if (signal?.aborted) return null;
        const audio = await open(match.id);
        if (audio) return audio;
      }
    }
  } else if (source === 'jiosaavn') {
    if (track.id.startsWith('jiosaavn:')) {
      const url = await resolveJioSaavnStream(track.id, settings.saavnQuality, signal);
      if (url) return { url, qualityLabel: 'JioSaavn AAC', codec: 'aac', lossless: false };
    } else {
      const match = pickBest(await searchJioSaavn(query, 5, signal));
      if (match) {
        const url = await resolveJioSaavnStream(match.id, settings.saavnQuality, signal);
        if (url) return { url, qualityLabel: 'JioSaavn AAC', codec: 'aac', lossless: false };
      }
    }
  } else if (source === 'soundcloud') {
    if (isSoundCloudTrackId(track.id)) {
      const url = await resolveSoundCloudStream(track.id, signal);
      if (url) return { url, qualityLabel: 'SoundCloud Stream', lossless: false };
    }
    const match = pickBest(await searchSoundCloud(query, 5, signal));
    if (match) {
      const url = await resolveSoundCloudStream(match.id, signal);
      if (url) return { url, qualityLabel: 'SoundCloud Stream', lossless: false };
    }
  } else if (source === 'youtube') {
    const explicitYtId = extractValidYouTubeVideoId(track.videoId);
    const prefixedOrYtId =
      track.source === 'youtube' || /^(?:youtube|yt):/i.test(track.id)
        ? extractValidYouTubeVideoId(track.id)
        : undefined;
    const exactVideoId = explicitYtId ?? prefixedOrYtId;
    if (exactVideoId) {
      const url = await ytmusicGetStreamUrl(exactVideoId, signal, tier);
      if (url) return { url, qualityLabel: 'YouTube Audio', lossless: false, resolvedVideoId: exactVideoId };
      const exactErr = ytmusicGetLastStreamError(exactVideoId);
      if (exactErr?.code === 'bot_check') onYouTubeBotCheck?.(exactVideoId);
      if (versioned || exactErr?.code === 'bot_check' || exactErr?.code === 'rate_limit') return null;
    }
    const bridge = isSpotifyOrigin(track);
    const searches = [
      { search: ytmusicSearchSongs, text: query },
      { search: ytmusicSearchVideos, text: query },
    ];
    if (bridge) {
      const original = `${track.title} ${track.artist}`.trim();
      const alternate = original !== query ? original : bridgeTitle(track.title);
      if (alternate !== query) searches.push({ search: ytmusicSearchVideos, text: alternate });
    }
    const tried = new Set([exactVideoId]);
    const backups = new Set<string>();
    let abortSearch = false;
    const open = async (id: string) => {
      tried.add(id);
      const url = await ytmusicGetStreamUrl(id, signal, tier).catch(() => null);
      if (url) return { url, qualityLabel: 'YouTube Audio', lossless: false, resolvedVideoId: id };
      const err = ytmusicGetLastStreamError(id);
      if (err?.code === 'bot_check') {
        onYouTubeBotCheck?.(id);
        abortSearch = true;
      } else if (err?.code === 'rate_limit') {
        abortSearch = true;
      }
      return null;
    };
    for (const { search, text } of searches) {
      if (signal?.aborted || abortSearch) return null;
      // Signed-in results can put covers ahead of the album track. Rank the
      // full first page already returned by InnerTube before switching searches.
      const results = await search(text, bridge ? 20 : 10, signal).catch(() => []);
      const ranked = results.map(y => ({
        id: y.id,
        score: candidateScore(track, { ...y, source: 'youtube', qualityLabel: 'YouTube Audio' }, false, allowDurationDrift),
      })).sort((a, b) => b.score - a.score);
      let attempts = 0;
      for (const { id, score } of ranked) {
        if (signal?.aborted || abortSearch) return null;
        if (!score || tried.has(id)) continue;
        if (score === VIDEO_BACKUP_SCORE) {
          backups.add(id);
          continue;
        }
        const audio = await open(id);
        if (audio) return audio;
        if (abortSearch) return null;
        if (++attempts >= (bridge ? 20 : 5)) break;
      }
    }
    for (const id of backups) {
      if (signal?.aborted || abortSearch) return null;
      if (tried.has(id)) continue;
      const audio = await open(id);
      if (audio) return audio;
    }
  } else if (source === 'spotify' && settings.nativeSpotifyEnabled) {
    // A linked URI alone does not identify a YouTube edit or remix.
    const nativeId = verifiedSpotifyId ?? (track.source === 'spotify' ? spotifyTrackId(track.id) : undefined);
    const requireCloseMatch = !manual && track.source === 'youtube';
    if (!nativeId && !track.artist) return null;
    const credentials = await getSpotifyAudioCredentials();
    if (!credentials || signal?.aborted) return null;
    let id = nativeId;
    if (!id) {
      const durationPromise = sourceTrackDuration(track, signal);
      const candidates = await spotifySearchCandidates(query, 10, signal);
      if (signal?.aborted) return null;
      const duration = await durationPromise;
      if (signal?.aborted) return null;
      id = pickBest(candidates, requireCloseMatch, duration)?.id;
      if (!id && !signal?.aborted) {
        const primaryArtist = (canonicalYouTubeMetadata(track)?.artist ?? track.artist)
          .split(/\s*(?:,|&|\b(?:feat|ft|featuring)\b\.?)\s*/i)[0]
          ?.trim();
        const baseTitle = TitleMatch.cleanTitle(canonicalYouTubeMetadata(track)?.title ?? track.title)
          .replace(/\s*\((?:feat|ft|featuring)\.?[^)]*\)/gi, '')
          .trim();
        const fallbackQuery = [baseTitle, primaryArtist].filter(Boolean).join(' ').trim();
        if (fallbackQuery && fallbackQuery.toLowerCase() !== query.trim().toLowerCase()) {
          const fallbackCandidates = await spotifySearchCandidates(fallbackQuery, 10, signal);
          if (signal?.aborted) return null;
          id = pickBest(fallbackCandidates, requireCloseMatch, duration)?.id;
        }
      }
    }
    if (id && !signal?.aborted) {
      const resolved = await resolveNativeSpotify(id, credentials, manual, signal);
      if (resolved) return { ...resolved, spotifyId: spotifyTrackId(id) };
    }
  }
  return null;
}

const universalResolutionCache = new Map<string, { res: SmartStreamResolution; expiresAt: number }>();
const inFlightResolutions = new Map<string, Promise<SmartStreamResolution>>();
let activePlaybackResolveController: AbortController | null = null;
let activePrebufferResolveController: AbortController | null = null;

export function invalidateUniversalResolutionCache(trackOrId?: { id?: string; spotifyId?: string }, failedUrl?: string): void {
  if (!trackOrId && !failedUrl) {
    universalResolutionCache.clear();
    getWarmedStreamCache().clear();
    return;
  }
  const id = trackOrId?.id;
  const spId = trackOrId?.spotifyId;
  for (const [key, entry] of universalResolutionCache.entries()) {
    if (
      (failedUrl && entry.res.streamUrl === failedUrl) ||
      (id && key.includes(JSON.stringify(id))) ||
      (spId && entry.res.spotifyId === spId)
    ) {
      universalResolutionCache.delete(key);
    }
  }
  const warmed = getWarmedStreamCache();
  const deleteWarmed = (target: { id: string; source: string }) => {
    if (failedUrl) {
      const entry = warmed.get(target);
      if (entry && entry.result.streamUrl === failedUrl) {
        warmed.delete(target);
      }
      return;
    }
    warmed.delete(target);
  };
  if (id) {
    deleteWarmed({ id, source: 'spotify' });
    deleteWarmed({ id, source: 'youtube' });
  }
  if (spId) {
    deleteWarmed({ id: spId, source: 'spotify' });
  }
}

export function cancelPlaybackResolution(): void {
  activePlaybackResolveController?.abort();
  activePlaybackResolveController = null;
  cancelPrebufferResolution();
}

export function cancelPrebufferResolution(): void {
  activePrebufferResolveController?.abort();
  activePrebufferResolveController = null;
}

export async function resolveUniversalStream(
  track: StreamTrack,
  forceSource?: AudioSourceId,
  excludedSources: string[] = [],
  options?: { priority?: 'playback' | 'prebuffer' | 'download'; signal?: AbortSignal; recovery?: boolean }
): Promise<SmartStreamResolution> {
  if (track.source === 'local' || (track.path && !track.path.startsWith('http'))) {
    return {
      streamUrl: track.path || null,
      actualSource: 'local',
      originalSource: 'local',
      qualityLabel: 'Local Audio',
      lossless: Boolean(track.path?.toLowerCase().endsWith('.flac') || track.path?.toLowerCase().endsWith('.wav')),
      switched: false,
    };
  }

  const priority = options?.priority;
  let ownedController: AbortController | null = null;
  if (priority === 'playback') {
    activePrebufferResolveController?.abort();
    activePrebufferResolveController = null;
    activePlaybackResolveController?.abort();
    ownedController = new AbortController();
    activePlaybackResolveController = ownedController;
  } else if (priority === 'prebuffer') {
    if (activePlaybackResolveController && !activePlaybackResolveController.signal.aborted) {
      return {
        streamUrl: null,
        actualSource: (track.source as AudioSourceId) || 'youtube',
        originalSource: track.source,
        qualityLabel: 'Cancelled',
        lossless: false,
        switched: false,
        error: 'Prebuffer deferred to active playback',
      };
    }
    activePrebufferResolveController?.abort();
    ownedController = new AbortController();
    activePrebufferResolveController = ownedController;
  }

  const externalSignal = ownedController && options?.signal
    ? AbortSignal.any([ownedController.signal, options.signal])
    : ownedController?.signal ?? options?.signal;

  const releaseOwned = () => {
    if (ownedController) {
      if (activePlaybackResolveController === ownedController) activePlaybackResolveController = null;
      if (activePrebufferResolveController === ownedController) activePrebufferResolveController = null;
    }
  };

  if (externalSignal?.aborted) {
    releaseOwned();
    return {
      streamUrl: null,
      actualSource: (track.source as AudioSourceId) || 'youtube',
      originalSource: track.source,
      qualityLabel: 'Cancelled',
      lossless: false,
      switched: false,
      error: 'Playback cancelled',
    };
  }

  const { settings: saved, likedSongs } = getDb();
  const tier = streamQuality((forceSource && !options?.recovery) || priority === 'download' ? 'manual' : saved.audioQualityMode).tier;
  const constrained = tier === 'low' || tier === 'standard';
  // Snapshot overrides for this resolution only, including its parallel fallbacks.
  const settings: typeof saved = constrained ? {
    ...saved, tidalQuality: 'HIGH', qobuzQuality: 'MP3_320',
    deezerQuality: tier === 'low' ? 'MP3_128' : 'MP3_320', saavnQuality: '160',
  } : tier === 'max' || tier === 'high' ? {
    ...saved, tidalQuality: 'HI_RES_LOSSLESS', qobuzQuality: 'HI_RES_192', deezerQuality: 'FLAC', saavnQuality: '320',
  } : saved;
  const normalizedTrack = matchingTrack(track);
  const isSoundCloudTrack = normalizedTrack.source === 'soundcloud' || isSoundCloudTrackId(track.id);
  const guardedYouTube = !isSoundCloudTrack && track.source === 'youtube' && recordingVersionTokens(track).length > 0;
  const spotifyOrigin = isSpotifyOrigin(track);
  const originSpotifyId = spotifyOrigin ? spotifyTrackId(track.id) ?? spotifyTrackId(track.spotifyUri) : undefined;
  const explicitYouTubeResolution =
    !forceSource &&
    track.resolvedSource === 'youtube' &&
    Boolean(extractValidYouTubeVideoId(track.videoId));
  const preferSpotify = forceSource === 'spotify';
  const spotifyId = originSpotifyId ?? (settings.nativeSpotifyEnabled && (!forceSource || forceSource === 'spotify')
    ? findSpotifyLibraryId(normalizedTrack, likedSongs) : undefined);
  const status = musicStatus();
  const origin = musicIds.find(id => track.id.startsWith(id + ':'));
  const strictRoute = !forceSource && !explicitYouTubeResolution && Boolean(origin === 'apple' || spotifyOrigin || normalizeIsrc(track.isrc));
  const preferred = settings.preferredAudioSource;
  const losslessSources: AudioSourceId[] = ['qobuz', 'tidal', 'deezer'];
  const autoLosslessSources = !constrained && !forceSource && !explicitYouTubeResolution && (strictRoute || (preferred === 'auto' && settings.autoUpgradeLossless))
    ? [...new Set([...settings.sourceOrder, ...losslessSources])].filter(source =>
      (strictRoute && losslessSources.includes(source)) ||
      (source === 'tidal' && settings.tidalQuality !== 'HIGH') ||
      (source === 'qobuz' && settings.qobuzQuality !== 'MP3_320') ||
      (source === 'deezer' && settings.deezerQuality === 'FLAC'))
    : [];
  const originalProvider = losslessSources.find(source => source === track.source && track.id.startsWith(`${source}:`));
  const fallbacks = new Set<AudioSourceId>(['spotify', 'youtube', 'tidal', 'qobuz', 'deezer', 'jiosaavn', 'yandex', 'vk', 'zvuk']);
  if (!guardedYouTube) fallbacks.add('soundcloud');
  const orderedFallbacks = [...new Set([...settings.sourceOrder, ...fallbacks])].filter(id => fallbacks.has(id));
  const manualSources: AudioSourceId[] = forceSource ? [forceSource] : [];
  if (preferSpotify || (forceSource && priority === 'playback' && !options?.recovery)) {
    if (forceSource === 'apple') {
      for (const id of orderedFallbacks) {
        if (id !== 'apple') manualSources.push(id);
      }
    } else {
      if (forceSource !== 'youtube') manualSources.push('youtube');
      if (forceSource !== 'soundcloud') manualSources.push('soundcloud');
    }
  }
  const preferNativeSpotify =
    !forceSource &&
    !explicitYouTubeResolution &&
    settings.nativeSpotifyEnabled &&
    Boolean(spotifyId) &&
    !nativeSpotifyNeedsLogin() &&
    preferred !== 'youtube' &&
    settings.enabledSources.spotify !== false &&
    (spotifyOrigin || preferred === 'spotify' || !origin);
  const chain = (forceSource ? manualSources : [
    ...new Set<AudioSourceId>([
      ...(explicitYouTubeResolution ? ['youtube' as const] : []),
      ...(preferNativeSpotify && !strictRoute && !settings.autoUpgradeLossless ? ['spotify' as const] : []),
      ...autoLosslessSources,
      ...(preferNativeSpotify ? ['spotify' as const] : []),
      ...(!forceSource && !explicitYouTubeResolution && preferred === 'auto' && settings.nativeSpotifyEnabled &&
        !nativeSpotifyNeedsLogin() && settings.enabledSources.spotify !== false && (!origin || spotifyOrigin) ? ['spotify' as const] : []),
      ...(!strictRoute && preferred !== 'apple' && (preferred === 'youtube' || (preferred !== 'auto' && !guardedYouTube)) ? [preferred] : []),
      ...(origin && origin !== 'apple' ? [origin] : []),
      ...(isSoundCloudTrack && !spotifyId && preferred !== 'spotify' ? ['soundcloud' as const] : []),
      ...orderedFallbacks,
      ...(origin === 'apple' ? [origin] : []),
    ]),
  ]).filter(source => {
    if (excludedSources.includes(source)) return false;
    if (isMusicSource(source)) {
      return settings.enabledSources[source] !== false && available(source, status) &&
        (source !== 'apple' || priority !== 'download');
    }
    if (forceSource === source && !preferSpotify) return true;
    if (settings.enabledSources[source] === false) return false;
    if (source === 'spotify') return settings.nativeSpotifyEnabled;
    if (strictRoute && losslessSources.includes(source)) return true;
    const probe = latencyCache.get(source);
    return source === 'youtube' || !probe || Date.now() - probe.checkedAt >= 60000 || probe.status !== 'offline';
  });

  // A URL resolved under a different source preference cannot short-circuit the
  // current primary provider. The native bridge owns the lifetime of Spotify URLs.
  const cacheKey = JSON.stringify([accountRevision, tier, chain, preferred, track.source, track.id, track.videoId, track.resolvedSource, track.title, track.artist,
    track.album, track.duration, normalizeIsrc(track.isrc), spotifyId, settings.tidalQuality, settings.deezerQuality, settings.qobuzQuality]);
  if (!forceSource && excludedSources.length === 0 && priority !== 'download') {
    const warmed = getWarmedStreamCache().get(track);
    if (
      warmed?.result.streamUrl &&
      !warmed.result.preview &&
      (warmed.result.qualityTier ?? 'manual') === tier &&
      !isMusicSource(warmed.result.actualSource) &&
      (warmed.result.actualSource === chain[0] ||
        (warmed.result.actualSource === 'spotify' && preferNativeSpotify && chain.includes('spotify')) ||
        (warmed.result.actualSource === 'youtube' && !preferNativeSpotify && chain.includes('youtube') && !strictRoute && !autoLosslessSources.length))
    ) {
      releaseOwned();
      return warmed.result as SmartStreamResolution;
    }
    const cached = universalResolutionCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && !cached.res.preview) {
      releaseOwned();
      return cached.res;
    }
  }

  const flightKey = JSON.stringify([cacheKey, forceSource, excludedSources.slice().sort(), priority]);
  const existingFlight = !externalSignal ? inFlightResolutions.get(flightKey) : undefined;
  if (existingFlight) {
    releaseOwned();
    return existingFlight;
  }

  const resolutionTask = (async (): Promise<SmartStreamResolution> => {
    type SourceResult = Awaited<ReturnType<typeof resolveBySourceId>>;
    const deadline = Date.now() + (priority === 'download' ? 20000 : 8500);
    const metadataTimeout = AbortSignal.timeout(priority === 'download' ? 2000 : 450);
    const metadataSignal = externalSignal ? AbortSignal.any([metadataTimeout, externalSignal]) : metadataTimeout;
    const knownIsrc = normalizeIsrc(track.isrc);
    const originSong = !explicitYouTubeResolution && origin && settings.enabledSources[origin] !== false && available(origin, status) &&
      !forceSource && !knownIsrc && (origin === 'apple' || origin === 'yandex')
      ? await adapters[origin].lookup(track.id.slice(origin.length + 1), metadataSignal).catch(() => null)
      : undefined;
    const needsLosslessIsrc =
      autoLosslessSources.length > 0 && (priority === 'download' || settings.autoUpgradeLossless);
    const needsSpotifyRecordingMetadata = Boolean(
      originSpotifyId && !explicitYouTubeResolution && !forceSource && (
        !(track.duration && track.duration > 0) ||
        (!knownIsrc && (needsLosslessIsrc || !preferNativeSpotify))
      )
    );
    const recording = originSong ?? (needsSpotifyRecordingMetadata
      ? await Promise.race([
        getSpotifyTrackRecording(originSpotifyId!, metadataSignal).catch(() => null),
        new Promise<null>(resolve => {
          if (metadataSignal.aborted) resolve(null);
          else metadataSignal.addEventListener('abort', () => resolve(null), { once: true });
        }),
      ]) : null);
    const wanted = { ...normalizedTrack, duration: normalizedTrack.duration || recording?.duration };
    const compatible = recording && (originSong
      ? candidateScore(wanted, originSong) > 0
      : antiRemixGuard(wanted, recording));
    const exactIsrc = knownIsrc ?? (compatible ? normalizeIsrc(recording.isrc) : undefined);
    const routeTrack = { ...normalizedTrack, isrc: exactIsrc, duration: normalizedTrack.duration ||
      (compatible ? recording.duration : await sourceTrackDuration(normalizedTrack, metadataSignal)) };
    let botCheckVideoId: string | undefined;
    const attempt = async (source: AudioSourceId, signal: AbortSignal, canonical = false): Promise<SourceResult> => {
      if (signal.aborted) return null;
      const spotifyBudget = priority === 'download' ? 10000 : spotifyId || !isNativeSpotifyConnected() ? 4500 : 4000;
      const losslessOnly = !canonical && autoLosslessSources.includes(source);
      if (strictRoute && losslessOnly && !exactIsrc && origin !== 'apple') return null;
      const budget = source === 'spotify' && !forceSource ? (priority === 'download' ? 10000 : spotifyBudget)
        : losslessOnly ? (priority === 'download' ? 4000 : 1500)
        : priority === 'download' ? 12000
        : source === 'youtube' ? 8000 : 3500;
      const timeout = AbortSignal.timeout(source === 'apple' ? 2500 : Math.max(0, Math.min(budget, deadline - Date.now())));
      const scopedSignal = AbortSignal.any([signal, timeout]);
      const allowDurationDrift = priority !== 'download' && !losslessOnly && !guardedYouTube;
      const result = resolveBySourceId(
        source,
        routeTrack,
        settings,
        Boolean(forceSource),
        scopedSignal,
        losslessOnly,
        spotifyId,
        strictRoute && losslessOnly ? exactIsrc : undefined,
        tier,
        originSong,
        allowDurationDrift,
        (videoId) => { if (!botCheckVideoId) botCheckVideoId = videoId; },
      ).catch(() => null);
      let onAbort: () => void = () => {};
      try {
        return await Promise.race([
          result,
          new Promise<null>(resolve => {
            onAbort = () => resolve(null);
            if (scopedSignal.aborted) onAbort();
            else scopedSignal.addEventListener('abort', onAbort, { once: true });
          }),
        ]);
      } finally {
        scopedSignal.removeEventListener('abort', onAbort);
      }
    };

    const fallback = new AbortController();
    const onExternalAbort = () => fallback.abort();
    if (externalSignal) {
      if (externalSignal.aborted) fallback.abort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    let youtubeFallback: Promise<SourceResult> | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const losslessChecks = new Map(chain.filter(source => autoLosslessSources.includes(source))
      .map(source => [source, attempt(source, fallback.signal)]));
    const spotifyIdx = chain.indexOf('spotify');
    const youtubeIdx = chain.indexOf('youtube');
    if (spotifyIdx >= 0 && youtubeIdx > spotifyIdx) {
      // Start preparing YouTube in parallel to hide network latency on failure.
      // Its result is only consumed if earlier sources (including Spotify) fail.
      fallbackTimer = setTimeout(() => {
        if (!fallback.signal.aborted) youtubeFallback = attempt('youtube', fallback.signal);
      }, 150);
    }

    const directYtVideoId = extractValidYouTubeVideoId(track.videoId);
    const cleanYtId = directYtVideoId
      ?? ((track.source === 'youtube' || track.id.startsWith('youtube:')) ? track.id.replace(/^youtube:/, '') : '');
    const hasValidYtId = Boolean(directYtVideoId) || ((track.source === 'youtube' || track.id.startsWith('youtube:')) && /^[\w-]{11}$/.test(cleanYtId));
    const ytTried = !forceSource || forceSource === 'youtube';
    let initialBotCheckError: ReturnType<typeof ytmusicGetLastStreamError> = null;

    try {
      const steps = chain.map(source => ({ source, canonical: false }));
      if (strictRoute && priority === 'download' && originalProvider && chain.includes(originalProvider)) {
        steps.splice(losslessChecks.size, 0, { source: originalProvider, canonical: true });
      }
      const buildOutcome = (source: AudioSourceId, resolved: NonNullable<SourceResult>): SmartStreamResolution => {
        const actualSource = resolved.actualSource || source;
        const switched = actualSource !== track.source;
        let switchedReason: string | undefined;
        if (preferSpotify && actualSource !== 'spotify') {
          const nativeDetail = getNativeSpotifyLastError();
          switchedReason = nativeSpotifyNeedsLogin()
            ? `Sign in again for Spotify audio. Playing ${resolved.qualityLabel}.`
            : !settings.nativeSpotifyEnabled
              ? `Enable Spotify playback in Spotify or Integrations. Playing ${resolved.qualityLabel}.`
              : `${nativeDetail || 'Spotify audio unavailable.'} Playing ${resolved.qualityLabel}.`;
        } else if (forceSource && actualSource !== forceSource) {
          switchedReason = `${forceSource.toUpperCase()} unavailable. Playing ${resolved.qualityLabel}.`;
        } else if (forceSource) switchedReason = `Manual switch → ${resolved.qualityLabel}`;
        else if (switched && actualSource === 'spotify' && source === chain[0]) switchedReason = 'Playing from Spotify';
        else if (switched) switchedReason = `${resolved.lossless ? 'Auto-upgrade' : 'Fallback'} → ${resolved.qualityLabel}`;
        return {
          qualityTier: tier,
          streamUrl: resolved.url,
          spotifyId: resolved.spotifyId ?? originSpotifyId,
          resolvedVideoId: resolved.resolvedVideoId,
          headers: resolved.headers,
          actualSource,
          originalSource: track.source,
          qualityLabel: resolved.qualityLabel,
          codec: resolved.codec,
          lossless: resolved.lossless,
          preview: resolved.preview,
          switched,
          switchedReason,
        };
      };
      const cacheOutcome = (outcome: SmartStreamResolution, canonical: boolean): void => {
        const cacheableResult =
          outcome.lossless ||
          preferred === outcome.actualSource ||
          (outcome.actualSource === chain[0] &&
            !(outcome.actualSource === 'youtube' && chain.includes('spotify') && settings.nativeSpotifyEnabled && !nativeSpotifyNeedsLogin()));
        if (!forceSource && excludedSources.length === 0 && !canonical && !isMusicSource(outcome.actualSource)) {
          const ttlMs = outcome.actualSource === 'spotify' ? 4 * 60 * 1000 : 15 * 60 * 1000;
          if (priority !== 'download' && outcome.actualSource !== 'spotify' && cacheableResult) {
            if (universalResolutionCache.size >= 200) {
              universalResolutionCache.delete(universalResolutionCache.keys().next().value!);
            }
            universalResolutionCache.set(cacheKey, { res: outcome, expiresAt: Date.now() + ttlMs });
          }
          if ((priority === 'prebuffer' || priority === 'playback') && (outcome.actualSource === 'spotify' || cacheableResult)) {
            getWarmedStreamCache().set(track, outcome, ttlMs);
          }
        }
      };
      let deferredPreview: { source: AudioSourceId; resolved: NonNullable<SourceResult> } | null = null;
      for (const { source, canonical } of steps) {
        if (fallback.signal.aborted) break;
        if (Date.now() >= deadline && source !== 'apple') continue;
        if (source === 'youtube' && fallbackTimer) clearTimeout(fallbackTimer);
        const resolved = await (source === 'youtube' && youtubeFallback
          ? youtubeFallback
          : (!canonical ? losslessChecks.get(source) : undefined) ?? attempt(source, fallback.signal, canonical));
        if (fallback.signal.aborted) break;
        if (!resolved?.url) continue;

        if (resolved.preview) {
          if (priority === 'download') continue;
          if (!deferredPreview) deferredPreview = { source, resolved };
          continue;
        }

        const outcome = buildOutcome(source, resolved);
        cacheOutcome(outcome, canonical);
        return outcome;
      }

      const errorVideoId = hasValidYtId ? cleanYtId : botCheckVideoId;
      const ytErrorBeforeRetry = ytTried && errorVideoId ? ytmusicGetLastStreamError(errorVideoId) : null;
      if (ytErrorBeforeRetry?.code === 'bot_check' && !fallback.signal.aborted && priority !== 'prebuffer') {
        initialBotCheckError = ytErrorBeforeRetry;
        const rotation = await tryAutoRotateVpnForBotCheck('youtube_bot_check');
        if (rotation.rotated && !fallback.signal.aborted) {
          ytmusicInvalidateStreamCache(errorVideoId!);
          const retryTimeout = AbortSignal.timeout(priority === 'download' ? 12000 : 8000);
          const retrySignal = AbortSignal.any([fallback.signal, retryTimeout]);
          const allowDurationDrift = priority !== 'download' && !guardedYouTube;
          const retryPromise = resolveBySourceId(
            'youtube',
            routeTrack,
            settings,
            Boolean(forceSource),
            retrySignal,
            false,
            spotifyId,
            undefined,
            tier,
            originSong,
            allowDurationDrift,
          ).catch(() => null);
          let onRetryAbort: () => void = () => {};
          let retryResolved: SourceResult = null;
          try {
            retryResolved = await Promise.race([
              retryPromise,
              new Promise<null>(resolve => {
                onRetryAbort = () => resolve(null);
                if (retrySignal.aborted) onRetryAbort();
                else retrySignal.addEventListener('abort', onRetryAbort, { once: true });
              }),
            ]);
          } finally {
            retrySignal.removeEventListener('abort', onRetryAbort);
          }
          if (retryResolved?.url && !retryResolved.preview && !fallback.signal.aborted) {
            const outcome = buildOutcome('youtube', retryResolved);
            cacheOutcome(outcome, false);
            return outcome;
          }
        }
      }

      if (deferredPreview && priority !== 'download' && !fallback.signal.aborted) {
        return buildOutcome(deferredPreview.source, deferredPreview.resolved);
      }
    } finally {
      if (fallbackTimer) clearTimeout(fallbackTimer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      fallback.abort();
      releaseOwned();
    }

    const ytError = ytTried && hasValidYtId
      ? (ytmusicGetLastStreamError(cleanYtId) ?? initialBotCheckError)
      : null;
    const ytFailureMessage = ytError && (ytError.code === 'bot_check' || ytError.code === 'auth_required')
      ? (getActiveYouTubeCookieHeader()
          ? 'YouTube blocked stream (bot check). Re-sign in to YouTube Music or switch VPN.'
          : 'YouTube requires sign-in (bot check). Sign in to YouTube Music in Settings.')
      : null;

    return {
      streamUrl: null,
      actualSource: (track.source as AudioSourceId) || 'youtube',
      originalSource: track.source,
      qualityLabel: externalSignal?.aborted ? 'Cancelled' : 'Unavailable',
      lossless: false,
      switched: false,
      error: externalSignal?.aborted
        ? 'Request cancelled'
        : ytFailureMessage
          ? ytFailureMessage
          : forceSource
            ? `${forceSource.toUpperCase()} source could not open this track.`
            : 'Could not play track from available sources.',
    };
  })();

  if (!externalSignal) {
    inFlightResolutions.set(flightKey, resolutionTask);
    try {
      return await resolutionTask;
    } finally {
      inFlightResolutions.delete(flightKey);
    }
  }
  return resolutionTask;
}

export function setupProvidersIPC(): void {
  ipcMain.handle('providers:musicStatus', () => musicStatus());
  ipcMain.handle('providers:configureMusic', (_event, id: string, token?: string, country?: string) =>
    configureMusic(id, token, country));
  ipcMain.handle('providers:appleEntities', (_event, query: string) =>
    query.trim() && getDb().settings.enabledSources.apple !== false
      ? appleEntities(query) : { albums: [], artists: [] });
  ipcMain.handle('providers:searchMulti', (_event, query: string, source: 'all' | AudioSourceId = 'all') =>
    searchProviders(query, source));

  ipcMain.handle(
    'providers:resolveUniversal',
    async (
      _e,
      track: StreamTrack,
      forceSource?: AudioSourceId,
      options?: { priority?: 'playback' | 'prebuffer' }
    ) => {
      return resolveUniversalStream(track, forceSource, [], options);
    }
  );

  ipcMain.handle('providers:findAlternatives', async (_e, track: StreamTrack) => {
    return findAlternativeSources(track);
  });

  ipcMain.handle('providers:checkLatencies', async () => {
    return checkAllProviderLatencies();
  });
}
