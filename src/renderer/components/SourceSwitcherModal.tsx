import { useQuery } from '@tanstack/react-query';
import { available, musicIds } from '../../shared/musicSources';
import { useMusicStatus } from './MusicAccounts';
import React, { useEffect, useState } from 'react';
import { X, RefreshCw, CheckCircle2, Sparkles, ArrowRight } from 'lucide-react';
import { useUIStore, usePlayerStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import { rankSourceCandidates } from '../../shared/sourceCandidates';
import type { MultiTrackCandidate, AudioSourceId } from '../types/electron';

const SOURCE_COLORS: Record<string, string> = {
  tidal: 'bg-cyan-500/20 text-cyan-300 ',
  qobuz: 'bg-indigo-500/20 text-indigo-300 ',
  deezer: 'bg-purple-500/20 text-purple-300 ',
  jiosaavn: 'bg-emerald-500/20 text-emerald-300 ',
  youtube: 'bg-red-500/20 text-red-300 ',
  soundcloud: 'bg-orange-500/20 text-orange-300 ',
  yandex: 'bg-yellow-500/20 text-yellow-300',
  vk: 'bg-blue-500/20 text-blue-300',
  zvuk: 'bg-teal-500/20 text-teal-300',
  apple: 'bg-pink-500/20 text-pink-300 ',
  spotify: 'bg-green-500/20 text-green-300 ',
};

function fmtDur(sec: number) {
  if (!sec) return '--:--';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default function SourceSwitcherModal() {
  const { sourceSwitcherTrack, setSourceSwitcherTrack, pushToast } = useUIStore();
  const {
    enabledSources,
    resolvedSourceId,
    isPlaying,
    isLosslessActive,
    currentTrack,
    autoUpgradeLossless,
    setAutoUpgradeLossless,
    setDspOption,
  } = usePlayerStore();
  const { status } = useMusicStatus();
  const { playTrack } = usePlayer();
  const { data: native } = useQuery({
    queryKey: ['spotifyNativeStatus'],
    queryFn: () => window.electronAPI.spotify.nativeStatus(),
    enabled: Boolean(sourceSwitcherTrack),
    refetchInterval: 5000,
  });

  const [candidates, setCandidates] = useState<MultiTrackCandidate[]>([]);
  const [loading, setLoading] = useState(false);
  const [threshold, setThreshold] = useState<number>(88);

  useEffect(() => {
    window.electronAPI?.db?.getInitialState?.().then((db) => {
      if (typeof db?.settings?.autoSwitchThreshold === 'number') {
        setThreshold(db.settings.autoSwitchThreshold);
      }
    });
  }, []);

  const loadCandidates = async () => {
    if (!sourceSwitcherTrack || !window.electronAPI?.providers?.findAlternatives) return;
    setLoading(true);
    try {
      const list = await window.electronAPI.providers.findAlternatives({
        id: sourceSwitcherTrack.id,
        source: sourceSwitcherTrack.source,
        title: sourceSwitcherTrack.title,
        artist: sourceSwitcherTrack.artist,
        album: sourceSwitcherTrack.album,
        isrc: sourceSwitcherTrack.isrc,
        duration: sourceSwitcherTrack.duration,
      });
      setCandidates(list || []);
    } catch {
      setCandidates([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (sourceSwitcherTrack) void loadCandidates();
  }, [sourceSwitcherTrack?.id]);

  if (!sourceSwitcherTrack) return null;

  const { ranked, recommended, unverified } = rankSourceCandidates(candidates,
    isPlaying && currentTrack && resolvedSourceId === 'deezer'
      ? { id: currentTrack.id, lossless: isLosslessActive }
      : undefined);

  const keepCurrentAudio = (src: string) => {
    if (src === 'spotify' && native?.needsLogin && currentTrack?.id === sourceSwitcherTrack.id &&
        usePlayerStore.getState().isPlaying && resolvedSourceId !== 'spotify') {
      pushToast('Sign in again for Spotify audio. Keeping the current audio playing.', 'switch');
      return true;
    }
    return false;
  };

  const handleSelectCandidate = async (cand: MultiTrackCandidate) => {
    const targetTrack = {
      ...sourceSwitcherTrack,
      id: cand.id,
      title: cand.title,
      artist: cand.artist,
      album: cand.album,
      isrc: cand.isrc || sourceSwitcherTrack.isrc,
      videoId: cand.source === 'youtube' ? cand.id : undefined,
      resolvedSource: cand.source === 'youtube' ? cand.source : undefined,
      path: undefined,
      source: cand.source,
      spotifyUri: cand.source === 'spotify' ? cand.id : undefined,
      thumbnail: cand.thumbnail || sourceSwitcherTrack.thumbnail,
      duration: cand.duration || sourceSwitcherTrack.duration,
    };
    setSourceSwitcherTrack(null);

    if (keepCurrentAudio(cand.source)) return;
    await playTrack(targetTrack, cand.source as AudioSourceId);
  };

  const quickSources: AudioSourceId[] = ['spotify', 'youtube', 'soundcloud', 'tidal', 'qobuz', 'deezer', 'jiosaavn', ...musicIds];

  return (
    <div
      className="fixed inset-0 z-[110] bg-black/70 backdrop-blur-md flex items-center justify-center p-4"
      onClick={() => setSourceSwitcherTrack(null)}
    >
      <div
        className="w-full max-w-2xl bg-surface-container   rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4   flex items-center justify-between">
          <div>
            <h2 className="text-base font-bold text-on-surface flex items-center gap-2">
              <Sparkles size={17} className="text-primary" />
              Audio Source
            </h2>
            <p className="text-xs text-on-surface-variant truncate max-w-lg mt-0.5">
              {sourceSwitcherTrack.title} — {sourceSwitcherTrack.artist}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={loadCandidates}
              disabled={loading}
              className="p-2 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-on-surface-variant"
              title="Refresh search"
            >
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              aria-label="Close source switcher"
              onClick={() => setSourceSwitcherTrack(null)}
              className="p-2 rounded-xl hover:bg-surface-container-high text-on-surface-variant"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Smart Auto-Switch Bar + Instant force-source buttons */}
        <div className="px-6 py-3 bg-surface-container-high/70   flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <button
                aria-pressed={autoUpgradeLossless}
                onClick={() => setAutoUpgradeLossless(!autoUpgradeLossless)}
                className={`px-3 py-1 rounded-xl text-xs font-bold  transition ${
                  autoUpgradeLossless
                    ? 'bg-emerald-500/20 text-emerald-300 '
                    : 'bg-surface-container text-on-surface-variant '
                }`}
              >
                {autoUpgradeLossless ? 'Auto-select enabled' : 'Auto-select disabled'}
              </button>
              <div className="flex items-center gap-2 text-xs text-on-surface-variant">
                <span>Minimum match</span>
                <input
                  type="range"
                  aria-label="Minimum match"
                  min={70}
                  max={98}
                  step={1}
                  value={threshold}
                  onChange={(e) => {
                    const val = Number(e.target.value);
                    setThreshold(val);
                    setDspOption({ autoSwitchThreshold: val });
                  }}
                  className="w-24 accent-primary cursor-pointer"
                />
                <span className="font-bold text-primary tabular-nums">{threshold}%</span>
              </div>
            </div>

            {!loading && recommended && (
              <button
                onClick={() => void handleSelectCandidate(recommended)}
                className="px-3 py-1 rounded-xl text-xs font-bold bg-primary text-on-primary hover:opacity-90 transition flex items-center gap-1.5"
              >
                <Sparkles size={12} />
                Recommended ({recommended.source.toUpperCase()} • {recommended.qualityLabel})
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-[11px] font-semibold text-on-surface-variant uppercase tracking-wider mr-1">
              Services
            </span>
            {quickSources.filter(id => enabledSources[id] !== false && available(id, status)).map((src) => (
              <button
                key={src}
                onClick={() => {
                  setSourceSwitcherTrack(null);
                  if (keepCurrentAudio(src)) return;
                  void playTrack(sourceSwitcherTrack, src);
                }}
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold  transition hover:brightness-110 ${
                  SOURCE_COLORS[src] || 'bg-surface-container text-on-surface '
                }`}
              >
                {src.toUpperCase()}
                {src === 'spotify' && (native?.needsLogin ? ' • Sign in again for native audio' : native && !native.enabled ? ' • Not enabled' : '')}
                {currentTrack?.id === sourceSwitcherTrack.id && resolvedSourceId === src && ' • ACTIVE'}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-2">
          {loading ? (
            <div className="py-12 text-center text-sm text-on-surface-variant">
              Searching enabled music sources…
            </div>
          ) : candidates.length === 0 ? (
            <div className="py-12 text-center text-sm text-on-surface-variant">
              No matches found. Try the quick-switch buttons above.
            </div>
          ) : (
            ranked.map((cand) => {
              const rawScore = cand.matchScore ?? 85;
              const scorePct = Math.min(100, Math.round(rawScore > 1 ? rawScore : rawScore * 100));
              const isActive =
                currentTrack?.id === cand.id && resolvedSourceId === cand.source;

              return (
                <button
                  key={`${cand.source}:${cand.id}`}
                  onClick={() => void handleSelectCandidate(cand)}
                  className="w-full text-left flex items-center gap-3 p-3 rounded-2xl bg-surface-container-high/60 hover:bg-surface-container-highest   transition group"
                >
                  <div className="w-11 h-11 rounded-xl overflow-hidden bg-surface-container flex-shrink-0">
                    {cand.thumbnail ? (
                      <img src={cand.thumbnail} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs">🎵</div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold  ${
                          SOURCE_COLORS[cand.source] || 'bg-surface-container text-on-surface'
                        }`}
                      >
                        {cand.source.toUpperCase()}
                      </span>
                      <span className="text-sm font-semibold text-on-surface truncate">
                        {cand.title}
                      </span>
                      {cand.lossless && !unverified(cand) && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300">
                          LOSSLESS
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-on-surface-variant truncate mt-0.5">
                      {cand.artist} {cand.album ? `• ${cand.album}` : ''} • {unverified(cand) ? 'Playback unverified' : cand.qualityLabel} •{' '}
                      {fmtDur(cand.duration)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 flex-shrink-0">
                    <span
                      className={`text-xs font-bold px-2 py-0.5 rounded-lg ${
                        scorePct >= 85
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : scorePct >= 65
                          ? 'bg-amber-500/15 text-amber-300'
                          : 'bg-surface-container text-on-surface-variant'
                      }`}
                    >
                      {scorePct}% match
                    </span>
                    {isActive ? (
                      <CheckCircle2 size={18} className="text-primary" />
                    ) : (
                      <ArrowRight
                        size={16}
                        className="text-on-surface-variant group-hover:text-primary transition"
                      />
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
