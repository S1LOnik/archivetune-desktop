export const musicSources = [
  { id: 'apple', label: 'Apple Music', credential: 'Music User Token (optional)' },
  { id: 'yandex', label: 'Yandex Music', credential: 'OAuth token' },
  { id: 'vk', label: 'VK Music', credential: 'Audio access token' },
  { id: 'zvuk', label: 'Zvuk', credential: 'X-Auth-Token' },
] as const;

export type MusicSource = typeof musicSources[number]['id'];
export const musicIds = musicSources.map(source => source.id);
export const isMusicSource = (id: string): id is MusicSource => musicSources.some(source => source.id === id);
export type MusicStatus = {
  configured: Record<MusicSource, boolean>;
  storefront: string;
  persistent: boolean;
};

export function available(id: string, status?: MusicStatus) {
  return !isMusicSource(id) || id === 'apple' || Boolean(status?.configured[id]);
}

export const defaultSourceOrder = [
  'spotify', 'youtube', 'soundcloud', 'qobuz', 'tidal', 'deezer', 'jiosaavn',
  'yandex', 'vk', 'zvuk', 'apple',
] as const;
