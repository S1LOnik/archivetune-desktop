import React, { useCallback, useEffect, useState } from 'react';
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  Volume2,
  ChevronUp,
  Moon,
  Gauge,
  Download,
  Check,
  Sparkles,
} from 'lucide-react';
import { usePlayerStore, useUIStore } from '../store';
import { playerActions } from '../lib/player-controller';
import TrackArtwork from './TrackArtwork';

function formatTime(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function MiniPlayer() {
  const {
    currentTrack,
    isPlaying,
    position,
    duration,
    volume,
    sleepTimer,
    speed,
    normalization,
    loading,
    playbackError,
  } = usePlayerStore();

  const { pause, resume, seek, skipNext, skipPrev, downloadCurrentTrack } = playerActions;
  const { setShowNowPlaying } = useUIStore();
  const [downloading, setDownloading] = useState(false);
  const [downloadDone, setDownloadDone] = useState(false);
  useEffect(() => {
    if (!downloadDone) return;
    const timer = setTimeout(() => setDownloadDone(false), 3000);
    return () => clearTimeout(timer);
  }, [downloadDone]);

  const handleSeek = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      seek(parseFloat(e.target.value));
    },
    [seek]
  );

  const handleQuickDownload = async () => {
    if (downloading || !currentTrack) return;
    setDownloading(true);
    const res = await downloadCurrentTrack();
    setDownloading(false);
    if (res?.ok) setDownloadDone(true);
  };

  if (!currentTrack) return null;

  const progress = duration > 0 ? (position / duration) * 100 : 0;

  return (
    <div className="shrink-0 bg-surface-container border-t border-outline-variant select-none">
      {/* Progress bar (thin, at top) */}
      <div className="relative h-1 bg-surface-container-high group cursor-pointer">
        <div
          className="h-full bg-primary transition-all duration-300"
          style={{ width: `${progress}%` }}
        />
        <input
          type="range"
          min={0}
          max={duration || 1}
          step={0.5}
          value={Math.min(position, duration || 1)}
          disabled={loading || duration <= 0}
          aria-label="Seek"
          onChange={handleSeek}
          className="absolute inset-0 opacity-0 w-full cursor-pointer"
        />
      </div>

      <div className="flex items-center gap-4 px-4 h-16">
        {/* Thumbnail + info */}
        <button
          onClick={() => setShowNowPlaying(true)}
          aria-label="Open now playing"
          className="flex items-center gap-3 flex-1 min-w-0 hover:opacity-85 transition-opacity text-left"
        >
          <div className="w-10 h-10 rounded-lg bg-surface-container-high overflow-hidden shrink-0 relative">
            <TrackArtwork src={currentTrack.thumbnail} />
          </div>
          <div className="min-w-0">
            <p className="text-sm font-semibold text-on-surface truncate">{currentTrack.title}</p>
            <p className="text-xs text-on-surface-variant truncate" title={playbackError ?? undefined}>
              {playbackError ?? (loading ? 'Loading audio…' : currentTrack.artist)}
            </p>
          </div>
          <ChevronUp size={16} className="text-on-surface-variant shrink-0 ml-1 opacity-70" />
        </button>

        {/* Feature Badges (Sleep Timer, Speed, Normalization) */}
        <div className="hidden md:flex items-center gap-1.5 shrink-0 text-[11px]">
          {sleepTimer !== null && (
            <span
              onClick={() => setShowNowPlaying(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/20 text-primary font-medium cursor-pointer"
              title="Sleep timer active"
            >
              <Moon size={11} />
              {sleepTimer === 'track' ? 'End' : `${sleepTimer}m`}
            </span>
          )}

          {speed !== 1.0 && (
            <span
              onClick={() => setShowNowPlaying(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/20 text-primary font-medium cursor-pointer"
              title="Playback speed"
            >
              <Gauge size={11} />
              {speed}x
            </span>
          )}

          {normalization && (
            <span
              onClick={() => setShowNowPlaying(true)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/20 text-primary font-medium cursor-pointer"
              title="Normalization active"
            >
              <Sparkles size={11} />
              Norm
            </span>
          )}

          <button
            onClick={handleQuickDownload}
            disabled={downloading}
            className={`p-1.5 rounded-lg text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high transition-colors ${
              downloadDone ? 'text-[#1DB954]' : ''
            }`}
            title="Download track to ~/Music"
          >
            {downloading ? (
              <div className="w-3.5 h-3.5 border-2 border-primary border-t-transparent rounded-full animate-spin" />
            ) : downloadDone ? (
              <Check size={14} />
            ) : (
              <Download size={14} />
            )}
          </button>
        </div>

        {/* Controls */}
        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={skipPrev}
            aria-label="Previous track"
            className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-surface-container-high text-on-surface-variant transition-colors"
          >
            <SkipBack size={18} />
          </button>

          <button
            onClick={isPlaying ? pause : resume}
            disabled={loading}
            aria-label={isPlaying ? 'Pause' : 'Play'}
            className="w-10 h-10 flex items-center justify-center rounded-full bg-primary text-on-primary hover:opacity-90 disabled:opacity-50 shadow-md transition-opacity"
          >
            {isPlaying ? <Pause size={18} fill="currentColor" /> : <Play size={18} fill="currentColor" />}
          </button>

          <button
            onClick={skipNext}
            aria-label="Next track"
            className="w-9 h-9 flex items-center justify-center rounded-full hover:bg-surface-container-high text-on-surface-variant transition-colors"
          >
            <SkipForward size={18} />
          </button>
        </div>

        {/* Time */}
        <div className="text-xs text-on-surface-variant shrink-0 w-20 text-right tabular-nums">
          {formatTime(position)} / {formatTime(duration)}
        </div>

        {/* Volume */}
        <div className="flex items-center gap-2 shrink-0">
          <Volume2 size={14} className="text-on-surface-variant" />
          <input
            type="range"
            min={0}
            max={1}
            step={0.01}
            value={volume}
            onChange={(event) => playerActions.changeVolume(parseFloat(event.target.value))}
            aria-label="Volume"
            className="w-20 accent-primary cursor-pointer"
          />
        </div>
      </div>
    </div>
  );
}
