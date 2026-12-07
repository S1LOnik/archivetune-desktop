export type SettingsSurface = 'daily' | 'advanced';

export type SettingsGroupId =
  | 'daily_appearance'
  | 'daily_audio_sources'
  | 'daily_connect'
  | 'daily_updates'
  | 'adv_appearance'
  | 'adv_home'
  | 'adv_recommendations'
  | 'adv_dsp'
  | 'adv_eq'
  | 'adv_sources'
  | 'adv_lyrics'
  | 'adv_sponsorblock'
  | 'adv_cache'
  | 'adv_system'
  | 'adv_downloads';

export interface SettingsSearchItem {
  id: string;
  group: SettingsGroupId;
  surface: SettingsSurface;
  title: string;
  description: string;
  keywords: string[];
}

export const SETTINGS_SEARCH_REGISTRY: SettingsSearchItem[] = [
  // --- Daily Surface ---
  {
    id: 'theme',
    group: 'daily_appearance',
    surface: 'daily',
    title: 'Тема, масштаб и акцентный цвет',
    description: 'Тёмная, AMOLED, светлая тема, базовый цвет и цвета из обложки',
    keywords: ['тема', 'theme', 'dark', 'amoled', 'light', 'масштаб', 'scale', 'цвет', 'color', 'seed', 'обложка', 'оформление', 'appearance'],
  },
  {
    id: 'player_style',
    group: 'daily_appearance',
    surface: 'daily',
    title: 'Стиль полноэкранного плеера',
    description: 'Flamingo, V8 Immersive, V10 Expressive, BitChord, SimpMusic, SpatialFlow, TikTok, Classic',
    keywords: ['стиль плеера', 'player style', 'плеер', 'flamingo', 'bitchord', 'immersive', 'оформление', 'дизайн'],
  },
  {
    id: 'home_shortcut',
    group: 'daily_appearance',
    surface: 'daily',
    title: 'Настройка главной страницы',
    description: 'Быстрый переход к порядку и видимости секций главной',
    keywords: ['главная', 'home', 'секции', 'sections', 'настроить главную'],
  },
  {
    id: 'audio_device',
    group: 'daily_audio_sources',
    surface: 'daily',
    title: 'Устройство вывода звука',
    description: 'Выбор системного аудио-выхода и ЦАП',
    keywords: ['устройство', 'вывод', 'audio device', 'output', 'звук', 'цап', 'dac', 'динамики', 'наушники'],
  },
  {
    id: 'preferred_source',
    group: 'daily_audio_sources',
    surface: 'daily',
    title: 'Источники звука и качество',
    description: 'Авто, Spotify, Tidal FLAC, Qobuz Hi-Res, YouTube Music, Deezer, SoundCloud',
    keywords: ['источники', 'sources', 'tidal', 'qobuz', 'flac', 'hires', 'lossless', 'spotify', 'youtube', 'deezer', 'качество', 'quality'],
  },
  {
    id: 'crossfade_smart_dj',
    group: 'daily_audio_sources',
    surface: 'daily',
    title: 'Crossfade и Smart DJ Automix',
    description: 'Плавный переход между треками и умное сведение',
    keywords: ['smart dj', 'automix', 'кроссфейд', 'crossfade', 'переход', 'сведение', 'звук'],
  },
  {
    id: 'connect_hub',
    group: 'daily_connect',
    surface: 'daily',
    title: 'ArchiveTune Connect',
    description: 'Синхронизация устройств, Pairing PIN, QR-код и Handoff в 1 клик',
    keywords: ['connect', 'коннект', 'handoff', 'pin', 'qr', 'телефон', 'android', 'устройства', 'синхронизация', 'tailscale', 'lan'],
  },
  {
    id: 'desktop_updates',
    group: 'daily_updates',
    surface: 'daily',
    title: 'О приложении и обновления',
    description: 'Текущая версия, проверка релизов GitHub и установка обновлений',
    keywords: ['обновления', 'обновить', 'update', 'updates', 'версия', 'version', 'github', 'о приложении', 'about'],
  },

  // --- Advanced Section ---
  {
    id: 'adv_glass_visualizer',
    group: 'adv_appearance',
    surface: 'advanced',
    title: 'Матовое стекло, размытие и визуализатор',
    description: 'Эффект стекла, размытие обложки на фоне, спектр визуализатора',
    keywords: ['стекло', 'glass', 'blur', 'размытие', 'визуализатор', 'visualizer', 'спектр', 'фон', 'оформление'],
  },
  {
    id: 'adv_motion_presets',
    group: 'adv_appearance',
    surface: 'advanced',
    title: 'Анимации интерфейса и компактные списки',
    description: 'Пресеты пружин, проверка анимации, сокращение движения и плотность строк',
    keywords: ['анимации', 'animation', 'motion', 'пружина', 'reduced motion', 'меньше анимации', 'компактные', 'compact'],
  },
  {
    id: 'adv_home_sections',
    group: 'adv_home',
    surface: 'advanced',
    title: 'Главная: секции, порядок и плотность',
    description: 'Скрытие, порядок 11 секций главной и плотность карточек',
    keywords: ['главная', 'home', 'секции', 'sections', 'порядок', 'плотность', 'density', 'карточки'],
  },
  {
    id: 'adv_source_blend',
    group: 'adv_recommendations',
    surface: 'advanced',
    title: 'Рекомендации и баланс Spotify / YouTube',
    description: 'Соотношение источников, Миксы для вас и Быстрый набор',
    keywords: ['рекомендации', 'recommendations', 'mix', 'blend', 'spotify', 'youtube', 'миксы', 'быстрый набор', 'speed dial'],
  },
  {
    id: 'adv_dsp_automix',
    group: 'adv_dsp',
    surface: 'advanced',
    title: 'Тонкие параметры Smart DJ и DSP',
    description: 'Режим AutoMix, скорость, Pitch Shift, Bass Boost, Stereo Widener, нормализация, компрессор, пропуск тишины, предзагрузка',
    keywords: [
      'dsp', 'smart dj', 'automix', 'скорость', 'speed', 'tempo', 'pitch', 'тон',
      'bass', 'бас', 'stereo', 'widener', 'нормализация', 'normalization', 'dynaudnorm',
      'компрессор', 'compressor', 'громкость', 'exponential', 'тишина', 'silence',
      'gapless', 'авто-радио', 'prebuffer', 'предзагрузка',
    ],
  },
  {
    id: 'adv_eq',
    group: 'adv_eq',
    surface: 'advanced',
    title: '10-полосный параметрический эквалайзер (EQ)',
    description: 'Пресеты Harman Target, Bass Boost, Vocal, Rock и ручная настройка полос 31Hz–16kHz',
    keywords: ['эквалайзер', 'eq', 'equalizer', 'частоты', 'hz', 'khz', 'harman', 'пресет', 'bypass'],
  },
  {
    id: 'adv_source_routing',
    group: 'adv_sources',
    surface: 'advanced',
    title: 'Маршрутизация источников и синхронизация медиатеки',
    description: 'Порог схожести Smart Match, Universal Fallback, включение провайдеров и авто-синхронизация',
    keywords: ['маршрутизация', 'routing', 'fallback', 'порог', 'threshold', 'тосты', 'провайдеры', 'providers', 'синхронизация', 'sync', 'библиотека'],
  },
  {
    id: 'adv_lyrics_canvas',
    group: 'adv_lyrics',
    surface: 'advanced',
    title: 'Тексты песен, караоке и Motion Canvas',
    description: 'Word-by-Word караоке, транслитерация, авто-перевод, размер шрифта, сдвиг тайминга и AI-фильтр',
    keywords: ['текст', 'lyrics', 'караоке', 'karaoke', 'транслитерация', 'перевод', 'translate', 'canvas', 'видео', 'тайминг', 'offset', 'ai', 'шрифт'],
  },
  {
    id: 'adv_sponsorblock',
    group: 'adv_sponsorblock',
    surface: 'advanced',
    title: 'SponsorBlock (YouTube Music)',
    description: 'Автопропуск спонсорских вставок, интро, аутро и немузыкальных фрагментов',
    keywords: ['sponsorblock', 'спонсор', 'интро', 'аутро', 'реклама', 'youtube'],
  },
  {
    id: 'adv_cache',
    group: 'adv_cache',
    surface: 'advanced',
    title: 'Кэш прослушивания и хранилище',
    description: 'Лимит размера кэша (МБ), статистика и очистка кэша треков',
    keywords: ['кэш', 'cache', 'память', 'хранилище', 'storage', 'очистить', 'clear', 'размер'],
  },
  {
    id: 'adv_system_scrobble',
    group: 'adv_system',
    surface: 'advanced',
    title: 'Системная интеграция, скроблинг и Waybar',
    description: 'Трей, MPRIS2, Discord RPC, Local HTTP API :26538, GPU ускорение, Last.fm, ListenBrainz и Waybar JSON',
    keywords: [
      'система', 'system', 'трей', 'tray', 'mpris', 'discord', 'rpc',
      'http', 'api', '26538', 'gpu', 'ускорение', 'hardware acceleration',
      'last.fm', 'lastfm', 'listenbrainz', 'скробблинг', 'scrobble', 'waybar', 'hyprland',
    ],
  },
  {
    id: 'adv_downloads_backup',
    group: 'adv_downloads',
    surface: 'advanced',
    title: 'Загрузки, резервные копии и горячие клавиши',
    description: 'Формат FLAC/MP3/OPUS, вшивание тегов, экспорт/импорт бэкапа и шпаргалка клавиш',
    keywords: ['загрузки', 'download', 'flac', 'mp3', 'opus', 'теги', 'бэкап', 'backup', 'экспорт', 'импорт', 'горячие клавиши', 'shortcuts'],
  },
];

export const ADVANCED_GROUP_COUNT = new Set(
  SETTINGS_SEARCH_REGISTRY.filter((item) => item.surface === 'advanced').map((item) => item.group)
).size;

export const ADVANCED_ITEM_COUNT = SETTINGS_SEARCH_REGISTRY.filter(
  (item) => item.surface === 'advanced'
).length;

export interface SettingsSearchResult {
  query: string;
  isSearching: boolean;
  matchedIds: Set<string>;
  matchedGroups: Set<SettingsGroupId>;
  matchedAdvancedGroups: Set<SettingsGroupId>;
  totalMatches: number;
}

function normalizeText(value: string): string {
  return value.toLowerCase().replace(/ё/g, 'е').trim();
}

export function searchSettings(rawQuery: string): SettingsSearchResult {
  const normalized = normalizeText(rawQuery);
  if (!normalized) {
    return {
      query: '',
      isSearching: false,
      matchedIds: new Set(SETTINGS_SEARCH_REGISTRY.map((i) => i.id)),
      matchedGroups: new Set(SETTINGS_SEARCH_REGISTRY.map((i) => i.group)),
      matchedAdvancedGroups: new Set(),
      totalMatches: SETTINGS_SEARCH_REGISTRY.length,
    };
  }

  const tokens = normalized.split(/\s+/).filter(Boolean);
  const matchedIds = new Set<string>();
  const matchedGroups = new Set<SettingsGroupId>();
  const matchedAdvancedGroups = new Set<SettingsGroupId>();

  for (const item of SETTINGS_SEARCH_REGISTRY) {
    const haystack = normalizeText(
      `${item.title} ${item.description} ${item.keywords.join(' ')}`
    );
    const allMatch = tokens.every((token) => haystack.includes(token));
    if (allMatch) {
      matchedIds.add(item.id);
      matchedGroups.add(item.group);
      if (item.surface === 'advanced') {
        matchedAdvancedGroups.add(item.group);
      }
    }
  }

  return {
    query: normalized,
    isSearching: true,
    matchedIds,
    matchedGroups,
    matchedAdvancedGroups,
    totalMatches: matchedIds.size,
  };
}
