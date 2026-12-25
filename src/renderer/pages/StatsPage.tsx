import { INTERFACE_LOCALE } from '../lib/interfaceText';
import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Clock,
  Monitor,
  Smartphone,
  RefreshCw,
  Music2,
  Disc3,
  User,
  Flame,
  Trophy,
  Trash2,
  Play,
  Pause,
  Loader2,
  Search,
  Globe,
} from 'lucide-react';
import { useConnectStore } from '../store/connectStore';
import { usePlayerStore, useSearchStore, AudioSourceId, Track } from '../store';
import { usePlayer } from '../lib/usePlayer';

const VALID_AUDIO_SOURCES = new Set<AudioSourceId>([
  'tidal',
  'qobuz',
  'deezer',
  'jiosaavn',
  'yandex',
  'vk',
  'zvuk',
  'apple',
  'youtube',
  'soundcloud',
  'spotify',
]);

function inferTrackSource(id: string, rawSource?: string | null): AudioSourceId {
  if (rawSource && rawSource !== 'local' && VALID_AUDIO_SOURCES.has(rawSource as AudioSourceId)) {
    return rawSource as AudioSourceId;
  }
  const lower = id.toLowerCase();
  if (lower.startsWith('spotify:') || lower.startsWith('https://open.spotify.com/')) return 'spotify';
  if (lower.startsWith('soundcloud:')) return 'soundcloud';
  if (lower.startsWith('tidal:')) return 'tidal';
  if (lower.startsWith('qobuz:')) return 'qobuz';
  if (lower.startsWith('deezer:')) return 'deezer';
  if (lower.startsWith('jiosaavn:')) return 'jiosaavn';
  if (lower.startsWith('yandex:')) return 'yandex';
  if (lower.startsWith('vk:')) return 'vk';
  if (lower.startsWith('zvuk:')) return 'zvuk';
  if (lower.startsWith('apple:')) return 'apple';
  return 'youtube';
}

function buildStatsTrack(params: {
  id: string;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  thumbnail?: string | null;
  durationSec?: number;
  source?: string | null;
}): Track {
  const id = params.id || `${params.title || 'unknown'}::${params.artist || 'unknown'}`;
  const source = inferTrackSource(id, params.source);
  const isSpotify = source === 'spotify' || id.startsWith('spotify:') || id.startsWith('https://open.spotify.com/');
  return {
    id,
    title: params.title?.trim() || 'Unknown Title',
    artist: params.artist?.trim() || 'Unknown Artist',
    album: params.album ?? undefined,
    thumbnail: params.thumbnail ?? undefined,
    duration: params.durationSec && params.durationSec > 0 ? Math.round(params.durationSec) : 0,
    source,
    ...(isSpotify ? { spotifyUri: id } : {}),
  };
}

function formatDurationMs(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${totalSec}s`;
}

function formatDateTime(ms: number): string {
  try {
    return new Date(ms).toLocaleString(INTERFACE_LOCALE, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export default function StatsPage() {
  const navigate = useNavigate();
  const { playTrack, retryCurrentTrack, pause, resume } = usePlayer();
  const currentTrackId = usePlayerStore((s) => s.currentTrack?.id);
  const isPlaying = usePlayerStore((s) => s.isPlaying);
  const isLoading = usePlayerStore((s) => s.loading);
  const hasPlaybackError = usePlayerStore((s) => Boolean(s.playbackError));
  const setSearchQuery = useSearchStore((s) => s.setQuery);
  const statsSummary = useConnectStore((s) => s.statsSummary);
  const fetchStatsSummary = useConnectStore((s) => s.fetchStatsSummary);
  const [syncing, setSyncing] = useState(false);
  const [statsTab, setStatsTab] = useState<'unified' | 'local'>('unified');
  const [localStats, setLocalStats] = useState<any | null>(null);

  const handleTrackActivate = (track: Track) => {
    if (isLoading && currentTrackId === track.id) return;
    if (currentTrackId === track.id) {
      if (hasPlaybackError) {
        void retryCurrentTrack();
      } else if (isPlaying) {
        void pause();
      } else {
        void resume();
      }
      return;
    }
    void playTrack(track);
  };

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, action: () => void) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      action();
    }
  };

  const handleArtistSearch = (artistName: string) => {
    if (!artistName.trim()) return;
    setSearchQuery(artistName);
    navigate('/search');
  };

  const loadLocalStats = async () => {
    const s = await window.electronAPI?.db?.getStats?.();
    setLocalStats(s ?? null);
  };

  useEffect(() => {
    fetchStatsSummary();
    void loadLocalStats();
  }, [fetchStatsSummary]);

  const handleSyncNow = async () => {
    setSyncing(true);
    try {
      await window.electronAPI?.connect?.syncStatsHint();
      await fetchStatsSummary();
    } finally {
      setTimeout(() => setSyncing(false), 400);
    }
  };

  const summary = statsSummary ?? {
    totalPlayTimeMs: 0,
    totalEvents: 0,
    desktopEvents: 0,
    androidEvents: 0,
    lastSyncAtMs: null,
    topTracks: [],
    topArtists: [],
    recentEvents: [],
  };

  const trackEntries = Object.values(localStats?.tracks || {}) as any[];
  const localTopTracks = [...trackEntries].sort((a, b) => b.count - a.count).slice(0, 12);
  const artistTotals = new Map<string, number>();
  for (const t of trackEntries) {
    artistTotals.set(t.artist, (artistTotals.get(t.artist) || 0) + t.count);
  }
  const localTopArtists = Array.from(artistTotals.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  const hourly: number[] = Array.isArray(localStats?.hourlyCounts)
    ? localStats.hourlyCounts
    : new Array(24).fill(0);
  const maxHour = Math.max(1, ...hourly);
  const totalMins = Math.round((localStats?.totalSeconds || 0) / 60);

  return (
    <div className="screen screen-settings space-y-6 pb-20">
      <header className="screen-header flex-wrap gap-4">
        <div>
          <h1 className="flex items-center gap-2.5">
            <BarChart3 className="text-primary" size={24} />
            Listening Stats
          </h1>
          <p className="text-xs text-on-surface-variant mt-0.5">
            Unified history (Desktop + Android Connect) and local hourly activity
            {summary.lastSyncAtMs ? ` · Synced: ${formatDateTime(summary.lastSyncAtMs)}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1 bg-surface-container p-1 rounded-xl">
            <button
              onClick={() => setStatsTab('unified')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                statsTab === 'unified'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Unified (Connect)
            </button>
            <button
              onClick={() => setStatsTab('local')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                statsTab === 'local'
                  ? 'bg-primary text-on-primary'
                  : 'text-on-surface-variant hover:text-on-surface'
              }`}
            >
              Hourly (Local)
            </button>
          </div>

          {statsTab === 'unified' ? (
            <button
              onClick={handleSyncNow}
              disabled={syncing}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-semibold hover:opacity-90 transition-opacity disabled:opacity-60"
            >
              <RefreshCw size={14} className={syncing ? 'animate-spin' : ''} />
              Sync Now
            </button>
          ) : (
            <button
              onClick={async () => {
                const reset = await window.electronAPI?.db?.resetStats?.();
                setLocalStats(reset ?? null);
              }}
              className="px-3.5 py-2 rounded-full bg-error/15 text-error text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Trash2 size={13} /> Reset Stats
            </button>
          )}
        </div>
      </header>

      {statsTab === 'unified' ? (
        <>
          {/* Overview Cards */}
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            <div className="bg-surface-container/[0.55] rounded-[14px] p-4 border border-[var(--glass-edge)]">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Clock size={14} className="text-primary" />
                Total Listening Time
              </div>
              <div className="text-2xl font-bold text-on-surface">
                {formatDurationMs(summary.totalPlayTimeMs)}
              </div>
            </div>

            <div className="bg-surface-container/[0.55] rounded-[14px] p-4 border border-[var(--glass-edge)]">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Music2 size={14} className="text-primary" />
                Total Plays
              </div>
              <div className="text-2xl font-bold text-on-surface">{summary.totalEvents}</div>
            </div>

            <div className="bg-surface-container/[0.55] rounded-[14px] p-4 border border-[var(--glass-edge)]">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Monitor size={14} className="text-primary" />
                Desktop Plays
              </div>
              <div className="text-2xl font-bold text-on-surface">{summary.desktopEvents}</div>
            </div>

            <div className="bg-surface-container/[0.55] rounded-[14px] p-4 border border-[var(--glass-edge)]">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Smartphone size={14} className="text-tertiary" />
                Phone Plays
              </div>
              <div className="text-2xl font-bold text-on-surface">{summary.androidEvents}</div>
            </div>

            <div className="bg-surface-container/[0.55] rounded-[14px] p-4 border border-[var(--glass-edge)]">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Globe size={14} className="text-secondary" />
                Remote (Spotify + YT)
              </div>
              <div className="text-2xl font-bold text-on-surface">{summary.remoteEvents ?? 0}</div>
              <div className="text-[11px] text-on-surface-variant mt-0.5">
                Spotify {summary.spotifyEvents ?? 0} · YT {summary.youtubeEvents ?? 0}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Top Tracks */}
            <section className="bg-surface-container/[0.55] rounded-[14px] p-5 border border-[var(--glass-edge)] space-y-3">
              <h2 className="text-base font-semibold text-on-surface flex items-center gap-2">
                <Disc3 size={18} className="text-primary" />
                Top Tracks
              </h2>
              {summary.topTracks.length === 0 ? (
                <p className="text-sm text-on-surface-variant py-6 text-center">
                  Play tracks for at least 10 seconds to record unified stats.
                </p>
              ) : (
                <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                  {summary.topTracks.slice(0, 20).map((t, idx) => {
                    const track = buildStatsTrack({
                      id: t.songId,
                      title: t.title,
                      artist: t.artist,
                      album: t.album,
                      thumbnail: t.thumbnailUrl,
                      source: t.source,
                    });
                    const isActive = currentTrackId === track.id;
                    const isTrackPlaying = isActive && isPlaying;
                    const isTrackLoading = isActive && isLoading;
                    return (
                      <div
                        key={t.songId}
                        role="button"
                        tabIndex={0}
                        aria-label={`Play ${track.title} by ${track.artist}`}
                        onClick={() => handleTrackActivate(track)}
                        onKeyDown={(e) => handleRowKeyDown(e, () => handleTrackActivate(track))}
                        className={`group flex items-center gap-3 p-2 rounded-xl border cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 ${
                          isActive
                            ? 'bg-primary/15 border-primary/30'
                            : 'bg-surface-container-high/50 border-transparent hover:bg-surface-container-highest/80'
                        }`}
                      >
                        <span
                          className={`w-5 text-xs font-semibold text-center tabular-nums ${
                            isActive ? 'text-primary' : 'text-on-surface-variant'
                          }`}
                        >
                          {idx + 1}
                        </span>
                        <div className="relative w-9 h-9 rounded-lg bg-surface-container-highest overflow-hidden shrink-0">
                          {t.thumbnailUrl ? (
                            <img src={t.thumbnailUrl} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-primary">
                              ♪
                            </div>
                          )}
                          <div
                            className={`absolute inset-0 flex items-center justify-center bg-surface/65 text-on-surface transition-opacity ${
                              isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                            }`}
                          >
                            {isTrackLoading ? (
                              <Loader2 size={15} className="animate-spin text-primary" />
                            ) : isTrackPlaying ? (
                              <Pause size={15} className="fill-current" />
                            ) : (
                              <Play size={15} className="fill-current ml-0.5" />
                            )}
                          </div>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`text-sm font-medium truncate ${
                              isActive ? 'text-primary' : 'text-on-surface'
                            }`}
                          >
                            {t.title}
                          </p>
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="text-xs text-on-surface-variant truncate">{t.artist}</p>
                            {(t.sources || []).map((src) => (
                              <span
                                key={src}
                                className={`px-1.5 py-0.2 rounded-full text-[10px] font-semibold shrink-0 ${
                                  src === 'spotify'
                                    ? 'bg-tertiary/15 text-tertiary'
                                    : src === 'youtube'
                                      ? 'bg-error/15 text-error'
                                      : 'bg-primary/15 text-primary'
                                }`}
                              >
                                {src === 'spotify' ? 'Spotify' : src === 'youtube' ? 'YouTube' : 'Local'}
                              </span>
                            ))}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-xs font-semibold text-on-surface tabular-nums">
                            {t.playCount}x
                          </p>
                          <p className="text-[11px] text-on-surface-variant tabular-nums">
                            {formatDurationMs(t.totalPlayTimeMs)}
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            {/* Top Artists */}
            <section className="bg-surface-container/[0.55] rounded-[14px] p-5 border border-[var(--glass-edge)] space-y-3">
              <h2 className="text-base font-semibold text-on-surface flex items-center gap-2">
                <User size={18} className="text-primary" />
                Top Artists
              </h2>
              {summary.topArtists.length === 0 ? (
                <p className="text-sm text-on-surface-variant py-6 text-center">
                  No artist stats recorded yet.
                </p>
              ) : (
                <div className="space-y-2 max-h-96 overflow-y-auto pr-1">
                  {summary.topArtists.slice(0, 20).map((a, idx) => (
                    <div
                      key={a.artist}
                      role="button"
                      tabIndex={0}
                      aria-label={`Search artist ${a.artist}`}
                      onClick={() => handleArtistSearch(a.artist)}
                      onKeyDown={(e) => handleRowKeyDown(e, () => handleArtistSearch(a.artist))}
                      className="group flex items-center justify-between gap-3 p-2.5 rounded-xl bg-surface-container-high/50 hover:bg-surface-container-highest/80 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-5 text-xs font-semibold text-on-surface-variant text-center tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="text-sm font-medium text-on-surface truncate group-hover:text-primary transition-colors">
                          {a.artist}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Search
                          size={13}
                          className="text-on-surface-variant opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
                        />
                        <div className="text-right">
                          <span className="text-xs font-semibold text-on-surface tabular-nums mr-2">
                            {a.playCount}x
                          </span>
                          <span className="text-xs text-on-surface-variant tabular-nums">
                            {formatDurationMs(a.totalPlayTimeMs)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Recent Plays */}
          <section className="bg-surface-container/[0.55] rounded-[14px] p-5 border border-[var(--glass-edge)] space-y-3">
            <h2 className="text-base font-semibold text-on-surface">Recent Plays</h2>
            {summary.recentEvents.length === 0 ? (
              <p className="text-sm text-on-surface-variant py-4 text-center">No recent plays yet.</p>
            ) : (
              <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                {summary.recentEvents.map((ev) => {
                  const isDesktop = ev.platform !== 'android';
                  const track = buildStatsTrack({
                    id: ev.songId,
                    title: ev.songMeta.title,
                    artist: ev.songMeta.artist,
                    album: ev.songMeta.album,
                    thumbnail: ev.songMeta.thumbnailUrl,
                    durationSec: (ev.songMeta.durationMs || 0) / 1000,
                    source: ev.songMeta.source,
                  });
                  const isActive = currentTrackId === track.id;
                  const isTrackPlaying = isActive && isPlaying;
                  const isTrackLoading = isActive && isLoading;
                  return (
                    <div
                      key={ev.eventUuid}
                      role="button"
                      tabIndex={0}
                      aria-label={`Play ${track.title} by ${track.artist}`}
                      onClick={() => handleTrackActivate(track)}
                      onKeyDown={(e) => handleRowKeyDown(e, () => handleTrackActivate(track))}
                      className={`group flex items-center justify-between gap-3 px-3 py-2 rounded-xl border text-sm cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 ${
                        isActive
                          ? 'bg-primary/15 border-primary/30'
                          : 'bg-surface-container-high/40 border-transparent hover:bg-surface-container-highest/80'
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="relative w-8 h-8 rounded-lg bg-surface-container-highest overflow-hidden shrink-0">
                          {ev.songMeta.thumbnailUrl ? (
                            <img src={ev.songMeta.thumbnailUrl} alt="" className="w-full h-full object-cover" />
                          ) : (
                            <div className="w-full h-full flex items-center justify-center text-xs text-primary">
                              ♪
                            </div>
                          )}
                          <div
                            className={`absolute inset-0 flex items-center justify-center bg-surface/65 text-on-surface transition-opacity ${
                              isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100'
                            }`}
                          >
                            {isTrackLoading ? (
                              <Loader2 size={14} className="animate-spin text-primary" />
                            ) : isTrackPlaying ? (
                              <Pause size={14} className="fill-current" />
                            ) : (
                              <Play size={14} className="fill-current ml-0.5" />
                            )}
                          </div>
                        </div>
                        <div className="min-w-0 flex-1">
                          <p
                            className={`font-medium truncate ${
                              isActive ? 'text-primary' : 'text-on-surface'
                            }`}
                          >
                            {ev.songMeta.title}
                          </p>
                          <p className="text-xs text-on-surface-variant truncate">{ev.songMeta.artist}</p>
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0 text-xs text-on-surface-variant">
                        {(() => {
                          const hs = ev.historySource;
                          const badgeClass =
                            hs === 'spotify'
                              ? 'bg-tertiary/15 text-tertiary'
                              : hs === 'youtube'
                                ? 'bg-error/15 text-error'
                                : isDesktop
                                  ? 'bg-primary/15 text-primary'
                                  : 'bg-secondary/15 text-secondary';
                          const badgeLabel =
                            hs === 'spotify'
                              ? 'Spotify'
                              : hs === 'youtube'
                                ? 'YouTube'
                                : ev.deviceName || (isDesktop ? 'PC' : 'Phone');
                          return (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${badgeClass}`}
                            >
                              {hs === 'spotify' || hs === 'youtube' ? (
                                <Globe size={11} />
                              ) : isDesktop ? (
                                <Monitor size={11} />
                              ) : (
                                <Smartphone size={11} />
                              )}
                              {badgeLabel}
                            </span>
                          );
                        })()}
                        <span className="tabular-nums">{formatDurationMs(ev.playTimeMs)}</span>
                        <span className="tabular-nums hidden sm:inline">
                          {formatDateTime(ev.timestampMs)}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </>
      ) : (
        <>
          {/* KPI Summary */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="p-5 rounded-[14px] bg-gradient-to-br from-primary/25 to-surface-container/[0.55] border border-[var(--glass-edge)]">
              <div className="text-xs text-on-surface-variant flex items-center gap-1.5">
                <Flame size={14} className="text-primary" /> Total Plays
              </div>
              <div className="text-3xl font-black text-on-surface mt-1">{localStats?.totalPlays || 0}</div>
            </div>
            <div className="p-5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)]">
              <div className="text-xs text-on-surface-variant flex items-center gap-1.5">
                <Clock size={14} className="text-primary" /> Listening Time
              </div>
              <div className="text-3xl font-black text-on-surface mt-1">
                {totalMins >= 60 ? `${Math.floor(totalMins / 60)}h ${totalMins % 60}m` : `${totalMins}m`}
              </div>
            </div>
            <div className="p-5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)]">
              <div className="text-xs text-on-surface-variant flex items-center gap-1.5">
                <Trophy size={14} className="text-tertiary" /> Top Artist
              </div>
              <div className="text-xl font-black text-on-surface mt-2 truncate">
                {localTopArtists[0]?.[0] || 'No data yet'}
              </div>
            </div>
          </div>

          {/* Hourly Heatmap */}
          <section className="p-5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] space-y-3">
            <h2 className="text-sm font-bold text-on-surface">Hourly Activity</h2>
            <div className="flex items-end gap-1.5 h-32 pt-4">
              {hourly.map((val, hour) => {
                const pct = Math.max(4, Math.round((val / maxHour) * 100));
                return (
                  <div key={hour} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                    <div
                      className="w-full rounded-t-md bg-primary/80 transition-all"
                      style={{ height: `${pct}%` }}
                      title={`${hour}:00 — ${val} ${val === 1 ? 'track' : 'tracks'}`}
                    />
                    <span className="text-[9px] text-on-surface-variant">{hour}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="p-5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] space-y-3">
              <h2 className="text-base font-bold text-on-surface">Top Tracks</h2>
              {localTopTracks.length === 0 ? (
                <p className="text-xs text-on-surface-variant">Listen to a few tracks to see your top picks.</p>
              ) : (
                <div className="space-y-2">
                  {localTopTracks.map((t, i) => (
                    <div
                      key={t.id}
                      onClick={() =>
                        void playTrack({
                          id: t.id,
                          title: t.title,
                          artist: t.artist,
                          album: t.album,
                          thumbnail: t.thumbnail,
                          duration: 0,
                          source: (t.source || 'youtube') as any,
                        })
                      }
                      className="flex items-center gap-3 p-2.5 rounded-2xl bg-surface-container-high/60 hover:bg-surface-container-highest cursor-pointer"
                    >
                      <span className="w-5 text-xs font-bold text-primary text-center">{i + 1}</span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-bold text-on-surface truncate">{t.title}</p>
                        <p className="text-[11px] text-on-surface-variant truncate">{t.artist}</p>
                      </div>
                      <span className="text-xs font-bold text-on-surface-variant">{t.count}x</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <section className="p-5 rounded-[14px] bg-surface-container/[0.55] border border-[var(--glass-edge)] space-y-3">
              <h2 className="text-base font-bold text-on-surface">Top Artists</h2>
              {localTopArtists.length === 0 ? (
                <p className="text-xs text-on-surface-variant">Not enough data yet.</p>
              ) : (
                <div className="space-y-2">
                  {localTopArtists.map(([artist, count], i) => (
                    <div
                      key={artist}
                      className="flex items-center justify-between p-3 rounded-2xl bg-surface-container-high/60 text-xs"
                    >
                      <span className="font-bold text-on-surface">
                        #{i + 1} {artist}
                      </span>
                      <span className="px-2.5 py-0.5 rounded-full bg-primary/15 text-primary font-bold">
                        {count} {count === 1 ? 'play' : 'plays'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
