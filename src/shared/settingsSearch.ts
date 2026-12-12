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
    title: 'Theme, Scale & Accent Color',
    description: 'Dark, AMOLED, or Light theme, seed color, and dynamic cover-art colors',
    keywords: ['theme', 'dark', 'amoled', 'light', 'scale', 'ui scale', 'color', 'seed', 'cover', 'artwork', 'appearance'],
  },
  {
    id: 'player_style',
    group: 'daily_appearance',
    surface: 'daily',
    title: 'Full-Screen Player Style',
    description: 'Flamingo, V8 Immersive, V10 Expressive, BitChord, SimpMusic, SpatialFlow, TikTok, Classic',
    keywords: ['player style', 'player', 'fullscreen', 'flamingo', 'bitchord', 'immersive', 'expressive', 'appearance', 'layout'],
  },
  {
    id: 'home_shortcut',
    group: 'daily_appearance',
    surface: 'daily',
    title: 'Customize Home Page',
    description: 'Jump to section visibility and ordering on the Home screen',
    keywords: ['home', 'sections', 'customize home', 'layout', 'order'],
  },
  {
    id: 'audio_device',
    group: 'daily_audio_sources',
    surface: 'daily',
    title: 'Audio Output Device',
    description: 'Select system audio output and external DAC',
    keywords: ['device', 'output', 'audio device', 'sound', 'dac', 'speakers', 'headphones'],
  },
  {
    id: 'preferred_source',
    group: 'daily_audio_sources',
    surface: 'daily',
    title: 'Audio Sources & Quality',
    description: 'Auto, Spotify, Tidal FLAC, Qobuz Hi-Res, YouTube Music, Deezer, SoundCloud',
    keywords: ['accounts', 'apple music', 'yandex music', 'vk music', 'zvuk', 'storefront', 'token', 'sources', 'preferred source', 'tidal', 'qobuz', 'flac', 'hires', 'lossless', 'spotify', 'youtube', 'deezer', 'soundcloud', 'quality'],
  },
  {
    id: 'crossfade_smart_dj',
    group: 'daily_audio_sources',
    surface: 'daily',
    title: 'Crossfade & Smart DJ Automix',
    description: 'Smooth track transitions and beat-matched mixing',
    keywords: ['smart dj', 'automix', 'crossfade', 'transition', 'mix', 'audio'],
  },
  {
    id: 'smart_dj_background',
    group: 'daily_audio_sources',
    surface: 'daily',
    title: 'Smart DJ Background Analysis',
    description: 'Prepare BPM, musical key, and transition cues for saved and cached tracks',
    keywords: ['smart dj', 'background', 'analysis', 'bpm', 'camelot', 'cue', 'cached', 'downloads'],
  },
  {
    id: 'connect_hub',
    group: 'daily_connect',
    surface: 'daily',
    title: 'ArchiveTune Connect',
    description: 'Device sync, Pairing PIN, QR code, and one-click Handoff',
    keywords: ['connect', 'handoff', 'pin', 'qr', 'phone', 'android', 'devices', 'sync', 'tailscale', 'lan'],
  },
  {
    id: 'desktop_updates',
    group: 'daily_updates',
    surface: 'daily',
    title: 'About & Updates',
    description: 'Current version, GitHub release checks, and update installation',
    keywords: ['update', 'updates', 'version', 'github', 'about', 'release'],
  },

  // --- Advanced Section ---
  {
    id: 'adv_glass_visualizer',
    group: 'adv_appearance',
    surface: 'advanced',
    title: 'Frosted Glass, Blur & Visualizer',
    description: 'Glassmorphism opacity, cover blur intensity, and live spectrum visualizer',
    keywords: ['glass', 'blur', 'backdrop', 'visualizer', 'spectrum', 'background', 'appearance'],
  },
  {
    id: 'adv_motion_presets',
    group: 'adv_appearance',
    surface: 'advanced',
    title: 'Interface Motion & Compact Lists',
    description: 'Spring presets, motion lab preview, reduced motion, and row density',
    keywords: ['animation', 'motion', 'spring', 'reduced motion', 'compact', 'density', 'lists'],
  },
  {
    id: 'adv_home_sections',
    group: 'adv_home',
    surface: 'advanced',
    title: 'Home: Sections, Order & Density',
    description: 'Show/hide and reorder all 11 Home sections, and adjust card density',
    keywords: ['home', 'sections', 'order', 'density', 'cards', 'layout'],
  },
  {
    id: 'adv_source_blend',
    group: 'adv_recommendations',
    surface: 'advanced',
    title: 'Recommendations & Spotify / YouTube Blend',
    description: 'Source blend ratio, Mixes for You, and Speed Dial customization',
    keywords: ['recommendations', 'mix', 'blend', 'spotify', 'youtube', 'mixes', 'speed dial'],
  },
  {
    id: 'adv_dsp_automix',
    group: 'adv_dsp',
    surface: 'advanced',
    title: 'Smart DJ & DSP Fine-Tuning',
    description: 'AutoMix mode, playback speed, Pitch Shift, Bass Boost, Stereo Widener, normalization, compressor, silence skip, prebuffering',
    keywords: [
      'dsp', 'smart dj', 'automix', 'speed', 'tempo', 'pitch', 'tone',
      'bass', 'stereo', 'widener', 'normalization', 'dynaudnorm',
      'compressor', 'volume', 'exponential', 'silence',
      'gapless', 'auto radio', 'prebuffer',
    ],
  },
  {
    id: 'adv_eq',
    group: 'adv_eq',
    surface: 'advanced',
    title: '10-Band Parametric Equalizer (EQ)',
    description: 'Harman Target, Bass Boost, Vocal, Rock presets and manual 31Hz–16kHz bands',
    keywords: ['equalizer', 'eq', 'frequencies', 'hz', 'khz', 'harman', 'preset', 'bypass'],
  },
  {
    id: 'adv_source_routing',
    group: 'adv_sources',
    surface: 'advanced',
    title: 'Source Routing & Library Sync',
    description: 'Smart Match similarity threshold, Universal Fallback, provider toggles, and auto-sync',
    keywords: ['routing', 'fallback', 'threshold', 'match', 'toasts', 'providers', 'sync', 'library'],
  },
  {
    id: 'adv_lyrics_canvas',
    group: 'adv_lyrics',
    surface: 'advanced',
    title: 'Lyrics, Karaoke & Motion Canvas',
    description: 'Word-by-Word karaoke, audio-guided lyrics alignment (Rust), transliteration, auto-translate, font size, timing offset, and AI video filter',
    keywords: ['lyrics', 'karaoke', 'transliteration', 'romanize', 'translate', 'canvas', 'video', 'timing', 'offset', 'tempo', 'sped up', 'slowed', 'rust', 'alignment', 'ai', 'font', 'github', 'archive', 'database', 'import', 'export', 'jsonl'],
  },
  {
    id: 'adv_sponsorblock',
    group: 'adv_sponsorblock',
    surface: 'advanced',
    title: 'SponsorBlock (YouTube Music)',
    description: 'Auto-skip sponsor segments, intros, outros, and non-music sections',
    keywords: ['sponsorblock', 'sponsor', 'intro', 'outro', 'ads', 'youtube', 'skip'],
  },
  {
    id: 'adv_cache',
    group: 'adv_cache',
    surface: 'advanced',
    title: 'Playback Cache & Storage',
    description: 'Cache size limit (MB), cache statistics, and clearing cached tracks',
    keywords: ['cache', 'memory', 'storage', 'clear', 'size', 'disk'],
  },
  {
    id: 'adv_system_scrobble',
    group: 'adv_system',
    surface: 'advanced',
    title: 'System Integration, Scrobbling & Waybar',
    description: 'System tray, MPRIS2, Discord RPC, Local HTTP API :26538, GPU acceleration, Last.fm, ListenBrainz, and Waybar JSON',
    keywords: [
      'system', 'tray', 'mpris', 'discord', 'rpc',
      'http', 'api', '26538', 'gpu', 'hardware acceleration',
      'last.fm', 'lastfm', 'listenbrainz', 'scrobble', 'scrobbling', 'waybar', 'hyprland',
    ],
  },
  {
    id: 'adv_downloads_backup',
    group: 'adv_downloads',
    surface: 'advanced',
    title: 'Downloads, Backups & Shortcuts',
    description: 'FLAC/MP3/OPUS output format, tag embedding, backup export/import, and keyboard shortcuts',
    keywords: ['downloads', 'download', 'flac', 'mp3', 'opus', 'tags', 'backup', 'export', 'import', 'shortcuts', 'hotkeys'],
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
  return value.toLowerCase().trim();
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
