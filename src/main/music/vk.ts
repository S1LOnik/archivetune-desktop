import { normalizeIsrc } from '../../shared/recordingVersion';
import { credential } from './accounts';
import { httpsUrl, request, providerTitle, type Adapter, type Song } from './http';

interface Track {
  id: number; owner_id: number; artist: string; title: string; subtitle?: string;
  duration: number; isrc?: string; url?: string; album?: { title: string; thumb?: { photo_600?: string } };
}

async function audio(method: string, params: Record<string, string>, signal?: AbortSignal) {
  const token = credential('vk');
  if (!token) return [];
  const data = await request<{ response: Track[] | { items: Track[] } }>(
    'https://api.vk.com/method/audio.' + method, signal, {
      method: 'POST', body: new URLSearchParams({ ...params, access_token: token, v: '5.199' }),
    });
  const items = Array.isArray(data?.response) ? data.response : data?.response?.items;
  return Array.isArray(items) ? items.filter(t => t.id && t.owner_id && t.title && t.artist) : [];
}

function song(t: Track): Song {
  const id = t.owner_id + '_' + t.id;
  return {
    id: 'vk:' + id, externalId: id, source: 'vk', title: providerTitle(t.title, t.subtitle),
    artist: t.artist, album: t.album?.title, thumbnail: httpsUrl(t.album?.thumb?.photo_600),
    duration: t.duration, isrc: normalizeIsrc(t.isrc), qualityLabel: 'VK Music',
  };
}

async function lookup(id: string, signal?: AbortSignal) {
  if (!/^-?\d+_\d+$/.test(id)) return;
  return (await audio('getById', { audios: id }, signal)).find(t => song(t).externalId === id);
}

export const vk: Adapter = {
  async search(q, limit, signal) {
    return (await audio('search', { q, count: String(limit) }, signal)).map(song);
  },
  async lookup(id, signal) {
    const track = await lookup(id, signal);
    return track ? { ...song(track), streamUrl: httpsUrl(track.url) } : null;
  },
  async stream(track) {
    const url = track.streamUrl;
    return url ? { url, qualityLabel: 'VK Music', codec: /\.m3u8/i.test(url) ? 'aac' : 'mp3', lossless: false } : null;
  },
};
