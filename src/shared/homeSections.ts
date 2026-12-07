export type HomeSectionId =
  | 'mixesForYou'
  | 'speedDial'
  | 'stations'
  | 'moodChips'
  | 'quickPicks'
  | 'ytmShelves'
  | 'mixes'
  | 'spotifyPlaylists'
  | 'spotifyTracks'
  | 'recent'
  | 'collection';

export type HomeDensity = 'standard' | 'compact' | 'gallery';

export interface HomeSectionMeta {
  id: HomeSectionId;
  label: string;
  sub: string;
  icon: string;
}

export interface HomeLayout {
  order: HomeSectionId[];
  hidden: HomeSectionId[];
  density: HomeDensity;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const HOME_LAYOUT_STORAGE_KEY = 'archivetune_home_layout_v1';
export const LEGACY_SHOW_MIXES_FOR_YOU_KEY = 'archivetune_show_mixes_for_you';
export const LEGACY_SHOW_SPEED_DIAL_KEY = 'archivetune_show_speed_dial';

export const HOME_SECTIONS: HomeSectionMeta[] = [
  { id: 'mixesForYou', label: 'Миксы для вас', sub: 'Mixes for you · 30/60/90', icon: 'auto_awesome' },
  { id: 'speedDial', label: 'Быстрый набор', sub: 'Speed dial', icon: 'bolt' },
  { id: 'stations', label: 'Станции и сервисы', sub: 'Quick stations banner', icon: 'hub' },
  { id: 'moodChips', label: 'Настроения', sub: 'Mood & activity chips', icon: 'mood' },
  { id: 'quickPicks', label: 'Быстрый выбор', sub: 'Quick picks', icon: 'flash_on' },
  { id: 'ytmShelves', label: 'YouTube Music', sub: 'Персональные полки', icon: 'smart_display' },
  { id: 'mixes', label: 'Миксы', sub: 'Персональные миксы', icon: 'queue_music' },
  { id: 'spotifyPlaylists', label: 'Spotify: плейлисты', sub: 'Daily mixes', icon: 'library_music' },
  { id: 'spotifyTracks', label: 'Spotify: треки', sub: 'Избранное и тренды', icon: 'trending_up' },
  { id: 'recent', label: 'Послушать ещё раз', sub: 'Recently played', icon: 'history' },
  { id: 'collection', label: 'Из коллекции', sub: 'Forgotten favorites', icon: 'favorite' },
];

export const HOME_SECTION_MAP: Record<HomeSectionId, HomeSectionMeta> = HOME_SECTIONS.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<HomeSectionId, HomeSectionMeta>
);

const VALID_SECTION_IDS = new Set<string>(HOME_SECTIONS.map((s) => s.id));
const VALID_DENSITIES = new Set<HomeDensity>(['standard', 'compact', 'gallery']);

export function isHomeSectionId(value: unknown): value is HomeSectionId {
  return typeof value === 'string' && VALID_SECTION_IDS.has(value);
}

export function isHomeDensity(value: unknown): value is HomeDensity {
  return typeof value === 'string' && VALID_DENSITIES.has(value as HomeDensity);
}

export function getDefaultHomeLayout(): HomeLayout {
  return {
    order: HOME_SECTIONS.map((s) => s.id),
    hidden: [],
    density: 'standard',
  };
}

export function sanitizeHomeLayout(raw: unknown): HomeLayout {
  const defaults = getDefaultHomeLayout();
  if (!raw || typeof raw !== 'object') {
    return defaults;
  }

  const record = raw as Record<string, unknown>;
  const seenOrder = new Set<HomeSectionId>();
  const order: HomeSectionId[] = [];

  if (Array.isArray(record.order)) {
    for (const item of record.order) {
      if (isHomeSectionId(item) && !seenOrder.has(item)) {
        seenOrder.add(item);
        order.push(item);
      }
    }
  }

  for (const id of defaults.order) {
    if (!seenOrder.has(id)) {
      seenOrder.add(id);
      order.push(id);
    }
  }

  const seenHidden = new Set<HomeSectionId>();
  const hidden: HomeSectionId[] = [];
  if (Array.isArray(record.hidden)) {
    for (const item of record.hidden) {
      if (isHomeSectionId(item) && !seenHidden.has(item)) {
        seenHidden.add(item);
        hidden.push(item);
      }
    }
  }

  const density: HomeDensity = isHomeDensity(record.density) ? record.density : 'standard';

  return { order, hidden, density };
}

function resolveStorage(storage?: StorageLike | null): StorageLike | null {
  if (storage !== undefined) return storage;
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadHomeLayout(storage?: StorageLike | null): HomeLayout {
  const store = resolveStorage(storage);
  if (!store) return getDefaultHomeLayout();

  try {
    const raw = store.getItem(HOME_LAYOUT_STORAGE_KEY);
    if (raw !== null) {
      return sanitizeHomeLayout(JSON.parse(raw));
    }

    const defaults = getDefaultHomeLayout();
    const hidden: HomeSectionId[] = [];
    if (store.getItem(LEGACY_SHOW_MIXES_FOR_YOU_KEY) === 'false') {
      hidden.push('mixesForYou');
    }
    if (store.getItem(LEGACY_SHOW_SPEED_DIAL_KEY) === 'false') {
      hidden.push('speedDial');
    }
    return { ...defaults, hidden };
  } catch {
    return getDefaultHomeLayout();
  }
}

export function saveHomeLayout(layout: HomeLayout, storage?: StorageLike | null): HomeLayout {
  const sanitized = sanitizeHomeLayout(layout);
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(HOME_LAYOUT_STORAGE_KEY, JSON.stringify(sanitized));
      store.setItem(LEGACY_SHOW_MIXES_FOR_YOU_KEY, String(!sanitized.hidden.includes('mixesForYou')));
      store.setItem(LEGACY_SHOW_SPEED_DIAL_KEY, String(!sanitized.hidden.includes('speedDial')));
    } catch {
      /* ignore storage quota/sandbox errors */
    }
  }
  return sanitized;
}

export function toggleHomeSectionLayout(layout: HomeLayout, id: HomeSectionId): HomeLayout {
  if (!isHomeSectionId(id)) return layout;
  const hidden = layout.hidden.includes(id)
    ? layout.hidden.filter((item) => item !== id)
    : [...layout.hidden, id];
  return { ...layout, hidden };
}

export function setHomeSectionVisibility(
  layout: HomeLayout,
  id: HomeSectionId,
  visible: boolean
): HomeLayout {
  if (!isHomeSectionId(id)) return layout;
  const isCurrentlyHidden = layout.hidden.includes(id);
  if (visible && !isCurrentlyHidden) return layout;
  if (!visible && isCurrentlyHidden) return layout;
  return toggleHomeSectionLayout(layout, id);
}

export function moveHomeSectionLayout(
  layout: HomeLayout,
  id: HomeSectionId,
  delta: number
): HomeLayout {
  const index = layout.order.indexOf(id);
  if (index === -1 || delta === 0) return layout;
  const step = delta < 0 ? -1 : 1;
  const targetIndex = index + step;
  if (targetIndex < 0 || targetIndex >= layout.order.length) return layout;

  const order = [...layout.order];
  const [moved] = order.splice(index, 1);
  order.splice(targetIndex, 0, moved);
  return { ...layout, order };
}

export function reorderHomeLayout(layout: HomeLayout, ids: HomeSectionId[]): HomeLayout {
  return sanitizeHomeLayout({ ...layout, order: ids });
}

export function setHomeDensityLayout(layout: HomeLayout, density: HomeDensity): HomeLayout {
  if (!isHomeDensity(density)) return layout;
  return { ...layout, density };
}
