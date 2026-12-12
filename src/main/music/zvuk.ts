import { credential } from './accounts';
import { httpsUrl, request, type Adapter, type Song } from './http';

interface Track {
  id: string; title: string; duration: number; artists: { title: string }[];
  release?: { title: string; image?: { src: string } };
}
const fields = 'id title duration artists { title } release { title image { src } }';

async function graphql<T>(query: string, variables: object, signal?: AbortSignal) {
  const token = credential('zvuk');
  if (!token) return;
  const response = await request<{ data: T }>('https://zvuk.com/api/v1/graphql', signal, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-auth-token': token },
    body: JSON.stringify({ query, variables }),
  });
  return response?.data;
}

function songs(items?: Track[]): Song[] {
  if (!Array.isArray(items)) return [];
  return items.filter(t => t.id && t.title && Array.isArray(t.artists)).map(t => ({
    id: 'zvuk:' + t.id, externalId: String(t.id), source: 'zvuk', title: t.title,
    artist: t.artists.map(a => a.title).join(', '), duration: t.duration,
    album: t.release?.title, thumbnail: httpsUrl(t.release?.image?.src?.replace('{size}', '1000x1000')),
    qualityLabel: 'Zvuk',
  }));
}

export const zvuk: Adapter = {
  async search(query, limit, signal) {
    const result = await graphql<{ search: { tracks: { items: Track[] } } }>(
      `query search($query: String, $limit: Int) {
        search(query: $query) { tracks(limit: $limit) { items { ${fields} } } }
      }`, { query, limit }, signal);
    return songs(result?.search?.tracks?.items);
  },
  async lookup(id, signal) {
    if (!/^\d+$/.test(id)) return null;
    const result = await graphql<{ getTracks: Track[] }>(
      `query getTracks($ids: [ID!]!) { getTracks(ids: $ids) { ${fields} } }`, { ids: [id] }, signal);
    return songs(result?.getTracks).find(t => t.externalId === id) ?? null;
  },
  async stream(song, signal) {
    const result = await graphql<{ mediaContents: { stream: { flac?: string; high?: string } }[] }>(
      'query getStream($ids: [ID!]!) { mediaContents(ids: $ids) { ... on Track { stream { flac high } } } }',
      { ids: [song.externalId] }, signal);
    const stream = result?.mediaContents?.[0]?.stream;
    const flac = httpsUrl(stream?.flac);
    const url = flac || httpsUrl(stream?.high);
    return url ? { url, codec: flac ? 'flac' : 'mp3', lossless: !!flac,
      qualityLabel: flac ? 'Zvuk FLAC' : 'Zvuk HQ' } : null;
  },
};
