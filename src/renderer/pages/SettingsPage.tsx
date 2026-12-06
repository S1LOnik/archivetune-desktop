import React, { useEffect, useState } from 'react';
import {
  Palette,
  Radio,
  Disc3,
  Info,
  ExternalLink,
  ListMusic,
  Sliders,
  Sparkles,
  FolderDown,
  Clock,
  Monitor,
  Activity,
  Wifi,
  RefreshCw,
  Copy,
  Check,
  Trash2,
  Smartphone,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useUIStore, usePlayerStore } from '../store';
import { useConnectStore } from '../store/connectStore';
import { usePlayer } from '../lib/usePlayer';
import QrCodeSvg from '../components/QrCodeSvg';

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

export default function SettingsPage() {
  const navigate = useNavigate();
  const {
    theme,
    setTheme,
    seedColor,
    setSeedColor,
    visualizerMode,
    setVisualizerMode,
    closeToTray,
    setCloseToTray,
    waybarExport,
    setWaybarExport,
    spotifyRatio,
    setSpotifyRatio,
    showMixesForYou,
    setShowMixesForYou,
    showSpeedDial,
    setShowSpeedDial,
  } = useUIStore();
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [waybarPath, setWaybarPath] = useState('$XDG_RUNTIME_DIR/archivetune/waybar.json');

  useEffect(() => {
    window.electronAPI?.desktop?.getWaybarPath().then((p) => {
      if (p) setWaybarPath(p);
    }).catch(() => {});
  }, []);
  const {
    normalization,
    crossfade,
    setCrossfade,
    lyricsOffset,
    setLyricsOffset,
  } = usePlayerStore();
  const { toggleNormalization } = usePlayer();

  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [sessionKey, setSessionKey] = useState('');
  const [scrobbleStatus, setScrobbleStatus] = useState<string | null>(null);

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

  const primaryIp =
    connectStatus?.addresses?.[0]?.address ?? '127.0.0.1';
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
      const res = await window.electronAPI?.scrobble.configure(apiKey, apiSecret, sessionKey);
      if (res?.ok) {
        setScrobbleStatus('Last.fm credentials configured successfully!');
      } else {
        setScrobbleStatus('Failed to configure Last.fm.');
      }
    } catch {
      setScrobbleStatus('Error configuring Last.fm credentials.');
    }
  };

  return (
    <div className="p-6 max-w-4xl space-y-8 pb-20">
      <div>
        <h1 className="text-2xl font-bold text-on-surface mb-1">Settings</h1>
        <p className="text-sm text-on-surface-variant">Customize your ArchiveTune experience on Linux.</p>
      </div>

      {/* Theme & Material You */}
      <section className="bg-surface-container rounded-2xl p-5 space-y-5 border border-outline-variant/30">
        <div className="flex items-center gap-3">
          <Palette className="text-primary" size={22} />
          <div>
            <h2 className="text-base font-semibold text-on-surface">Material You Dynamic Theming</h2>
            <p className="text-xs text-on-surface-variant">Choose your accent palette and appearance mode</p>
          </div>
        </div>

        <div>
          <label className="text-xs font-medium text-on-surface-variant mb-2 block">Theme Mode</label>
          <div className="flex gap-2">
            {(['dark', 'amoled', 'light'] as const).map((mode) => (
              <button
                key={mode}
                onClick={() => setTheme(mode)}
                className={`px-4 py-2 rounded-xl text-sm font-medium capitalize transition-all ${
                  theme === mode
                    ? 'bg-primary text-on-primary shadow'
                    : 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="text-xs font-medium text-on-surface-variant mb-2 block">Seed Accent Color</label>
          <div className="flex flex-wrap gap-3">
            {SEED_COLORS.map((c) => (
              <button
                key={c.hex}
                onClick={() => setSeedColor(c.hex)}
                className={`w-9 h-9 rounded-full transition-transform flex items-center justify-center ${
                  seedColor === c.hex ? 'scale-110 ring-2 ring-primary ring-offset-2 ring-offset-surface' : 'hover:scale-105'
                }`}
                style={{ backgroundColor: c.hex }}
                title={c.name}
              />
            ))}
          </div>
        </div>
      </section>

      {/* Audio Playback & Enhancement (Mobile ArchiveTune Features) */}
      <section className="bg-surface-container rounded-2xl p-5 space-y-5 border border-outline-variant/30">
        <div className="flex items-center gap-3">
          <Sliders className="text-primary" size={22} />
          <div>
            <h2 className="text-base font-semibold text-on-surface">Playback & Audio Enhancements</h2>
            <p className="text-xs text-on-surface-variant">Features ported directly from ArchiveTune Mobile</p>
          </div>
        </div>

        <div className="space-y-4">
          {/* Volume Normalization */}
          <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2">
                <Sparkles size={16} className="text-primary" />
                <span className="text-sm font-medium text-on-surface">Volume Normalization (Dynamic Audio Normalizer)</span>
              </div>
              <p className="text-xs text-on-surface-variant">
                Automatically adjusts loudness between quiet and loud tracks for consistent volume without clipping.
              </p>
            </div>
            <button
              onClick={toggleNormalization}
              className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                normalization ? 'bg-primary' : 'bg-surface-container-highest'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                  normalization ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {/* Crossfade */}
          <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2">
                  <Clock size={16} className="text-primary" />
                  <span className="text-sm font-medium text-on-surface">Audio Crossfade</span>
                </div>
                <p className="text-xs text-on-surface-variant">Fade seamlessly into the next track</p>
              </div>
              <span className="text-sm font-bold text-primary tabular-nums">
                {crossfade === 0 ? 'Off' : `${crossfade}s`}
              </span>
            </div>
            <input
              type="range"
              min={0}
              max={20}
              step={1}
              value={crossfade}
              onChange={(e) => setCrossfade(parseInt(e.target.value, 10))}
              className="w-full accent-primary cursor-pointer"
            />
            <div className="flex justify-between text-[11px] text-on-surface-variant">
              <span>0s (Off)</span>
              <span>10s</span>
              <span>20s (Max)</span>
            </div>
          </div>

          {/* Lyrics Sync Default Offset */}
          <div className="p-3 rounded-xl bg-surface-container-high space-y-2">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <span className="text-sm font-medium text-on-surface">Global Lyrics Sync Offset</span>
                <p className="text-xs text-on-surface-variant">Shift lyrics timing earlier (-) or later (+)</p>
              </div>
              <span className="text-sm font-bold text-primary tabular-nums">
                {lyricsOffset > 0 ? `+${lyricsOffset}ms` : `${lyricsOffset}ms`}
              </span>
            </div>
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={-3000}
                max={3000}
                step={100}
                value={lyricsOffset}
                onChange={(e) => setLyricsOffset(parseInt(e.target.value, 10))}
                className="w-full accent-primary cursor-pointer"
              />
              <button
                onClick={() => setLyricsOffset(0)}
                className="px-3 py-1 rounded-lg bg-surface-container-highest text-xs font-semibold text-on-surface hover:text-primary transition-colors shrink-0"
              >
                Reset
              </button>
            </div>
          </div>

          {/* Offline Downloads Folder */}
          <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high">
            <div className="flex items-center gap-3">
              <FolderDown size={18} className="text-primary" />
              <div>
                <span className="text-sm font-medium text-on-surface">Music Download Location</span>
                <p className="text-xs text-on-surface-variant">Downloaded tracks are saved to ~/Music in 320kbps MP3 / Opus</p>
              </div>
            </div>
            <span className="text-xs font-mono bg-surface-container-highest px-3 py-1.5 rounded-lg text-on-surface">
              ~/Music
            </span>
          </div>
        </div>
      </section>

      {/* Recommendations & Source Blend */}
      <section className="bg-surface-container rounded-2xl p-5 space-y-4 border border-outline-variant/30">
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
                <p className="text-xs font-semibold text-on-surface">Mixes for you</p>
                <p className="text-[11px] text-on-surface-variant">3×3 history grid (30 / 60 / 90)</p>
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
                <p className="text-xs font-semibold text-on-surface">Speed dial</p>
                <p className="text-[11px] text-on-surface-variant">YTM + Spotify semi-random 3×3</p>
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

      {/* Spotify Integration */}
      <section className="bg-surface-container rounded-2xl p-5 space-y-4 border border-outline-variant/30">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <ListMusic className="text-[#1DB954]" size={22} />
            <div>
              <h2 className="text-base font-semibold text-on-surface">Spotify Integration</h2>
              <p className="text-xs text-on-surface-variant">Sync your Spotify Liked Songs &amp; Playlists into ArchiveTune</p>
            </div>
          </div>
          <button
            onClick={() => navigate('/spotify')}
            className="px-4 py-2 rounded-xl bg-[#1DB954] hover:bg-[#1ed760] text-black font-bold text-xs transition-colors shadow"
          >
            Open Spotify Connect
          </button>
        </div>
      </section>

      {/* Desktop & Visualizer (daily toggles) */}
      <section className="bg-surface-container rounded-2xl p-5 space-y-4 border border-outline-variant/30">
        <div className="flex items-center gap-3">
          <Monitor className="text-primary" size={22} />
          <div>
            <h2 className="text-base font-semibold text-on-surface">Desktop &amp; Visualizer</h2>
            <p className="text-xs text-on-surface-variant">Tray behavior and real-time audio visualizer</p>
          </div>
        </div>

        <div className="space-y-3">
          <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high">
            <div>
              <span className="text-sm font-medium text-on-surface">Close to System Tray</span>
              <p className="text-xs text-on-surface-variant">Keep playing in the background when closing the window</p>
            </div>
            <button
              onClick={() => {
                const next = !closeToTray;
                setCloseToTray(next);
                window.electronAPI?.desktop?.setCloseToTray(next);
              }}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                closeToTray ? 'bg-primary text-on-primary' : 'bg-surface-container-highest text-on-surface-variant'
              }`}
            >
              {closeToTray ? 'Enabled' : 'Disabled'}
            </button>
          </div>

          <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high">
            <div className="flex items-center gap-2.5">
              <Activity size={18} className="text-primary" />
              <div>
                <span className="text-sm font-medium text-on-surface">Visualizer Mode</span>
                <p className="text-xs text-on-surface-variant">Spectrum, waveform, or beat-reactive orb</p>
              </div>
            </div>
            <div className="flex gap-1 bg-surface-container-highest p-1 rounded-xl">
              {(['bars', 'wave', 'orb', 'off'] as const).map((mode) => (
                <button
                  key={mode}
                  onClick={() => setVisualizerMode(mode)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium capitalize transition-colors ${
                    visualizerMode === mode
                      ? 'bg-primary text-on-primary'
                      : 'text-on-surface-variant hover:text-on-surface'
                  }`}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ArchiveTune Connect */}
      <section className="bg-surface-container rounded-2xl p-5 space-y-5 border border-outline-variant/30">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <Wifi className="text-[#1DB954]" size={22} />
            <div>
              <h2 className="text-base font-semibold text-on-surface">ArchiveTune Connect</h2>
              <p className="text-xs text-on-surface-variant">
                Spotify Connect-style sync, 1-click handoff & unified listening stats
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
            {/* Device Name & Port */}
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

            {/* LAN / Tailscale IPs */}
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

            {/* 6-digit PIN, Pairing URI & QR Code */}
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

            {/* Auto-trust Local Network */}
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

            {/* Paired Devices */}
            <div className="space-y-2">
              <p className="text-xs font-medium text-on-surface-variant">
                Paired Devices ({connectStatus.pairedDevices.length})
              </p>
              {connectStatus.pairedDevices.length === 0 ? (
                <p className="text-xs text-on-surface-variant/70">No paired devices yet.</p>
              ) : (
                <div className="space-y-1.5">
                  {connectStatus.pairedDevices.map((dev) => (
                    <div
                      key={dev.deviceId}
                      className="flex items-center justify-between px-3 py-2 rounded-xl bg-surface-container-high/50"
                    >
                      <div className="flex items-center gap-2.5">
                        <Smartphone size={15} className="text-primary" />
                        <span className="text-sm text-on-surface font-medium">{dev.deviceName}</span>
                        <span className="text-[11px] text-on-surface-variant uppercase">
                          {dev.platform}
                        </span>
                      </div>
                      <button
                        onClick={() => window.electronAPI?.connect?.unpairDevice(dev.deviceId)}
                        className="flex items-center gap-1 text-xs text-error hover:underline"
                      >
                        <Trash2 size={12} />
                        Отвязать
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Unified Stats Sync Status */}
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

      {/* Advanced & System (Collapsible) */}
      <section className="bg-surface-container rounded-2xl border border-outline-variant/30 overflow-hidden">
        <button
          onClick={() => setShowAdvanced((v) => !v)}
          className="w-full flex items-center justify-between p-5 text-left hover:bg-surface-container-high/50 transition-colors"
        >
          <div className="flex items-center gap-3">
            <Info className="text-primary" size={20} />
            <div>
              <h2 className="text-base font-semibold text-on-surface">Advanced &amp; System</h2>
              <p className="text-xs text-on-surface-variant">Waybar JSON export, Last.fm API keys, audio engine info &amp; about</p>
            </div>
          </div>
          {showAdvanced ? <ChevronUp size={18} className="text-on-surface-variant" /> : <ChevronDown size={18} className="text-on-surface-variant" />}
        </button>

        {showAdvanced && (
          <div className="p-5 pt-0 space-y-5 border-t border-outline-variant/20">
            {/* Waybar Export */}
            <div className="flex items-center justify-between p-3 rounded-xl bg-surface-container-high mt-4">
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

            {/* Last.fm Scrobbler */}
            <form onSubmit={handleSaveScrobble} className="space-y-3 p-4 rounded-xl bg-surface-container-high">
              <div className="flex items-center gap-2">
                <Radio className="text-primary" size={16} />
                <span className="text-sm font-medium text-on-surface">Last.fm Scrobbler</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <input
                  type="text"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="API Key"
                  className="w-full px-3 py-2 text-xs rounded-xl bg-surface-container text-on-surface border border-outline-variant/20 focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <input
                  type="password"
                  value={apiSecret}
                  onChange={(e) => setApiSecret(e.target.value)}
                  placeholder="API Secret"
                  className="w-full px-3 py-2 text-xs rounded-xl bg-surface-container text-on-surface border border-outline-variant/20 focus:outline-none focus:ring-1 focus:ring-primary"
                />
                <input
                  type="password"
                  value={sessionKey}
                  onChange={(e) => setSessionKey(e.target.value)}
                  placeholder="Session Key"
                  className="w-full px-3 py-2 text-xs rounded-xl bg-surface-container text-on-surface border border-outline-variant/20 focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
              <button
                type="submit"
                className="px-4 py-1.5 rounded-xl bg-primary text-on-primary text-xs font-medium hover:opacity-90 transition-opacity"
              >
                Save Credentials
              </button>
              {scrobbleStatus && <p className="text-xs text-primary">{scrobbleStatus}</p>}
            </form>

            {/* Audio Engine Architecture */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-surface-container-high flex flex-col gap-0.5">
                <span className="text-on-surface-variant">Backend Engine</span>
                <span className="font-medium text-on-surface">mpv (JSON IPC · gapless)</span>
              </div>
              <div className="p-3 rounded-xl bg-surface-container-high flex flex-col gap-0.5">
                <span className="text-on-surface-variant">Stream &amp; Lyrics</span>
                <span className="font-medium text-on-surface">yt-dlp (Opus/WebM) · LRCLib</span>
              </div>
            </div>

            {/* About Links */}
            <div className="flex items-center justify-between flex-wrap gap-3 pt-1 text-xs text-on-surface-variant">
              <span>ArchiveTune for Linux v1.0.0</span>
              <div className="flex gap-4">
                <button
                  onClick={() => window.electronAPI?.openExternal('https://github.com/rukamori/ArchiveTune')}
                  className="flex items-center gap-1 text-primary hover:underline"
                >
                  Upstream ArchiveTune <ExternalLink size={12} />
                </button>
                <button
                  onClick={() => window.electronAPI?.openExternal('https://github.com/hari45wavin/archivetune-linux')}
                  className="flex items-center gap-1 text-primary hover:underline"
                >
                  Linux Client Repo <ExternalLink size={12} />
                </button>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
