import { normalizeIsrc } from '../../shared/recordingVersion';
import { credential, storefront } from './accounts';
import { httpsUrl, request, type Adapter, type Song } from './http';

interface Item {
  trackId?: number; trackName?: string; trackTimeMillis?: number; kind?: string;
  artistId?: number; artistName: string; collectionId?: number; collectionName?: string;
  artworkUrl100?: string; previewUrl?: string; isrc?: string;
}

async function itunes(params: Record<string, string>, signal?: AbortSignal) {
  const path = params.id ? 'lookup' : 'search';
  const query = new URLSearchParams({ country: storefront(), media: 'music', ...params });
  const result = await request<{ results: Item[] }>(`https://itunes.apple.com/${path}?${query}`, signal);
  return Array.isArray(result?.results) ? result.results : [];
}

function artwork(item: Item) {
  return httpsUrl(item.artworkUrl100)?.replace(/\/100x100bb\./, '/1200x1200bb.');
}

function songs(items: Item[]): Song[] {
  return items.filter(t => t.trackId && t.trackName && t.artistName && (!t.kind || t.kind === 'song')).map(t => ({
    source: 'apple', id: 'apple:' + t.trackId, externalId: String(t.trackId),
    title: t.trackName!, artist: t.artistName, album: t.collectionName,
    duration: Math.round((t.trackTimeMillis || 0) / 1000), thumbnail: artwork(t),
    isrc: normalizeIsrc(t.isrc), qualityLabel: 'Apple Music catalog',
  }));
}

// iTunes often omits ISRC. A Music User Token alone cannot authorize catalog requests.
async function catalogIsrc(id: string, signal?: AbortSignal) {
  const developer = process.env.APPLE_MUSIC_DEVELOPER_TOKEN;
  if (!developer) return;
  const user = credential('apple');
  const response = await request<{ data: { id: string; attributes: { isrc?: string } }[] }>(
    `https://api.music.apple.com/v1/catalog/${storefront()}/songs/${id}`, signal,
    { headers: { Authorization: 'Bearer ' + developer, ...(user && { 'Music-User-Token': user }) } });
  const item = response?.data?.[0];
  return item?.id === id ? normalizeIsrc(item.attributes?.isrc) : undefined;
}

export const apple: Adapter = {
  async search(term, limit, signal) {
    return songs(await itunes({ term, entity: 'song', limit: String(limit) }, signal));
  },
  async lookup(id, signal) {
    if (!/^\d+$/.test(id)) return null;
    const item = (await itunes({ id, entity: 'song' }, signal)).find(t => String(t.trackId) === id);
    const track = item && songs([item])[0];
    if (!track) return null;
    track.preview = httpsUrl(item.previewUrl);
    track.isrc ??= await catalogIsrc(id, signal);
    return track;
  },
  async stream(song) {
    return song.preview ? { url: song.preview, codec: 'aac', lossless: false, qualityLabel: 'Apple Music · 30s preview', preview: true } : null;
  },
};

export async function appleEntities(term: string) {
  const [albums, artists] = await Promise.all(['album', 'musicArtist'].map(entity =>
    itunes({ term, entity, limit: '12' })));
  return {
    albums: albums.filter(t => t.collectionId && t.collectionName).map(t => ({
      id: 'apple:' + t.collectionId, title: t.collectionName!, artist: t.artistName, thumbnail: artwork(t),
    })),
    artists: artists.filter(t => t.artistId && t.artistName).map(t => ({
      id: 'apple:' + t.artistId, name: t.artistName, thumbnail: artwork(t),
    })),
  };
}

export async function appleCollection(key: string, artist: boolean) {
  if (!/^apple:\d+$/.test(key)) return null;
  const items = await itunes({ id: key.slice(6), entity: 'song', limit: '200' });
  const info = items[0];
  if (!info) return null;
  const tracks = songs(items);
  const thumbnail = artwork(info) || tracks[0]?.thumbnail || '';
  return artist ? { name: info.artistName, thumbnail, songs: tracks, albums: [] }
    : { title: info.collectionName, artist: info.artistName, thumbnail, tracks };
}
