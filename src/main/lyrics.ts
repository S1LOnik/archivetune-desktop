/**
 * lyrics.ts — Comprehensive 10-Provider Lyrics Waterfall & Word-by-Word Karaoke Engine
 *
 * Ports the S1LOnik/ArchiveTune mobile app's multi-provider lyrics suite:
 * 1. YouLyPlus (lyricsplus.binimum.org — Word-by-Word syllables & TTML)
 * 2. BetterLyrics (lyrics-api.boidu.dev — TTML word-synced XML, Kugou, QQ Music)
 * 3. LRCLib (Exact & Fuzzy Search, including Enhanced LRC <mm:ss.xx> word tags)
 * 4. SimpMusic (api-lyrics.simpmusic.org by videoId)
 * 5. KuGou (lyrics.kugou.com search & base64 LRC decode)
 * + Built-in Romanization (Japanese/CJK/Cyrillic) & Cloud Translation
 */

import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { chooseLyrics, type ProviderRequest } from '../shared/lyricsPriority';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import https from 'https';
import http from 'http';
import { version } from '../../package.json';
import { DESKTOP_REPOSITORY_URL } from '../shared/desktopUpdater';
import { bestLyricsSearchResult, cleanLyricsArtist as cleanArtist, cleanLyricsTitle as cleanTitle, lyricsSearchQueries } from '../shared/lyricsSearch';
import {
  computeLevel1TempoSync,
  detectTempoVariantMetadata,
  estimateLyricsSpanSec,
  extractLyricIntervalsMs,
  scaleLyricsLines,
  TEMPO_MAX,
  TEMPO_MIN,
  type AlignmentSource,
  type LyricsAlignmentRecord,
} from '../shared/lyricsTempoSync';
import {
  deleteLyricsAlignment,
  getDb,
  getLyricsAlignment,
  saveLyricsAlignment,
  type PersistedTrack,
} from './db';
import { LYRICS_ARCHIVE_SOURCE } from '../shared/lyricsArchiveConfig';
import { LyricsArchive, type LyricsArchiveRecord } from './lyricsArchive';
import { recordingVersionTokens } from '../shared/recordingVersion';
import { decodePcmSegment } from './automix';
import { playerInstance } from './player';
import { getValidSpotifyTokenOrNull } from './spotify';
import { spotifyTrackId } from './spotifyNative';
import { romanizeTextNative, type alignLyricsToAudioNative } from './archivetuneCore';
import { isWaybarLyricsActive, onWaybarLyricsDemand } from './waybar';
import type { LiveLyricsSync } from '../shared/connectProtocol';

export interface LyricWord {
  text: string;
  startTime: number; // seconds
  endTime: number; // seconds
}

export interface LyricLine {
  time: number; // seconds
  endTime?: number; // seconds
  text: string;
  words?: LyricWord[];
  romanized?: string;
  translation?: string;
  isBackground?: boolean;
}

export interface LyricsResult {
  synced: LyricLine[];
  rawSynced?: LyricLine[];
  plain: string;
  source: string;
  hasWordSync: boolean;
  providerDurationSec?: number;
  lyricsDurationMs?: number;
  tempoRatio?: number;
  offsetMs?: number;
  alignmentSource?: AlignmentSource;
  alignmentConfidence?: number;
  isTempoVariant?: boolean;
  variantHint?: 'sped_up' | 'slowed' | 'none';
}

export interface LyricsAlignmentUpdatePayload {
  trackId: string;
  tempoRatio: number;
  offsetMs: number;
  alignmentSource: AlignmentSource;
  alignmentConfidence?: number;
  isTempoVariant: boolean;
  synced: LyricLine[];
}

const lyricsCache = new Map<string, { result: LyricsResult; trackId?: string; expiresAt: number }>();
const lyricsInFlight = new Map<string, Promise<LyricsResult>>();

let lyricsArchive: LyricsArchive | undefined;
const getLyricsArchive = () => lyricsArchive ??= new LyricsArchive(path.join(app.getPath('userData'), 'lyrics-archive.jsonl'));
export function prefetchLyricsArchive(track: PersistedTrack): Promise<LyricsArchiveRecord | undefined> {
  const { lyricsGithubEnabled, lyricsGithubRepo } = getDb().settings;
  if (!lyricsGithubEnabled) return Promise.resolve(undefined);
  const reference = track.source !== 'spotify' && recordingVersionTokens(track).length
    ? { ...track, spotifyUri: undefined } : track;
  return getLyricsArchive().lookup(reference, lyricsGithubRepo);
}

function archiveLyrics(record: LyricsArchiveRecord): LyricsResult {
  const parsed = record.syncedLyrics ? parseLRC(record.syncedLyrics) : { lines: [], hasWordSync: false };
  if (record.pipeline?.words?.length && parsed.lines.length) {
    let index = 0;
    for (const word of record.pipeline.words) {
      while (index + 1 < parsed.lines.length && parsed.lines[index + 1].time * 1000 <= word.start_ms) index++;
      const line = parsed.lines[index];
      (line.words ??= []).push({ text: word.text, startTime: word.start_ms / 1000, endTime: word.end_ms / 1000 });
      line.endTime = Math.max(line.endTime ?? 0, word.end_ms / 1000);
    }
    parsed.hasWordSync = true;
  }
  return {
    synced: parsed.lines,
    plain: record.plainLyrics ?? parsed.lines.map(line => line.text).join('\n'),
    source: LYRICS_ARCHIVE_SOURCE,
    hasWordSync: parsed.hasWordSync,
    providerDurationSec: record.duration || undefined,
  };
}
export function cachedLyricsLookup() {
  const ids = new Set<string>();
  for (const { trackId, result, expiresAt } of lyricsCache.values()) {
    if (trackId && expiresAt > Date.now() && (result.synced.length || result.plain.trim())) ids.add(trackId);
  }
  const exactOnly = getDb().settings.lyricsGithubEnabled;
  return (track: import('../shared/libraryHealth').HealthTrack) => {
    if (ids.has(track.id)) return true;
    const reference = track.source !== 'spotify' && recordingVersionTokens(track).length
      ? { ...track, spotifyUri: undefined } : track;
    return !!getLyricsArchive().lookupLocal(reference, exactOnly);
  };
}

function cacheLyrics(key: string, res: LyricsResult, spotifyId?: string, trackId?: string): void {
  if (lyricsCache.size >= 100) {
    lyricsCache.delete(lyricsCache.keys().next().value!);
  }
  // Recheck incomplete results so a temporary Spotify failure or a new login can recover.
  const ttl = !res.synced.length || (spotifyId && res.source !== 'Spotify Synced') ? 60_000 : 30 * 60_000;
  lyricsCache.set(key, { result: res, trackId, expiresAt: Date.now() + ttl });
}

function fetchUrl(urlStr: string, timeoutMs = 8000): Promise<string> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(
      u,
      {
        headers: {
          'User-Agent': `ArchiveTune-Desktop/${version} (${DESKTOP_REPOSITORY_URL})`,
          Accept: 'application/json, text/plain, application/xml, */*',
        },
      },
      (res) => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          fetchUrl(new URL(res.headers.location, u).toString(), timeoutMs).then(resolve).catch(reject);
          return;
        }
        let data = '';
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 400) {
            reject(new Error(`HTTP ${res.statusCode}`));
          } else {
            resolve(data);
          }
        });
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      reject(new Error('timeout'));
    });
  });
}

async function fetchSpotifyLyrics(id: string, rejectedToken?: string): Promise<LyricsResult | null> {
  try {
    const token = await getValidSpotifyTokenOrNull(rejectedToken);
    if (!token || token === rejectedToken) return null;
    const data = await new Promise<string>((resolve, reject) => {
      const req = https.get(`https://spclient.wg.spotify.com/color-lyrics/v2/track/${id}?format=json&vocalRemoval=false&market=from_token`, {
        headers: {
          Authorization: `Bearer ${token}`,
          'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36',
          'App-Platform': 'WebPlayer',
          Origin: 'https://open.spotify.com',
          Referer: 'https://open.spotify.com/',
          Accept: 'application/json',
        },
      }, (res) => {
        if (res.statusCode === 401 && !rejectedToken) {
          res.resume();
          resolve('');
          return;
        }
        if (res.statusCode !== 200) { res.resume(); reject(new Error(`Spotify lyrics HTTP ${res.statusCode}`)); return; }
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => resolve(body));
        res.on('error', reject);
      });
      req.setTimeout(5000, () => req.destroy(new Error('Spotify lyrics timeout')));
      req.on('error', reject);
    });
    if (!data && !rejectedToken) return fetchSpotifyLyrics(id, token);
    const lyrics = JSON.parse(data)?.lyrics;
    if (!Array.isArray(lyrics?.lines)) return null;
    const lines = lyrics.lines.filter((line: any) => typeof line?.words === 'string' && line.words.trim());
    if (!lines.length) return null;
    const plain = lines.map((line: any) => line.words).join('\n');
    const timed = lyrics.syncType === 'LINE_SYNCED' || lyrics.syncType === 'WORD_SYNCED';
    const synced: LyricLine[] = timed ? lines.flatMap((line: any) => {
      const raw = line.startTimeMs;
      const ms = typeof raw === 'number' || (typeof raw === 'string' && raw.trim()) ? Number(raw) : NaN;
      return Number.isFinite(ms) && ms >= 0 ? [{ time: ms / 1000, text: line.words }] : [];
    }).sort((a: LyricLine, b: LyricLine) => a.time - b.time) : [];
    return { synced, plain, source: synced.length ? 'Spotify Synced' : 'Spotify Plain', hasWordSync: false };
  } catch {
    return null;
  }
}

function parseTimeTagToSeconds(tag: string): number {
  const clean = tag.trim().replace(/s$/i, '');
  if (/^\d+(\.\d+)?$/.test(clean)) {
    return parseFloat(clean);
  }
  const parts = clean.split(':');
  if (parts.length === 3) {
    return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
  }
  if (parts.length === 2) {
    return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
  }
  return 0;
}

/**
 * Parses standard LRC and Enhanced Word-by-Word LRC (<00:12.34>word)
 */
export function parseLRC(lrc: string): { lines: LyricLine[]; hasWordSync: boolean } {
  const lines: LyricLine[] = [];
  let hasWordSync = false;
  const explicitEnds = new Set<LyricLine>();
  const lineRe = /^\[(\d{1,3}:\d{2}(?:\.\d{1,3})?)\]/;
  const wordTagRe = /<(\d{1,3}:\d{2}(?:\.\d{1,3})?)>([^<]*)/g;

  for (const rawLine of lrc.split('\n')) {
    const times: number[] = [];
    let content = rawLine.trim();
    let stamp: RegExpMatchArray | null;
    while ((stamp = content.match(lineRe))) {
      times.push(parseTimeTagToSeconds(stamp[1]));
      content = content.slice(stamp[0].length).trimStart();
    }
    if (!times.length || !content) continue;
    const lineStartTime = times[0];
    const words: LyricWord[] = [];
    let match: RegExpExecArray | null;
    let hasInlineTag = false;
    let explicitEnd = false;
    wordTagRe.lastIndex = 0;
    while ((match = wordTagRe.exec(content)) !== null) {
      const time = Math.max(words.at(-1)?.startTime ?? lineStartTime, parseTimeTagToSeconds(match[1]));
      if (!hasInlineTag && match.index > 0) {
        words.push({ text: content.slice(0, match.index), startTime: lineStartTime, endTime: time });
      }
      hasInlineTag = true;
      const previous = words.at(-1);
      if (previous && time > previous.startTime) previous.endTime = time;
      explicitEnd = !match[2] && !!previous && time > previous.startTime;
      if (match[2]) words.push({ text: match[2], startTime: time, endTime: time + 0.35 });
    }

    if (hasInlineTag && !words.length) continue;
    const text = words.length ? words.map(w => w.text).join('').trim() : content;
    for (const time of times) {
      if (!words.length) {
        lines.push({ time, text });
        continue;
      }
      hasWordSync = true;
      const shift = time - lineStartTime;
      const shifted = words.map(w => ({ ...w, startTime: w.startTime + shift, endTime: w.endTime + shift }));
      const line = { time, text, words: shifted, endTime: shifted[shifted.length - 1].endTime };
      if (explicitEnd) explicitEnds.add(line);
      lines.push(line);
    }
  }

  lines.sort((a, b) => a.time - b.time);
  for (let i = 0; i < lines.length - 1; i++) {
    if (!lines[i].endTime) {
      lines[i].endTime = lines[i + 1].time;
    }
    if (!explicitEnds.has(lines[i]) && lines[i].words && lines[i].words!.length > 0) {
      const lastWord = lines[i].words![lines[i].words!.length - 1];
      if (lines[i + 1].time > lastWord.startTime) {
        lastWord.endTime = Math.min(lastWord.startTime + 1.5, lines[i + 1].time);
        lines[i].endTime = lastWord.endTime;
      }
    }
  }

  return { lines, hasWordSync };
}

/**
 * Parses TTML XML (ported from BetterLyrics TTMLParser.kt)
 */
function parseTTML(ttml: string): { lines: LyricLine[]; hasWordSync: boolean } {
  const lines: LyricLine[] = [];
  let hasWordSync = false;

  const pRegex = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  const spanRegex = /<span\b([^>]*)>([\s\S]*?)<\/span>/gi;

  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRegex.exec(ttml)) !== null) {
    const pAttrs = pMatch[1];
    const pBody = pMatch[2];

    const beginMatch = pAttrs.match(/\bbegin\s*=\s*["']([^"']+)["']/i);
    if (!beginMatch) continue;
    const endMatch = pAttrs.match(/\bend\s*=\s*["']([^"']+)["']/i);

    const lineStart = parseTimeTagToSeconds(beginMatch[1]);
    const lineEnd = endMatch ? parseTimeTagToSeconds(endMatch[1]) : lineStart + 4;

    const words: LyricWord[] = [];
    let spanMatch: RegExpExecArray | null;
    spanRegex.lastIndex = 0;

    while ((spanMatch = spanRegex.exec(pBody)) !== null) {
      const sAttrs = spanMatch[1];
      const sText = spanMatch[2].replace(/<[^>]+>/g, '');
      if (/ttm:role\s*=\s*["'](x-translation|x-roman)["']/i.test(sAttrs)) {
        continue;
      }
      const sBegin = sAttrs.match(/\bbegin\s*=\s*["']([^"']+)["']/i);
      const sEnd = sAttrs.match(/\bend\s*=\s*["']([^"']+)["']/i);
      if (sBegin && sText) {
        const wStart = parseTimeTagToSeconds(sBegin[1]);
        const wEnd = sEnd ? parseTimeTagToSeconds(sEnd[1]) : wStart + 0.3;
        words.push({
          text: sText,
          startTime: wStart,
          endTime: Math.max(wStart + 0.05, wEnd),
        });
      }
    }

    const cleanParagraphText = pBody
      .replace(/<span\b[^>]*ttm:role\s*=\s*["'](?:x-translation|x-roman)["'][^>]*>[\s\S]*?<\/span>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!cleanParagraphText) continue;

    if (words.length > 0) {
      hasWordSync = true;
      lines.push({
        time: lineStart,
        endTime: lineEnd,
        text: cleanParagraphText,
        words,
      });
    } else {
      lines.push({
        time: lineStart,
        endTime: lineEnd,
        text: cleanParagraphText,
      });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return { lines, hasWordSync };
}

/**
 * Provider 1: YouLyPlus (ported from YouLyPlus.kt — word-by-word syllables & TTML)
 */
async function fetchYouLyPlus(
  title: string,
  artist: string,
  duration: number
): Promise<LyricsResult | null> {
  const params = new URLSearchParams({
    title: cleanTitle(title),
    artist: cleanArtist(artist),
  });
  if (duration > 0) params.append('duration', String(Math.round(duration)));

  try {
    const raw = await fetchUrl(`https://lyricsplus.binimum.org/v2/lyrics/get?${params.toString()}`, 6500);
    const data = JSON.parse(raw);
    if (Array.isArray(data?.lyrics) && data.lyrics.length > 0) {
      const rawDuration = Number(data?.metadata?.duration ?? data?.duration ?? 0);
      const providerDurationSec =
        Number.isFinite(rawDuration) && rawDuration > 0
          ? rawDuration > 1000
            ? rawDuration / 1000
            : rawDuration
          : undefined;
      const isWordType = String(data.type || '').toLowerCase() === 'word';
      let hasWordSync = false;
      const synced: LyricLine[] = [];

      for (const item of data.lyrics) {
        if (item.time == null) continue;
        const startSec = Number(item.time) / 1000;
        const endSec = item.duration ? startSec + Number(item.duration) / 1000 : startSec + 3.5;
        const syllables = Array.isArray(item.syllabus) ? item.syllabus : [];

        if (isWordType && syllables.length > 0) {
          hasWordSync = true;
          const words: LyricWord[] = syllables
            .filter((s: any) => s && s.text && s.time != null)
            .map((s: any) => {
              const wStart = Number(s.time) / 1000;
              const wDur = s.duration ? Number(s.duration) / 1000 : 0.3;
              return {
                text: String(s.text),
                startTime: wStart,
                endTime: wStart + Math.max(0.06, wDur),
              };
            });
          synced.push({
            time: startSec,
            endTime: endSec,
            text: item.text || words.map((w) => w.text).join(''),
            words,
          });
        } else if (item.text) {
          synced.push({
            time: startSec,
            endTime: endSec,
            text: String(item.text).trim(),
          });
        }
      }

      if (synced.length > 0) {
        return {
          synced,
          plain: synced.map((l) => l.text).join('\n'),
          source: hasWordSync ? 'YouLyPlus Word-Sync' : 'YouLyPlus Synced',
          hasWordSync,
          providerDurationSec,
        };
      }
    }
  } catch {
    /* fall through */
  }
  return null;
}

/**
 * Provider 2: BetterLyrics (ported from BetterLyrics.kt — lyrics-api.boidu.dev)
 */
async function fetchBetterLyrics(
  title: string,
  artist: string,
  duration: number,
  ep: string,
  name: string,
): Promise<LyricsResult | null> {
  const params = new URLSearchParams({
    s: cleanTitle(title),
    a: cleanArtist(artist),
  });
  if (duration > 0) params.append('d', String(Math.round(duration)));

  try {
    const raw = await fetchUrl(`https://lyrics-api.boidu.dev/${ep}?${params.toString()}`, 6500);
    let content = raw.trim();
    if (content.startsWith('{')) {
      const parsed = JSON.parse(content);
      content = parsed.ttml || parsed.lyrics || parsed.lrc || '';
    }
    if (!content) return null;

    if (content.includes('<tt') && content.includes('<p')) {
      const { lines, hasWordSync } = parseTTML(content);
      if (lines.length > 0) {
        return {
          synced: lines,
          plain: lines.map((l) => l.text).join('\n'),
          source: hasWordSync ? `${name} Word-Sync` : `${name} TTML`,
          hasWordSync,
        };
      }
    } else if (content.includes('[')) {
      const { lines, hasWordSync } = parseLRC(content);
      if (lines.length > 0) {
        return {
          synced: lines,
          plain: lines.map((l) => l.text).join('\n'),
          source: `${name} LRC`,
          hasWordSync,
        };
      }
    }
  } catch {
    /* No match from this source. */
  }
  return null;
}

/**
 * Provider 3: LRCLib (Cleaned Exact Match + Search Fallback)
 */
export async function fetchLRCLib(
  title: string,
  artist: string,
  duration: number,
  request: (url: string) => Promise<string> = fetchUrl,
): Promise<LyricsResult | null> {
  const query = lyricsSearchQueries(title, artist);
  const readResult = (record: { syncedLyrics?: string; plainLyrics?: string; duration?: number }): LyricsResult | null => {
    if (!(record?.syncedLyrics || record?.plainLyrics)) return null;
    const parsed = record.syncedLyrics ? parseLRC(record.syncedLyrics) : { lines: [], hasWordSync: false };
    const source = parsed.hasWordSync ? 'LRCLib Word-Sync' : parsed.lines.length ? 'LRCLib Synced' : 'LRCLib Plain';
    const dur = Number(record.duration);
    return {
      synced: parsed.lines,
      plain: record.plainLyrics ?? parsed.lines.map(line => line.text).join('\n'),
      source,
      hasWordSync: parsed.hasWordSync,
      providerDurationSec: Number.isFinite(dur) && dur > 0 ? dur : undefined,
    };
  };

  let plain: LyricsResult | null = null;
  if (query.artist) {
    try {
      const params = new URLSearchParams({ track_name: query.title, artist_name: query.artist });
      if (duration > 0) params.set('duration', String(Math.round(duration)));
      plain = readResult(JSON.parse(await request(`https://lrclib.net/api/get?${params}`)));
      if (plain?.synced.length) return plain;
    } catch { /* Continue with search. */ }
  }

  for (const [index, q] of query.queries.entries()) {
    try {
      const params = new URLSearchParams({ q });
      const results = JSON.parse(await request(`https://lrclib.net/api/search?${params}`));
      if (!Array.isArray(results)) continue;
      const best = bestLyricsSearchResult(results, query.title, index === 0 ? query.artist : '', duration);
      const result = best && readResult(best);
      if (result?.synced.length) return result;
      if (result && !plain) plain = result;
    } catch { /* Continue with the remaining query. */ }
  }
  return plain;
}

/**
 * Provider 4: SimpMusic (ported from SimpMusicLyrics.kt)
 */
async function fetchSimpMusic(videoId: string, duration: number): Promise<LyricsResult | null> {
  const cleanId = videoId.replace(/^youtube:/, '');
  if (!cleanId || cleanId.includes(':') || cleanId.length !== 11) return null;

  try {
    const raw = await fetchUrl(`https://api-lyrics.simpmusic.org/v1/${cleanId}`, 6000);
    const json = JSON.parse(raw);
    const tracks: any[] = json?.data ?? [];
    if (!json?.success || tracks.length === 0) return null;

    const best = tracks.find((t) => t.syncedLyrics) || tracks[0];
    if (best?.syncedLyrics) {
      const { lines, hasWordSync } = parseLRC(best.syncedLyrics);
      return {
        synced: lines,
        plain: best.plainLyrics ?? lines.map((l) => l.text).join('\n'),
        source: 'SimpMusic Synced',
        hasWordSync,
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Provider 5: NetEase Cloud Music (music.163.com)
 */
async function fetchNetEase(title: string, artist: string): Promise<LyricsResult | null> {
  try {
    const cleanT = cleanTitle(title);
    const cleanA = cleanArtist(artist);
    const params = new URLSearchParams({
      s: `${cleanA} ${cleanT}`,
      type: '1',
      limit: '5',
    });
    const searchRaw = await fetchUrl(
      `https://music.163.com/api/search/get/web?${params.toString()}`,
      5000
    );
    const searchJson = JSON.parse(searchRaw);
    const songs: any[] = searchJson?.result?.songs ?? [];
    if (songs.length === 0) return null;

    for (const song of songs.slice(0, 3)) {
      const lyricRaw = await fetchUrl(
        `https://music.163.com/api/song/lyric?id=${song.id}&lv=1&kv=1&tv=-1`,
        5000
      );
      const lyricJson = JSON.parse(lyricRaw);
      const lrcText: string | undefined = lyricJson?.lrc?.lyric;
      if (lrcText && lrcText.includes('[')) {
        const { lines, hasWordSync } = parseLRC(lrcText);
        if (lines.length > 0) {
          const rawDurMs = Number(song?.duration ?? song?.dt ?? 0);
          return {
            synced: lines,
            plain: lines.map((l) => l.text).join('\n'),
            source: 'NetEase Synced',
            hasWordSync,
            providerDurationSec:
              Number.isFinite(rawDurMs) && rawDurMs > 0 ? rawDurMs / 1000 : undefined,
          };
        }
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Provider 6: Paxsenix / Apple-style word-sync API
 */
async function fetchPaxsenix(title: string, artist: string): Promise<LyricsResult | null> {
  try {
    const cleanT = cleanTitle(title);
    const cleanA = cleanArtist(artist);
    const raw = await fetchUrl(
      `https://lyrics.paxsenix.org/search?q=${encodeURIComponent(`${cleanA} ${cleanT}`)}`,
      5000
    );
    const list = JSON.parse(raw);
    const first = Array.isArray(list) ? list[0] : list?.data?.[0];
    if (!first?.id) return null;

    const detailRaw = await fetchUrl(`https://lyrics.paxsenix.org/get?id=${first.id}`, 5000);
    const detail = JSON.parse(detailRaw);
    if (Array.isArray(detail?.content) && detail.content.length > 0) {
      const synced: LyricLine[] = detail.content.map((row: any) => {
        const words: LyricWord[] | undefined = Array.isArray(row.text)
          ? row.text.map((w: any) => ({
              text: String(w.text || ''),
              startTime: Number(w.timestamp || 0) / 1000,
              endTime: Number(w.endtime || 0) / 1000,
            }))
          : undefined;
        return {
          time: Number(row.timestamp || 0) / 1000,
          endTime: row.endtime ? Number(row.endtime) / 1000 : undefined,
          text: words ? words.map((w) => w.text).join('') : String(row.text || ''),
          words,
          isBackground: Boolean(row.background),
        };
      });
      return {
        synced,
        plain: synced.map((l) => l.text).join('\n'),
        source: 'Paxsenix Word-Sync',
        hasWordSync: synced.some((l) => l.words && l.words.length > 0),
      };
    }
    if (typeof detail?.elrc === 'string') {
      const { lines, hasWordSync } = parseLRC(detail.elrc);
      if (lines.length > 0) {
        return { synced: lines, plain: lines.map((l) => l.text).join('\n'), source: 'Paxsenix LRC', hasWordSync };
      }
    }
  } catch {
    /* ignore */
  }
  return null;
}

/**
 * Built-in Japanese / Korean Hangul / Cyrillic Romanizer (for LyricsRomanisationSettings parity)
 */
const KANA_MAP: Record<string, string> = {
  あ: 'a', い: 'i', う: 'u', え: 'e', お: 'o',
  か: 'ka', き: 'ki', く: 'ku', け: 'ke', こ: 'ko',
  さ: 'sa', し: 'shi', す: 'su', せ: 'se', そ: 'so',
  た: 'ta', ち: 'chi', つ: 'tsu', て: 'te', と: 'to',
  な: 'na', に: 'ni', ぬ: 'nu', ね: 'ne', の: 'no',
  は: 'ha', ひ: 'hi', ふ: 'fu', へ: 'he', ほ: 'ho',
  ま: 'ma', み: 'mi', む: 'mu', め: 'me', も: 'mo',
  や: 'ya', ゆ: 'yu', よ: 'yo',
  ら: 'ra', り: 'ri', る: 'ru', れ: 're', ろ: 'ro',
  わ: 'wa', を: 'wo', ん: 'n',
  が: 'ga', ぎ: 'gi', ぐ: 'gu', げ: 'ge', ご: 'go',
  ざ: 'za', じ: 'ji', ず: 'zu', ぜ: 'ze', ぞ: 'zo',
  だ: 'da', ぢ: 'ji', づ: 'zu', で: 'de', ど: 'do',
  ば: 'ba', び: 'bi', ぶ: 'bu', べ: 'be', ぼ: 'bo',
  ぱ: 'pa', ぴ: 'pi', ぷ: 'pu', ぺ: 'pe', ぽ: 'po',
};

const HANGUL_INITIAL = ['g', 'kk', 'n', 'd', 'tt', 'r', 'm', 'b', 'pp', 's', 'ss', '', 'j', 'jj', 'ch', 'k', 't', 'p', 'h'];
const HANGUL_MEDIAL = ['a', 'ae', 'ya', 'yae', 'eo', 'e', 'yeo', 'ye', 'o', 'wa', 'wae', 'oe', 'yo', 'u', 'wo', 'we', 'wi', 'yu', 'eu', 'ui', 'i'];
const HANGUL_FINAL = ['', 'k', 'k', 'k', 'n', 'n', 'n', 't', 'l', 'l', 'l', 'l', 'l', 'l', 'l', 'l', 'm', 'p', 'p', 't', 't', 'ng', 't', 't', 'k', 't', 'p', 'h'];

const CYRILLIC_MAP: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

function romanizeLineIfNonLatin(text: string): string | undefined {
  const native = romanizeTextNative(text);
  if (native !== null) {
    return native !== text ? native : undefined;
  }
  // Japanese Kana
  if (/[\u3040-\u309f\u30a0-\u30ff]/.test(text)) {
    let out = '';
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      const hira = code >= 0x30a1 && code <= 0x30f6 ? String.fromCharCode(code - 0x60) : ch;
      out += KANA_MAP[hira] ?? ch;
    }
    if (out !== text) return out;
  }
  // Korean Hangul Syllables (U+AC00..U+D7A3)
  if (/[\uac00-\ud7a3]/.test(text)) {
    let out = '';
    for (const ch of text) {
      const code = ch.charCodeAt(0);
      if (code >= 0xac00 && code <= 0xd7a3) {
        const s = code - 0xac00;
        const init = Math.floor(s / (21 * 28));
        const med = Math.floor((s % (21 * 28)) / 28);
        const fin = s % 28;
        out += `${HANGUL_INITIAL[init]}${HANGUL_MEDIAL[med]}${HANGUL_FINAL[fin]}`;
      } else {
        out += ch;
      }
    }
    if (out !== text) return out;
  }
  // Cyrillic
  if (/[\u0400-\u04ff]/.test(text)) {
    let out = '';
    for (const ch of text) {
      const lower = ch.toLowerCase();
      const mapped = CYRILLIC_MAP[lower];
      if (mapped !== undefined) {
        out += ch !== lower && mapped ? mapped[0].toUpperCase() + mapped.slice(1) : mapped;
      } else {
        out += ch;
      }
    }
    if (out !== text) return out;
  }
  return undefined;
}

async function enrichLyricsWithRomanizationAndTranslation(
  result: LyricsResult
): Promise<LyricsResult> {
  const settings = getDb().settings;
  if (result.synced.length === 0) return result;

  if (settings.lyricsRomanize) {
    for (const line of result.synced) {
      if (!line.romanized) {
        line.romanized = romanizeLineIfNonLatin(line.text);
      }
    }
  }

  if (settings.lyricsTranslate && result.synced.length <= 120) {
    try {
      const targetLang = settings.lyricsTranslateLang || 'en';
      const joined = result.synced.map((l) => l.text).join('\n');
      const params = new URLSearchParams({
        client: 'gtx',
        sl: 'auto',
        tl: targetLang,
        dt: 't',
        q: joined,
      });
      const raw = await fetchUrl(
        `https://translate.googleapis.com/translate_a/single?${params.toString()}`,
        5000
      );
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.[0])) {
        const translatedFull = parsed[0].map((part: any) => part?.[0] ?? '').join('');
        const translatedLines = translatedFull.split('\n');
        for (let i = 0; i < Math.min(result.synced.length, translatedLines.length); i++) {
          const tr = translatedLines[i]?.trim();
          if (tr && tr.toLowerCase() !== result.synced[i].text.toLowerCase()) {
            result.synced[i].translation = tr;
          }
        }
      }
    } catch {
      /* translation optional */
    }
  }

  return result;
}

function withinAudioAlignmentBounds(tempoRatio: number, offsetMs: number): boolean {
  return tempoRatio >= TEMPO_MIN && tempoRatio <= TEMPO_MAX && Math.abs(offsetMs) <= 5000;
}

// Reject dubious matches instead of clipping them to a different, untested alignment.
export function isSafeAudioAlignment(
  { tempoRatio, offsetMs, confidence }: { tempoRatio: number; offsetMs: number; confidence?: number }
): boolean {
  return withinAudioAlignmentBounds(tempoRatio, offsetMs) &&
    confidence !== undefined && confidence >= 0.5 && confidence <= 1;
}

export interface Level2GateInput {
  lyricsSource: string;
  audioAlignEnabled: boolean;
  isTempoVariant: boolean;
  hasOverlayOpen: boolean;
  hasWaybarConsumer: boolean;
  existingAlignmentSource?: AlignmentSource;
  forceRealign?: boolean;
}

/**
 * Strict-lazy gate for Level 2 audio-guided lyrics alignment.
 * NEVER triggers in the background when neither NowPlayingOverlay lyrics nor
 * the Waybar/Caelestia lyrics consumer is active.
 */
export function shouldRunLevel2Alignment(input: Level2GateInput): boolean {
  if (input.lyricsSource === LYRICS_ARCHIVE_SOURCE) return false;
  if (!input.hasOverlayOpen && !input.hasWaybarConsumer) return false;
  if (input.forceRealign) return true;
  if (input.lyricsSource?.endsWith(' Word-Sync')) return false;
  if (!input.audioAlignEnabled) return false;
  if (!input.isTempoVariant) return false;
  if (input.existingAlignmentSource === 'level2' || input.existingAlignmentSource === 'manual') {
    return false;
  }
  return true;
}

interface ActiveLyricsContext {
  trackId: string;
  title: string;
  artist: string;
  duration: number;
  baseResult: LyricsResult;
  isTempoVariant: boolean;
  initialTempoRatio: number;
  lyricsDurationMs?: number;
}

const baseLyricsByTrackId = new Map<string, ActiveLyricsContext>();
let activeLyricsContext: ActiveLyricsContext | null = null;
let overlayLyricsVisible = false;
let level2InFlight: { trackId: string; controller: AbortController } | undefined;

function cancelLevel2(trackId?: string): void {
  if (!level2InFlight || (trackId && level2InFlight.trackId !== trackId)) return;
  const { controller } = level2InFlight;
  level2InFlight = undefined;
  controller.abort();
}

function alignInWorker(
  args: Parameters<typeof alignLyricsToAudioNative>,
  signal: AbortSignal
): Promise<ReturnType<typeof alignLyricsToAudioNative>> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const worker = new Worker(path.join(__dirname, 'lyricsAlignmentWorker.js'), {
      workerData: args,
      transferList: [args[0].buffer as ArrayBuffer],
    });
    const abort = () => {
      void worker.terminate();
      reject(signal.reason);
    };
    signal.addEventListener('abort', abort, { once: true });
    worker.once('message', resolve);
    worker.once('error', reject);
    worker.once('exit', code => {
      signal.removeEventListener('abort', abort);
      reject(new Error(`Lyrics alignment worker exited before sending a result (code ${code})`));
    });
  });
}
let waybarDemandUnsub: (() => void) | null = null;

function rememberBaseLyricsContext(ctx: ActiveLyricsContext): void {
  if (baseLyricsByTrackId.size >= 50) {
    const oldestKey = baseLyricsByTrackId.keys().next().value;
    if (oldestKey) baseLyricsByTrackId.delete(oldestKey);
  }
  baseLyricsByTrackId.set(ctx.trackId, ctx);
  if (playerInstance.getStatus().currentTrackId === ctx.trackId) activeLyricsContext = ctx;
}

function clampTempoRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return 1;
  return Math.max(TEMPO_MIN, Math.min(TEMPO_MAX, Math.round(ratio * 1000) / 1000));
}

function buildAlignedLyricsResult(
  base: LyricsResult,
  opts: { trackId?: string; title: string; artist: string; trackDurationSec: number }
): LyricsResult {
  const { trackId, title, artist, trackDurationSec } = opts;
  let persisted = trackId ? getLyricsAlignment(trackId) : null;

  // Archive timestamps already follow this recording, including nightcore versions.
  // The cache is keyed by track alone, so a previous provider's alignment can leak in.
  if (base.source === LYRICS_ARCHIVE_SOURCE) {
    if (trackId) cancelLevel2(trackId);
    const manual = persisted?.alignmentSource === 'manual' ? persisted : null;
    if (trackId && persisted && !manual) deleteLyricsAlignment(trackId);
    const tempoRatio = manual?.tempoRatio ?? 1;
    const offsetMs = manual?.offsetMs ?? 0;
    return {
      ...base,
      synced: scaleLyricsLines(base.synced, tempoRatio, offsetMs),
      tempoRatio,
      offsetMs,
      alignmentSource: manual ? 'manual' : 'none',
      isTempoVariant: false,
      variantHint: 'none',
    };
  }

  if (trackId && persisted?.alignmentSource === 'level2' && !isSafeAudioAlignment(persisted)) {
    deleteLyricsAlignment(trackId);
    persisted = null;
  }

  const level1 = computeLevel1TempoSync({
    title,
    artist,
    trackDurationSec,
    lines: base.synced,
    providerDurationSec: base.providerDurationSec,
  });

  let tempoRatio = level1.tempoRatio;
  let offsetMs = level1.offsetMs;
  let alignmentSource: AlignmentSource = level1.alignmentSource;
  let alignmentConfidence: number | undefined =
    level1.alignmentSource === 'level1' ? level1.confidence : undefined;

  if (persisted) {
    tempoRatio = clampTempoRatio(persisted.tempoRatio);
    offsetMs = Math.round(persisted.offsetMs);
    alignmentSource = persisted.alignmentSource;
    alignmentConfidence = persisted.confidence;
  } else if (trackId && base.synced.length > 0 && level1.alignmentSource === 'level1') {
    const saved = saveLyricsAlignment({
      trackId,
      tempoRatio: level1.tempoRatio,
      offsetMs: level1.offsetMs,
      alignmentSource: 'level1',
      confidence: level1.confidence,
      updatedAt: Date.now(),
    });
    onLocalAlignment?.({
      trackId, tempoRatio: saved.tempoRatio, offsetMs: saved.offsetMs,
      alignmentSource: saved.alignmentSource, alignmentConfidence: saved.confidence,
      isTempoVariant: level1.isTempoVariant, synced: [],
    });
  }

  const scaledSynced =
    base.synced.length > 0 ? scaleLyricsLines(base.synced, tempoRatio, offsetMs) : base.synced;
  const variantDirection = detectTempoVariantMetadata(title, artist).direction;

  return {
    synced: scaledSynced,
    plain: base.plain,
    source: base.source,
    hasWordSync: base.hasWordSync,
    providerDurationSec: base.providerDurationSec,
    lyricsDurationMs: level1.lyricsDurationMs,
    tempoRatio,
    offsetMs,
    alignmentSource,
    alignmentConfidence,
    isTempoVariant: level1.isTempoVariant || alignmentSource !== 'none',
    variantHint: variantDirection !== 'none'
      ? variantDirection
      : tempoRatio > 1.04
        ? 'sped_up'
        : tempoRatio < 0.96
          ? 'slowed'
          : 'none',
  };
}

let onLocalAlignment: ((payload: LyricsAlignmentUpdatePayload) => void) | undefined;

function broadcastAlignmentUpdate(payload: LyricsAlignmentUpdatePayload, publish = true): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send('lyrics:alignmentUpdated', payload);
    }
  }
  if (publish) onLocalAlignment?.(payload);
}

// Keep legacy patches round-trippable until a local edit replaces the record.
const legacyAlignments = new WeakSet<object>();

export function readLiveLyricsSync(trackId: string): LiveLyricsSync {
  const saved = getLyricsAlignment(trackId);
  const globalOffset = getDb().settings.lyricsOffset;
  const localOffset = saved?.offsetMs ?? 0;
  return {
    ...(saved && legacyAlignments.has(saved) ? {} : { cueOffsetMs: localOffset - globalOffset }),
    trackId, offsetMs: localOffset + globalOffset,
    tempoRatio: saved?.tempoRatio ?? 1, tempoMode: saved?.alignmentSource ?? 'none',
  };
}

export function applyLiveLyricsSync(lyrics: LiveLyricsSync): void {
  const ctx = baseLyricsByTrackId.get(lyrics.trackId);
  const automatic = lyrics.tempoMode === 'level1' || lyrics.tempoMode === 'level2';
  if (automatic && ctx?.baseResult.source === LYRICS_ARCHIVE_SOURCE) return;
  const globalOffset = getDb().settings.lyricsOffset;
  const offsetMs = lyrics.cueOffsetMs === undefined
    ? lyrics.offsetMs - globalOffset
    : lyrics.cueOffsetMs + globalOffset;
  // Live sync carries no confidence score, so enforce the absolute limits here.
  if (automatic && !withinAudioAlignmentBounds(lyrics.tempoRatio, offsetMs)) return;
  cancelLevel2(lyrics.trackId);
  const saved = saveLyricsAlignment({
    trackId: lyrics.trackId,
    tempoRatio: lyrics.tempoRatio,
    offsetMs,
    alignmentSource: lyrics.tempoMode,
    updatedAt: Date.now(),
  });
  if (lyrics.cueOffsetMs === undefined) legacyAlignments.add(saved);
  if (!ctx) return;
  broadcastAlignmentUpdate({
    trackId: lyrics.trackId, tempoRatio: saved.tempoRatio, offsetMs: saved.offsetMs,
    alignmentSource: saved.alignmentSource, isTempoVariant: saved.tempoRatio !== 1 || saved.offsetMs !== 0,
    synced: scaleLyricsLines(ctx.baseResult.synced, saved.tempoRatio, saved.offsetMs),
  }, false);
}

async function runLevel2AlignmentForContext(
  ctx: ActiveLyricsContext,
  forceRealign: boolean
): Promise<{ ok: boolean; payload?: LyricsAlignmentUpdatePayload; reason?: string }> {
  const settings = getDb().settings;
  const persisted = getLyricsAlignment(ctx.trackId);
  const canRun = shouldRunLevel2Alignment({
    lyricsSource: ctx.baseResult.source,
    audioAlignEnabled: Boolean(settings.lyricsAudioAlignEnabled),
    isTempoVariant: ctx.isTempoVariant,
    hasOverlayOpen: overlayLyricsVisible,
    hasWaybarConsumer: isWaybarLyricsActive(),
    existingAlignmentSource: persisted?.alignmentSource,
    forceRealign,
  });
  if (!canRun) {
    return { ok: false, reason: 'lazy_gate_closed' };
  }
  if (ctx.baseResult.synced.length < 3) {
    return { ok: false, reason: 'insufficient_synced_lines' };
  }
  if (level2InFlight?.trackId === ctx.trackId) {
    return { ok: false, reason: 'already_in_flight' };
  }

  const status = playerInstance.getStatus();
  if (!status.currentUrl || status.currentTrackId !== ctx.trackId) {
    return { ok: false, reason: 'audio_stream_not_ready' };
  }

  cancelLevel2();
  const job = { trackId: ctx.trackId, controller: new AbortController() };
  const { signal } = job.controller;
  level2InFlight = job;
  try {
    const trackDurationSec = status.duration > 0 ? status.duration : ctx.duration;
    const sampleRate = 11025;
    const decodeSec = Math.min(360, Math.max(45, Math.ceil(trackDurationSec || 240)));
    const pcm = await decodePcmSegment(status.currentUrl, decodeSec, sampleRate, 0, signal);
    signal.throwIfAborted();
    if (!pcm || pcm.length === 0) {
      return { ok: false, reason: 'pcm_decode_failed' };
    }

    const trackDurationMs =
      trackDurationSec > 0
        ? Math.round(trackDurationSec * 1000)
        : Math.round((pcm.length / sampleRate) * 1000);
    const intervals = extractLyricIntervalsMs(ctx.baseResult.synced, (trackDurationMs * 1.8) || undefined);
    if (intervals.length < 2) {
      return { ok: false, reason: 'insufficient_lyric_intervals' };
    }

    const initialRatio = persisted?.tempoRatio ?? ctx.initialTempoRatio ?? 1;
    const { result: aligned, engine } = await alignInWorker(
      [pcm, sampleRate, intervals, trackDurationMs, initialRatio], signal
    );
    signal.throwIfAborted();
    const current = playerInstance.getStatus();
    if (current.currentTrackId !== ctx.trackId || current.currentUrl !== status.currentUrl) {
      return { ok: false, reason: 'track_superseded' };
    }
    if ((!overlayLyricsVisible && !isWaybarLyricsActive()) ||
        (!forceRealign && !getDb().settings.lyricsAudioAlignEnabled)) {
      return { ok: false, reason: 'lazy_gate_closed' };
    }

    if (!isSafeAudioAlignment(aligned)) {
      return { ok: false, reason: 'insufficient_alignment_confidence' };
    }

    const safeRatio = clampTempoRatio(aligned.tempoRatio);
    const safeOffset = Math.round(aligned.offsetMs);

    saveLyricsAlignment({
      trackId: ctx.trackId,
      tempoRatio: safeRatio,
      offsetMs: safeOffset,
      alignmentSource: 'level2',
      confidence: aligned.confidence,
      updatedAt: Date.now(),
    });

    const synced = scaleLyricsLines(ctx.baseResult.synced, safeRatio, safeOffset);
    const payload: LyricsAlignmentUpdatePayload = {
      trackId: ctx.trackId,
      tempoRatio: safeRatio,
      offsetMs: safeOffset,
      alignmentSource: 'level2',
      alignmentConfidence: aligned.confidence,
      isTempoVariant: true,
      synced,
    };

    console.info(
      `[LyricsAlign] Level 2 (${engine}) ${ctx.trackId}: ratio=${safeRatio.toFixed(3)}x offset=${safeOffset}ms conf=${aligned.confidence.toFixed(2)}`
    );
    broadcastAlignmentUpdate(payload);
    return { ok: true, payload };
  } catch (err) {
    if (signal.aborted) return { ok: false, reason: 'cancelled' };
    console.warn('[LyricsAlign] Level 2 failed:', err);
    return { ok: false, reason: err instanceof Error ? err.message : 'align_error' };
  } finally {
    if (level2InFlight === job) level2InFlight = undefined;
  }
}

export function notifyLyricsTrackReady(trackId?: string): void {
  if (level2InFlight?.trackId !== trackId) cancelLevel2();
  activeLyricsContext = trackId ? (baseLyricsByTrackId.get(trackId) ?? null) : null;
  if (activeLyricsContext) void runLevel2AlignmentForContext(activeLyricsContext, false);
}

function updateSurfaceDemand(): void {
  if (!overlayLyricsVisible && !isWaybarLyricsActive()) {
    cancelLevel2();
  } else if (activeLyricsContext) {
    void runLevel2AlignmentForContext(activeLyricsContext, false);
  }
}

export function setupLyricsIPC(onAlignment?: (payload: LyricsAlignmentUpdatePayload) => void): void {
  onLocalAlignment = onAlignment;
  if (!waybarDemandUnsub) {
    waybarDemandUnsub = onWaybarLyricsDemand(active => {
      updateSurfaceDemand();
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send('desktop:lyricsDemand', active);
      }
    });
  }

  ipcMain.handle('desktop:getLyricsDemand', () => isWaybarLyricsActive());
  ipcMain.on('lyrics:setOverlayOpen', (_e, open: boolean) => {
    overlayLyricsVisible = Boolean(open);
    updateSurfaceDemand();
  });

  ipcMain.handle(
    'lyrics:updateAlignment',
    (
      _e,
      trackId: string,
      patch: { tempoRatio?: number; offsetMs?: number; alignmentSource?: AlignmentSource }
    ): LyricsAlignmentUpdatePayload | null => {
      if (!trackId) return null;
      cancelLevel2(trackId);
      const ctx = baseLyricsByTrackId.get(trackId) ?? (activeLyricsContext?.trackId === trackId ? activeLyricsContext : null);
      if (ctx?.baseResult.source === LYRICS_ARCHIVE_SOURCE &&
          patch?.alignmentSource && patch.alignmentSource !== 'manual') return null;
      const existing = getLyricsAlignment(trackId);
      const tempoRatio = clampTempoRatio(
        typeof patch?.tempoRatio === 'number'
          ? patch.tempoRatio
          : (existing?.tempoRatio ?? ctx?.initialTempoRatio ?? 1)
      );
      const offsetMs = Math.round(
        typeof patch?.offsetMs === 'number' ? patch.offsetMs : (existing?.offsetMs ?? 0)
      );
      const alignmentSource: AlignmentSource = patch?.alignmentSource ?? 'manual';
      const saved: LyricsAlignmentRecord = saveLyricsAlignment({
        trackId,
        tempoRatio,
        offsetMs,
        alignmentSource,
        confidence: existing?.confidence,
        updatedAt: Date.now(),
      });

      const synced = ctx?.baseResult.synced.length
        ? scaleLyricsLines(ctx.baseResult.synced, saved.tempoRatio, saved.offsetMs)
        : [];
      const payload: LyricsAlignmentUpdatePayload = {
        trackId,
        tempoRatio: saved.tempoRatio,
        offsetMs: saved.offsetMs,
        alignmentSource: saved.alignmentSource,
        alignmentConfidence: saved.confidence,
        isTempoVariant: Boolean(ctx?.isTempoVariant) || saved.tempoRatio !== 1 || saved.offsetMs !== 0,
        synced,
      };
      broadcastAlignmentUpdate(payload);
      return payload;
    }
  );

  ipcMain.handle('lyrics:resetAlignment', (_e, trackId: string): LyricsAlignmentUpdatePayload | null => {
    if (!trackId) return null;
    cancelLevel2(trackId);
    deleteLyricsAlignment(trackId);
    const ctx = baseLyricsByTrackId.get(trackId) ?? (activeLyricsContext?.trackId === trackId ? activeLyricsContext : null);
    if (!ctx) {
      const payload: LyricsAlignmentUpdatePayload = {
        trackId,
        tempoRatio: 1,
        offsetMs: 0,
        alignmentSource: 'none',
        isTempoVariant: false,
        synced: [],
      };
      broadcastAlignmentUpdate(payload);
      return payload;
    }
    const aligned = buildAlignedLyricsResult(ctx.baseResult, {
      trackId,
      title: ctx.title,
      artist: ctx.artist,
      trackDurationSec: ctx.duration,
    });
    const payload: LyricsAlignmentUpdatePayload = {
      trackId,
      tempoRatio: aligned.tempoRatio ?? 1,
      offsetMs: aligned.offsetMs ?? 0,
      alignmentSource: aligned.alignmentSource ?? 'none',
      alignmentConfidence: aligned.alignmentConfidence,
      isTempoVariant: Boolean(aligned.isTempoVariant),
      synced: aligned.synced,
    };
    broadcastAlignmentUpdate(payload);
    return payload;
  });

  ipcMain.handle('lyrics:realign', async (_e, trackId?: string, force = true) => {
    const id = trackId || activeLyricsContext?.trackId;
    if (!id) return { ok: false, reason: 'no_active_track' };
    const ctx = baseLyricsByTrackId.get(id) ?? (activeLyricsContext?.trackId === id ? activeLyricsContext : null);
    if (!ctx) return { ok: false, reason: 'no_cached_lyrics' };
    return runLevel2AlignmentForContext(ctx, force);
  });

  ipcMain.handle(
    'lyrics:get',
    async (_e, title: string, artist: string, duration: number, trackId?: string, spotifyRef?: string, isrc?: string, previewId?: string) => {
      const spotifyId =
        spotifyTrackId(spotifyRef) ||
        (/^(spotify:|https:\/\/open\.spotify\.com\/)/.test(trackId || '') ? spotifyTrackId(trackId) : undefined);
      const videoId = trackId?.replace(/^youtube:/, '');
      const settings = getDb().settings;
      const preferred = settings.lyricsPreferredProvider ?? 'Lyrics Archive';
      const karaoke = settings.lyricsPrioritizeWords ?? false;
      const cacheKey = JSON.stringify([2, preferred, karaoke, settings.lyricsGithubEnabled, settings.lyricsGithubRepo,
        spotifyId, trackId, isrc, title, artist, duration, settings.lyricsTranslate, settings.lyricsRomanize, settings.lyricsTranslateLang]);
      const archive = getLyricsArchive();
      const isSpotifyTrack = /^(spotify:|https:\/\/open\.spotify\.com\/)/.test(trackId || '');
      const track = { id: trackId, title, artist, duration, isrc, spotifyUri: spotifyId };
      const finalizeResult = (base: LyricsResult): LyricsResult => {
        const aligned = buildAlignedLyricsResult(base, {
          trackId,
          title,
          artist,
          trackDurationSec: duration,
        });
        if (trackId && base.synced.length > 0) {
          const spanSec = estimateLyricsSpanSec(base.synced) || base.providerDurationSec;
          const ctx: ActiveLyricsContext = {
            trackId,
            title,
            artist,
            duration,
            baseResult: base,
            isTempoVariant: Boolean(aligned.isTempoVariant),
            initialTempoRatio: aligned.tempoRatio ?? 1,
            lyricsDurationMs: spanSec ? Math.round(spanSec * 1000) : aligned.lyricsDurationMs,
          };
          rememberBaseLyricsContext(ctx);
          void runLevel2AlignmentForContext(ctx, false);
        }
        return aligned;
      };

      const localRecord = archive.lookupLocal(track, settings.lyricsGithubEnabled);
      if (localRecord && preferred === 'Lyrics Archive' && (!karaoke || archiveLyrics(localRecord).hasWordSync)) {
        return finalizeResult(await enrichLyricsWithRomanizationAndTranslation(archiveLyrics(localRecord)));
      }

      const cached = lyricsCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return finalizeResult(cached.result);
      }

      const readArchive = async () => {
        const record = localRecord ?? await archive.lookup(track, settings.lyricsGithubEnabled ? settings.lyricsGithubRepo : undefined)
          .catch(() => undefined);
        return record ? archiveLyrics(record) : null;
      };
      const preview = karaoke ? await readArchive() : null;
      if (preview?.synced.length && previewId && !_e.sender.isDestroyed()) {
        _e.sender.send('lyrics:preview:' + previewId, buildAlignedLyricsResult(preview, { trackId, title, artist, trackDurationSec: duration }));
      }
      if (preview?.hasWordSync && preferred === 'Lyrics Archive') {
        return finalizeResult(await enrichLyricsWithRomanizationAndTranslation(preview));
      }
      const existingInFlight = lyricsInFlight.get(cacheKey);
      if (existingInFlight) return finalizeResult(await existingInFlight);

      const lookup = (async (): Promise<LyricsResult> => {
        const variant = detectTempoVariantMetadata(title, artist).isVariant;
        const requests: ProviderRequest<LyricsResult>[] = [
          ['Lyrics Archive', karaoke ? async () => preview : readArchive],
        ];
        if (spotifyId && (!variant || isSpotifyTrack)) requests.push(['Spotify', () => fetchSpotifyLyrics(spotifyId)]);
        const lrc: ProviderRequest<LyricsResult> = ['LRCLIB', () => fetchLRCLib(title, artist, duration)];
        if (variant) requests.push(lrc);
        requests.push(['YouLyPlus', () => fetchYouLyPlus(title, artist, duration)]);
        if (variant && duration > 0) requests.push(['YouLyPlus', () => fetchYouLyPlus(title, artist, 0)]);
        const better = (seconds: number) => fetchBetterLyrics(title, artist, seconds, 'getLyrics', 'BetterLyrics');
        requests.push(['BetterLyrics', () => better(duration)]);
        if (variant && duration > 0) requests.push(['BetterLyrics', () => better(0)]);
        requests.push(['Paxsenix', () => fetchPaxsenix(title, artist)]);
        if (!variant) requests.push(lrc);
        if (videoId && /^[\w-]{11}$/.test(videoId)) requests.push(['SimpMusic', () => fetchSimpMusic(videoId, duration)]);
        requests.push(
          ['Kugou', () => fetchBetterLyrics(title, artist, duration, 'kugou/getLyrics', 'Kugou')],
          ['QQ Music', () => fetchBetterLyrics(title, artist, duration, 'qq/getLyrics', 'QQ Music')],
          ['NetEase', () => fetchNetEase(title, artist)],
        );
        const match = await chooseLyrics(requests, preferred, karaoke, duration) ?? preview;
        if (!match) return { synced: [], plain: '', source: 'none', hasWordSync: false };
        const enriched = await enrichLyricsWithRomanizationAndTranslation(match);
        cacheLyrics(cacheKey, enriched, spotifyId, trackId);
        return enriched;
      })().finally(() => lyricsInFlight.delete(cacheKey));

      lyricsInFlight.set(cacheKey, lookup);
      const baseResult = await lookup;
      return finalizeResult(baseResult);
    }
  );

  ipcMain.handle('lyrics:importArchive', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Lyrics database', extensions: ['jsonl', 'json'] }],
    });
    if (canceled || !filePaths[0]) return { canceled: true };
    try {
      const file = filePaths[0];
      const count = getLyricsArchive().importFile(file, path.extname(file).toLowerCase() === '.json' ? 'json' : 'jsonl');
      lyricsCache.clear();
      return { count };
    } catch (error) {
      return { error: error instanceof SyntaxError ? 'The file contains invalid JSON' : (error as Error).message };
    }
  });

  ipcMain.handle('lyrics:exportArchive', async () => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: 'archivetune-lyrics.jsonl',
      filters: [
        { name: 'JSON Lines', extensions: ['jsonl'] },
        { name: 'JSON', extensions: ['json'] },
      ],
    });
    if (canceled || !filePath) return { canceled: true };
    try {
      const output = path.extname(filePath) ? filePath : filePath + '.jsonl';
      return { count: getLyricsArchive().exportFile(output, path.extname(output).toLowerCase() === '.json' ? 'json' : 'jsonl') };
    } catch {
      return { error: 'Could not export the lyrics database' };
    }
  });

  ipcMain.handle(
    'lyrics:searchCandidates',
    async (_e, query: string) => {
      try {
        const params = new URLSearchParams({ q: query.trim() });
        const data = await fetchUrl(`https://lrclib.net/api/search?${params.toString()}`, 6000);
        const results = JSON.parse(data);
        if (!Array.isArray(results)) return [];
        return results.slice(0, 10).map((r: any) => ({
          id: r.id,
          trackName: r.trackName,
          artistName: r.artistName,
          albumName: r.albumName,
          duration: r.duration,
          syncedLyrics: r.syncedLyrics || '',
          plainLyrics: r.plainLyrics || '',
        }));
      } catch {
        return [];
      }
    }
  );
}
