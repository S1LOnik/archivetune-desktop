import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { PersistedTrack } from './db';
import { canSwapRecording } from '../shared/recordingVersion';
import { auditTrackAcousticQuality, probeLocalAudio, TitleMatch } from './automix';
import { downloadVerdict, type AcousticAuditResult } from '../shared/acousticAudit';
import type { MultiTrackCandidate } from './providers';

const code = (value?: string) => value?.replace(/^isrc:/i, '').replace(/[\s-]/g, '').toUpperCase() ?? '';

export function exactRecording(track: PersistedTrack, candidate: MultiTrackCandidate) {
  return /^[A-Z]{2}[A-Z0-9]{3}\d{7}$/.test(code(track.isrc)) && code(track.isrc) === code(candidate.isrc)
    && track.duration > 0 && candidate.duration > 0 && Math.abs(track.duration - candidate.duration) <= 2
    && canSwapRecording(track, candidate) && !TitleMatch.hasVersionMismatch(track.title, candidate.title)
    && TitleMatch.normalize(track.title) === TitleMatch.normalize(candidate.title)
    && TitleMatch.normalize(track.artist) === TitleMatch.normalize(candidate.artist);
}

export async function* upgradeStreams(track: PersistedTrack) {
  if (!track.isrc) return;
  const p = await import('./providers');
  const query = [track.artist, track.title].join(' ');
  for (const search of [p.searchQobuz, p.searchTidal, p.searchDeezer]) {
    try {
      for (const candidate of await search(query, 8)) {
        if (!candidate.isrc && candidate.source === 'deezer' && /^\d+$/.test(candidate.externalId || '')) {
          const detail = await p.deezerRecording(candidate.externalId!);
          if (!detail || String(detail.id) !== candidate.externalId) continue;
          candidate.isrc = detail.isrc;
        }
        if (!exactRecording(track, candidate)) continue;
        const url = candidate.source === 'qobuz' ? await p.resolveQobuzStream(candidate.id, true)
          : candidate.source === 'tidal' ? await p.resolveTidalStream(candidate.id, 'HI_RES_LOSSLESS', true)
          : await p.resolveDeezerStream(candidate.id, true);
        if (url && /^https?:\/\//i.test(url)) yield url;
      }
    } catch { /* Continue with the next provider on lookup failure. */ }
  }
}

export async function downloadCandidate(track: PersistedTrack, url: string, file: string): Promise<AcousticAuditResult | null> {
  await promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-y', '-i', url,
    '-map', '0:a:0', '-c:a', 'copy', '-metadata', 'title=' + track.title, '-metadata', 'artist=' + track.artist, file],
    { timeout: 180000 });
  const info = await probeLocalAudio(file);
  if (info.codec !== 'flac' || !info.duration || Math.abs(info.duration - track.duration) > 2) return null;
  const result = await auditTrackAcousticQuality(file, new AbortController().signal, true);
  return result && { ...result, codec: info.codec, bitDepth: info.bitDepth || result.bitDepth };
}

export function verifiedHiRes(result: AcousticAuditResult | null): result is AcousticAuditResult {
  return !!result && result.codec === 'flac' && result.isTrueLossless !== false && result.sampleRate >= 44100 && result.cutoffHz > 0
    && downloadVerdict(result) === 'Authentic Hi-Res';
}
