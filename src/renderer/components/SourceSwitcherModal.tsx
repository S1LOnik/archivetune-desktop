import { useQuery } from '@tanstack/react-query';
import { available, musicIds } from '../../shared/musicSources';
import { useMusicStatus } from './MusicAccounts';
import React, { useEffect, useRef, useState } from 'react';
import { X, RefreshCw, CheckCircle2, Sparkles, ArrowRight, Music } from 'lucide-react';
import { useUIStore, usePlayerStore } from '../store';
import { usePlayer } from '../lib/usePlayer';
import { useModalA11y } from '../lib/useModalA11y';
import { useInterfaceMotionReduced } from '../lib/useInterfaceMotion';
import { rankSourceCandidates } from '../../shared/sourceCandidates';
import type { MultiTrackCandidate, AudioSourceId } from '../types/electron';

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

  const [threshold, setThreshold] = useState<number>(88);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const reducedMotion = useInterfaceMotionReduced();

  useModalA11y(Boolean(sourceSwitcherTrack), dialogRef, () => setSourceSwitcherTrack(null));

  useEffect(() => {
    window.electronAPI?.db?.getInitialState?.().then((db) => {
      if (typeof db?.settings?.autoSwitchThreshold === 'number') {
        setThreshold(db.settings.autoSwitchThreshold);
      }
    });
  }, []);

  const { data: candidates = [], isFetching: loading, refetch } = useQuery({
    queryKey: ['sourceAlternatives', sourceSwitcherTrack?.source, sourceSwitcherTrack?.id, enabledSources, status],
    enabled: Boolean(sourceSwitcherTrack),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      if (!sourceSwitcherTrack) return [];
      const { id, source, title, artist, album, isrc, duration } = sourceSwitcherTrack;
      return window.electronAPI.providers.findAlternatives({ id, source, title, artist, album, isrc, duration });
    },
  });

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
      className="fixed inset-0 z-[110] bg-black/60 backdrop-blur-md flex items-center justify-center p-4"
      onClick={() => setSourceSwitcherTrack(null)}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="source-switcher-title"
        className="glass-overlay w-full max-w-2xl overflow-hidden flex flex-col max-h-[82vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 flex items-center justify-between">
          <div>
            <h2 id="source-switcher-title" className="text-base font-bold text-on-surface flex items-center gap-2">
              <Sparkles size={17} className="text-primary" />
              Audio Source
            </h2>
            <p className="text-xs text-on-surface-variant truncate max-w-lg mt-0.5">
              {sourceSwitcherTrack.title} — {sourceSwitcherTrack.artist}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void refetch()}
              disabled={loading}
              className="p-2 rounded-xl bg-surface/50 hover:bg-primary/10 text-on-surface-variant"
              title="Refresh search"
              aria-label="Refresh search"
            >
              <RefreshCw size={15} className={loading && !reducedMotion ? 'animate-spin' : ''} />
            </button>
            <button
              aria-label="Close source switcher"
              onClick={() => setSourceSwitcherTrack(null)}
              className="p-2 rounded-xl hover:bg-surface/50 text-on-surface-variant"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Smart Auto-Switch Bar + Instant force-source buttons */}
        <div className="mx-4 rounded-2xl px-3 py-3 bg-surface/40 flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <button
                aria-pressed={autoUpgradeLossless}
                onClick={() => setAutoUpgradeLossless(!autoUpgradeLossless)}
                className={`px-3 py-1 rounded-xl text-xs font-bold transition ${
                  autoUpgradeLossless
                    ? 'bg-primary/15 text-primary'
                    : 'bg-surface/50 text-on-surface-variant'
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
                className="px-3 py-1 rounded-xl text-xs font-bold bg-primary/20 text-primary hover:bg-primary/30 transition flex items-center gap-1.5"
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
                className="px-2.5 py-1 rounded-full text-[11px] font-semibold transition bg-primary/10 text-primary hover:bg-primary/20"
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
                  className="w-full text-left flex items-center gap-3 p-3 rounded-2xl bg-surface/50 hover:bg-primary/10 transition group"
                >
                  <div className="w-11 h-11 rounded-xl overflow-hidden bg-surface/50 flex-shrink-0">
                    {cand.thumbnail ? (
                      <img src={cand.thumbnail} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-on-surface-variant">
                        <Music size={16} aria-hidden="true" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span
                        className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-secondary/15 text-secondary"
                      >
                        {cand.source.toUpperCase()}
                      </span>
                      <span className="text-sm font-semibold text-on-surface truncate">
                        {cand.title}
                      </span>
                      {cand.lossless && !unverified(cand) && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-primary/15 text-primary">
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
                          ? 'bg-primary/15 text-primary'
                          : scorePct >= 65
                          ? 'bg-tertiary/15 text-tertiary'
                          : 'bg-surface/50 text-on-surface-variant'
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
