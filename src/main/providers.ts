/**
 * providers.ts — 8-Platform Multi-Source Audio Matrix, Latency Monitor & Smart Routing Engine
 *
 * Ports S1LOnik/ArchiveTune's UniversalFallbackMatrix.kt, LatencyServerMonitor,
 * TidalAudioProvider, QobuzAudioProvider, DeezerAudioProvider, AppleMusicCatalog,
 * JioSaavn & SoundCloud into an intelligent parallel routing engine.
 */

import { network, allowAutoUpgrade } from './adaptiveQuality';
import { LanMirror } from './lanMirror';
import { ipcMain } from 'electron';
import https from 'https';
import http from 'http';
import crypto from 'crypto';
import { AudioSourceId, getDb } from './db';
import { TitleMatch } from './automix';
import { ytmusicSearchSongs, ytmusicSearchVideos, ytmusicGetStreamUrl, ytmusicGetTrackDuration, youtubeArtistName } from './ytmusic';
import { getSoundCloudClientId, getStoredSoundCloudToken } from './soundcloudAuth';
import { spotifySearchCandidates, getSpotifyAudioCredentials } from './spotify';
import { resolveNativeSpotify, spotifyTrackId, isNativeSpotifyConnected } from './spotifyNative';
import { getWarmedStreamCache } from './warmedStreamCache';
import { canSwapRecording, recordingVersionTokens } from '../shared/recordingVersion';
import { isSoundCloudTrackId, soundCloudTrackId } from '../shared/soundcloudTrackId';

export interface MultiTrackCandidate {
  isrc?: string;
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
}

export interface ProviderLatencyInfo {
  source: AudioSourceId;
  name: string;
  latencyMs: number | null;
  status: 'healthy' | 'degraded' | 'offline';
  checkedAt: number;
}

export interface SmartStreamResolution {
  streamUrl: string | null;
  spotifyId?: string;
  headers?: Record<string, string>;
  actualSource: AudioSourceId | 'local';
  originalSource: string;
  qualityLabel: string;
  lossless: boolean;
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
  { source: 'apple', name: 'Apple Music Catalog', url: 'https://itunes.apple.com/' },
  { source: 'spotify', name: 'Spotify', url: 'https://api.spotify.com/v1/' },
];

export async function checkAllProviderLatencies(): Promise<ProviderLatencyInfo[]> {
  const results = await Promise.all(
    HEALTH_ENDPOINTS.map(async (ep) => {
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

export async function searchTidal(query: string, limit = 10): Promise<MultiTrackCandidate[]> {
  for (const base of TIDAL_HIFI_ENDPOINTS) {
    const data = await httpRequestJson<any>(`${base}/search/?s=${encodeURIComponent(query)}`, { timeoutMs: 5500 });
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
          title: [item.title, item.version || item.title_version].filter(Boolean).join(" ") || 'Unknown',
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

export async function resolveTidalStream(trackId: string, preferredQuality?: string, losslessOnly = false): Promise<string | null> {
  const cleanId = trackId.replace(/^tidal:/, '');
  const quality = preferredQuality || getDb().settings.tidalQuality || 'LOSSLESS';
  const tryQualities = [...new Set([quality, ...(quality === 'HI_RES_LOSSLESS' ? ['LOSSLESS'] : []), 'HIGH'])]
    .filter(q => !losslessOnly || q === 'HI_RES_LOSSLESS' || q === 'LOSSLESS');

  for (const base of TIDAL_HIFI_ENDPOINTS) {
    for (const q of tryQualities) {
      const data = await httpRequestJson<any>(`${base}/track/?id=${cleanId}&quality=${q}`, { timeoutMs: 6500 });
      const actualQuality = data?.data?.audioQuality ?? data?.audioQuality;
      if (losslessOnly && actualQuality && !String(actualQuality).includes('LOSSLESS')) continue;
      const manifestB64 = data?.data?.manifest || data?.manifest;
      if (manifestB64) {
        try {
          const decoded = Buffer.from(manifestB64, 'base64').toString('utf-8');
          const json = JSON.parse(decoded);
          if (losslessOnly && /mp4a|aac|mp3/i.test(json.codecs || '')) continue;
          if (Array.isArray(json.urls) && json.urls[0]) return json.urls[0];
        } catch { /* xml dash ignored unless direct */ }
      }
      if (Array.isArray(data)) {
        const urlObj = data.find((x: any) => x?.OriginalTrackUrl);
        if (urlObj?.OriginalTrackUrl) return urlObj.OriginalTrackUrl;
      }
      if (data?.OriginalTrackUrl) return data.OriginalTrackUrl;
    }
  }
  return null;
}

// ─── 3. QOBUZ STUDIO PROVIDER ─────────────────────────────────────────────────

const QOBUZ_ENDPOINTS = ['https://dab.yeet.su/api', 'https://qobuz.squid.wtf/api'];

export async function searchQobuz(query: string, limit = 8): Promise<MultiTrackCandidate[]> {
  for (const base of QOBUZ_ENDPOINTS) {
    const data = await httpRequestJson<any>(`${base}/get-music?q=${encodeURIComponent(query)}&offset=0&type=track`, {
      timeoutMs: 5500,
    });
    const tracks = data?.tracks?.items || data?.tracks || [];
    if (Array.isArray(tracks) && tracks.length > 0) {
      return tracks.slice(0, limit).map((t: any) => ({
        id: `qobuz:${t.id}`,
        externalId: String(t.id),
        isrc: t.isrc,
        title: [t.title, t.version || t.title_version].filter(Boolean).join(" ") || 'Unknown',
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

export async function resolveQobuzStream(trackId: string, hiRes = false, requested?: string): Promise<string | null> {
  const cleanId = trackId.replace(/^qobuz:/, '');
  const qSetting = hiRes ? 'HI_RES_192' : requested || getDb().settings.qobuzQuality || 'LOSSLESS';
  const qualityCode = qSetting === 'HI_RES_192' ? '27' : qSetting === 'LOSSLESS' ? '6' : '5';

  for (const base of QOBUZ_ENDPOINTS) {
    const data = await httpRequestJson<any>(`${base}/download-music?track_id=${cleanId}&quality=${qualityCode}`, {
      timeoutMs: 6500,
    });
    if (data?.url) return data.url;
  }
  return null;
}

// ─── 4. DEEZER HIFI PROVIDER ──────────────────────────────────────────────────

const DEEZER_RESOLVERS = [
  'https://yesitworkssomehow-funny-deeza-api-and-yeah.hf.space/get_url',
  'https://api-number-2-poopo.onrender.com/get_url',
  'https://dzmedia-metrofuse.onrender.com/get_url',
];

export async function searchDeezer(query: string, limit = 10): Promise<MultiTrackCandidate[]> {
  const data = await httpRequestJson<any>(`https://api.deezer.com/search?q=${encodeURIComponent(query)}&limit=${limit}`);
  if (!data?.data) return [];
  return data.data.map((t: any) => ({
    id: `deezer:${t.id}`,
    externalId: String(t.id),
    isrc: t.isrc,
    title: [t.title, t.version || t.title_version].filter(Boolean).join(" ") || 'Unknown',
    artist: t.artist?.name || 'Unknown',
    album: t.album?.title,
    duration: t.duration || 0,
    thumbnail: t.album?.cover_xl || t.album?.cover_big || t.album?.cover_medium,
    source: 'deezer' as const,
    qualityLabel: getDb().settings.deezerQuality === 'FLAC' ? 'Deezer FLAC' : 'Deezer MP3 320k',
    codec: getDb().settings.deezerQuality === 'FLAC' ? 'FLAC' : 'MP3',
    lossless: getDb().settings.deezerQuality === 'FLAC',
  }));
}

export async function resolveDeezerStream(trackId: string, losslessOnly = false): Promise<string | null> {
  const cleanId = trackId.replace(/^deezer:/, '');
  const format = losslessOnly ? 'FLAC' : getDb().settings.deezerQuality || 'FLAC';
  for (const resolver of DEEZER_RESOLVERS) {
    const res = await httpRequestJson<any>(`${resolver}?id=${cleanId}&format=${format}`, { timeoutMs: 6000 });
    if (res?.url) return res.url;
  }
  if (losslessOnly) return null;
  // Preview fallback is only 30s so only use as last resort if track duration <= 35s
  const trackInfo = await httpRequestJson<any>(`https://api.deezer.com/track/${cleanId}`);
  if (trackInfo?.duration && trackInfo.duration <= 35 && trackInfo.preview) return trackInfo.preview;
  return null;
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

export async function searchJioSaavn(query: string, limit = 10): Promise<MultiTrackCandidate[]> {
  const url = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&cc=in&includeMetaTags=1&q=${encodeURIComponent(query)}&n=${limit}&p=1`;
  const data = await httpRequestJson<any>(url, { timeoutMs: 5500 });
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

export async function resolveJioSaavnStream(trackId: string): Promise<string | null> {
  const cleanId = trackId.replace(/^jiosaavn:/, '');
  const url = `https://www.jiosaavn.com/api.php?__call=song.getDetails&_format=json&_marker=0&pids=${encodeURIComponent(cleanId)}`;
  const data = await httpRequestJson<any>(url, { timeoutMs: 5500 });
  const songObj = data?.songs?.[0] || data?.[cleanId];
  const enc = songObj?.more_info?.encrypted_media_url || songObj?.encrypted_media_url;
  if (enc) {
    const dec = decryptSaavnMediaUrl(enc);
    if (dec) {
      if (getDb().settings.saavnQuality === '160') {
        return dec.replace('_320.mp4', '_160.mp4');
      }
      return dec;
    }
  }
  return null;
}

// ─── 6. APPLE MUSIC CATALOG PROVIDER ──────────────────────────────────────────

export async function searchAppleMusic(query: string, limit = 10): Promise<MultiTrackCandidate[]> {
  const data = await httpRequestJson<any>(
    `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=${limit}`
  );
  if (!Array.isArray(data?.results)) return [];
  return data.results.map((r: any) => ({
    id: `apple:${r.trackId}`,
    externalId: String(r.trackId),
    title: r.trackName || 'Unknown',
    artist: r.artistName || 'Unknown',
    album: r.collectionName,
    duration: Math.round((r.trackTimeMillis || 0) / 1000),
    thumbnail: typeof r.artworkUrl100 === 'string' ? r.artworkUrl100.replace('/100x100bb.jpg', '/600x600bb.jpg') : undefined,
    source: 'apple' as const,
    qualityLabel: 'Apple Catalog',
    codec: 'ALAC/Virtual',
    lossless: false,
  }));
}

// ─── 7. SOUNDCLOUD API v2 PROVIDER ────────────────────────────────────────────

export async function searchSoundCloud(query: string, limit = 10): Promise<MultiTrackCandidate[]> {
  const clientId = (await getSoundCloudClientId()) || 'fDoItMDbsbZz8dY16ZzARC3zd5C2iA67';
  const data = await httpRequestJson<any>(
    `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${clientId}&limit=${limit}`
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

export async function resolveSoundCloudStream(trackId: string): Promise<string | null> {
  const cleanId = soundCloudTrackId(trackId);
  if (!cleanId) return null;
  const clientId = (await getSoundCloudClientId()) || 'fDoItMDbsbZz8dY16ZzARC3zd5C2iA67';
  const headers: Record<string, string> = {};
  const userTok = getStoredSoundCloudToken().trim();
  if (userTok) headers.Authorization = userTok.startsWith('OAuth ') ? userTok : `OAuth ${userTok}`;

  const track = await httpRequestJson<any>(
    `https://api-v2.soundcloud.com/tracks/${encodeURIComponent(cleanId)}?client_id=${clientId}`,
    { headers }
  );
  const transcodings: any[] = track?.media?.transcodings || [];
  const progressive =
    transcodings.find((t) => t.format?.protocol === 'progressive') ||
    transcodings.find((t) => t.format?.protocol === 'hls');
  if (!progressive?.url) return null;
  const streamMeta = await httpRequestJson<any>(`${progressive.url}?client_id=${clientId}`, { headers });
  return streamMeta?.url || null;
}

// ─── 8. UNIVERSAL AUDIO FALLBACK & AUTO-UPGRADE ENGINE ────────────────────────

export async function findAlternativeSources(input: StreamTrack): Promise<MultiTrackCandidate[]> {
  const track = matchingTrack(input);
  const query = sourceSearchQuery(track);

  const [tidal, qobuz, deezer, saavn, ytm, sc, sp, duration] = await Promise.all([
    searchTidal(query, 4).catch(() => []),
    searchQobuz(query, 4).catch(() => []),
    searchDeezer(query, 4).catch(() => []),
    searchJioSaavn(query, 4).catch(() => []),
    ytmusicSearchSongs(query, 4).catch(() => []),
    searchSoundCloud(query, 3).catch(() => []),
    spotifySearchCandidates(query, 6).catch(() => []),
    sourceTrackDuration(track),
  ]);

  const wantedDurMs = duration ? duration * 1000 : undefined;
  const ytmCandidates: MultiTrackCandidate[] = ytm.map((y) => ({
    id: y.id,
    externalId: y.id,
    title: y.title,
    artist: y.artist,
    album: y.album,
    duration: y.duration,
    thumbnail: y.thumbnail,
    source: 'youtube',
    qualityLabel: 'YouTube Music Opus',
    codec: 'Opus',
    lossless: false,
  }));

  const all = [...tidal, ...qobuz, ...deezer, ...saavn, ...ytmCandidates, ...sc, ...(sp as MultiTrackCandidate[])];
  const scored: MultiTrackCandidate[] = [];

  for (const cand of all) {
    const candidateArtist = cand.source === 'youtube' ? youtubeArtistName(cand.artist) : cand.artist;
    if (!track.artist || !candidateArtist || (duration && !cand.duration && cand.id !== track.id)) continue;
    const evalRes = TitleMatch.evaluate({
      wantedTitle: track.title,
      wantedArtists: [track.artist],
      wantedAlbum: track.album,
      wantedDurationMs: wantedDurMs,
      candidateTitle: cand.title,
      candidateArtist,
      candidateAlbum: cand.album,
      candidateDurationMs: cand.duration ? cand.duration * 1000 : undefined,
    });
    if (evalRes.accepted) {
      scored.push({ ...cand, matchScore: Math.round(evalRes.score * 100) });
    }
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
};

function matchingTrack(track: StreamTrack): StreamTrack {
  return track.source === 'youtube' ? { ...track, artist: youtubeArtistName(track.artist) } : track;
}

function sourceSearchQuery(track: StreamTrack): string {
  const title = recordingVersionTokens(track).length ? track.title : TitleMatch.cleanTitle(track.title);
  return `${title} ${track.artist}`.trim();
}

async function sourceTrackDuration(track: StreamTrack, signal?: AbortSignal): Promise<number> {
  if (track.duration && track.duration > 0) return track.duration;
  if (signal?.aborted) return 0;
  if (track.source === 'youtube') return ytmusicGetTrackDuration(track.id.replace(/^youtube:/, ''), signal).catch(() => 0);
  return 0;
}

function linkedSpotifyId(track: StreamTrack): string | undefined {
  return spotifyTrackId(track.spotifyUri) ||
    (track.source === 'spotify' || /^(spotify:|https:\/\/open\.spotify\.com\/)/.test(track.id)
      ? spotifyTrackId(track.id)
      : undefined);
}

function findSpotifyLibraryId(track: StreamTrack, likedSongs: StreamTrack[]): string | undefined {
  const duration = track.duration;
  if (!duration || !track.artist) return undefined;
  const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
  const title = normalize(track.title);
  const artist = normalize(track.artist);
  const match = likedSongs.find(candidate =>
    candidate.source === 'spotify' && candidate.duration && Math.abs(candidate.duration - duration) <= 2
    && canSwapRecording(track, candidate)
    && normalize(candidate.title) === title && normalize(candidate.artist) === artist && linkedSpotifyId(candidate));
  return match && linkedSpotifyId(match);
}

async function resolveBySourceId(
  source: AudioSourceId,
  track: StreamTrack,
  settings: ReturnType<typeof getDb>['settings'],
  manual = false,
  signal?: AbortSignal,
  losslessOnly = false,
  verifiedSpotifyId?: string,
): Promise<{ url: string; qualityLabel: string; lossless: boolean; actualSource?: AudioSourceId; headers?: Record<string, string>; spotifyId?: string } | null> {
  const query = sourceSearchQuery(track);
  const versioned = recordingVersionTokens(track).length > 0;

  const pickBest = (candidates: MultiTrackCandidate[], requireCloseMatch = false, duration = track.duration): MultiTrackCandidate | null => {
    const wantedDurMs = duration ? duration * 1000 : undefined;
    let best: MultiTrackCandidate | null = null;
    let bestScore = requireCloseMatch ? 0.90 : 0.72;
    for (const c of candidates) {
      // With a known original duration, an unmeasured alternative cannot be
      // distinguished reliably from a short edit or a different recording.
      const artist = c.source === 'youtube' ? youtubeArtistName(c.artist) : c.artist;
      if (!track.artist || !artist || (wantedDurMs && !c.duration)) continue;
      if (!canSwapRecording({ ...track, duration }, c)) continue;
      if (requireCloseMatch && (!duration || !c.duration || Math.abs(c.duration - duration) > 5)) continue;
      const res = TitleMatch.evaluate({
        wantedTitle: track.title,
        wantedArtists: [track.artist],
        wantedAlbum: track.album,
        wantedDurationMs: wantedDurMs,
        candidateTitle: c.title,
        candidateArtist: artist,
        candidateAlbum: c.album,
        candidateDurationMs: c.duration ? c.duration * 1000 : undefined,
      });
      if (res.accepted && res.score > bestScore) {
        bestScore = res.score;
        best = c;
      }
    }
    return best;
  };

  if (source === 'tidal') {
    if (track.id.startsWith('tidal:')) {
      const url = await resolveTidalStream(track.id, settings.tidalQuality, losslessOnly);
      if (url) return { url, qualityLabel: settings.tidalQuality === 'HI_RES_LOSSLESS' ? 'Tidal 24-bit FLAC' : 'Tidal FLAC', lossless: true };
    } else {
      const match = pickBest(await searchTidal(query, 6));
      if (match) {
        const url = await resolveTidalStream(match.id, settings.tidalQuality, losslessOnly);
        if (url) return { url, qualityLabel: settings.tidalQuality === 'LOSSLESS' ? 'Tidal FLAC' : match.qualityLabel, lossless: true };
      }
    }
  } else if (source === 'qobuz') {
    if (track.id.startsWith('qobuz:')) {
      const url = await resolveQobuzStream(track.id, false, settings.qobuzQuality);
      if (url) return { url, qualityLabel: 'Qobuz FLAC', lossless: true };
    } else {
      const match = pickBest(await searchQobuz(query, 5));
      if (match) {
        const url = await resolveQobuzStream(match.id, false, settings.qobuzQuality);
        if (url) return { url, qualityLabel: settings.qobuzQuality === 'LOSSLESS' ? 'Qobuz FLAC' : match.qualityLabel, lossless: true };
      }
    }
  } else if (source === 'deezer') {
    if (track.id.startsWith('deezer:')) {
      const url = await resolveDeezerStream(track.id, losslessOnly);
      if (url) return { url, qualityLabel: settings.deezerQuality === 'FLAC' ? 'Deezer FLAC' : 'Deezer MP3 320k', lossless: settings.deezerQuality === 'FLAC' };
    } else {
      const match = pickBest(await searchDeezer(query, 5));
      if (match) {
        const url = await resolveDeezerStream(match.id, losslessOnly);
        if (url) return { url, qualityLabel: losslessOnly ? 'Deezer FLAC' : match.qualityLabel, lossless: losslessOnly || Boolean(match.lossless) };
      }
    }
  } else if (source === 'jiosaavn') {
    if (track.id.startsWith('jiosaavn:')) {
      const url = await resolveJioSaavnStream(track.id);
      if (url) return { url, qualityLabel: 'JioSaavn 320k AAC', lossless: false };
    } else {
      const match = pickBest(await searchJioSaavn(query, 5));
      if (match) {
        const url = await resolveJioSaavnStream(match.id);
        if (url) return { url, qualityLabel: 'JioSaavn 320k AAC', lossless: false };
      }
    }
  } else if (source === 'soundcloud') {
    if (isSoundCloudTrackId(track.id)) {
      const url = await resolveSoundCloudStream(track.id);
      if (url) return { url, qualityLabel: 'SoundCloud Stream', lossless: false };
    }
    const match = pickBest(await searchSoundCloud(query, 5));
    if (match) {
      const url = await resolveSoundCloudStream(match.id);
      if (url) return { url, qualityLabel: 'SoundCloud Stream', lossless: false };
    }
  } else if (source === 'youtube') {
    const cleanYtId = track.id.replace(/^youtube:/, '');
    const exactVideoId = (track.source === 'youtube' || track.id.startsWith('youtube:')) && /^[\w-]{11}$/.test(cleanYtId)
      ? cleanYtId
      : undefined;
    if (exactVideoId) {
      const url = await ytmusicGetStreamUrl(exactVideoId, signal);
      if (url) return { url, qualityLabel: 'YouTube Music Opus', lossless: false };
      if (versioned) return null;
    }
    for (const searchFn of [ytmusicSearchSongs, ytmusicSearchVideos]) {
      if (signal?.aborted) return null;
      const ytm = await searchFn(query, 5, signal);
      if (signal?.aborted) return null;
      const cands: MultiTrackCandidate[] = ytm.filter(y => y.id !== exactVideoId).map((y) => ({
        id: y.id,
        title: y.title,
        artist: y.artist,
        duration: y.duration,
        source: 'youtube',
        qualityLabel: 'YouTube Music Opus',
      }));
      const match = pickBest(cands);
      if (match && !signal?.aborted) {
        const url = await ytmusicGetStreamUrl(match.id, signal);
        if (url) return { url, qualityLabel: 'YouTube Music Opus', lossless: false };
      }
    }
  } else if (source === 'spotify' && settings.nativeSpotifyEnabled) {
    // A linked URI alone does not identify a YouTube edit or remix.
    const nativeId = verifiedSpotifyId ?? (versioned && track.source !== 'spotify' ? undefined : linkedSpotifyId(track));
    const requireCloseMatch = !manual && track.source === 'youtube';
    if (!nativeId && !track.artist) return null;
    const credentials = await getSpotifyAudioCredentials();
    if (!credentials || signal?.aborted) return null;
    let id = nativeId;
    if (!id) {
      const durationPromise = sourceTrackDuration(track, signal);
      const candidates = await spotifySearchCandidates(query, 10, signal);
      if (signal?.aborted || candidates.length === 0) return null;
      const duration = await durationPromise;
      if (signal?.aborted) return null;
      id = pickBest(candidates, requireCloseMatch, duration)?.id;
    }
    if (id && !signal?.aborted) {
      const resolved = await resolveNativeSpotify(id, credentials, manual, signal);
      if (resolved) return { ...resolved, spotifyId: spotifyTrackId(id) };
    }
  }
  return null;
}

async function resolveCandidateDirectStream(
  cand: MultiTrackCandidate,
  settings: ReturnType<typeof getDb>['settings']
): Promise<{ url: string; qualityLabel: string; lossless: boolean } | null> {
  if (cand.source === 'tidal') {
    const url = await resolveTidalStream(cand.id, settings.tidalQuality);
    if (url) {
      return {
        url,
        qualityLabel: settings.tidalQuality === 'HI_RES_LOSSLESS' ? 'Tidal 24-bit FLAC' : cand.qualityLabel || 'Tidal FLAC',
        lossless: true,
      };
    }
  } else if (cand.source === 'qobuz') {
    const url = await resolveQobuzStream(cand.id);
    if (url) return { url, qualityLabel: cand.qualityLabel || 'Qobuz FLAC', lossless: true };
  } else if (cand.source === 'deezer') {
    const url = await resolveDeezerStream(cand.id);
    if (url) {
      return {
        url,
        qualityLabel: settings.deezerQuality === 'FLAC' ? 'Deezer FLAC' : 'Deezer MP3 320k',
        lossless: settings.deezerQuality === 'FLAC',
      };
    }
  } else if (cand.source === 'jiosaavn') {
    const url = await resolveJioSaavnStream(cand.id);
    if (url) return { url, qualityLabel: 'JioSaavn 320k AAC', lossless: false };
  } else if (cand.source === 'soundcloud') {
    const url = await resolveSoundCloudStream(cand.id);
    if (url) return { url, qualityLabel: 'SoundCloud Stream', lossless: false };
  } else if (cand.source === 'youtube') {
    const url = await ytmusicGetStreamUrl(cand.id.replace(/^youtube:/, ''));
    if (url) return { url, qualityLabel: 'YouTube Music Opus', lossless: false };
  } else if (cand.source === 'spotify') {
    return resolveBySourceId('spotify', cand, settings, true);
  }
  return null;
}

const universalResolutionCache = new Map<string, { res: SmartStreamResolution; expiresAt: number }>();
const inFlightResolutions = new Map<string, Promise<SmartStreamResolution>>();
let activePlaybackResolveController: AbortController | null = null;
let activePrebufferResolveController: AbortController | null = null;

export function cancelPrebufferResolution(): void {
  activePrebufferResolveController?.abort();
  activePrebufferResolveController = null;
}

export async function resolveUniversalStream(
  track: StreamTrack,
  forceSource?: AudioSourceId,
  excludedSources: string[] = [],
  options?: { priority?: 'playback' | 'prebuffer' | 'download'; signal?: AbortSignal }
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
  if (!forceSource && !excludedSources.length && saved.mirrorEnabled) {
    const url = await new LanMirror(saved).audio(track.id, externalSignal);
    if (url && !externalSignal?.aborted) {
      releaseOwned();
      return { streamUrl: url, actualSource: 'local', originalSource: track.source,
        qualityLabel: 'LAN Mirror FLAC', lossless: true, switched: false };
    }
  }
  const settings = { ...saved };
  const tier = forceSource ? undefined : saved.qualityMode === 'auto' ? network.current()
    : saved.qualityMode === 'max' ? 'hires' : undefined;
  if (tier) {
    const heavy = allowAutoUpgrade(tier);
    settings.tidalQuality = heavy ? 'HI_RES_LOSSLESS' : 'LOSSLESS';
    settings.qobuzQuality = heavy ? 'HI_RES_192' : 'LOSSLESS';
    settings.deezerQuality = 'FLAC';
  }
  const normalizedTrack = matchingTrack(track);
  // Treat soundcloud: / soundcloud:tracks: URNs as native SoundCloud tracks even if synced with source='youtube'.
  const isSoundCloudTrack = normalizedTrack.source === 'soundcloud' || isSoundCloudTrackId(track.id);
  const guardedYouTube = !isSoundCloudTrack && normalizedTrack.source === 'youtube' && recordingVersionTokens(track).length > 0;
  const linkedId = guardedYouTube ? undefined : linkedSpotifyId(track);
  const spotifyId = linkedId || (settings.nativeSpotifyEnabled && (!forceSource || forceSource === 'spotify')
    ? findSpotifyLibraryId(normalizedTrack, likedSongs)
    : undefined);
  const routeTrack = spotifyId && !linkedId ? { ...normalizedTrack, spotifyUri: spotifyId } : normalizedTrack;
  const preferred = tier ? 'auto' : settings.preferredAudioSource;
  const autoLosslessSources: AudioSourceId[] = preferred === 'auto' && (tier ? tier === 'hires' || tier === 'cd' : settings.autoUpgradeLossless) &&
    !guardedYouTube
    ? settings.sourceOrder.filter(source => (source === 'tidal' && settings.tidalQuality !== 'HIGH') ||
      (source === 'qobuz' && settings.qobuzQuality !== 'MP3_320') ||
      (source === 'deezer' && settings.deezerQuality === 'FLAC'))
    : [];
  const chain = (forceSource ? [forceSource] : [
    ...new Set<AudioSourceId>([
      ...autoLosslessSources,
      ...(tier === 'saver' ? ['youtube' as const] : tier && !guardedYouTube ? ['spotify' as const] : []),
      ...(preferred === 'youtube' || (preferred !== 'auto' && !guardedYouTube) ? [preferred] : []),
      ...(isSoundCloudTrack && !spotifyId && preferred !== 'spotify' ? ['soundcloud' as const] : []),
      'spotify', 'youtube',
      ...(!guardedYouTube ? ['soundcloud' as const] : []),
    ]),
  ]).filter(source => {
    if (excludedSources.includes(source)) return false;
    if (forceSource) return source !== 'spotify' || settings.nativeSpotifyEnabled;
    if (settings.enabledSources[source] === false) return false;
    if (source === 'spotify') return settings.nativeSpotifyEnabled;
    const probe = latencyCache.get(source);
    return source === 'youtube' || !probe || Date.now() - probe.checkedAt >= 60000 || probe.status !== 'offline';
  });

  // A URL resolved under a different source preference cannot short-circuit the
  // current primary provider. The native bridge owns the lifetime of Spotify URLs.
  const cacheKey = JSON.stringify([tier, chain, preferred, track.source, track.id, track.title, track.artist,
    track.album, track.duration, spotifyId, settings.tidalQuality, settings.deezerQuality, settings.qobuzQuality]);
  if (!forceSource && excludedSources.length === 0 && priority !== 'download') {
    const warmed = getWarmedStreamCache().get(track);
    if (!tier && warmed?.result.streamUrl && warmed.result.actualSource === chain[0] &&
      warmed.result.actualSource !== 'spotify' && !guardedYouTube) {
      releaseOwned();
      return warmed.result as SmartStreamResolution;
    }
    const cached = universalResolutionCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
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
    const deadline = Date.now() + (forceSource ? 20000 : 24000);
    const attempt = async (source: AudioSourceId, signal: AbortSignal): Promise<SourceResult> => {
      if (signal.aborted) return null;
      const spotifyBudget = priority === 'download' ? 12000 : spotifyId || !isNativeSpotifyConnected() ? 8500 : 5000;
      const budget = source === 'spotify' && !forceSource ? spotifyBudget
        : autoLosslessSources.includes(source) ? 3200 : 15000;
      const timeout = AbortSignal.timeout(Math.max(0, Math.min(budget, deadline - Date.now())));
      const scopedSignal = AbortSignal.any([signal, timeout]);
      const result = resolveBySourceId(source, routeTrack, settings, Boolean(forceSource), scopedSignal,
        autoLosslessSources.includes(source), guardedYouTube ? spotifyId : undefined)
        .catch(() => null);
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
    if (chain.indexOf('spotify') >= 0 && chain.indexOf('youtube') === chain.indexOf('spotify') + 1) {
      // Start preparing an alternative to hide network latency on failure.
      // Its result is only consumed if the Spotify attempt fails.
      fallbackTimer = setTimeout(() => {
        if (!fallback.signal.aborted) youtubeFallback = attempt('youtube', fallback.signal);
      }, 450);
    }

    try {
      for (const source of chain) {
        if (Date.now() >= deadline || fallback.signal.aborted) break;
        if (source === 'youtube' && fallbackTimer) clearTimeout(fallbackTimer);
        const resolved = await (source === 'youtube' && youtubeFallback
          ? youtubeFallback
          : losslessChecks.get(source) ?? attempt(source, fallback.signal));
        if (fallback.signal.aborted) break;
        if (!resolved?.url) continue;

        const actualSource = resolved.actualSource || source;
        const switched = actualSource !== track.source;
        let switchedReason: string | undefined;
        if (forceSource) switchedReason = `Manual switch → ${resolved.qualityLabel}`;
        else if (switched && actualSource === 'spotify' && source === chain[0]) switchedReason = 'Playing from Spotify';
        else if (switched) switchedReason = `${resolved.lossless ? 'Auto-upgrade' : 'Fallback'} → ${resolved.qualityLabel}`;
        const outcome: SmartStreamResolution = {
          streamUrl: resolved.url,
          spotifyId: resolved.spotifyId,
          headers: resolved.headers,
          actualSource,
          originalSource: track.source,
          qualityLabel: resolved.qualityLabel,
          lossless: resolved.lossless,
          switched,
          switchedReason,
        };
        if (!forceSource && excludedSources.length === 0 && source === chain[0] && !switched && actualSource !== 'spotify') {
          if (universalResolutionCache.size >= 200) {
            universalResolutionCache.delete(universalResolutionCache.keys().next().value!);
          }
          universalResolutionCache.set(cacheKey, { res: outcome, expiresAt: Date.now() + 15 * 60 * 1000 });
        }
        return outcome;
      }
    } finally {
      if (fallbackTimer) clearTimeout(fallbackTimer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      fallback.abort();
      releaseOwned();
    }

    return {
      streamUrl: null,
      actualSource: (track.source as AudioSourceId) || 'youtube',
      originalSource: track.source,
      qualityLabel: externalSignal?.aborted ? 'Cancelled' : 'Unavailable',
      lossless: false,
      switched: false,
      error: externalSignal?.aborted
        ? 'Request cancelled'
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
  ipcMain.handle('providers:networkStatus', () => {
    const { qualityMode, mirrorEnabled, mirrorUrl } = getDb().settings;
    return { qualityMode, mirrorEnabled, mirrorUrl, ...network.status() };
  });
  ipcMain.handle(
    'providers:searchMulti',
    async (_e, query: string, source: 'all' | AudioSourceId = 'all') => {
      if (!query.trim()) return [];
      if (source === 'tidal') return searchTidal(query, 15);
      if (source === 'qobuz') return searchQobuz(query, 15);
      if (source === 'deezer') return searchDeezer(query, 15);
      if (source === 'jiosaavn') return searchJioSaavn(query, 15);
      if (source === 'apple') return searchAppleMusic(query, 15);
      if (source === 'soundcloud') return searchSoundCloud(query, 15);
      if (source === 'youtube') {
        const ytm = await ytmusicSearchSongs(query, 15);
        return ytm.map((y) => ({
          id: y.id,
          title: y.title,
          artist: y.artist,
          album: y.album,
          duration: y.duration,
          thumbnail: y.thumbnail,
          source: 'youtube' as const,
          qualityLabel: 'YouTube Music Opus',
        }));
      }

      const [ytm, tidal, qobuz, deezer, saavn, apple, sc] = await Promise.all([
        ytmusicSearchSongs(query, 8).catch(() => []),
        searchTidal(query, 6).catch(() => []),
        searchQobuz(query, 4).catch(() => []),
        searchDeezer(query, 5).catch(() => []),
        searchJioSaavn(query, 5).catch(() => []),
        searchAppleMusic(query, 4).catch(() => []),
        searchSoundCloud(query, 4).catch(() => []),
      ]);

      return [
        ...tidal,
        ...qobuz,
        ...ytm.map((y) => ({
          id: y.id,
          title: y.title,
          artist: y.artist,
          album: y.album,
          duration: y.duration,
          thumbnail: y.thumbnail,
          source: 'youtube' as const,
          qualityLabel: 'YouTube Music Opus',
        })),
        ...deezer,
        ...saavn,
        ...apple,
        ...sc,
      ];
    }
  );

  ipcMain.handle(
    'providers:resolveUniversal',
    async (
      _e,
      track: { id: string; title: string; artist: string; album?: string; duration?: number; source: string; path?: string; spotifyUri?: string },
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

export function deezerRecording(id: string) {
  return httpRequestJson<{ id: number; isrc?: string }>(`https://api.deezer.com/track/${id}`, { timeoutMs: 4000 });
}
