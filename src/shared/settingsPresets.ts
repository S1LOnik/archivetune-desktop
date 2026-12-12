import type { HomeDensity, HomeSectionId } from './homeSections';

export type SettingsPresetId = 'minimal' | 'balanced' | 'max';
export type ActiveSettingsPresetId = SettingsPresetId | 'custom';

export type PresetPlayerStyle =
  | 'flamingo'
  | 'v8_immersive'
  | 'v10_expressive'
  | 'bitchord'
  | 'simpmusic'
  | 'spatialflow'
  | 'tiktok'
  | 'classic';

export type PresetMotionId = 'balanced' | 'snappy' | 'bouncy' | 'smooth';
export type PresetGlassEffect = 'off' | 'soft' | 'full';
export type PresetAutomixMode = 'auto' | 'dj_blend' | 'filter_ride' | 'equal_power' | 'gapless';

export interface SettingsPresetValues {
  playerStyle: PresetPlayerStyle;
  interfaceMotionPreset: PresetMotionId;
  reduceInterfaceMotion: boolean;
  glassEffect: PresetGlassEffect;
  ambientBackgroundBlur: boolean;
  compactTrackRows: boolean;
  visualizerEnabled: boolean;
  smartDjAutomix: boolean;
  crossfade: number;
  automixMode: PresetAutomixMode;
  gaplessAlbum: boolean;
  normalization: boolean;
  prebufferNextTrack: boolean;
  autoRadioOnQueueEnd: boolean;
  eqEnabled: boolean;
  canvasEnabled: boolean;
  homeDensity: HomeDensity;
  homeHidden: HomeSectionId[];
}

export interface SettingsPresetDefinition {
  id: SettingsPresetId;
  label: string;
  subtitle: string;
  badge: string;
  values: SettingsPresetValues;
}

export interface SettingsPresetSnapshot {
  playerStyle: string;
  interfaceMotionPreset: string;
  reduceInterfaceMotion: boolean;
  glassEffect: string;
  ambientBackgroundBlur: boolean;
  compactTrackRows: boolean;
  visualizerEnabled: boolean;
  smartDjAutomix: boolean;
  crossfade: number;
  automixMode: string;
  gaplessAlbum: boolean;
  normalization: boolean;
  prebufferNextTrack: boolean;
  autoRadioOnQueueEnd: boolean;
  eqEnabled: boolean;
  canvasEnabled: boolean;
  homeDensity: HomeDensity;
  homeHidden: HomeSectionId[];
}

export const SETTINGS_PRESETS: SettingsPresetDefinition[] = [
  {
    id: 'minimal',
    label: 'Minimal',
    subtitle: 'Lightweight UI without extra visual effects or sections',
    badge: 'Fast & clean',
    values: {
      playerStyle: 'bitchord',
      interfaceMotionPreset: 'smooth',
      reduceInterfaceMotion: true,
      glassEffect: 'off',
      ambientBackgroundBlur: false,
      compactTrackRows: true,
      visualizerEnabled: false,
      smartDjAutomix: false,
      crossfade: 0,
      automixMode: 'gapless',
      gaplessAlbum: true,
      normalization: false,
      prebufferNextTrack: false,
      autoRadioOnQueueEnd: false,
      eqEnabled: false,
      canvasEnabled: false,
      homeDensity: 'compact',
      homeHidden: [
        'mixesForYou',
        'speedDial',
        'stations',
        'moodChips',
        'ytmShelves',
        'mixes',
        'spotifyPlaylists',
        'spotifyTracks',
        'collection',
      ],
    },
  },
  {
    id: 'balanced',
    label: 'Balanced',
    subtitle: 'Optimal smoothness, Smart DJ, and all Home sections',
    badge: 'Default',
    values: {
      playerStyle: 'flamingo',
      interfaceMotionPreset: 'balanced',
      reduceInterfaceMotion: false,
      glassEffect: 'soft',
      ambientBackgroundBlur: true,
      compactTrackRows: false,
      visualizerEnabled: true,
      smartDjAutomix: true,
      crossfade: 6,
      automixMode: 'auto',
      gaplessAlbum: true,
      normalization: false,
      prebufferNextTrack: true,
      autoRadioOnQueueEnd: true,
      eqEnabled: false,
      canvasEnabled: true,
      homeDensity: 'standard',
      homeHidden: [],
    },
  },
  {
    id: 'max',
    label: 'Max Features',
    subtitle: 'Motion Canvas, full frosted glass, DJ Blend, and EQ',
    badge: 'All-in',
    values: {
      playerStyle: 'v8_immersive',
      interfaceMotionPreset: 'bouncy',
      reduceInterfaceMotion: false,
      glassEffect: 'full',
      ambientBackgroundBlur: true,
      compactTrackRows: false,
      visualizerEnabled: true,
      smartDjAutomix: true,
      crossfade: 6,
      automixMode: 'dj_blend',
      gaplessAlbum: true,
      normalization: true,
      prebufferNextTrack: true,
      autoRadioOnQueueEnd: true,
      eqEnabled: true,
      canvasEnabled: true,
      homeDensity: 'gallery',
      homeHidden: [],
    },
  },
];

function sameHiddenSections(a: HomeSectionId[], b: HomeSectionId[]): boolean {
  const setA = new Set(a);
  const setB = new Set(b);
  if (setA.size !== setB.size) return false;
  for (const item of setA) {
    if (!setB.has(item)) return false;
  }
  return true;
}

export function getSettingsPresetById(id: SettingsPresetId): SettingsPresetDefinition {
  return SETTINGS_PRESETS.find((p) => p.id === id) ?? SETTINGS_PRESETS[1];
}

export function detectActiveSettingsPreset(snapshot: SettingsPresetSnapshot): ActiveSettingsPresetId {
  for (const preset of SETTINGS_PRESETS) {
    const v = preset.values;
    const matches =
      snapshot.playerStyle === v.playerStyle &&
      snapshot.interfaceMotionPreset === v.interfaceMotionPreset &&
      snapshot.reduceInterfaceMotion === v.reduceInterfaceMotion &&
      snapshot.glassEffect === v.glassEffect &&
      snapshot.ambientBackgroundBlur === v.ambientBackgroundBlur &&
      snapshot.compactTrackRows === v.compactTrackRows &&
      snapshot.visualizerEnabled === v.visualizerEnabled &&
      snapshot.smartDjAutomix === v.smartDjAutomix &&
      snapshot.crossfade === v.crossfade &&
      snapshot.automixMode === v.automixMode &&
      snapshot.gaplessAlbum === v.gaplessAlbum &&
      snapshot.normalization === v.normalization &&
      snapshot.prebufferNextTrack === v.prebufferNextTrack &&
      snapshot.autoRadioOnQueueEnd === v.autoRadioOnQueueEnd &&
      snapshot.eqEnabled === v.eqEnabled &&
      snapshot.canvasEnabled === v.canvasEnabled &&
      snapshot.homeDensity === v.homeDensity &&
      sameHiddenSections(snapshot.homeHidden, v.homeHidden);

    if (matches) return preset.id;
  }
  return 'custom';
}

export interface PlaybackSettings {
  audioQualityMode: import('./smartAutoQuality').QualityMode;
  autoUpgradeLossless: boolean;
  prebufferNextTrack: boolean;
  smartDjAutomix: boolean;
  automixMode: PresetAutomixMode;
  gaplessAlbum: boolean;
  crossfade: number;
}

const adaptive: PlaybackSettings = {
  audioQualityMode: 'auto', autoUpgradeLossless: false, prebufferNextTrack: true,
  smartDjAutomix: true, automixMode: 'auto', gaplessAlbum: true, crossfade: 6,
};
const uninterrupted: PlaybackSettings = {
  ...adaptive, smartDjAutomix: false, automixMode: 'gapless', crossfade: 0,
};

export const PLAYBACK_PRESETS = [
  { label: 'Smart Auto', hint: 'Adaptive streaming and automatic transitions', values: adaptive },
  { label: 'Audiophile', hint: 'Maximum quality, lossless upgrades and gapless playback',
    values: { ...uninterrupted, audioQualityMode: 'max', autoUpgradeLossless: true } },
  { label: 'Data Saver', hint: 'Low bitrate without next-track prebuffering',
    values: { ...uninterrupted, audioQualityMode: 'saver', prebufferNextTrack: false } },
  { label: 'DJ Mix', hint: 'Adaptive streaming with an eight-second DJ blend',
    values: { ...adaptive, automixMode: 'dj_blend', gaplessAlbum: false, crossfade: 8 } },
] as const satisfies readonly { label: string; hint: string; values: PlaybackSettings }[];

export type PlaybackPreset = typeof PLAYBACK_PRESETS[number]['label'];

export function playbackPresetPatch(label: PlaybackPreset): PlaybackSettings {
  return { ...PLAYBACK_PRESETS.find(p => p.label === label)!.values };
}

export function detectPlaybackPreset(settings: PlaybackSettings): PlaybackPreset | 'Custom' {
  const keys = Object.keys(adaptive) as (keyof PlaybackSettings)[];
  return PLAYBACK_PRESETS.find(p => keys.every(key => p.values[key] === settings[key]))?.label ?? 'Custom';
}
