import SmartAutoQualitySetting from '../components/SmartAutoQualitySetting';
import MusicAccounts, { useMusicStatus } from '../components/MusicAccounts';
import { available, musicIds, musicSources } from '../../shared/musicSources';
import { PLAYER_STYLES } from '../../shared/playerStyles';
import { INTERFACE_LOCALE } from '../lib/interfaceText';
import { useShallow } from 'zustand/react/shallow';
import CacheSettings from '../components/CacheSettings';
import DesktopUpdates from '../components/DesktopUpdates';
import HomeSectionsEditor from '../components/HomeSectionsEditor';
import LyricsArchiveSettings from '../components/LyricsArchiveSettings';
import SmartDjBackgroundSetting from '../components/SmartDjBackgroundSetting';
import StyledSelect from '../components/StyledSelect';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion } from 'framer-motion';
import { INTERFACE_MOTION_PRESETS, useInterfaceMotion } from '../lib/useInterfaceMotion';
import {
  Palette,
  Radio,
  Sliders,
  Sparkles,
  Monitor,
  Shield,
  Volume2,
  Download,
  HardDriveDownload,
  Activity,
  PlugZap,
  Check,
  Wifi,
  RefreshCw,
  Copy,
  Trash2,
  Smartphone,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  Search,
  X,
  Home,
  Layers,
  Keyboard,
  RotateCcw,
} from 'lucide-react';
import {
  DEFAULT_GLOBAL_HOTKEYS,
  DEFAULT_LOCAL_HOTKEYS,
  HOTKEY_DEFINITIONS,
  eventToCombo,
  findHotkeyConflicts,
  formatHotkey,
  mergeGlobalHotkeys,
  mergeLocalHotkeys,
  type GlobalHotkeyAction,
  type HotkeyAction,
  type LocalHotkeyAction,
} from '../../shared/hotkeys';
import { useNavigate } from 'react-router-dom';
import {
  useUIStore,
  usePlayerStore,
  useAccountsStore,
  PlayerStyleId,
  AutomixMode,
  AudioSourceId,
} from '../store';
import { useConnectStore } from '../store/connectStore';
import { usePlayer } from '../lib/usePlayer';
import QrCodeSvg from '../components/QrCodeSvg';
import {
  PLAYBACK_PRESETS, detectPlaybackPreset, playbackPresetPatch, type PlaybackPreset,
  SETTINGS_PRESETS,
  SettingsPresetId,
  detectActiveSettingsPreset,
  getSettingsPresetById,
} from '../../shared/settingsPresets';
import {
  ADVANCED_GROUP_COUNT,
  ADVANCED_ITEM_COUNT,
  SETTINGS_SEARCH_REGISTRY, searchSettings,
} from '../../shared/settingsSearch';

const EQ_LABELS = ['31Hz', '62Hz', '125Hz', '250Hz', '500Hz', '1kHz', '2kHz', '4kHz', '8kHz', '16kHz'];
const EQ_PRESET_MAP: Record<string, number[]> = {
  Flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  'Harman Target': [4, 3.5, 2, 0, -1, 0, 2, 3.5, 3, 2],
  'Bass Boost': [6, 5, 4, 2, 0, 0, 0, 1, 2, 2],
  Vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  Electronic: [5, 4, 1, 0, -2, 1, 1, 3, 4, 5],
  Rock: [4.5, 3, 1.5, -1, -1.5, 1, 3, 4, 4.5, 4],
  Acoustic: [3, 3, 2, 1, 2, 2, 3, 3, 2, 2],
};

const settingsById = new Map(SETTINGS_SEARCH_REGISTRY.map(item => [item.id, item]));

const SEED_COLORS = [
  { name: 'Lavender', hex: '#cbb9f5' },
  { name: 'Sakura Pink', hex: '#f0b8c6' },
  { name: 'Ocean Cyan', hex: '#a6e3e9' },
  { name: 'Mint Green', hex: '#a8e6cf' },
  { name: 'Amber Gold', hex: '#ffd3b6' },
  { name: 'Ruby Red', hex: '#ffaaa5' },
  { name: 'Violet Dark', hex: '#a29bfe' },
  { name: 'Sky Blue', hex: '#74b9ff' },
];

const AUTOMIX_MODES: Array<{ id: AutomixMode; label: string; desc: string }> = [
  { id: 'auto', label: 'Smart Auto', desc: 'BPM/Intro-Outro analysis (automatic transition matching)' },
  { id: 'dj_blend', label: 'DJ Equal-Power + Filter', desc: 'Smooth crossfade with low-pass filter' },
  { id: 'filter_ride', label: 'Filter Ride', desc: 'Gentle bass cut on outgoing track' },
  { id: 'equal_power', label: 'Equal-Power Fade', desc: 'Even S-curve crossfade' },
  { id: 'gapless', label: 'Pure Gapless', desc: 'No overlap, zero gap' },
];

const SPONSORBLOCK_CATEGORIES = [
  { id: 'sponsor', label: 'Sponsors' },
  { id: 'intro', label: 'Intro / Intermission' },
  { id: 'outro', label: 'Outro / Credits' },
  { id: 'music_offtopic', label: 'Non-music segments' },
  { id: 'selfpromo', label: 'Self-promotion' },
  { id: 'interaction', label: 'Subscribe reminders' },
];

export default function SettingsPage() {
  const { status: musicStatus } = useMusicStatus();
  const navigate = useNavigate();
  const { reducedMotion, presetId, panelTransition } = useInterfaceMotion();
  const [previewAtEnd, setPreviewAtEnd] = useState(false);
  const homeSectionRef = useRef<HTMLElement | null>(null);

  const {
    theme,
    setTheme,
    seedColor,
    setSeedColor,
    themeColorSource,
    setThemeColorSource,
    wallpaperPaletteSource,
    uiScale,
    setUiScale,
    playerStyle,
    setPlayerStyle,
    ambientBackgroundBlur,
    reduceInterfaceMotion,
    compactTrackRows,
    glassEffect,
    setAppearance,
    visualizerEnabled,
    visualizerStyle,
    setVisualizer,
    closeToTray,
    waybarExport,
    setWaybarExport,
    spotifyRatio,
    setSpotifyRatio,
    showMixesForYou,
    setShowMixesForYou,
    showSpeedDial,
    setShowSpeedDial,
    homeLayout,
    setHomeLayout,
    mprisEnabled,
    discordRpc,
    localApiEnabled,
    hardwareAcceleration,
    lastfmApiKey,
    lastfmSecret,
    lastfmSessionKey,
    listenBrainzEnabled,
    listenBrainzToken,
    showSmartSwitchToasts,
    downloadFormat,
    embedMetadataAndLyrics,
    setDesktopSetting,
    pushToast,
  } = useUIStore();

  const [advancedExpanded, setAdvancedExpanded] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [waybarPath, setWaybarPath] = useState('$XDG_RUNTIME_DIR/archivetune/waybar.json');

  useEffect(() => {
    window.electronAPI?.desktop?.getWaybarPath?.().then((p) => {
      if (p) setWaybarPath(p);
    }).catch(() => {});
  }, []);

  const {
    normalization,
    replayGainMode,
    targetLoudnessLufs,
    replayGainPreampDb,
    replayGainFallbackGainDb,
    replayGainPreventClipping,
    dynamicNormalization,
    keyboardShortcutsEnabled,
    localHotkeys: rawLocalHotkeys,
    globalHotkeys: rawGlobalHotkeys,
    audioCompressor,
    exponentialVolume,
    pitchSemitones,
    bassBoost,
    stereoWidener,
    silenceSkip,
    audioQualityMode,
    audioDevice,
    speed,
    crossfade,
    smartDjAutomix,
    autoRadioOnQueueEnd,
    prebufferNextTrack,
    automixMode,
    gaplessAlbum,
    preferredAudioSource,
    enabledSources,
    universalFallback,
    autoUpgradeLossless,
    eqEnabled,
    eqPreset,
    eqBands,
    canvasEnabled,
    lyricsOffset,
    lyricsFontSize,
    lyricsWordByWord,
    lyricsRomanize,
    lyricsTranslate,
    lyricsTranslateLang,
    lyricsAudioAlignEnabled,
    sponsorBlockEnabled,
    sponsorBlockCategories,
    aiContentFilter,
    setDspOption,
    setCrossfade,
    setSmartDjAutomix,
    setAutomixMode,
    setGaplessAlbum,
    setEqualizerState,
    setPreferredAudioSource,
    toggleSourceEnabled,
    setUniversalFallback,
    setAutoUpgradeLossless,
    setCanvasEnabled,
    setLyricsSettings,
  } = usePlayerStore(useShallow((state) => ({
    normalization: state.normalization,
    replayGainMode: state.replayGainMode,
    targetLoudnessLufs: state.targetLoudnessLufs,
    replayGainPreampDb: state.replayGainPreampDb,
    replayGainFallbackGainDb: state.replayGainFallbackGainDb,
    replayGainPreventClipping: state.replayGainPreventClipping,
    dynamicNormalization: state.dynamicNormalization,
    keyboardShortcutsEnabled: state.keyboardShortcutsEnabled,
    localHotkeys: state.localHotkeys,
    globalHotkeys: state.globalHotkeys,
    audioCompressor: state.audioCompressor,
    exponentialVolume: state.exponentialVolume,
    pitchSemitones: state.pitchSemitones,
    bassBoost: state.bassBoost,
    stereoWidener: state.stereoWidener,
    silenceSkip: state.silenceSkip,
    audioQualityMode: state.audioQualityMode,
    audioDevice: state.audioDevice,
    speed: state.speed,
    crossfade: state.crossfade,
    smartDjAutomix: state.smartDjAutomix,
    autoRadioOnQueueEnd: state.autoRadioOnQueueEnd,
    prebufferNextTrack: state.prebufferNextTrack,
    automixMode: state.automixMode,
    gaplessAlbum: state.gaplessAlbum,
    preferredAudioSource: state.preferredAudioSource,
    enabledSources: state.enabledSources,
    universalFallback: state.universalFallback,
    autoUpgradeLossless: state.autoUpgradeLossless,
    eqEnabled: state.eqEnabled,
    eqPreset: state.eqPreset,
    eqBands: state.eqBands,
    canvasEnabled: state.canvasEnabled,
    lyricsOffset: state.lyricsOffset,
    lyricsFontSize: state.lyricsFontSize,
    lyricsWordByWord: state.lyricsWordByWord,
    lyricsRomanize: state.lyricsRomanize,
    lyricsTranslate: state.lyricsTranslate,
    lyricsTranslateLang: state.lyricsTranslateLang,
    lyricsAudioAlignEnabled: state.lyricsAudioAlignEnabled,
    sponsorBlockEnabled: state.sponsorBlockEnabled,
    sponsorBlockCategories: state.sponsorBlockCategories,
    aiContentFilter: state.aiContentFilter,
    setDspOption: state.setDspOption,
    setCrossfade: state.setCrossfade,
    setSmartDjAutomix: state.setSmartDjAutomix,
    setAutomixMode: state.setAutomixMode,
    setGaplessAlbum: state.setGaplessAlbum,
    setEqualizerState: state.setEqualizerState,
    setPreferredAudioSource: state.setPreferredAudioSource,
    toggleSourceEnabled: state.toggleSourceEnabled,
    setUniversalFallback: state.setUniversalFallback,
    setAutoUpgradeLossless: state.setAutoUpgradeLossless,
    setCanvasEnabled: state.setCanvasEnabled,
    setLyricsSettings: state.setLyricsSettings,
  })));

  const { syncingAll, syncAllPlatforms } = useAccountsStore();
  const bitPerfect = usePlayerStore(state => state.bitPerfect);
  const { changeSpeed, toggleNormalization } = usePlayer();

  const [extSettings, setExtSettings] = useState({
    autoSwitchThreshold: 88,
    preferLosslessOverExact: true,
    autoSyncSpotify: true,
    autoSyncYtm: true,
    autoSyncSc: true,
    replayGainMode: 'track' as 'off' | 'track' | 'album',
    targetLoudnessLufs: -14,
    keyboardShortcutsEnabled: true,
  });

  useEffect(() => {
    window.electronAPI?.db?.getInitialState?.().then((db) => {
      if (db?.settings) {
        setExtSettings((prev) => ({
          ...prev,
          autoSwitchThreshold: db.settings.autoSwitchThreshold ?? 88,
          preferLosslessOverExact: db.settings.preferLosslessOverExact ?? true,
          autoSyncSpotify: db.settings.autoSyncSpotify ?? true,
          autoSyncYtm: db.settings.autoSyncYtm ?? true,
          autoSyncSc: db.settings.autoSyncSc ?? true,
          replayGainMode: db.settings.replayGainMode ?? 'track',
          targetLoudnessLufs: db.settings.targetLoudnessLufs ?? -14,
          keyboardShortcutsEnabled: db.settings.keyboardShortcutsEnabled ?? true,
        }));
      }
    });
  }, []);

  const localHotkeys = useMemo(() => mergeLocalHotkeys(rawLocalHotkeys), [rawLocalHotkeys]);
  const globalHotkeys = useMemo(() => mergeGlobalHotkeys(rawGlobalHotkeys), [rawGlobalHotkeys]);
  const hotkeyConflicts = useMemo(
    () => findHotkeyConflicts({ ...localHotkeys, ...globalHotkeys }),
    [localHotkeys, globalHotkeys]
  );
  const [recordingHotkey, setRecordingHotkey] = useState<HotkeyAction | null>(null);

  const saveHotkeyBinding = (action: HotkeyAction, scope: 'local' | 'global', combo: string) => {
    if (scope === 'local') {
      const next = { ...localHotkeys, [action as LocalHotkeyAction]: combo };
      usePlayerStore.setState({ localHotkeys: next });
      window.electronAPI?.db?.updateSettings({ localHotkeys: next });
    } else {
      const next = { ...globalHotkeys, [action as GlobalHotkeyAction]: combo };
      usePlayerStore.setState({ globalHotkeys: next });
      window.electronAPI?.db?.updateSettings({ globalHotkeys: next });
    }
    setRecordingHotkey(null);
  };

  const resetAllHotkeys = () => {
    const nextLocal = { ...DEFAULT_LOCAL_HOTKEYS };
    const nextGlobal = { ...DEFAULT_GLOBAL_HOTKEYS };
    usePlayerStore.setState({ localHotkeys: nextLocal, globalHotkeys: nextGlobal });
    window.electronAPI?.db?.updateSettings({ localHotkeys: nextLocal, globalHotkeys: nextGlobal });
    setRecordingHotkey(null);
  };

  useEffect(() => {
    if (!recordingHotkey) return;
    const def = HOTKEY_DEFINITIONS.find((d) => d.action === recordingHotkey);
    if (!def) {
      setRecordingHotkey(null);
      return;
    }
    const onCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingHotkey(null);
        return;
      }
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        saveHotkeyBinding(def.action, def.scope, '');
        return;
      }
      const combo = eventToCombo(e);
      if (!combo) return;
      saveHotkeyBinding(def.action, def.scope, combo);
    };
    window.addEventListener('keydown', onCapture, true);
    return () => window.removeEventListener('keydown', onCapture, true);
  }, [recordingHotkey, localHotkeys, globalHotkeys]);

  const updateExtSetting = (patch: Partial<typeof extSettings>) => {
    setExtSettings((prev) => ({ ...prev, ...patch }));
    setDspOption(patch as any);
  };

  const [audioDevices, setAudioDevices] = useState<Array<{ id: string; description: string }>>([]);
  const [apiKey, setApiKey] = useState(lastfmApiKey);
  const [apiSecret, setApiSecret] = useState(lastfmSecret);
  const [sessionKey, setSessionKey] = useState(lastfmSessionKey);
  const [lbToken, setLbToken] = useState(listenBrainzToken);

  useEffect(() => {
    setApiKey(lastfmApiKey);
    setApiSecret(lastfmSecret);
    setSessionKey(lastfmSessionKey);
    setLbToken(listenBrainzToken);
  }, [lastfmApiKey, lastfmSecret, lastfmSessionKey, listenBrainzToken]);

  useEffect(() => {
    window.electronAPI?.player
      ?.getAudioDevices()
      .then((list) => {
        if (Array.isArray(list)) setAudioDevices(list);
      })
      .catch(() => {});
  }, []);

  const handleAudioDeviceChange = async (dev: string) => {
    await window.electronAPI?.player?.setAudioDevice(dev);
    setDspOption({ audioDevice: dev });
    pushToast('Audio output updated', 'success');
  };

  const connectStatus = useConnectStore((s) => s.status);
  const statsSummary = useConnectStore((s) => s.statsSummary);
  const fetchStatus = useConnectStore((s) => s.fetchStatus);
  const fetchStatsSummary = useConnectStore((s) => s.fetchStatsSummary);

  const [connectName, setConnectName] = useState('');
  const [connectPort, setConnectPort] = useState('27481');
  const [copiedUri, setCopiedUri] = useState(false);

  useEffect(() => {
    fetchStatus();
    fetchStatsSummary();
  }, [fetchStatus, fetchStatsSummary]);

  useEffect(() => {
    if (connectStatus) {
      setConnectName(connectStatus.deviceName);
      setConnectPort(String(connectStatus.port));
    }
  }, [connectStatus?.deviceName, connectStatus?.port]);

  const primaryIp = connectStatus?.addresses?.[0]?.address ?? '127.0.0.1';
  const pairingUri = connectStatus
    ? `archivetune-connect://pair?host=${encodeURIComponent(primaryIp)}&port=${connectStatus.port}&pin=${connectStatus.pairingPin}&deviceId=${encodeURIComponent(connectStatus.deviceId)}&name=${encodeURIComponent(connectStatus.deviceName)}`
    : '';

  const handleCopyPairingUri = () => {
    if (!pairingUri) return;
    navigator.clipboard?.writeText(pairingUri).then(() => {
      setCopiedUri(true);
      setTimeout(() => setCopiedUri(false), 2000);
    }).catch(() => {});
  };

  const handleSaveScrobble = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const secretPatch: Record<string, string> = {};
      if (apiKey.trim()) secretPatch.lastfmApiKey = apiKey.trim();
      if (apiSecret.trim()) secretPatch.lastfmSecret = apiSecret.trim();
      if (sessionKey.trim()) secretPatch.lastfmSessionKey = sessionKey.trim();
      if (lbToken.trim()) secretPatch.listenBrainzToken = lbToken.trim();
      const res = await window.electronAPI?.scrobble?.configure(apiKey, apiSecret, sessionKey);
      if (Object.keys(secretPatch).length > 0) {
        setDesktopSetting(secretPatch);
      }
      if (res?.ok) {
        pushToast('Last.fm & ListenBrainz settings saved', 'success');
      } else {
        pushToast('Settings saved locally', 'info');
      }
    } catch {
      pushToast('Failed to save Last.fm settings', 'error');
    }
  };

  const handleToggleSbCategory = (catId: string) => {
    const exists = sponsorBlockCategories.includes(catId);
    const next = exists
      ? sponsorBlockCategories.filter((c) => c !== catId)
      : [...sponsorBlockCategories, catId];
    setDspOption({ sponsorBlockCategories: next });
  };

  const handleExportBackup = async () => {
    const res = await window.electronAPI?.db?.exportBackup();
    if (res?.ok) pushToast(`Backup saved: ${res.filePath}`, 'success');
    else pushToast('Export canceled', 'info');
  };

  const handleImportBackup = async () => {
    const res = await window.electronAPI?.db?.importBackup();
    if (res?.state) {
      pushToast('Backup restored. Restart the app to apply changes.', 'success');
    }
  };

  // Detect active preset without ever mutating saved user settings
  const activePreset = useMemo(
    () =>
      detectActiveSettingsPreset({
        playerStyle,
        interfaceMotionPreset: presetId,
        reduceInterfaceMotion,
        glassEffect,
        ambientBackgroundBlur,
        compactTrackRows,
        visualizerEnabled,
        smartDjAutomix,
        crossfade,
        automixMode,
        gaplessAlbum,
        normalization,
        prebufferNextTrack,
        autoRadioOnQueueEnd,
        eqEnabled,
        canvasEnabled,
        homeDensity: homeLayout.density,
        homeHidden: homeLayout.hidden,
      }),
    [
      playerStyle,
      presetId,
      reduceInterfaceMotion,
      glassEffect,
      ambientBackgroundBlur,
      compactTrackRows,
      visualizerEnabled,
      smartDjAutomix,
      crossfade,
      automixMode,
      gaplessAlbum,
      normalization,
      prebufferNextTrack,
      autoRadioOnQueueEnd,
      eqEnabled,
      canvasEnabled,
      homeLayout.density,
      homeLayout.hidden,
    ]
  );

  const applySettingsPreset = (id: SettingsPresetId) => {
    const preset = getSettingsPresetById(id);
    const v = preset.values;
    setPlayerStyle(v.playerStyle);
    setAppearance({
      interfaceMotionPreset: v.interfaceMotionPreset,
      reduceInterfaceMotion: v.reduceInterfaceMotion,
      glassEffect: v.glassEffect,
      ambientBackgroundBlur: v.ambientBackgroundBlur,
      compactTrackRows: v.compactTrackRows,
    });
    setVisualizer(v.visualizerEnabled);
    setSmartDjAutomix(v.smartDjAutomix);
    setCrossfade(v.crossfade);
    setAutomixMode(v.automixMode);
    setGaplessAlbum(v.gaplessAlbum);
    setDspOption({
      normalization: v.normalization,
      prebufferNextTrack: v.prebufferNextTrack,
      autoRadioOnQueueEnd: v.autoRadioOnQueueEnd,
    });
    setEqualizerState(v.eqEnabled, eqBands, eqPreset);
    setCanvasEnabled(v.canvasEnabled);
    setHomeLayout({
      order: homeLayout.order,
      hidden: [...v.homeHidden],
      density: v.homeDensity,
    });
    pushToast(`Applied "${preset.label}" profile`, 'success');
  };

  const playbackPreset = detectPlaybackPreset({
    audioQualityMode, autoUpgradeLossless, prebufferNextTrack, smartDjAutomix, automixMode, gaplessAlbum, crossfade,
  });
  const [applying, setApplying] = useState(false);
  const applyPlaybackPreset = async (label: PlaybackPreset) => {
    const patch = playbackPresetPatch(label);
    setApplying(true);
    try {
      await window.electronAPI.db.updateSettings(patch);
      usePlayerStore.setState(patch);
      const { crossfade, smartDjAutomix, gaplessAlbum, automixMode } = patch;
      await window.electronAPI.player.setAutomixConfig({ crossfade, smartDjAutomix, gaplessAlbum, automixMode });
    } catch {
      pushToast('Could not apply all playback settings', 'error');
    } finally {
      setApplying(false);
    }
  };

  const searchResult = useMemo(() => searchSettings(searchQuery), [searchQuery]);
  const isSearching = searchResult.isSearching;
  const showGroup = (group: Parameters<typeof searchResult.matchedGroups.has>[0]) =>
    !isSearching || searchResult.matchedGroups.has(group);
  const results = isSearching ? Array.from(searchResult.matchedIds, id => settingsById.get(id)!) : [];
  const jumpTo = (id: string) => {
    const target = document.querySelector<HTMLElement>(`[data-setting="${CSS.escape(id)}"]`);
    if (!target) return;
    if (target.tabIndex < 0) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'center', behavior: reducedMotion ? 'instant' : 'smooth' });
    target.animate([{ outline: '3px solid currentColor', outlineOffset: '4px' },
      { outline: '3px solid transparent', outlineOffset: '4px' }], reducedMotion ? 500 : 1600);
  };
  const showAdvancedSection =
    advancedExpanded || (isSearching && searchResult.matchedAdvancedGroups.size > 0);

  const openHomeCustomization = () => {
    setSearchQuery('');
    setAdvancedExpanded(true);
    setTimeout(() => {
      homeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  return (
    <div className="screen screen-settings">
      <header className="screen-header">
        <h1>Settings</h1>
        <button
          onClick={() => void syncAllPlatforms(true)}
          disabled={syncingAll}
          className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold shadow-md hover:opacity-90 disabled:opacity-50"
        >
          {syncingAll ? 'Syncing…' : 'Sync Library'}
        </button>
      </header>

      {/* Instant Global Settings Search */}
      <div className="relative">
        <Search
          size={16}
          className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-on-surface-variant"
          aria-hidden="true"
        />
        <input
          type="search"
          aria-label="Search settings"
          placeholder="Search settings (equalizer, dsp, smart dj, cache, theme, home, tray…)"
          value={searchQuery}
          onKeyDown={event => {
            if (event.key === 'Enter' && isSearching && results.length) jumpTo(results[0].id);
          }}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full rounded-2xl bg-surface-container-high pl-10 pr-24 py-3 text-sm text-on-surface placeholder:text-on-surface-variant/75 border border-[var(--glass-edge)] focus:outline-none focus:ring-2 focus:ring-primary/50"
        />
        {isSearching && (
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-2">
            <span className="rounded-lg bg-primary/15 px-2 py-0.5 text-[11px] font-bold text-primary tabular-nums">
              {searchResult.totalMatches}
            </span>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface transition-colors"
            >
              <X size={15} />
            </button>
          </div>
        )}
      </div>

      {isSearching && results.length > 0 && (
        <nav aria-label="Matching settings" className="flex flex-wrap gap-2">
          {results.map(item => (
            <button key={item.id} onClick={() => jumpTo(item.id)} title={item.description}
              className="rounded-full bg-primary/10 px-3 py-1.5 text-xs font-semibold text-primary hover:bg-primary/20">
              {item.title}
            </button>
          ))}
        </nav>
      )}

      {showGroup('playback_presets') && (
        <section data-setting="playback" aria-label="Playback presets"
          className="settings-section flex flex-wrap items-center gap-2 p-3 text-xs">
          <h2 className="mr-auto px-2 font-bold">Playback {playbackPreset === 'Custom' && <span className="text-primary">· Custom</span>}</h2>
          {PLAYBACK_PRESETS.map(({ label, hint }) => (
            <button key={label} disabled={applying} title={hint} aria-pressed={playbackPreset === label}
              onClick={() => void applyPlaybackPreset(label)}
              className={`rounded-full border px-3 py-2 font-bold transition-colors ${playbackPreset === label
                ? 'bg-primary text-on-primary border-primary/40' : 'bg-surface-container-high border-[var(--glass-edge)] hover:bg-surface-container-highest'}`}>
              {label}
            </button>
          ))}
        </section>
      )}

      {showGroup('profiles') && (
        <section data-setting="profiles" aria-label="Settings profiles" className="settings-section p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-on-surface">Quick Profiles</h2>
              <p className="text-xs text-on-surface-variant">
                Switch player style, effects, Smart DJ, EQ, and Home sections in one click
              </p>
            </div>
            {activePreset === 'custom' && (
              <span
                data-testid="custom-preset-badge"
                className="inline-flex items-center gap-1.5 rounded-full bg-primary/15 px-3 py-1 text-xs font-bold text-primary border border-primary/30"
              >
                Custom
              </span>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {SETTINGS_PRESETS.map((preset) => {
              const isActive = activePreset === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => applySettingsPreset(preset.id)}
                  className={`flex flex-col justify-between gap-2 rounded-2xl border p-4 text-left transition-all ${
                    isActive
                      ? 'border-primary bg-primary/15 shadow-sm'
                      : 'border-[var(--glass-edge)] bg-surface-container-high hover:bg-surface-container-highest'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-on-surface">{preset.label}</span>
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isActive
                          ? 'bg-primary text-on-primary'
                          : 'bg-surface-container text-on-surface-variant'
                      }`}
                    >
                      {isActive ? 'Active' : preset.badge}
                    </span>
                  </div>
                  <p className="text-xs text-on-surface-variant leading-snug">{preset.subtitle}</p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {isSearching && searchResult.totalMatches === 0 && (
        <section className="settings-section p-8 text-center space-y-3">
          <p className="text-sm font-bold text-on-surface">No results for "{searchQuery}"</p>
          <p className="text-xs text-on-surface-variant">
            Try: equalizer, dsp, smart dj, cache, theme, home, connect, tray, updates
          </p>
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold"
          >
            Reset search
          </button>
        </section>
      )}

      {/* DAILY SURFACE 1: Appearance (+ Home customization shortcut) */}
      {showGroup('daily_appearance') && (
        <section className="settings-section p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <Palette className="text-primary" size={22} />
              <div>
                <h2 className="text-base font-bold text-on-surface">Appearance</h2>
                <p className="text-xs text-on-surface-variant">
                  Theme, scale, colors, and player style
                </p>
              </div>
            </div>
            <button data-setting="home_shortcut"
              type="button"
              onClick={openHomeCustomization}
              className="inline-flex items-center gap-1.5 rounded-xl bg-surface-container-high px-3.5 py-2 text-xs font-bold text-on-surface hover:bg-surface-container-highest"
            >
              <Home size={14} className="text-primary" />
              Customize Home
            </button>
          </div>

          <div data-setting="theme" className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-on-surface-variant mb-2 block">Theme</label>
              <div className="flex gap-2">
                {(['dark', 'amoled', 'light'] as const).map((mode) => (
                  <button
                    key={mode}
                    aria-pressed={theme === mode}
                    onClick={() => setTheme(mode)}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition-all ${
                      theme === mode
                        ? 'bg-primary text-on-primary shadow'
                        : 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest'
                    }`}
                  >
                    {{ dark: 'Dark', amoled: 'AMOLED', light: 'Light' }[mode]}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div data-setting="scale" className="flex items-center justify-between mb-2">
                <label className="text-xs font-semibold text-on-surface-variant">Interface scale</label>
                <span className="text-xs font-bold text-primary tabular-nums">{Math.round(uiScale * 100)}%</span>
              </div>
              <input
                type="range"
                aria-label="Interface scale"
                min={0.85}
                max={1.25}
                step={0.05}
                value={uiScale}
                onChange={(e) => setUiScale(parseFloat(e.target.value))}
                className="w-full accent-primary cursor-pointer"
              />
            </div>
          </div>

          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between p-3 rounded-xl bg-surface-container-high">
            <div data-setting="dynamic" className="min-w-0">
              <span className="text-sm font-semibold text-on-surface">Theme color source</span>
              <p className="text-xs text-on-surface-variant">
                {themeColorSource === 'wallpaper'
                  ? wallpaperPaletteSource === 'caelestia'
                    ? 'Syncs with your desktop wallpaper palette (Caelestia scheme)'
                    : wallpaperPaletteSource === 'pywal'
                      ? 'Syncs with your desktop wallpaper palette (pywal colors)'
                      : 'Syncs with your desktop wallpaper palette (default fallback accent)'
                  : themeColorSource === 'song'
                    ? 'Updates UI accent color from the currently playing track artwork'
                    : 'Uses the manual accent seed color selected below'}
              </p>
            </div>
            <div
              role="group"
              aria-label="Theme color source"
              className="inline-flex shrink-0 items-center rounded-xl bg-surface-container-highest p-1 gap-1"
            >
              {([
                { id: 'wallpaper', label: 'Wallpaper' },
                { id: 'song', label: 'Song' },
                { id: 'manual', label: 'Manual' },
              ] as const).map((option) => {
                const active = themeColorSource === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setThemeColorSource(option.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      active
                        ? 'bg-primary text-on-primary shadow-sm'
                        : 'text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div data-setting="seed">
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-semibold text-on-surface-variant">Seed color</label>
              {themeColorSource !== 'manual' && (
                <span className="text-[11px] text-on-surface-variant/80">
                  Selecting a color switches to Manual
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              {SEED_COLORS.map((c) => (
                <button
                  key={c.hex}
                  type="button"
                  onClick={() => {
                    setSeedColor(c.hex);
                    if (themeColorSource !== 'manual') {
                      setThemeColorSource('manual');
                    }
                  }}
                  className={`w-8 h-8 rounded-full transition-transform ${
                    seedColor === c.hex && themeColorSource === 'manual'
                      ? 'scale-110 ring-2 ring-primary ring-offset-2 ring-offset-surface'
                      : 'hover:scale-105'
                  }`}
                  style={{ backgroundColor: c.hex }}
                  title={c.name}
                />
              ))}
              <input
                type="color"
                aria-label="Custom seed color"
                title="Custom seed color"
                value={seedColor}
                onChange={(event) => {
                  setSeedColor(event.target.value);
                  if (themeColorSource !== 'manual') {
                    setThemeColorSource('manual');
                  }
                }}
                className="color-picker"
              />
            </div>
          </div>

          <div data-setting="player_style">
            <label className="text-xs font-semibold text-on-surface-variant mb-2 block">Fullscreen player style</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {PLAYER_STYLES.map((st) => {
                const active = playerStyle === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setPlayerStyle(st.id)}
                    className={`text-left p-3 rounded-xl transition-all ${
                      active
                        ? 'bg-primary/15 text-on-surface ring-1 ring-primary/40'
                        : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    <p className="text-xs font-bold text-on-surface">{st.label}</p>
                    <p className="text-[11px] text-on-surface-variant mt-0.5 line-clamp-2">{st.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* DAILY SURFACE 2: Playback & Audio */}
      {showGroup('daily_audio_sources') && (
        <section className="settings-section p-5 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <Volume2 className="text-primary" size={22} />
              <div>
                <h2 className="text-base font-bold text-on-surface">Playback &amp; Audio</h2>
                <p className="text-xs text-on-surface-variant">
                  Output device, quality priority, Crossfade, and Smart DJ
                </p>
              </div>
            </div>
            <button
              onClick={() => navigate('/integrations')}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold"
            >
              <PlugZap size={14} /> Integrations &amp; Mirrors
            </button>
          </div>

          <div data-setting="audio_device">
            <label className="text-xs font-semibold text-on-surface-variant mb-2 block">
              Output device
            </label>
            <StyledSelect
              value={audioDevice || 'auto'}
              onChange={(e) => void handleAudioDeviceChange(e.target.value)}
              className="w-full bg-surface-container-high rounded-xl px-3.5 py-2.5 text-xs font-semibold text-on-surface outline-none cursor-pointer"
            >
              <option value="auto">System default device</option>
              {audioDevices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.description || dev.id}
                </option>
              ))}
            </StyledSelect>
          </div>

          <div data-setting="quality"><SmartAutoQualitySetting /></div>

          <MusicAccounts />
          <div data-setting="preferred_source">
            <label className="text-xs font-semibold text-on-surface-variant mb-2 block">
              Preferred audio source
            </label>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'auto', label: 'Auto' },
                  { id: 'spotify', label: 'Spotify' },
                  { id: 'tidal', label: 'Tidal FLAC' },
                  { id: 'qobuz', label: 'Qobuz Hi-Res' },
                  { id: 'youtube', label: 'YouTube Music' },
                  { id: 'deezer', label: 'Deezer' },
                  { id: 'jiosaavn', label: 'JioSaavn' },
                  ...musicSources.filter(({ id }) => id !== 'apple' && enabledSources[id] !== false && available(id, musicStatus)),
                  { id: 'soundcloud', label: 'SoundCloud' },
                ] as Array<{ id: 'auto' | AudioSourceId; label: string }>
              ).map((src) => (
                <button
                  key={src.id}
                  onClick={() => setPreferredAudioSource(src.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold ${
                    preferredAudioSource === src.id
                      ? 'bg-primary text-on-primary'
                      : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {src.label}
                </button>
              ))}
            </div>
          </div>

          <div data-setting="crossfade_smart_dj" className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
              <div className="flex justify-between text-xs font-bold">
                <span>Crossfade</span>
                <span className="text-primary">{crossfade}s</span>
              </div>
              <input
                type="range"
                min={0}
                max={12}
                step={1}
                value={crossfade}
                onChange={(e) => setCrossfade(Number(e.target.value))}
                className="w-full accent-primary cursor-pointer"
              />
            </div>

            <button
              onClick={() => setSmartDjAutomix(!smartDjAutomix)}
              className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
            >
              <div>
                <p className="text-xs font-bold text-on-surface">Smart DJ Automix</p>
                <p className="text-[11px] text-on-surface-variant">Smart transition matching</p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                  smartDjAutomix ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                }`}
              >
                {smartDjAutomix ? 'On' : 'Off'}
              </span>
            </button>

            <div data-setting="smart_dj_background"><SmartDjBackgroundSetting /></div>

            <button data-setting="upgrade"
              onClick={() => setAutoUpgradeLossless(!autoUpgradeLossless)}
              className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
            >
              <div>
                <p className="text-xs font-bold text-on-surface">Smart Auto-Switch</p>
                <p className="text-[11px] text-on-surface-variant">Switch to FLAC/Hi-Res</p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                  autoUpgradeLossless ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                }`}
              >
                {autoUpgradeLossless ? 'On' : 'Off'}
              </span>
            </button>
          </div>
        </section>
      )}

      {/* DAILY SURFACE 3: ArchiveTune Connect */}
      {showGroup('daily_connect') && (
        <section data-setting="connect_hub" className="settings-section p-5 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Wifi className="text-tertiary" size={22} />
              <div>
                <h2 className="text-base font-semibold text-on-surface">ArchiveTune Connect</h2>
                <p className="text-xs text-on-surface-variant">
                  Device sync, 1-click handoff, and unified listening stats
                </p>
              </div>
            </div>
            <button
              onClick={() =>
                window.electronAPI?.connect?.updateSettings({
                  enabled: !(connectStatus?.enabled ?? true),
                })
              }
              className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                connectStatus?.enabled
                  ? 'bg-tertiary text-surface'
                  : 'bg-surface-container-high text-on-surface-variant'
              }`}
            >
              {connectStatus?.enabled ? (connectStatus.running ? 'Online' : 'Enabled') : 'Disabled'}
            </button>
          </div>

          {connectStatus && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div className="md:col-span-2">
                  <label className="text-xs text-on-surface-variant block mb-1">Device Name</label>
                  <input
                    type="text"
                    value={connectName}
                    onChange={(e) => setConnectName(e.target.value)}
                    className="w-full px-3 py-2 text-sm rounded-xl bg-surface-container-high text-on-surface border border-[var(--glass-edge)] focus:outline-none focus:ring-1 focus:ring-primary"
                  />
                </div>
                <div className="flex gap-2 items-end">
                  <div className="flex-1">
                    <label className="text-xs text-on-surface-variant block mb-1">Port</label>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={connectPort}
                      onChange={(e) => setConnectPort(e.target.value)}
                      className="w-full px-3 py-2 text-sm rounded-xl bg-surface-container-high text-on-surface border border-[var(--glass-edge)] focus:outline-none focus:ring-1 focus:ring-primary"
                    />
                  </div>
                  <button
                    onClick={() =>
                      window.electronAPI?.connect?.updateSettings({
                        deviceName: connectName,
                        port: parseInt(connectPort, 10) || 27481,
                      })
                    }
                    className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-medium hover:opacity-90"
                  >
                    Apply
                  </button>
                </div>
              </div>

              {connectStatus.addresses.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {connectStatus.addresses.map((addr) => (
                    <span
                      key={`${addr.iface}-${addr.address}`}
                      className={`px-2.5 py-1 rounded-lg text-xs font-mono ${
                        addr.isTailscale
                          ? 'bg-primary/15 text-primary border border-primary/30'
                          : 'bg-surface-container-high text-on-surface-variant'
                      }`}
                    >
                      {addr.isTailscale ? 'Tailscale' : addr.iface}: {addr.address}:{connectStatus.port}
                    </span>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4 p-3.5 rounded-xl bg-surface-container-high/60 border border-[var(--glass-edge)]">
                <div className="flex-1 min-w-[200px] space-y-2.5">
                  <div>
                    <p className="text-xs text-on-surface-variant">6-digit Pairing PIN</p>
                    <p className="text-2xl font-bold tracking-[0.25em] text-on-surface font-mono mt-0.5">
                      {connectStatus.pairingPin}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => window.electronAPI?.connect?.regeneratePin()}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-container border border-[var(--glass-edge)] text-xs font-medium text-on-surface hover:bg-surface-container-highest transition-colors"
                    >
                      <RefreshCw size={13} />
                      Refresh PIN
                    </button>
                    <button
                      onClick={handleCopyPairingUri}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-container border border-[var(--glass-edge)] text-xs font-medium text-on-surface hover:bg-surface-container-highest transition-colors"
                    >
                      {copiedUri ? <Check size={13} className="text-tertiary" /> : <Copy size={13} />}
                      {copiedUri ? 'Copied URI' : 'Copy Pair Link'}
                    </button>
                  </div>
                  <p className="text-[10px] text-on-surface-variant/75 font-mono truncate max-w-md" title={pairingUri}>
                    {pairingUri}
                  </p>
                </div>
                {pairingUri && (
                  <div className="flex flex-col items-center gap-1 shrink-0">
                    <QrCodeSvg value={pairingUri} size={128} />
                    <span className="text-[10px] text-on-surface-variant">Scan on Android</span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-sm font-medium text-on-surface">
                    Auto-trust on local network & Tailscale (no PIN)
                  </p>
                  <p className="text-xs text-on-surface-variant">
                    Allow LAN (192.168.x.x / 10.x.x.x) and Tailscale (100.64.0.0/10) clients to pair without PIN
                  </p>
                </div>
                <button
                  onClick={() =>
                    window.electronAPI?.connect?.updateSettings({
                      autoTrustLocalNetwork: !connectStatus.autoTrustLocalNetwork,
                    })
                  }
                  className={`px-3.5 py-1.5 rounded-xl border text-xs font-semibold transition-colors shrink-0 ${
                    connectStatus.autoTrustLocalNetwork
                      ? 'bg-primary text-on-primary border-primary/40'
                      : 'bg-surface-container-high text-on-surface-variant border-[var(--glass-edge)] hover:bg-surface-container-highest'
                  }`}
                >
                  {connectStatus.autoTrustLocalNetwork ? 'On' : 'Off'}
                </button>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-medium text-on-surface-variant">
                  Connect Devices ({connectStatus.devices.length})
                </p>
                <div className="space-y-1.5">
                  {connectStatus.devices.map((dev) => {
                    const isLocal = dev.deviceId === connectStatus.deviceId;
                    const DeviceIcon = dev.platform === 'desktop' ? Monitor : Smartphone;
                    return (
                      <div
                        key={dev.deviceId}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-surface-container-high/50"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <DeviceIcon size={15} className="text-primary shrink-0" />
                          <div className="min-w-0">
                            <p className="text-sm text-on-surface font-medium break-words">
                              {isLocal ? `This PC (${dev.deviceName})` : dev.deviceName}
                            </p>
                            <p className="text-[11px] text-on-surface-variant">
                              {dev.isActive ? 'Active' : dev.isOnline ? 'Online' : 'Offline'}
                            </p>
                          </div>
                        </div>
                        {!isLocal && (
                          <button
                            onClick={() => window.electronAPI?.connect?.unpairDevice(dev.deviceId)}
                            className="flex shrink-0 items-center gap-1 text-xs text-error hover:underline"
                          >
                            <Trash2 size={12} />
                            Unlink
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--glass-edge)]">
                <div className="text-xs text-on-surface-variant">
                  Synced events:{' '}
                  <span className="font-semibold text-on-surface">
                    {statsSummary?.totalEvents ?? 0}
                  </span>
                  {statsSummary?.lastSyncAtMs && (
                    <>
                      {' • '}Last sync:{' '}
                      {new Date(statsSummary.lastSyncAtMs).toLocaleTimeString(INTERFACE_LOCALE, {
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </>
                  )}
                </div>
                <button
                  onClick={() => {
                    window.electronAPI?.connect?.syncStatsHint();
                    fetchStatsSummary();
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-container-high border border-[var(--glass-edge)] text-xs font-medium text-on-surface hover:bg-surface-container-highest transition-colors"
                >
                  <RefreshCw size={12} />
                  Sync now
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {/* DAILY SURFACE 4: Updates */}
      {showGroup('daily_updates') && <div data-setting="desktop_updates"><DesktopUpdates /></div>}

      {/* Collapsible Advanced section */}
      {(!isSearching || searchResult.matchedAdvancedGroups.size > 0) && (
        <div className="space-y-4">
          <button
            type="button"
            aria-expanded={showAdvancedSection}
            data-testid="advanced-toggle-btn"
            onClick={() => setAdvancedExpanded((prev) => !prev)}
            className="w-full settings-section p-5 flex items-center justify-between gap-4 text-left hover:bg-surface-container-high/50 transition-colors"
          >
            <div className="flex items-center gap-3">
              <Layers className="text-primary shrink-0" size={22} />
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-base font-bold text-on-surface">Advanced</span>
                  <span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-bold text-primary">
                    {isSearching
                      ? `${searchResult.matchedAdvancedGroups.size} found`
                      : `${ADVANCED_GROUP_COUNT} groups · ${ADVANCED_ITEM_COUNT} sections`}
                  </span>
                </div>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  Equalizer, fine DSP, animations, Home sections, cache, lyrics, SponsorBlock, system tray & backups
                </p>
              </div>
            </div>
            {showAdvancedSection ? (
              <ChevronUp size={20} className="text-on-surface-variant shrink-0" />
            ) : (
              <ChevronDown size={20} className="text-on-surface-variant shrink-0" />
            )}
          </button>

          {showAdvancedSection && (
            <div className="space-y-5" data-testid="advanced-settings-body">
              {/* ADV 1: Fine Appearance, Glass, Visualizer & Animations */}
              {showGroup('adv_appearance') && (
                <section data-setting="adv_glass_visualizer" className="settings-section p-5 space-y-5">
                  <div className="flex items-center gap-3">
                    <Palette className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Visual Effects & Animations</h2>
                      <p className="text-xs text-on-surface-variant">
                        Frosted glass, visualizer, spring physics & list density
                      </p>
                    </div>
                  </div>

                  <div role="group" aria-labelledby="glass-effect-label" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-container-high p-3">
                    <span id="glass-effect-label" className="text-sm font-semibold">Frosted glass</span>
                    <div className="flex flex-wrap gap-2">
                      {([
                        ['off', 'No blur'], ['soft', 'Soft'], ['full', 'Strong'],
                      ] as const).map(([value, label]) => (
                        <button
                          key={value}
                          aria-pressed={glassEffect === value}
                          onClick={() => setAppearance({ glassEffect: value })}
                          className={`rounded-full px-3.5 py-1.5 text-xs font-bold ${
                            glassEffect === value ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div data-setting="visualizer" className="flex items-center justify-between flex-wrap gap-3 p-3 rounded-xl bg-surface-container-high">
                    <div className="flex items-center gap-2.5">
                      <Activity size={18} className="text-primary" />
                      <div>
                        <span className="text-sm font-semibold text-on-surface">Visualizer</span>
                        <p className="text-xs text-on-surface-variant">Spectrum display in fullscreen player</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {(['bars', 'wave', 'circular'] as const).map((st) => (
                        <button
                          key={st}
                          aria-pressed={visualizerEnabled && visualizerStyle === st}
                          onClick={() => setVisualizer(true, st)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold capitalize ${
                            visualizerEnabled && visualizerStyle === st
                              ? 'bg-primary text-on-primary'
                              : 'bg-surface-container text-on-surface-variant'
                          }`}
                        >
                          {{ bars: 'Bars', wave: 'Wave', circular: 'Circular' }[st]}
                        </button>
                      ))}
                      <button
                        aria-pressed={visualizerEnabled}
                        onClick={() => setVisualizer(!visualizerEnabled)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold ${
                          visualizerEnabled ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant'
                        }`}
                      >
                        {visualizerEnabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                  </div>

                  <section data-setting="adv_motion_presets" aria-labelledby="motion-preset-heading" className="rounded-2xl bg-surface-container-high/70 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h3 id="motion-preset-heading" className="text-sm font-bold">Interface animations</h3>
                      <button
                        type="button"
                        onClick={() => setPreviewAtEnd((value) => !value)}
                        disabled={reducedMotion}
                        className="rounded-xl bg-primary/15 px-3 py-2 text-xs font-bold text-primary hover:bg-primary/25 disabled:opacity-50"
                      >
                        Test animation
                      </button>
                    </div>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {(Object.keys(INTERFACE_MOTION_PRESETS) as Array<keyof typeof INTERFACE_MOTION_PRESETS>).map((id) => {
                        const preset = INTERFACE_MOTION_PRESETS[id];
                        const selected = id === presetId;
                        return (
                          <button
                            key={id}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => {
                              setAppearance({ interfaceMotionPreset: id });
                              if (!reducedMotion) setPreviewAtEnd((value) => !value);
                            }}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                              selected ? 'border-primary/55 bg-primary/15' : 'border-transparent bg-surface-container hover:bg-surface-container-highest'
                            }`}
                          >
                            <span>
                              <span className="block text-xs font-bold">{preset.label}</span>
                              <span className="mt-0.5 block text-[11px] text-on-surface-variant">{preset.description}</span>
                            </span>
                            {selected && <Check size={15} className="shrink-0 text-primary" aria-hidden />}
                          </button>
                        );
                      })}
                    </div>
                    {reducedMotion ? (
                      <p className="text-xs text-on-surface-variant">Reduced motion is enabled. Preset is saved for normal mode.</p>
                    ) : (
                      <div aria-hidden="true" className="relative mx-2 flex h-7 items-center">
                        <span className="absolute inset-x-0 h-px bg-primary/25" />
                        <motion.span
                          initial={false}
                          animate={{ left: previewAtEnd ? '88%' : '12%' }}
                          transition={panelTransition}
                          className="absolute -ml-2 h-4 w-4 rounded-full bg-primary"
                        />
                      </div>
                    )}
                  </section>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
                    <button data-setting="blur"
                      onClick={() => setAppearance({ ambientBackgroundBlur: !ambientBackgroundBlur })}
                      className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
                    >
                      <div>
                        <p className="text-xs font-bold text-on-surface">Blurred background cover</p>
                        <p className="text-[11px] text-on-surface-variant">Dynamic glow from track artwork in the background</p>
                      </div>
                      <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${ambientBackgroundBlur ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                        {ambientBackgroundBlur ? 'On' : 'Off'}
                      </span>
                    </button>
                    <button data-setting="reduce"
                      aria-pressed={reduceInterfaceMotion}
                      onClick={() => setAppearance({ reduceInterfaceMotion: !reduceInterfaceMotion })}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-container-high text-left"
                    >
                      <div>
                        <p className="text-xs font-bold text-on-surface">Reduce animation</p>
                        <p className="text-[11px] text-on-surface-variant">Disables spring transitions, carousel inertia, and visualizer motion</p>
                      </div>
                      <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                        reduceInterfaceMotion ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                      }`}>{reduceInterfaceMotion ? 'On' : 'Off'}</span>
                    </button>
                    <button data-setting="compact"
                      onClick={() => setAppearance({ compactTrackRows: !compactTrackRows })}
                      className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
                    >
                      <div>
                        <p className="text-xs font-bold text-on-surface">Compact track rows</p>
                        <p className="text-[11px] text-on-surface-variant">Tighter spacing for large libraries</p>
                      </div>
                      <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${compactTrackRows ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                        {compactTrackRows ? 'On' : 'Off'}
                      </span>
                    </button>
                  </div>
                </section>
              )}

              {/* ADV 2: Home Sections & Order */}
              {showGroup('adv_home') && (
                <section data-setting="adv_home_sections" ref={homeSectionRef} id="settings-adv-home" className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <SlidersHorizontal className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Home: Sections & Order</h2>
                      <p className="text-xs text-on-surface-variant">
                        Order, visibility, and density of Home blocks
                      </p>
                    </div>
                  </div>
                  <HomeSectionsEditor listClassName="max-h-[60vh] overflow-y-auto" />
                </section>
              )}

              {/* ADV 3: Recommendations & Source Blend */}
              {showGroup('adv_recommendations') && (
                <section data-setting="adv_source_blend" className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <SlidersHorizontal className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-semibold text-on-surface">Recommendations &amp; Source Blend</h2>
                      <p className="text-xs text-on-surface-variant">Control how Spotify and YouTube Music are mixed on your Home feed</p>
                    </div>
                  </div>

                  <div className="space-y-3 bg-surface-container-high rounded-xl p-4">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-tertiary">Spotify {spotifyRatio}%</span>
                      <span className="text-on-surface-variant">Mix Ratio</span>
                      <span className="text-secondary">YouTube {100 - spotifyRatio}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      step={5}
                      value={spotifyRatio}
                      onChange={(e) => setSpotifyRatio(Number(e.target.value))}
                      className="w-full accent-primary cursor-pointer"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
                      <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container">
                        <div className="min-w-0 pr-2">
                          <p className="text-xs font-semibold text-on-surface">Mixes for you</p>
                          <p className="text-[11px] text-on-surface-variant">Desktop history mixes strip (30 / 60 / 90)</p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showMixesForYou}
                          aria-label="Mixes for you"
                          onClick={() => setShowMixesForYou(!showMixesForYou)}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                            showMixesForYou
                              ? 'bg-primary text-on-primary'
                              : 'bg-surface-container-highest text-on-surface-variant'
                          }`}
                        >
                          {showMixesForYou ? 'On' : 'Off'}
                        </button>
                      </div>
                      <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container">
                        <div className="min-w-0 pr-2">
                          <p className="text-xs font-semibold text-on-surface">Speed dial</p>
                          <p className="text-[11px] text-on-surface-variant">YTM + Spotify semi-random discovery strip</p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={showSpeedDial}
                          aria-label="Speed dial"
                          onClick={() => setShowSpeedDial(!showSpeedDial)}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                            showSpeedDial
                              ? 'bg-primary text-on-primary'
                              : 'bg-surface-container-highest text-on-surface-variant'
                          }`}
                        >
                          {showSpeedDial ? 'On' : 'Off'}
                        </button>
                      </div>
                    </div>
                  </div>
                </section>
              )}

              {/* ADV 4: Fine Smart DJ & DSP Parameters */}
              {showGroup('adv_dsp') && (
                <section data-setting="adv_dsp_automix" className="settings-section p-5 space-y-5">
                  <div className="flex items-center gap-3">
                    <Volume2 className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Detailed Smart DJ & DSP Settings</h2>
                      <p className="text-xs text-on-surface-variant">
                        AutoMix mode, speed, pitch shift, bass boost, normalization & prebuffering
                      </p>
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-on-surface-variant mb-2 block">AutoMix transition mode</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {AUTOMIX_MODES.map((m) => {
                        const active = automixMode === m.id;
                        return (
                          <button
                            key={m.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => setAutomixMode(m.id)}
                            className={`p-3 rounded-xl text-left transition-all border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                              active
                                ? 'bg-primary/15 border-primary/50 shadow-sm'
                                : 'bg-surface-container-high border-[var(--glass-edge)] hover:bg-surface-container-highest'
                            }`}
                          >
                            <p className={`text-xs font-bold ${active ? 'text-primary' : 'text-on-surface'}`}>
                              {m.label}
                            </p>
                            <p className="text-[10px] text-on-surface-variant mt-0.5">{m.desc}</p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div data-setting="speed" className="p-3 rounded-xl bg-surface-container-high border border-[var(--glass-edge)] space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Playback speed</span>
                        <span className="text-primary tabular-nums">{speed.toFixed(2)}x</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Playback speed"
                        min={0.5}
                        max={2.0}
                        step={0.05}
                        value={speed}
                        onChange={(e) => void changeSpeed(Number(e.target.value))}
                        className="w-full accent-primary cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      />
                    </div>

                    <div data-setting="pitch" className="p-3 rounded-xl bg-surface-container-high border border-[var(--glass-edge)] space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Pitch shift</span>
                        <span className="text-primary tabular-nums">{pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} st</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Pitch shift"
                        min={-6}
                        max={6}
                        step={1}
                        value={pitchSemitones}
                        onChange={(e) => setDspOption({ pitchSemitones: Number(e.target.value) })}
                        className="w-full accent-primary cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      />
                    </div>

                    <div data-setting="bass" className="p-3 rounded-xl bg-surface-container-high border border-[var(--glass-edge)] space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Bass Boost (+60Hz)</span>
                        <span className="text-primary tabular-nums">+{bassBoost} dB</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Bass boost"
                        min={0}
                        max={12}
                        step={1}
                        value={bassBoost}
                        onChange={(e) => setDspOption({ bassBoost: Number(e.target.value) })}
                        className="w-full accent-primary cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      />
                    </div>

                    <div data-setting="stereo" className="p-3 rounded-xl bg-surface-container-high border border-[var(--glass-edge)] space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Stereo Widener (Soundstage)</span>
                        <span className="text-primary tabular-nums">{Math.round(stereoWidener * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        aria-label="Stereo widener"
                        min={0}
                        max={1}
                        step={0.1}
                        value={stereoWidener}
                        onChange={(e) => setDspOption({ stereoWidener: Number(e.target.value) })}
                        className="w-full accent-primary cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Gapless album playback', desc: 'Seamless transitions', val: gaplessAlbum, fn: () => setGaplessAlbum(!gaplessAlbum) },
                      { label: 'Bit-perfect bypass', desc: 'Bypass DSP, speed changes and crossfades', val: bitPerfect, fn: () => usePlayerStore.getState().setDspOption({ bitPerfect: !bitPerfect }) },
                      { label: 'Normalization', desc: 'Album R128 or ReplayGain when available', val: normalization, fn: () => void toggleNormalization(!normalization) },
                      { label: 'Audio compressor', desc: 'Soft peak limiter', val: audioCompressor, fn: () => setDspOption({ audioCompressor: !audioCompressor }) },
                      { label: 'Smooth volume curve', desc: 'Finer control at low volume', val: exponentialVolume, fn: () => setDspOption({ exponentialVolume: !exponentialVolume }) },
                      { label: 'Skip silence', desc: 'Trim quiet pauses at start and end', val: silenceSkip, fn: () => setDspOption({ silenceSkip: !silenceSkip }) },
                      { label: 'Auto-radio after queue ends', desc: 'Infinite autoplay of similar tracks', val: autoRadioOnQueueEnd, fn: () => setDspOption({ autoRadioOnQueueEnd: !autoRadioOnQueueEnd }) },
                      { label: 'Prebuffer next track (Deck B)', desc: 'Instant start from memory', val: prebufferNextTrack, fn: () => setDspOption({ prebufferNextTrack: !prebufferNextTrack }) },
                    ].map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        role="switch"
                        aria-checked={Boolean(item.val)}
                        data-setting={item.label}
                        onClick={item.fn}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-container-high hover:bg-surface-container-highest border border-[var(--glass-edge)] text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-on-surface">{item.label}</p>
                          <p className="text-[11px] text-on-surface-variant">{item.desc}</p>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 ${
                            item.val ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                          }`}
                        >
                          {item.val ? 'On' : 'Off'}
                        </span>
                      </button>
                    ))}
                  </div>

                  {/* ReplayGain & Normalization Fine Controls */}
                  <div className="p-4 rounded-xl bg-surface-container-high/70 border border-[var(--glass-edge)] space-y-4">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div>
                        <p className="text-xs font-bold text-on-surface">ReplayGain &amp; Loudness Normalization</p>
                        <p className="text-[11px] text-on-surface-variant">
                          Apply track or album gain metadata; dynamic normalization (dynaudnorm) is enabled by default and can be toggled below.
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {(['off', 'track', 'album'] as const).map((mode) => (
                          <button
                            key={mode}
                            type="button"
                            aria-pressed={replayGainMode === mode}
                            onClick={() => setDspOption({ replayGainMode: mode })}
                            className={`px-3 py-1 rounded-lg text-[11px] font-bold capitalize transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                              replayGainMode === mode
                                ? 'bg-primary text-on-primary'
                                : 'bg-surface-container-highest text-on-surface-variant hover:text-on-surface'
                            }`}
                          >
                            {mode}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px] font-medium">
                          <span className="text-on-surface-variant">Target loudness</span>
                          <span className="text-primary font-mono">{targetLoudnessLufs} LUFS</span>
                        </div>
                        <input
                          type="range"
                          aria-label="Target loudness in LUFS"
                          min={-24}
                          max={-6}
                          step={1}
                          value={targetLoudnessLufs}
                          onChange={(e) => setDspOption({ targetLoudnessLufs: Number(e.target.value) })}
                          className="w-full accent-primary cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px] font-medium">
                          <span className="text-on-surface-variant">ReplayGain preamp</span>
                          <span className="text-primary font-mono">
                            {replayGainPreampDb > 0 ? `+${replayGainPreampDb}` : replayGainPreampDb} dB
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="ReplayGain preamp in dB"
                          min={-12}
                          max={12}
                          step={0.5}
                          value={replayGainPreampDb}
                          onChange={(e) => setDspOption({ replayGainPreampDb: Number(e.target.value) })}
                          className="w-full accent-primary cursor-pointer"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex justify-between text-[11px] font-medium">
                          <span className="text-on-surface-variant">Untagged fallback gain</span>
                          <span className="text-primary font-mono">
                            {replayGainFallbackGainDb > 0 ? `+${replayGainFallbackGainDb}` : replayGainFallbackGainDb} dB
                          </span>
                        </div>
                        <input
                          type="range"
                          aria-label="Fallback gain for untagged tracks in dB"
                          min={-12}
                          max={6}
                          step={0.5}
                          value={replayGainFallbackGainDb}
                          onChange={(e) => setDspOption({ replayGainFallbackGainDb: Number(e.target.value) })}
                          className="w-full accent-primary cursor-pointer"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={replayGainPreventClipping}
                        onClick={() => setDspOption({ replayGainPreventClipping: !replayGainPreventClipping })}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-container hover:bg-surface-container-highest border border-[var(--glass-edge)] text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-on-surface">Prevent clipping</p>
                          <p className="text-[11px] text-on-surface-variant">Cap gain using track peak / limiter</p>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 ${
                            replayGainPreventClipping ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                          }`}
                        >
                          {replayGainPreventClipping ? 'On' : 'Off'}
                        </span>
                      </button>

                      <button
                        type="button"
                        role="switch"
                        aria-checked={dynamicNormalization}
                        onClick={() => setDspOption({ dynamicNormalization: !dynamicNormalization })}
                        className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-container hover:bg-surface-container-highest border border-[var(--glass-edge)] text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-on-surface">Dynamic normalization (dynaudnorm)</p>
                          <p className="text-[11px] text-on-surface-variant">Real-time leveling for untagged audio</p>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold shrink-0 ${
                            dynamicNormalization ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                          }`}
                        >
                          {dynamicNormalization ? 'On' : 'Off'}
                        </span>
                      </button>
                    </div>
                  </div>
                </section>
              )}

              {/* ADV 5: 10-Band Parametric Equalizer */}
              {showGroup('adv_eq') && (
                <section data-setting="adv_eq" className="settings-section p-5 space-y-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-3">
                      <Sliders size={18} className="text-primary" />
                      <span className="text-sm font-bold text-on-surface">10-Band Parametric Equalizer</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={eqEnabled}
                        aria-label="Toggle 10-band equalizer"
                        onClick={() => setEqualizerState(!eqEnabled, eqBands, eqPreset)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                          eqEnabled ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant hover:text-on-surface'
                        }`}
                      >
                        {eqEnabled ? 'On' : 'Off'}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {Object.keys(EQ_PRESET_MAP).map((presetName) => {
                        const isActivePreset = eqPreset === presetName && eqEnabled;
                        return (
                          <button
                            key={presetName}
                            type="button"
                            aria-pressed={isActivePreset}
                            onClick={() => setEqualizerState(true, EQ_PRESET_MAP[presetName], presetName)}
                            className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                              isActivePreset
                                ? 'bg-primary text-on-primary border-primary/50'
                                : 'bg-surface-container-high border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-highest'
                            }`}
                          >
                            {presetName}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className={`grid grid-cols-5 sm:grid-cols-10 gap-2 pt-2 transition-opacity ${eqEnabled ? '' : 'opacity-65'}`}>
                    {EQ_LABELS.map((label, idx) => {
                      const val = eqBands[idx] ?? 0;
                      return (
                        <div key={label} className="flex flex-col items-center bg-surface-container-high border border-[var(--glass-edge)] p-2 rounded-xl gap-1.5">
                          <span className="text-[10px] font-bold text-primary tabular-nums">
                            {val > 0 ? `+${val}` : val}dB
                          </span>
                          <input
                            type="range"
                            aria-label={`Equalizer ${label} gain`}
                            min={-12}
                            max={12}
                            step={0.5}
                            value={val}
                            onChange={(e) => {
                              const nextBands = [...eqBands];
                              nextBands[idx] = parseFloat(e.target.value);
                              setEqualizerState(true, nextBands, 'Custom');
                            }}
                            className="w-full accent-primary cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          />
                          <span className="text-[10px] text-on-surface-variant font-semibold">{label}</span>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* ADV 6: Source Routing & Unified Library Sync */}
              {showGroup('adv_sources') && (
                <section data-setting="adv_source_routing" className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <Radio className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Source Routing & Library</h2>
                      <p className="text-xs text-on-surface-variant">Match threshold, fallback search, providers & sync</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Prefer Lossless over 100% match', desc: 'Pick FLAC even if lossy source matches 1–2% closer', val: extSettings.preferLosslessOverExact, fn: () => updateExtSetting({ preferLosslessOverExact: !extSettings.preferLosslessOverExact }) },
                      { label: 'Universal Fallback', desc: 'Auto-switch to a working mirror on stream error', val: universalFallback, fn: () => setUniversalFallback(!universalFallback) },
                      {
                        label: 'Smart Switch notifications (Toasts)',
                        desc: 'Show popup badge when switching sources',
                        val: showSmartSwitchToasts,
                        fn: () => setDesktopSetting({ showSmartSwitchToasts: !showSmartSwitchToasts }),
                      },
                    ].map((b) => (
                      <button
                        key={b.label} data-setting={b.label}
                        onClick={b.fn}
                        className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
                      >
                        <div>
                          <p className="text-xs font-bold text-on-surface">{b.label}</p>
                          <p className="text-[11px] text-on-surface-variant">{b.desc}</p>
                        </div>
                        <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${b.val ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                          {b.val ? 'On' : 'Off'}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div data-setting="threshold" className="p-3.5 rounded-xl bg-surface-container-high space-y-2">
                    <div className="flex justify-between text-xs font-bold">
                      <span>Auto-switch match threshold (Smart Match)</span>
                      <span className="text-primary">{extSettings.autoSwitchThreshold}% match</span>
                    </div>
                    <input
                      type="range"
                      min={70}
                      max={98}
                      step={1}
                      value={extSettings.autoSwitchThreshold}
                      onChange={(e) => updateExtSetting({ autoSwitchThreshold: Number(e.target.value) })}
                      className="w-full accent-primary cursor-pointer"
                    />
                    <p className="text-[11px] text-on-surface-variant">
                      If a track found on Tidal / Qobuz / Deezer matches by title, artist, and duration at least {extSettings.autoSwitchThreshold}%, the player switches to it automatically.
                    </p>
                  </div>

                  <div data-setting="providers" className="space-y-2">
                    <label className="text-xs font-bold text-on-surface-variant block">
                      Enabled audio providers (toggle any source):
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {(['tidal', 'qobuz', 'deezer', 'youtube', 'soundcloud', 'jiosaavn', 'spotify', ...musicIds] as AudioSourceId[]).map((src) => {
                        const active = enabledSources?.[src] !== false;
                        return (
                          <button
                            key={src}
                            onClick={() => toggleSourceEnabled(src, !active)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                              active
                                ? 'bg-primary/15 text-primary'
                                : 'bg-surface-container-high text-on-surface-variant opacity-60'
                            }`}
                          >
                            {src.toUpperCase()}: {active ? 'ON' : 'OFF'}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div data-setting="sync" className="pt-2 space-y-2.5">
                    <p className="text-xs font-bold text-on-surface">
                      Unified library (auto-merge Liked Songs and Playlists across platforms):
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {[
                        { label: 'Sync Spotify', val: extSettings.autoSyncSpotify, fn: () => updateExtSetting({ autoSyncSpotify: !extSettings.autoSyncSpotify }) },
                        { label: 'Sync YouTube Music', val: extSettings.autoSyncYtm, fn: () => updateExtSetting({ autoSyncYtm: !extSettings.autoSyncYtm }) },
                        { label: 'Sync SoundCloud', val: extSettings.autoSyncSc, fn: () => updateExtSetting({ autoSyncSc: !extSettings.autoSyncSc }) },
                      ].map((s) => (
                        <button
                          key={s.label}
                          onClick={s.fn}
                          className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-xs font-bold"
                        >
                          <span className="text-on-surface">{s.label}</span>
                          <span className={s.val ? 'text-primary' : 'text-on-surface-variant'}>
                            {s.val ? 'On' : 'Off'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {/* ADV 7: Lyrics, Canvas & AI Content Filter */}
              {showGroup('adv_lyrics') && (
                <section data-setting="adv_lyrics_canvas" className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <Sparkles className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Lyrics & Canvas</h2>
                      <p className="text-xs text-on-surface-variant">Word-by-word karaoke, Rust vocal alignment for sped-up/slowed tracks, transliteration & AI filter</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Word-by-Word karaoke', val: lyricsWordByWord, fn: () => setLyricsSettings({ lyricsWordByWord: !lyricsWordByWord }) },
                      { label: 'Audio-guided lyrics alignment (Rust)', val: lyricsAudioAlignEnabled, fn: () => setLyricsSettings({ lyricsAudioAlignEnabled: !lyricsAudioAlignEnabled }) },
                      { label: 'Transliteration (Romaji/Romaja)', val: lyricsRomanize, fn: () => setLyricsSettings({ lyricsRomanize: !lyricsRomanize }) },
                      { label: 'Auto-translate lyrics', val: lyricsTranslate, fn: () => setLyricsSettings({ lyricsTranslate: !lyricsTranslate }) },
                      { label: 'Motion Canvas / Video backgrounds', val: canvasEnabled, fn: () => setCanvasEnabled(!canvasEnabled) },
                      { label: 'Hide AI-generated content', val: aiContentFilter, fn: () => setDspOption({ aiContentFilter: !aiContentFilter }) },
                    ].map((it) => (
                      <button
                        key={it.label} data-setting={it.label}
                        onClick={it.fn}
                        className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-xs font-bold"
                      >
                        <span className="text-on-surface">{it.label}</span>
                        <span className={`px-2.5 py-1 rounded-lg ${it.val ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                          {it.val ? 'On' : 'Off'}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div data-setting="font" className="p-3 rounded-xl bg-surface-container-high space-y-1">
                      <label className="text-[11px] font-bold text-on-surface-variant">Lyrics font size</label>
                      <div className="flex gap-1.5 pt-1">
                        {(['small', 'medium', 'large'] as const).map((sz) => (
                          <button
                            key={sz}
                            onClick={() => setLyricsSettings({ lyricsFontSize: sz })}
                            className={`flex-1 py-1 rounded-lg text-[11px] font-bold uppercase ${
                              lyricsFontSize === sz ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant'
                            }`}
                          >
                            {sz}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div data-setting="language" className="p-3 rounded-xl bg-surface-container-high space-y-1">
                      <label className="text-[11px] font-bold text-on-surface-variant">Translation language</label>
                      <input
                        type="text"
                        value={lyricsTranslateLang}
                        onChange={(e) => setLyricsSettings({ lyricsTranslateLang: e.target.value })}
                        className="w-full bg-surface-container rounded-lg px-2.5 py-1 text-xs text-on-surface outline-none"
                      />
                    </div>

                    <div data-setting="timing" className="p-3 rounded-xl bg-surface-container-high space-y-1">
                      <div className="flex justify-between text-[11px] font-bold">
                        <span className="text-on-surface-variant">Timing offset</span>
                        <span className="text-primary">{lyricsOffset} ms</span>
                      </div>
                      <input
                        type="range"
                        min={-3000}
                        max={3000}
                        step={100}
                        value={lyricsOffset}
                        onChange={(e) => setLyricsSettings({ lyricsOffset: Number(e.target.value) })}
                        className="w-full accent-primary cursor-pointer"
                      />
                    </div>
                  </div>
                  <div data-setting="archive"><LyricsArchiveSettings /></div>
                </section>
              )}

              {/* ADV 8: SponsorBlock */}
              {showGroup('adv_sponsorblock') && (
                <section data-setting="adv_sponsorblock" className="settings-section p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <Shield className="text-primary" size={22} />
                      <div>
                        <h2 className="text-base font-bold text-on-surface">SponsorBlock (YouTube Music)</h2>
                        <p className="text-xs text-on-surface-variant">Automatically skip intros, ads, and non-music segments</p>
                      </div>
                    </div>
                    <button
                      onClick={() => setDspOption({ sponsorBlockEnabled: !sponsorBlockEnabled })}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-bold ${
                        sponsorBlockEnabled ? 'bg-primary text-on-primary' : 'bg-surface-container-high text-on-surface-variant'
                      }`}
                    >
                      {sponsorBlockEnabled ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    {SPONSORBLOCK_CATEGORIES.map((cat) => {
                      const active = sponsorBlockCategories.includes(cat.id);
                      return (
                        <button
                          key={cat.id}
                          onClick={() => handleToggleSbCategory(cat.id)}
                          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold ${
                            active ? 'bg-primary/20 text-primary' : 'bg-surface-container-high text-on-surface-variant'
                          }`}
                        >
                          {active && <Check size={12} />}
                          {cat.label}
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* ADV 9: Cache Internals */}
              {showGroup('adv_cache') && <div data-setting="adv_cache"><CacheSettings /></div>}

              {/* ADV 10: System Integration, Scrobbling & Waybar */}
              {showGroup('adv_system') && (
                <section data-setting="adv_system_scrobble" className="settings-section p-5 space-y-5">
                  <div className="flex items-center gap-3">
                    <Monitor className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">System Integration</h2>
                      <p className="text-xs text-on-surface-variant">System tray, MPRIS2, Discord RPC, local server :26538, GPU, Last.fm, ListenBrainz & Waybar</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Minimize to tray on close', val: closeToTray, fn: () => setDesktopSetting({ closeToTray: !closeToTray }) },
                      { label: 'Linux MPRIS2 media controls', val: mprisEnabled, fn: () => setDesktopSetting({ mprisEnabled: !mprisEnabled }) },
                      { label: 'Discord Rich Presence', val: discordRpc, fn: () => setDesktopSetting({ discordRpc: !discordRpc }) },
                      { label: 'Local HTTP API (127.0.0.1:26538)', val: localApiEnabled, fn: () => setDesktopSetting({ localApiEnabled: !localApiEnabled }) },
                      { label: 'GPU hardware acceleration (restart required)', val: hardwareAcceleration, fn: () => setDesktopSetting({ hardwareAcceleration: !hardwareAcceleration }) },
                      { label: 'ListenBrainz Scrobbling', val: listenBrainzEnabled, fn: () => setDesktopSetting({ listenBrainzEnabled: !listenBrainzEnabled }) },
                    ].map((it) => (
                      <button
                        key={it.label} data-setting={it.label}
                        onClick={it.fn}
                        className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-xs font-bold"
                      >
                        <span className="text-on-surface">{it.label}</span>
                        <span className={it.val ? 'text-primary' : 'text-on-surface-variant'}>
                          {it.val ? 'On' : 'Off'}
                        </span>
                      </button>
                    ))}
                  </div>

                  <form data-setting="scrobble" onSubmit={handleSaveScrobble} className="space-y-3 pt-2">
                    <p className="text-xs font-bold text-on-surface-variant">Last.fm &amp; ListenBrainz API</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="password"
                        autoComplete="off"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder="Last.fm API Key (leave blank to keep)"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                      <input
                        type="password"
                        autoComplete="off"
                        value={apiSecret}
                        onChange={(e) => setApiSecret(e.target.value)}
                        placeholder="Last.fm API Secret (leave blank to keep)"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                      <input
                        type="password"
                        autoComplete="off"
                        value={sessionKey}
                        onChange={(e) => setSessionKey(e.target.value)}
                        placeholder="Last.fm Session Key (leave blank to keep)"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                      <input
                        type="password"
                        autoComplete="off"
                        value={lbToken}
                        onChange={(e) => setLbToken(e.target.value)}
                        placeholder="ListenBrainz User Token (leave blank to keep)"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold"
                    >
                      Save scrobbling keys
                    </button>
                  </form>

                  <div data-setting="waybar" className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high">
                    <div className="min-w-0 pr-3">
                      <span className="text-sm font-medium text-on-surface">Waybar / Hyprland Live JSON &amp; Lyrics</span>
                      <p className="text-xs text-on-surface-variant truncate">
                        Exports to <span className="font-mono text-primary">{waybarPath}</span>
                      </p>
                      <p className="text-xs text-on-surface-variant">
                        For live lyrics, poll <code>/api/v1/waybar</code> with the Local Control API enabled.
                      </p>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={waybarExport}
                      onClick={() => {
                        const next = !waybarExport;
                        setWaybarExport(next);
                        window.electronAPI?.desktop?.setWaybarExport(next);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary ${
                        waybarExport ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                      }`}
                    >
                      {waybarExport ? 'On' : 'Off'}
                    </button>
                  </div>
                </section>
              )}

              {/* ADV 11: Downloads, Backup & Shortcuts */}
              {showGroup('adv_downloads') && (
                <section data-setting="adv_downloads_backup" className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <Download className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Downloads & Backups</h2>
                      <p className="text-xs text-on-surface-variant">Offline save format & full library backup</p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center flex-wrap gap-2">
                      <span className="text-xs font-semibold text-on-surface-variant">Download format:</span>
                      {(['original', 'flac', 'mp3', 'opus'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          aria-pressed={downloadFormat === fmt}
                          onClick={() => setDesktopSetting({ downloadFormat: fmt })}
                          className={`px-3 py-1 rounded-lg text-xs font-bold uppercase transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary ${
                            downloadFormat === fmt
                              ? 'bg-primary text-on-primary'
                              : 'bg-surface-container-high text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface'
                          }`}
                        >
                          {fmt}
                        </button>
                      ))}
                    </div>

                    <div className="flex items-center gap-2.5">
                      <span className="text-xs font-semibold text-on-surface-variant">Embed tags &amp; cover art</span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={embedMetadataAndLyrics}
                        onClick={() => setDesktopSetting({ embedMetadataAndLyrics: !embedMetadataAndLyrics })}
                        className={`px-3 py-1 rounded-xl text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary ${
                          embedMetadataAndLyrics
                            ? 'bg-primary text-on-primary'
                            : 'bg-surface-container-highest text-on-surface-variant hover:text-on-surface'
                        }`}
                      >
                        {embedMetadataAndLyrics ? 'On' : 'Off'}
                      </button>
                    </div>
                  </div>

                  <div data-setting="backup" className="flex flex-wrap items-center gap-3 pt-2">
                    <button
                      type="button"
                      onClick={handleExportBackup}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary/15 text-primary text-xs font-bold hover:bg-primary/25 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                    >
                      <HardDriveDownload size={14} /> Export backup (.json)
                    </button>
                    <button
                      type="button"
                      onClick={handleImportBackup}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-surface-container-high text-on-surface text-xs font-bold hover:bg-surface-container-highest transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                    >
                      Restore from backup
                    </button>
                  </div>

                  <div data-setting="shortcuts" className="pt-3 space-y-3">
                    <div className="flex items-center justify-between flex-wrap gap-2">
                      <div className="flex items-center gap-2">
                        <Keyboard size={16} className="text-primary" />
                        <p className="text-xs font-bold text-on-surface">Keyboard Shortcuts &amp; Global Hotkeys</p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={keyboardShortcutsEnabled}
                          onClick={() => {
                            const next = !keyboardShortcutsEnabled;
                            usePlayerStore.setState({ keyboardShortcutsEnabled: next });
                            window.electronAPI?.db?.updateSettings({ keyboardShortcutsEnabled: next });
                          }}
                          className={`px-3 py-1 rounded-lg text-[11px] font-bold transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary ${
                            keyboardShortcutsEnabled
                              ? 'bg-primary text-on-primary'
                              : 'bg-surface-container-highest text-on-surface-variant hover:text-on-surface'
                          }`}
                        >
                          {keyboardShortcutsEnabled ? 'Enabled' : 'Disabled'}
                        </button>
                        <button
                          type="button"
                          onClick={resetAllHotkeys}
                          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-surface-container-high hover:bg-surface-container-highest text-[11px] font-semibold text-on-surface-variant hover:text-on-surface transition-colors"
                        >
                          <RotateCcw size={12} /> Reset defaults
                        </button>
                      </div>
                    </div>

                    {(['local', 'global'] as const).map((scope) => {
                      const defs = HOTKEY_DEFINITIONS.filter((d) => d.scope === scope);
                      return (
                        <div key={scope} className="space-y-1.5">
                          <p className="text-[11px] font-semibold uppercase tracking-wide text-on-surface-variant">
                            {scope === 'local' ? 'In-app shortcuts' : 'Global system hotkeys'}
                          </p>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {defs.map((def) => {
                              const current =
                                scope === 'local'
                                  ? localHotkeys[def.action as LocalHotkeyAction]
                                  : globalHotkeys[def.action as GlobalHotkeyAction];
                              const conflicts = hotkeyConflicts.get(def.action) ?? [];
                              const isRecording = recordingHotkey === def.action;
                              return (
                                <div
                                  key={def.action}
                                  className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-surface-container-high border border-[var(--glass-edge)]"
                                >
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-on-surface truncate">{def.label}</p>
                                    {conflicts.length > 0 ? (
                                      <p className="text-[10px] text-amber-400 truncate">
                                        Conflict with {conflicts.map((a) => HOTKEY_DEFINITIONS.find((x) => x.action === a)?.label ?? a).join(', ')}
                                      </p>
                                    ) : (
                                      <p className="text-[10px] text-on-surface-variant truncate">{def.description}</p>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setRecordingHotkey(isRecording ? null : def.action)}
                                      className={`px-2 py-1 rounded-lg font-mono text-[10px] font-bold border transition-colors min-w-[68px] text-center ${
                                        isRecording
                                          ? 'bg-primary text-on-primary border-primary animate-pulse'
                                          : conflicts.length > 0
                                          ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                          : 'bg-surface-container-highest text-primary border-[var(--glass-edge)] hover:border-primary/50'
                                      }`}
                                      title="Click to record shortcut (Esc cancels, Backspace clears)"
                                    >
                                      {isRecording ? 'Press key…' : current ? formatHotkey(current) : 'Unbound'}
                                    </button>
                                    {current && !isRecording && (
                                      <button
                                        type="button"
                                        onClick={() => saveHotkeyBinding(def.action, def.scope, '')}
                                        className="p-1 rounded hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface"
                                        title="Clear binding"
                                        aria-label={`Clear ${def.label} shortcut`}
                                      >
                                        <X size={12} />
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
