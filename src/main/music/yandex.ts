import { createHash } from 'node:crypto';
import { normalizeIsrc } from '../../shared/recordingVersion';
import { credential } from './accounts';
import { httpsUrl, request, providerTitle, type Adapter, type Song } from './http';

interface Track {
  id: string | number; title: string; version?: string; durationMs: number;
  artists: { name: string }[]; albums?: { title: string }[]; coverUri?: string; isrc?: string;
}
interface Variant {
  codec: string; bitrateInKbps: number; preview?: boolean; downloadInfoUrl: string;
}

async function api<T>(path: string, signal?: AbortSignal) {
  const token = credential('yandex');
  const response = await request<{ result: T }>('https://api.music.yandex.net/' + path, signal, {
    headers: token ? { Authorization: 'OAuth ' + token } : {},
  });
  return response?.result;
}

function songs(items: Track[] | undefined): Song[] {
  if (!Array.isArray(items)) return [];
  return items.filter(t => t.id && t.title && Array.isArray(t.artists)).map(t => ({
    source: 'yandex', id: 'yandex:' + t.id, externalId: String(t.id),
    title: providerTitle(t.title, t.version), artist: t.artists.map(a => a.name).join(', '),
    album: t.albums?.[0]?.title, duration: Math.round(t.durationMs / 1000) || 0,
    thumbnail: t.coverUri && 'https://' + t.coverUri.replace('%%', '1000x1000'),
    isrc: normalizeIsrc(t.isrc), qualityLabel: 'Yandex Music',
  }));
}

export const yandex: Adapter = {
  async search(query, limit, signal) {
    const data = await api<{ tracks: { results: Track[] } }>(
      'search?type=track&page=0&text=' + encodeURIComponent(query), signal);
    return songs(data?.tracks?.results).slice(0, limit);
  },
  async lookup(id, signal) {
    if (!/^\d+$/.test(id)) return null;
    return songs(await api<Track[]>('tracks/' + id, signal)).find(t => t.externalId === id) ?? null;
  },
  async stream(song, signal) {
    const salt = process.env.YANDEX_MUSIC_SIGNING_SALT;
    if (!credential('yandex') || !salt) return null;
    const variants = await api<Variant[]>(`tracks/${song.externalId}/download-info`, signal);
    if (!Array.isArray(variants)) return null;
    const best = variants.filter(v => !v.preview && v.codec === 'mp3' && httpsUrl(v.downloadInfoUrl))
      .sort((a, b) => b.bitrateInKbps - a.bitrateInKbps)[0];
    if (!best) return null;
    const info = new URL(best.downloadInfoUrl);
    info.searchParams.set('format', 'json');
    const data = await request<{ host: string; path: string; ts: string; s: string }>(info.href, signal);
    if (!data?.path?.startsWith('/') || !/^[\w.-]+$/.test(data.host) || !data.s || !data.ts) return null;
    const sign = createHash('md5').update(salt + data.path.slice(1) + data.s).digest('hex');
    return {
      url: `https://${data.host}/get-mp3/${sign}/${data.ts}${data.path}`,
      codec: 'mp3', lossless: false, qualityLabel: `Yandex Music · ${best.bitrateInKbps} kbps`,
    };
  },
};
