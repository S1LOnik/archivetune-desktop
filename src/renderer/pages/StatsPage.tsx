import React, { useEffect, useState } from 'react';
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
} from 'lucide-react';
import { useConnectStore } from '../store/connectStore';
import { usePlayer } from '../lib/usePlayer';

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
    return new Date(ms).toLocaleString(undefined, {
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
  const { playTrack } = usePlayer();
  const statsSummary = useConnectStore((s) => s.statsSummary);
  const fetchStatsSummary = useConnectStore((s) => s.fetchStatsSummary);
  const [syncing, setSyncing] = useState(false);
  const [statsTab, setStatsTab] = useState<'unified' | 'local'>('unified');
  const [localStats, setLocalStats] = useState<any | null>(null);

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
            Статистика прослушиваний
          </h1>
          <p className="text-xs text-on-surface-variant mt-0.5">
            Единая история (Desktop + Android Connect) и локальная почасовая активность
            {summary.lastSyncAtMs ? ` · Синхр.: ${formatDateTime(summary.lastSyncAtMs)}` : ''}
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
              По часам (Local)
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
              className="px-3.5 py-2 rounded-xl bg-red-500/15 text-red-300 text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <Trash2 size={13} /> Сбросить статистику
            </button>
          )}
        </div>
      </header>

      {statsTab === 'unified' ? (
        <>
          {/* Overview Cards */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div className="bg-surface-container rounded-2xl p-4 border border-outline-variant/30">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Clock size={14} className="text-primary" />
                Total Listening Time
              </div>
              <div className="text-2xl font-bold text-on-surface">
                {formatDurationMs(summary.totalPlayTimeMs)}
              </div>
            </div>

            <div className="bg-surface-container rounded-2xl p-4 border border-outline-variant/30">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Music2 size={14} className="text-primary" />
                Total Plays
              </div>
              <div className="text-2xl font-bold text-on-surface">{summary.totalEvents}</div>
            </div>

            <div className="bg-surface-container rounded-2xl p-4 border border-outline-variant/30">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Monitor size={14} className="text-primary" />
                Desktop Plays
              </div>
              <div className="text-2xl font-bold text-on-surface">{summary.desktopEvents}</div>
            </div>

            <div className="bg-surface-container rounded-2xl p-4 border border-outline-variant/30">
              <div className="flex items-center gap-2 text-xs text-on-surface-variant mb-1">
                <Smartphone size={14} className="text-[#1DB954]" />
                Phone Plays
              </div>
              <div className="text-2xl font-bold text-on-surface">{summary.androidEvents}</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Top Tracks */}
            <section className="bg-surface-container rounded-2xl p-5 border border-outline-variant/30 space-y-3">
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
                  {summary.topTracks.slice(0, 20).map((t, idx) => (
                    <div
                      key={t.songId}
                      className="flex items-center gap-3 p-2 rounded-xl bg-surface-container-high/50"
                    >
                      <span className="w-5 text-xs font-semibold text-on-surface-variant text-center tabular-nums">
                        {idx + 1}
                      </span>
                      <div className="w-9 h-9 rounded-lg bg-surface-container-highest overflow-hidden shrink-0">
                        {t.thumbnailUrl ? (
                          <img src={t.thumbnailUrl} alt="" className="w-full h-full object-cover" />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-xs text-primary">
                            ♪
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-on-surface truncate">{t.title}</p>
                        <p className="text-xs text-on-surface-variant truncate">{t.artist}</p>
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
                  ))}
                </div>
              )}
            </section>

            {/* Top Artists */}
            <section className="bg-surface-container rounded-2xl p-5 border border-outline-variant/30 space-y-3">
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
                      className="flex items-center justify-between gap-3 p-2.5 rounded-xl bg-surface-container-high/50"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <span className="w-5 text-xs font-semibold text-on-surface-variant text-center tabular-nums">
                          {idx + 1}
                        </span>
                        <span className="text-sm font-medium text-on-surface truncate">{a.artist}</span>
                      </div>
                      <div className="text-right shrink-0">
                        <span className="text-xs font-semibold text-on-surface tabular-nums mr-2">
                          {a.playCount}x
                        </span>
                        <span className="text-xs text-on-surface-variant tabular-nums">
                          {formatDurationMs(a.totalPlayTimeMs)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Recent Plays */}
          <section className="bg-surface-container rounded-2xl p-5 border border-outline-variant/30 space-y-3">
            <h2 className="text-base font-semibold text-on-surface">Recent Plays</h2>
            {summary.recentEvents.length === 0 ? (
              <p className="text-sm text-on-surface-variant py-4 text-center">No recent plays yet.</p>
            ) : (
              <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                {summary.recentEvents.map((ev) => {
                  const isDesktop = ev.platform !== 'android';
                  return (
                    <div
                      key={ev.eventUuid}
                      className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-surface-container-high/40 text-sm"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="font-medium text-on-surface truncate">{ev.songMeta.title}</p>
                        <p className="text-xs text-on-surface-variant truncate">{ev.songMeta.artist}</p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0 text-xs text-on-surface-variant">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                            isDesktop
                              ? 'bg-primary/15 text-primary'
                              : 'bg-[#1DB954]/15 text-[#1DB954]'
                          }`}
                        >
                          {isDesktop ? <Monitor size={11} /> : <Smartphone size={11} />}
                          {ev.deviceName || (isDesktop ? 'Desktop' : 'Android')}
                        </span>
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
            <div className="p-5 rounded-3xl bg-gradient-to-br from-primary/25 to-surface-container">
              <div className="text-xs text-on-surface-variant flex items-center gap-1.5">
                <Flame size={14} className="text-primary" /> Всего прослушиваний
              </div>
              <div className="text-3xl font-black text-on-surface mt-1">{localStats?.totalPlays || 0}</div>
            </div>
            <div className="p-5 rounded-3xl bg-surface-container">
              <div className="text-xs text-on-surface-variant flex items-center gap-1.5">
                <Clock size={14} className="text-primary" /> Время в музыке
              </div>
              <div className="text-3xl font-black text-on-surface mt-1">
                {totalMins >= 60 ? `${Math.floor(totalMins / 60)}ч ${totalMins % 60}м` : `${totalMins} мин`}
              </div>
            </div>
            <div className="p-5 rounded-3xl bg-surface-container">
              <div className="text-xs text-on-surface-variant flex items-center gap-1.5">
                <Trophy size={14} className="text-amber-300" /> Топ исполнитель
              </div>
              <div className="text-xl font-black text-on-surface mt-2 truncate">
                {localTopArtists[0]?.[0] || 'Пока нет данных'}
              </div>
            </div>
          </div>

          {/* Hourly Heatmap */}
          <section className="p-5 rounded-3xl bg-surface-container space-y-3">
            <h2 className="text-sm font-bold text-on-surface">Активность по часам суток</h2>
            <div className="flex items-end gap-1.5 h-32 pt-4">
              {hourly.map((val, hour) => {
                const pct = Math.max(4, Math.round((val / maxHour) * 100));
                return (
                  <div key={hour} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                    <div
                      className="w-full rounded-t-md bg-primary/80 transition-all"
                      style={{ height: `${pct}%` }}
                      title={`${hour}:00 — ${val} треков`}
                    />
                    <span className="text-[9px] text-on-surface-variant">{hour}</span>
                  </div>
                );
              })}
            </div>
          </section>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="p-5 rounded-3xl bg-surface-container space-y-3">
              <h2 className="text-base font-bold text-on-surface">Популярные треки</h2>
              {localTopTracks.length === 0 ? (
                <p className="text-xs text-on-surface-variant">Послушайте пару треков, чтобы увидеть топ.</p>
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

            <section className="p-5 rounded-3xl bg-surface-container space-y-3">
              <h2 className="text-base font-bold text-on-surface">Популярные исполнители</h2>
              {localTopArtists.length === 0 ? (
                <p className="text-xs text-on-surface-variant">Пока недостаточно данных.</p>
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
                        {count} прослушиваний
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
