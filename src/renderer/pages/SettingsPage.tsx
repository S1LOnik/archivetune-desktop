import { useShallow } from 'zustand/react/shallow';
import CacheSettings from '../components/CacheSettings';
import DesktopUpdates from '../components/DesktopUpdates';
import HomeSectionsEditor from '../components/HomeSectionsEditor';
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
} from 'lucide-react';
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
  SETTINGS_PRESETS,
  SettingsPresetId,
  detectActiveSettingsPreset,
  getSettingsPresetById,
} from '../../shared/settingsPresets';
import {
  ADVANCED_GROUP_COUNT,
  ADVANCED_ITEM_COUNT,
  searchSettings,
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

const PLAYER_STYLES: Array<{ id: PlayerStyleId; name: string; desc: string }> = [
  { id: 'flamingo', name: 'Flamingo (Apple Music)', desc: 'Сплит-лейаут, динамическая обложка и свечение караоке' },
  { id: 'v8_immersive', name: 'V8 Immersive Extended', desc: 'Полноэкранный Motion Canvas и матовый док' },
  { id: 'v10_expressive', name: 'V10 Expressive', desc: 'Центрированный M3 Expressive дизайн' },
  { id: 'bitchord', name: 'BitChord', desc: 'Контрастный минималистичный плеер' },
  { id: 'simpmusic', name: 'SimpMusic', desc: 'Карточный интерфейс с синхронными текстами' },
  { id: 'spatialflow', name: 'SpatialFlow', desc: '3D-объёмная обложка и амбиент-подсветка' },
  { id: 'tiktok', name: 'TikTok Vertical', desc: 'Вертикальный полноэкранный поток' },
  { id: 'classic', name: 'Classic ArchiveTune', desc: 'Классический стиль ArchiveTune' },
];

const AUTOMIX_MODES: Array<{ id: AutomixMode; label: string; desc: string }> = [
  { id: 'auto', label: 'Smart Auto', desc: 'Анализ BPM/Intro-Outro (подбор перехода автоматически)' },
  { id: 'dj_blend', label: 'DJ Equal-Power + Filter', desc: 'Плавный кроссфейд с низкочастотным фильтром' },
  { id: 'filter_ride', label: 'Filter Ride', desc: 'Мягкий срез басов уходящего трека' },
  { id: 'equal_power', label: 'Equal-Power Fade', desc: 'Равномерный S-curve кроссфейд' },
  { id: 'gapless', label: 'Pure Gapless', desc: 'Без наложения, нулевой зазор' },
];

const SPONSORBLOCK_CATEGORIES = [
  { id: 'sponsor', label: 'Спонсоры' },
  { id: 'intro', label: 'Интро / Заставки' },
  { id: 'outro', label: 'Аутро / Титры' },
  { id: 'music_offtopic', label: 'Немузыкальные вставки' },
  { id: 'selfpromo', label: 'Самореклама' },
  { id: 'interaction', label: 'Призывы подписаться' },
];

export default function SettingsPage() {
  const navigate = useNavigate();
  const { reducedMotion, presetId, panelTransition } = useInterfaceMotion();
  const [previewAtEnd, setPreviewAtEnd] = useState(false);
  const homeSectionRef = useRef<HTMLElement | null>(null);

  const {
    theme,
    setTheme,
    seedColor,
    setSeedColor,
    dynamicColorFromArt,
    setDynamicColorFromArt,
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
    audioCompressor,
    exponentialVolume,
    pitchSemitones,
    bassBoost,
    stereoWidener,
    silenceSkip,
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
    audioCompressor: state.audioCompressor,
    exponentialVolume: state.exponentialVolume,
    pitchSemitones: state.pitchSemitones,
    bassBoost: state.bassBoost,
    stereoWidener: state.stereoWidener,
    silenceSkip: state.silenceSkip,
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
    pushToast('Аудио-выход обновлён', 'success');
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
      const res = await window.electronAPI?.scrobble?.configure(apiKey, apiSecret, sessionKey);
      setDesktopSetting({
        lastfmApiKey: apiKey,
        lastfmSecret: apiSecret,
        lastfmSessionKey: sessionKey,
        listenBrainzToken: lbToken,
      });
      if (res?.ok) {
        pushToast('Настройки Last.fm & ListenBrainz сохранены', 'success');
      } else {
        pushToast('Параметры сохранены локально', 'info');
      }
    } catch {
      pushToast('Ошибка сохранения Last.fm', 'error');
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
    if (res?.ok) pushToast(`Бэкап сохранён: ${res.filePath}`, 'success');
    else pushToast('Экспорт отменён', 'info');
  };

  const handleImportBackup = async () => {
    const res = await window.electronAPI?.db?.importBackup();
    if (res?.state) {
      pushToast('Резервная копия восстановлена. Перезапустите приложение, чтобы применить изменения.', 'success');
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
    pushToast(`Применён профиль «${preset.label}»`, 'success');
  };

  const searchResult = useMemo(() => searchSettings(searchQuery), [searchQuery]);
  const isSearching = searchResult.isSearching;
  const showGroup = (group: Parameters<typeof searchResult.matchedGroups.has>[0]) =>
    !isSearching || searchResult.matchedGroups.has(group);
  const showAdvancedSection =
    advancedExpanded || (isSearching && searchResult.matchedAdvancedGroups.size > 0);

  const openHomeCustomization = () => {
    setAdvancedExpanded(true);
    setTimeout(() => {
      homeSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  return (
    <div className="screen screen-settings">
      <header className="screen-header">
        <h1>Настройки</h1>
        <button
          onClick={() => void syncAllPlatforms(true)}
          disabled={syncingAll}
          className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold shadow-md hover:opacity-90 disabled:opacity-50"
        >
          {syncingAll ? 'Синхронизация…' : 'Синхронизировать медиатеку'}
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
          aria-label="Поиск по настройкам"
          placeholder="Поиск настроек (эквалайзер, dsp, smart dj, кэш, тема, главная, трей…)"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="w-full rounded-2xl bg-surface-container-high pl-10 pr-24 py-3 text-sm text-on-surface placeholder:text-on-surface-variant/75 border border-outline-variant/20 focus:outline-none focus:ring-2 focus:ring-primary/50"
        />
        {isSearching && (
          <div className="absolute right-2.5 top-1/2 -translate-y-1/2 flex items-center gap-2">
            <span className="rounded-lg bg-primary/15 px-2 py-0.5 text-[11px] font-bold text-primary tabular-nums">
              {searchResult.totalMatches}
            </span>
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Очистить поиск"
              className="rounded-lg p-1 text-on-surface-variant hover:bg-surface-container-highest hover:text-on-surface"
            >
              <X size={15} />
            </button>
          </div>
        )}
      </div>

      {/* Top 3 One-Tap Profile Presets */}
      {!isSearching && (
        <section aria-label="Профили настроек" className="settings-section p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-on-surface">Быстрые профили</h2>
              <p className="text-xs text-on-surface-variant">
                Переключение стиля плеера, эффектов, Smart DJ, EQ и секций главной в один клик
              </p>
            </div>
            {activePreset === 'custom' && (
              <span
                data-testid="custom-preset-badge"
                className="inline-flex items-center gap-1.5 rounded-full bg-primary/15 px-3 py-1 text-xs font-bold text-primary border border-primary/30"
              >
                Свой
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
                      : 'border-outline-variant/20 bg-surface-container-high hover:bg-surface-container-highest'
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
                      {isActive ? 'Активен' : preset.badge}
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
          <p className="text-sm font-bold text-on-surface">Ничего не найдено по запросу «{searchQuery}»</p>
          <p className="text-xs text-on-surface-variant">
            Попробуйте: эквалайзер, dsp, smart dj, кэш, тема, главная, connect, трей, обновления
          </p>
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold"
          >
            Сбросить поиск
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
                <h2 className="text-base font-bold text-on-surface">Оформление</h2>
                <p className="text-xs text-on-surface-variant">
                  Тема, масштаб, цвета и стиль плеера
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={openHomeCustomization}
              className="inline-flex items-center gap-1.5 rounded-xl bg-surface-container-high px-3.5 py-2 text-xs font-bold text-on-surface hover:bg-surface-container-highest"
            >
              <Home size={14} className="text-primary" />
              Настроить главную
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold text-on-surface-variant mb-2 block">Тема</label>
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
                    {{ dark: 'Тёмная', amoled: 'AMOLED', light: 'Светлая' }[mode]}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-semibold text-on-surface-variant">Масштаб интерфейса</label>
                <span className="text-xs font-bold text-primary tabular-nums">{Math.round(uiScale * 100)}%</span>
              </div>
              <input
                type="range"
                aria-label="Масштаб интерфейса"
                min={0.85}
                max={1.25}
                step={0.05}
                value={uiScale}
                onChange={(e) => setUiScale(parseFloat(e.target.value))}
                className="w-full accent-primary cursor-pointer"
              />
            </div>
          </div>

          <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high">
            <div>
              <span className="text-sm font-semibold text-on-surface">Цвета из обложки</span>
              <p className="text-xs text-on-surface-variant">Меняет акцент интерфейса при смене трека</p>
            </div>
            <button
              aria-pressed={dynamicColorFromArt}
              onClick={() => setDynamicColorFromArt(!dynamicColorFromArt)}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-bold ${
                dynamicColorFromArt ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
              }`}
            >
              {dynamicColorFromArt ? 'Автоматически' : 'Вручную'}
            </button>
          </div>

          <div>
            <label className="text-xs font-semibold text-on-surface-variant mb-2 block">Базовый цвет</label>
            <div className="flex flex-wrap gap-3">
              {SEED_COLORS.map((c) => (
                <button
                  key={c.hex}
                  onClick={() => setSeedColor(c.hex)}
                  className={`w-8 h-8 rounded-full transition-transform ${
                    seedColor === c.hex ? 'scale-110 ring-2 ring-primary ring-offset-2 ring-offset-surface' : 'hover:scale-105'
                  }`}
                  style={{ backgroundColor: c.hex }}
                  title={c.name}
                />
              ))}
              <input
                type="color"
                aria-label="Свой базовый цвет"
                title="Свой базовый цвет"
                value={seedColor}
                onChange={(event) => setSeedColor(event.target.value)}
                className="color-picker"
              />
            </div>
          </div>

          <div>
            <label className="text-xs font-semibold text-on-surface-variant mb-2 block">Стиль полноэкранного плеера</label>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {PLAYER_STYLES.map((st) => {
                const active = playerStyle === st.id;
                return (
                  <button
                    key={st.id}
                    onClick={() => setPlayerStyle(st.id)}
                    className={`text-left p-3 rounded-xl transition-all ${
                      active
                        ? 'bg-primary/15 text-on-surface ring-1 ring-primary/40'
                        : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
                    }`}
                  >
                    <p className="text-xs font-bold text-on-surface">{st.name}</p>
                    <p className="text-[11px] text-on-surface-variant mt-0.5 line-clamp-2">{st.desc}</p>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* DAILY SURFACE 2: Audio Quality & Sources */}
      {showGroup('daily_audio_sources') && (
        <section className="settings-section p-5 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="flex items-center gap-3">
              <Volume2 className="text-primary" size={22} />
              <div>
                <h2 className="text-base font-bold text-on-surface">Звук и источники</h2>
                <p className="text-xs text-on-surface-variant">
                  Устройство вывода, приоритет качества, Crossfade и Smart DJ
                </p>
              </div>
            </div>
            <button
              onClick={() => navigate('/integrations')}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold"
            >
              <PlugZap size={14} /> Интеграции &amp; Зеркала
            </button>
          </div>

          <div>
            <label className="text-xs font-semibold text-on-surface-variant mb-2 block">
              Устройство вывода
            </label>
            <select
              value={audioDevice || 'auto'}
              onChange={(e) => void handleAudioDeviceChange(e.target.value)}
              className="w-full bg-surface-container-high rounded-xl px-3.5 py-2.5 text-xs font-semibold text-on-surface outline-none"
            >
              <option value="auto">Системное устройство по умолчанию</option>
              {audioDevices.map((dev) => (
                <option key={dev.id} value={dev.id}>
                  {dev.description || dev.id}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-xs font-semibold text-on-surface-variant mb-2 block">
              Предпочитаемый источник звука
            </label>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'auto', label: 'Авто' },
                  { id: 'spotify', label: 'Spotify' },
                  { id: 'tidal', label: 'Tidal FLAC' },
                  { id: 'qobuz', label: 'Qobuz Hi-Res' },
                  { id: 'youtube', label: 'YouTube Music' },
                  { id: 'deezer', label: 'Deezer' },
                  { id: 'jiosaavn', label: 'JioSaavn' },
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
              <div className="flex justify-between text-xs font-bold">
                <span>Кроссфейд</span>
                <span className="text-primary">{crossfade} сек</span>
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
                <p className="text-[11px] text-on-surface-variant">Умный подбор переходов</p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                  smartDjAutomix ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                }`}
              >
                {smartDjAutomix ? 'Вкл' : 'Выкл'}
              </span>
            </button>

            <button
              onClick={() => setAutoUpgradeLossless(!autoUpgradeLossless)}
              className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
            >
              <div>
                <p className="text-xs font-bold text-on-surface">Smart Auto-Switch</p>
                <p className="text-[11px] text-on-surface-variant">Переключение на FLAC/Hi-Res</p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                  autoUpgradeLossless ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                }`}
              >
                {autoUpgradeLossless ? 'Вкл' : 'Выкл'}
              </span>
            </button>
          </div>
        </section>
      )}

      {/* DAILY SURFACE 3: ArchiveTune Connect */}
      {showGroup('daily_connect') && (
        <section className="settings-section p-5 space-y-5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <Wifi className="text-[#1DB954]" size={22} />
              <div>
                <h2 className="text-base font-semibold text-on-surface">ArchiveTune Connect</h2>
                <p className="text-xs text-on-surface-variant">
                  Синхронизация устройств, 1-click handoff и единая статистика прослушивания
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
                  ? 'bg-[#1DB954] text-black'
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
                    className="w-full px-3 py-2 text-sm rounded-xl bg-surface-container-high text-on-surface border border-outline-variant/20 focus:outline-none focus:ring-1 focus:ring-primary"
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
                      className="w-full px-3 py-2 text-sm rounded-xl bg-surface-container-high text-on-surface border border-outline-variant/20 focus:outline-none focus:ring-1 focus:ring-primary"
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

              <div className="flex flex-wrap items-center justify-between gap-4 p-3.5 rounded-xl bg-surface-container-high/60 border border-outline-variant/20">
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
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-container text-xs font-medium text-on-surface hover:bg-surface-container-highest transition-colors"
                    >
                      <RefreshCw size={13} />
                      Обновить PIN
                    </button>
                    <button
                      onClick={handleCopyPairingUri}
                      className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-surface-container text-xs font-medium text-on-surface hover:bg-surface-container-highest transition-colors"
                    >
                      {copiedUri ? <Check size={13} className="text-[#1DB954]" /> : <Copy size={13} />}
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
                    Автодоверие в локальной сети и Tailscale (без PIN)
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
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold transition-colors shrink-0 ${
                    connectStatus.autoTrustLocalNetwork
                      ? 'bg-primary text-on-primary'
                      : 'bg-surface-container-high text-on-surface-variant'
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
                              {isLocal ? `Этот ПК (${dev.deviceName})` : dev.deviceName}
                            </p>
                            <p className="text-[11px] text-on-surface-variant">
                              {dev.isActive ? 'Активно' : dev.isOnline ? 'Онлайн' : 'Офлайн'}
                            </p>
                          </div>
                        </div>
                        {!isLocal && (
                          <button
                            onClick={() => window.electronAPI?.connect?.unpairDevice(dev.deviceId)}
                            className="flex shrink-0 items-center gap-1 text-xs text-error hover:underline"
                          >
                            <Trash2 size={12} />
                            Отвязать
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-outline-variant/20">
                <div className="text-xs text-on-surface-variant">
                  Синхронизировано событий:{' '}
                  <span className="font-semibold text-on-surface">
                    {statsSummary?.totalEvents ?? 0}
                  </span>
                  {statsSummary?.lastSyncAtMs && (
                    <>
                      {' • '}Последняя синхронизация:{' '}
                      {new Date(statsSummary.lastSyncAtMs).toLocaleTimeString([], {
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
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface-container-high text-xs font-medium text-on-surface hover:bg-surface-container-highest transition-colors"
                >
                  <RefreshCw size={12} />
                  Синхронизировать сейчас
                </button>
              </div>
            </>
          )}
        </section>
      )}

      {/* DAILY SURFACE 4: Updates */}
      {showGroup('daily_updates') && <DesktopUpdates />}

      {/* COLLAPSIBLE «Расширенные» (Advanced) SECTION */}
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
                  <span className="text-base font-bold text-on-surface">Расширенные</span>
                  <span className="rounded-full bg-primary/15 px-2.5 py-0.5 text-[11px] font-bold text-primary">
                    {isSearching
                      ? `${searchResult.matchedAdvancedGroups.size} найдено`
                      : `${ADVANCED_GROUP_COUNT} групп · ${ADVANCED_ITEM_COUNT} разделов`}
                  </span>
                </div>
                <p className="text-xs text-on-surface-variant mt-0.5">
                  Эквалайзер, тонкий DSP, анимации, секции главной, кэш, тексты, SponsorBlock, системный трей и бэкапы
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
                <section className="settings-section p-5 space-y-5">
                  <div className="flex items-center gap-3">
                    <Palette className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Тонкое оформление и анимации</h2>
                      <p className="text-xs text-on-surface-variant">
                        Матовое стекло, визуализатор, пружины и плотность списков
                      </p>
                    </div>
                  </div>

                  <div role="group" aria-labelledby="glass-effect-label" className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-container-high p-3">
                    <span id="glass-effect-label" className="text-sm font-semibold">Матовое стекло</span>
                    <div className="flex flex-wrap gap-2">
                      {([
                        ['off', 'Без размытия'], ['soft', 'Мягкое'], ['full', 'Выраженное'],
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

                  <div className="flex items-center justify-between flex-wrap gap-3 p-3 rounded-xl bg-surface-container-high">
                    <div className="flex items-center gap-2.5">
                      <Activity size={18} className="text-primary" />
                      <div>
                        <span className="text-sm font-semibold text-on-surface">Визуализатор</span>
                        <p className="text-xs text-on-surface-variant">Отображение спектра в полноэкранном плеере</p>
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
                          {{ bars: 'Столбцы', wave: 'Волна', circular: 'Круг' }[st]}
                        </button>
                      ))}
                      <button
                        aria-pressed={visualizerEnabled}
                        onClick={() => setVisualizer(!visualizerEnabled)}
                        className={`px-3 py-1 rounded-lg text-[11px] font-bold ${
                          visualizerEnabled ? 'bg-primary text-on-primary' : 'bg-surface-container text-on-surface-variant'
                        }`}
                      >
                        {visualizerEnabled ? 'Включён' : 'Выключен'}
                      </button>
                    </div>
                  </div>

                  <section aria-labelledby="motion-preset-heading" className="rounded-2xl bg-surface-container-high/70 p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <h3 id="motion-preset-heading" className="text-sm font-bold">Анимации интерфейса</h3>
                      <button
                        type="button"
                        onClick={() => setPreviewAtEnd((value) => !value)}
                        disabled={reducedMotion}
                        className="rounded-xl bg-primary/15 px-3 py-2 text-xs font-bold text-primary hover:bg-primary/25 disabled:opacity-50"
                      >
                        Проверить анимацию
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
                      <p className="text-xs text-on-surface-variant">Сокращение движения включено. Пресет сохранится для обычного режима.</p>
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
                    <button
                      onClick={() => setAppearance({ ambientBackgroundBlur: !ambientBackgroundBlur })}
                      className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
                    >
                      <div>
                        <p className="text-xs font-bold text-on-surface">Размытая обложка на фоне</p>
                        <p className="text-[11px] text-on-surface-variant">Динамическая подсветка из обложки на фоне</p>
                      </div>
                      <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${ambientBackgroundBlur ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                        {ambientBackgroundBlur ? 'Вкл' : 'Выкл'}
                      </span>
                    </button>
                    <button
                      aria-pressed={reduceInterfaceMotion}
                      onClick={() => setAppearance({ reduceInterfaceMotion: !reduceInterfaceMotion })}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-surface-container-high text-left"
                    >
                      <div>
                        <p className="text-xs font-bold text-on-surface">Меньше анимации</p>
                        <p className="text-[11px] text-on-surface-variant">Без пружинных переходов, инерции карусели и движения визуализатора</p>
                      </div>
                      <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                        reduceInterfaceMotion ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                      }`}>{reduceInterfaceMotion ? 'Вкл' : 'Выкл'}</span>
                    </button>
                    <button
                      onClick={() => setAppearance({ compactTrackRows: !compactTrackRows })}
                      className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
                    >
                      <div>
                        <p className="text-xs font-bold text-on-surface">Компактные списки треков</p>
                        <p className="text-[11px] text-on-surface-variant">Уменьшенные отступы для больших медиатек</p>
                      </div>
                      <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${compactTrackRows ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                        {compactTrackRows ? 'Вкл' : 'Выкл'}
                      </span>
                    </button>
                  </div>
                </section>
              )}

              {/* ADV 2: Home Sections & Order */}
              {showGroup('adv_home') && (
                <section ref={homeSectionRef} id="settings-adv-home" className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <SlidersHorizontal className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Главная: секции и порядок</h2>
                      <p className="text-xs text-on-surface-variant">
                        Порядок, видимость и плотность блоков на главной странице
                      </p>
                    </div>
                  </div>
                  <HomeSectionsEditor listClassName="max-h-[60vh] overflow-y-auto" />
                </section>
              )}

              {/* ADV 3: Recommendations & Source Blend */}
              {showGroup('adv_recommendations') && (
                <section className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <SlidersHorizontal className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-semibold text-on-surface">Recommendations &amp; Source Blend</h2>
                      <p className="text-xs text-on-surface-variant">Control how Spotify and YouTube Music are mixed on your Home feed</p>
                    </div>
                  </div>

                  <div className="space-y-3 bg-surface-container-high rounded-xl p-4">
                    <div className="flex items-center justify-between text-xs font-semibold">
                      <span className="text-[#1DB954]">Spotify {spotifyRatio}%</span>
                      <span className="text-on-surface-variant">Mix Ratio</span>
                      <span className="text-red-400">YouTube {100 - spotifyRatio}%</span>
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
                          <p className="text-xs font-semibold text-on-surface">Миксы для вас (Mixes for you)</p>
                          <p className="text-[11px] text-on-surface-variant">Desktop history mixes strip (30 / 60 / 90)</p>
                        </div>
                        <button
                          onClick={() => setShowMixesForYou(!showMixesForYou)}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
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
                          <p className="text-xs font-semibold text-on-surface">Быстрый набор (Speed dial)</p>
                          <p className="text-[11px] text-on-surface-variant">YTM + Spotify semi-random discovery strip</p>
                        </div>
                        <button
                          onClick={() => setShowSpeedDial(!showSpeedDial)}
                          className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors shrink-0 ${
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
                <section className="settings-section p-5 space-y-5">
                  <div className="flex items-center gap-3">
                    <Volume2 className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Детальные параметры Smart DJ и DSP</h2>
                      <p className="text-xs text-on-surface-variant">
                        Режим AutoMix, скорость, сдвиг тона, усиление баса, нормализация и предзагрузка
                      </p>
                    </div>
                  </div>

                  <div>
                    <label className="text-xs font-semibold text-on-surface-variant mb-2 block">Режим перехода AutoMix</label>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                      {AUTOMIX_MODES.map((m) => (
                        <button
                          key={m.id}
                          onClick={() => setAutomixMode(m.id)}
                          className={`p-2.5 rounded-xl text-left transition-all ${
                            automixMode === m.id
                              ? 'bg-primary/15'
                              : 'bg-surface-container-high'
                          }`}
                        >
                          <p className="text-xs font-bold text-on-surface">{m.label}</p>
                          <p className="text-[10px] text-on-surface-variant mt-0.5">{m.desc}</p>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Скорость (Tempo / Speed)</span>
                        <span className="text-primary">{speed.toFixed(2)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={2.0}
                        step={0.05}
                        value={speed}
                        onChange={(e) => void changeSpeed(Number(e.target.value))}
                        className="w-full accent-primary cursor-pointer"
                      />
                    </div>

                    <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Сдвиг тона (Pitch Shift)</span>
                        <span className="text-primary">{pitchSemitones > 0 ? `+${pitchSemitones}` : pitchSemitones} st</span>
                      </div>
                      <input
                        type="range"
                        min={-6}
                        max={6}
                        step={1}
                        value={pitchSemitones}
                        onChange={(e) => setDspOption({ pitchSemitones: Number(e.target.value) })}
                        className="w-full accent-primary cursor-pointer"
                      />
                    </div>

                    <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Bass Boost (+60Hz)</span>
                        <span className="text-primary">+{bassBoost} dB</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={12}
                        step={1}
                        value={bassBoost}
                        onChange={(e) => setDspOption({ bassBoost: Number(e.target.value) })}
                        className="w-full accent-primary cursor-pointer"
                      />
                    </div>

                    <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
                      <div className="flex justify-between text-xs font-bold">
                        <span>Stereo Widener (Пространственная сцена)</span>
                        <span className="text-primary">{Math.round(stereoWidener * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.1}
                        value={stereoWidener}
                        onChange={(e) => setDspOption({ stereoWidener: Number(e.target.value) })}
                        className="w-full accent-primary cursor-pointer"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Gapless внутри альбома', desc: 'Бесшовное переключение', val: gaplessAlbum, fn: () => setGaplessAlbum(!gaplessAlbum) },
                      { label: 'Нормализация (dynaudnorm)', desc: 'Выравнивание громкости', val: normalization, fn: () => void toggleNormalization(!normalization) },
                      { label: 'Аудио-компрессор', desc: 'Мягкий лимитер пиков', val: audioCompressor, fn: () => setDspOption({ audioCompressor: !audioCompressor }) },
                      { label: 'Плавная регулировка громкости', desc: 'Более точная настройка на малой громкости', val: exponentialVolume, fn: () => setDspOption({ exponentialVolume: !exponentialVolume }) },
                      { label: 'Пропуск тишины (Skip Silence)', desc: 'Обрезка тихих пауз в начале и конце', val: silenceSkip, fn: () => setDspOption({ silenceSkip: !silenceSkip }) },
                      { label: 'Авто-радио после конца очереди', desc: 'Бесконечный автоплей похожих треков', val: autoRadioOnQueueEnd, fn: () => setDspOption({ autoRadioOnQueueEnd: !autoRadioOnQueueEnd }) },
                      { label: 'Предзагрузка трека (Deck B Prebuffer)', desc: 'Мгновенный старт следующего трека в памяти', val: prebufferNextTrack, fn: () => setDspOption({ prebufferNextTrack: !prebufferNextTrack }) },
                    ].map((item) => (
                      <button
                        key={item.label}
                        onClick={item.fn}
                        className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
                      >
                        <div>
                          <p className="text-xs font-bold text-on-surface">{item.label}</p>
                          <p className="text-[11px] text-on-surface-variant">{item.desc}</p>
                        </div>
                        <span
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                            item.val ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                          }`}
                        >
                          {item.val ? 'Вкл' : 'Выкл'}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}

              {/* ADV 5: 10-Band Parametric Equalizer */}
              {showGroup('adv_eq') && (
                <section className="settings-section p-5 space-y-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-3">
                      <Sliders size={18} className="text-primary" />
                      <span className="text-sm font-bold text-on-surface">10-полосный параметрический эквалайзер</span>
                      <button
                        onClick={() => setEqualizerState(!eqEnabled, eqBands, eqPreset)}
                        className={`px-3 py-1 rounded-lg text-xs font-bold ${
                          eqEnabled ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                        }`}
                      >
                        {eqEnabled ? 'ВКЛ' : 'ВЫКЛ (BYPASS)'}
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {Object.keys(EQ_PRESET_MAP).map((presetName) => (
                        <button
                          key={presetName}
                          onClick={() => setEqualizerState(true, EQ_PRESET_MAP[presetName], presetName)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                            eqPreset === presetName && eqEnabled
                              ? 'bg-primary text-on-primary'
                              : 'bg-surface-container-high text-on-surface-variant hover:text-on-surface'
                          }`}
                        >
                          {presetName}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-5 sm:grid-cols-10 gap-2 pt-2">
                    {EQ_LABELS.map((label, idx) => {
                      const val = eqBands[idx] ?? 0;
                      return (
                        <div key={label} className="flex flex-col items-center bg-surface-container-high p-2 rounded-xl gap-1.5">
                          <span className="text-[10px] font-bold text-primary tabular-nums">
                            {val > 0 ? `+${val}` : val}dB
                          </span>
                          <input
                            type="range"
                            min={-12}
                            max={12}
                            step={0.5}
                            value={val}
                            onChange={(e) => {
                              const nextBands = [...eqBands];
                              nextBands[idx] = parseFloat(e.target.value);
                              setEqualizerState(true, nextBands, 'Custom');
                            }}
                            className="w-full accent-primary cursor-pointer"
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
                <section className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <Radio className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Маршрутизация источников и медиатека</h2>
                      <p className="text-xs text-on-surface-variant">Порог совпадения, резервный поиск, провайдеры и синхронизация</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Приоритет Lossless над 100% совпадением', desc: 'Выбирать FLAC даже если lossy-источник ближе на 1-2%', val: extSettings.preferLosslessOverExact, fn: () => updateExtSetting({ preferLosslessOverExact: !extSettings.preferLosslessOverExact }) },
                      { label: 'Universal Fallback (Резервный поиск)', desc: 'Авто-переход на рабочее зеркало при ошибке потока', val: universalFallback, fn: () => setUniversalFallback(!universalFallback) },
                      {
                        label: 'Smart Switch уведомления (Тосты)',
                        desc: 'Показывать всплывающий бейдж при смене источника',
                        val: showSmartSwitchToasts,
                        fn: () => setDesktopSetting({ showSmartSwitchToasts: !showSmartSwitchToasts }),
                      },
                    ].map((b) => (
                      <button
                        key={b.label}
                        onClick={b.fn}
                        className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-left"
                      >
                        <div>
                          <p className="text-xs font-bold text-on-surface">{b.label}</p>
                          <p className="text-[11px] text-on-surface-variant">{b.desc}</p>
                        </div>
                        <span className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${b.val ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                          {b.val ? 'Вкл' : 'Выкл'}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div className="p-3.5 rounded-xl bg-surface-container-high space-y-2">
                    <div className="flex justify-between text-xs font-bold">
                      <span>Порог схожести трека для авто-переключения (Smart Match Threshold)</span>
                      <span className="text-primary">{extSettings.autoSwitchThreshold}% совпадение</span>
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
                      Если найденный на Tidal / Qobuz / Deezer трек совпадает по названию, артисту и длительности минимум на {extSettings.autoSwitchThreshold}%, плеер сам переключится на него.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-bold text-on-surface-variant block">
                      Включённые аудио-провайдеры (можно отключить любой источник):
                    </label>
                    <div className="flex flex-wrap gap-2">
                      {(['tidal', 'qobuz', 'deezer', 'youtube', 'soundcloud', 'jiosaavn', 'apple', 'spotify'] as AudioSourceId[]).map((src) => {
                        const active = enabledSources?.[src] !== false;
                        return (
                          <button
                            key={src}
                            onClick={() => toggleSourceEnabled(src, !active)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition ${
                              active
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-surface-container-high text-on-surface-variant opacity-60'
                            }`}
                          >
                            {src.toUpperCase()}: {active ? 'ВКЛ' : 'ВЫКЛ'}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="pt-2 space-y-2.5">
                    <p className="text-xs font-bold text-on-surface">
                      Общая медиатека (авто-объединение Любимых треков и Плейлистов со всех платформ):
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {[
                        { label: 'Синхр. Spotify', val: extSettings.autoSyncSpotify, fn: () => updateExtSetting({ autoSyncSpotify: !extSettings.autoSyncSpotify }) },
                        { label: 'Синхр. YouTube Music', val: extSettings.autoSyncYtm, fn: () => updateExtSetting({ autoSyncYtm: !extSettings.autoSyncYtm }) },
                        { label: 'Синхр. SoundCloud', val: extSettings.autoSyncSc, fn: () => updateExtSetting({ autoSyncSc: !extSettings.autoSyncSc }) },
                      ].map((s) => (
                        <button
                          key={s.label}
                          onClick={s.fn}
                          className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-xs font-bold"
                        >
                          <span className="text-on-surface">{s.label}</span>
                          <span className={s.val ? 'text-emerald-400' : 'text-on-surface-variant'}>
                            {s.val ? 'Вкл' : 'Выкл'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              )}

              {/* ADV 7: Lyrics, Canvas & AI Content Filter */}
              {showGroup('adv_lyrics') && (
                <section className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <Sparkles className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Тексты песен и Canvas</h2>
                      <p className="text-xs text-on-surface-variant">Караоке по словам, транслитерация, сдвиг тайминга и фильтр AI-контента</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Word-by-Word караоке', val: lyricsWordByWord, fn: () => setLyricsSettings({ lyricsWordByWord: !lyricsWordByWord }) },
                      { label: 'Транслитерация (Ромадзи/Romaja)', val: lyricsRomanize, fn: () => setLyricsSettings({ lyricsRomanize: !lyricsRomanize }) },
                      { label: 'Авто-перевод текста', val: lyricsTranslate, fn: () => setLyricsSettings({ lyricsTranslate: !lyricsTranslate }) },
                      { label: 'Motion Canvas / Видеофоны', val: canvasEnabled, fn: () => setCanvasEnabled(!canvasEnabled) },
                      { label: 'Скрывать AI-генерацию', val: aiContentFilter, fn: () => setDspOption({ aiContentFilter: !aiContentFilter }) },
                    ].map((it) => (
                      <button
                        key={it.label}
                        onClick={it.fn}
                        className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-xs font-bold"
                      >
                        <span className="text-on-surface">{it.label}</span>
                        <span className={`px-2.5 py-1 rounded-lg ${it.val ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'}`}>
                          {it.val ? 'Вкл' : 'Выкл'}
                        </span>
                      </button>
                    ))}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="p-3 rounded-xl bg-surface-container-high space-y-1">
                      <label className="text-[11px] font-bold text-on-surface-variant">Размер шрифта текста</label>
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

                    <div className="p-3 rounded-xl bg-surface-container-high space-y-1">
                      <label className="text-[11px] font-bold text-on-surface-variant">Язык перевода</label>
                      <input
                        type="text"
                        value={lyricsTranslateLang}
                        onChange={(e) => setLyricsSettings({ lyricsTranslateLang: e.target.value })}
                        className="w-full bg-surface-container rounded-lg px-2.5 py-1 text-xs text-on-surface outline-none"
                      />
                    </div>

                    <div className="p-3 rounded-xl bg-surface-container-high space-y-1">
                      <div className="flex justify-between text-[11px] font-bold">
                        <span className="text-on-surface-variant">Синхронизация</span>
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
                </section>
              )}

              {/* ADV 8: SponsorBlock */}
              {showGroup('adv_sponsorblock') && (
                <section className="settings-section p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <Shield className="text-primary" size={22} />
                      <div>
                        <h2 className="text-base font-bold text-on-surface">SponsorBlock (YouTube Music)</h2>
                        <p className="text-xs text-on-surface-variant">Автоматический пропуск интро, рекламы и немузыкальных вставок</p>
                      </div>
                    </div>
                    <button
                      onClick={() => setDspOption({ sponsorBlockEnabled: !sponsorBlockEnabled })}
                      className={`px-3.5 py-1.5 rounded-xl text-xs font-bold ${
                        sponsorBlockEnabled ? 'bg-primary text-on-primary' : 'bg-surface-container-high text-on-surface-variant'
                      }`}
                    >
                      {sponsorBlockEnabled ? 'Включено' : 'Отключено'}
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
              {showGroup('adv_cache') && <CacheSettings />}

              {/* ADV 10: System Integration, Scrobbling & Waybar */}
              {showGroup('adv_system') && (
                <section className="settings-section p-5 space-y-5">
                  <div className="flex items-center gap-3">
                    <Monitor className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Системная интеграция</h2>
                      <p className="text-xs text-on-surface-variant">Системный трей, MPRIS2, Discord RPC, локальный сервер :26538, GPU, Last.fm, ListenBrainz и Waybar</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {[
                      { label: 'Сворачивать в трей при закрытии', val: closeToTray, fn: () => setDesktopSetting({ closeToTray: !closeToTray }) },
                      { label: 'Linux MPRIS2 медиа-контролы', val: mprisEnabled, fn: () => setDesktopSetting({ mprisEnabled: !mprisEnabled }) },
                      { label: 'Discord Rich Presence', val: discordRpc, fn: () => setDesktopSetting({ discordRpc: !discordRpc }) },
                      { label: 'Local HTTP API (127.0.0.1:26538)', val: localApiEnabled, fn: () => setDesktopSetting({ localApiEnabled: !localApiEnabled }) },
                      { label: 'Аппаратное ускорение GPU (перезапуск)', val: hardwareAcceleration, fn: () => setDesktopSetting({ hardwareAcceleration: !hardwareAcceleration }) },
                      { label: 'ListenBrainz Scrobbling', val: listenBrainzEnabled, fn: () => setDesktopSetting({ listenBrainzEnabled: !listenBrainzEnabled }) },
                    ].map((it) => (
                      <button
                        key={it.label}
                        onClick={it.fn}
                        className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high text-xs font-bold"
                      >
                        <span className="text-on-surface">{it.label}</span>
                        <span className={it.val ? 'text-primary' : 'text-on-surface-variant'}>
                          {it.val ? 'Вкл' : 'Выкл'}
                        </span>
                      </button>
                    ))}
                  </div>

                  <form onSubmit={handleSaveScrobble} className="space-y-3 pt-2">
                    <p className="text-xs font-bold text-on-surface-variant">Last.fm &amp; ListenBrainz API</p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="text"
                        value={apiKey}
                        onChange={(e) => setApiKey(e.target.value)}
                        placeholder="Last.fm API Key"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                      <input
                        type="password"
                        value={apiSecret}
                        onChange={(e) => setApiSecret(e.target.value)}
                        placeholder="Last.fm API Secret"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                      <input
                        type="text"
                        value={sessionKey}
                        onChange={(e) => setSessionKey(e.target.value)}
                        placeholder="Last.fm Session Key"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                      <input
                        type="password"
                        value={lbToken}
                        onChange={(e) => setLbToken(e.target.value)}
                        placeholder="ListenBrainz User Token"
                        className="bg-surface-container-high px-3 py-2 rounded-xl text-xs text-on-surface outline-none"
                      />
                    </div>
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold"
                    >
                      Сохранить ключи скробблинга
                    </button>
                  </form>

                  <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high">
                    <div className="min-w-0 pr-3">
                      <span className="text-sm font-medium text-on-surface">Waybar / Hyprland Live JSON &amp; Lyrics</span>
                      <p className="text-xs text-on-surface-variant truncate">
                        Exports to <span className="font-mono text-primary">{waybarPath}</span>
                      </p>
                    </div>
                    <button
                      onClick={() => {
                        const next = !waybarExport;
                        setWaybarExport(next);
                        window.electronAPI?.desktop?.setWaybarExport(next);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold shrink-0 transition-colors ${
                        waybarExport ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
                      }`}
                    >
                      {waybarExport ? 'Enabled' : 'Disabled'}
                    </button>
                  </div>
                </section>
              )}

              {/* ADV 11: Downloads, Backup & Shortcuts */}
              {showGroup('adv_downloads') && (
                <section className="settings-section p-5 space-y-4">
                  <div className="flex items-center gap-3">
                    <Download className="text-primary" size={22} />
                    <div>
                      <h2 className="text-base font-bold text-on-surface">Загрузки и резервные копии</h2>
                      <p className="text-xs text-on-surface-variant">Формат оффлайн-сохранения и полный бэкап библиотеки</p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between flex-wrap gap-3">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-on-surface-variant">Формат загрузки:</span>
                      {(['flac', 'mp3', 'opus'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          onClick={() => setDesktopSetting({ downloadFormat: fmt })}
                          className={`px-3 py-1 rounded-lg text-xs font-bold uppercase ${
                            downloadFormat === fmt ? 'bg-primary text-on-primary' : 'bg-surface-container-high text-on-surface-variant'
                          }`}
                        >
                          {fmt}
                        </button>
                      ))}
                    </div>

                    <button
                      onClick={() => setDesktopSetting({ embedMetadataAndLyrics: !embedMetadataAndLyrics })}
                      className="px-3 py-1.5 rounded-xl bg-surface-container-high text-xs font-bold text-on-surface"
                    >
                      Вшивать теги и обложку: {embedMetadataAndLyrics ? 'Да' : 'Нет'}
                    </button>
                  </div>

                  <div className="flex items-center gap-3 pt-2">
                    <button
                      onClick={handleExportBackup}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary/15 text-primary text-xs font-bold hover:bg-primary/25"
                    >
                      <HardDriveDownload size={14} /> Экспорт бэкапа (.json)
                    </button>
                    <button
                      onClick={handleImportBackup}
                      className="flex items-center gap-2 px-4 py-2 rounded-xl bg-surface-container-high text-on-surface text-xs font-bold hover:bg-surface-container-highest"
                    >
                      Восстановить из бэкапа
                    </button>
                  </div>

                  <div className="pt-3 space-y-2">
                    <p className="text-xs font-bold text-on-surface">Горячие клавиши плеера:</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-on-surface-variant">
                      <div className="p-2 rounded-lg bg-surface-container-high"><strong className="text-primary">Space</strong> — Пауза / Старт</div>
                      <div className="p-2 rounded-lg bg-surface-container-high"><strong className="text-primary">Esc</strong> — Свернуть плеер / окно</div>
                      <div className="p-2 rounded-lg bg-surface-container-high"><strong className="text-primary">← / →</strong> — Перемотка ±5 сек</div>
                      <div className="p-2 rounded-lg bg-surface-container-high"><strong className="text-primary">J / L</strong> — Перемотка ±10 сек</div>
                      <div className="p-2 rounded-lg bg-surface-container-high"><strong className="text-primary">M</strong> — Mute / Звук</div>
                      <div className="p-2 rounded-lg bg-surface-container-high"><strong className="text-primary">Ctrl+Q</strong> — Очередь</div>
                    </div>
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
