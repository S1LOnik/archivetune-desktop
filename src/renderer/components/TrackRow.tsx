import React from 'react';
import { Play, Pause, Loader2, Music, Plus, Heart, MoreVertical } from 'lucide-react';
import { usePlayerStore, useUIStore } from '../store';
import { openTrackContextMenu } from '../lib/trackContextMenu';
import { usePlayer } from '../lib/usePlayer';
import { SmartImage } from './SmartImage';
import type { Track } from '../types/electron';

function formatDuration(s: number): string {
  if (!s || isNaN(s)) return '--:--';
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${sec.toString().padStart(2, '0')}`;
}

interface Props {
  track: Track;
  index?: number;
  showIndex?: boolean;
  queue?: Track[];
}

export default React.memo(function TrackRow({ track, index = 0, showIndex = false, queue }: Props) {
  const isActive = usePlayerStore((state) => state.currentTrack?.id === track.id);
  const isPlaying = usePlayerStore((state) => state.currentTrack?.id === track.id && state.isPlaying);
  const isLoading = usePlayerStore((state) => state.loading && state.currentTrack?.id === track.id);
  const hasError = usePlayerStore((state) => Boolean(state.playbackError) && state.currentTrack?.id === track.id && !state.loading);
  const liked = usePlayerStore((state) => state.isTrackLiked(track));
  const { addToQueue } = usePlayerStore.getState();
  const { pushToast } = useUIStore.getState();
  const { playTrack, retryCurrentTrack, playFromQueue, pause, resume, toggleLikeCurrent } = usePlayer();

  const handleClick = async () => {
    if (isLoading) return playTrack(track);
    if (isActive && hasError) {
      await retryCurrentTrack();
    } else if (isActive) {
      if (isPlaying) await pause();
      else await resume();
    } else if (queue) {
      await playFromQueue(queue, index);
    } else {
      await playTrack(track);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void handleClick();
    } else if (e.key === ' ') {
      e.preventDefault();
    }
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === ' ') {
      e.preventDefault();
      void handleClick();
    }
  };

  const badgeText =
    track.qualityBadge ||
    track.qualityLabel ||
    (track.lossless ? `${track.codec || 'FLAC'} ${track.bitDepth || 16}bit` : track.source);

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onContextMenu={(event) => openTrackContextMenu(event, track)}
      aria-busy={isLoading || undefined}
      aria-label={`${track.title} — ${track.artist}`}
      className={`track-row group flex items-center gap-3 px-3 py-2.5 rounded-xl cursor-pointer transition-colors ${
        isActive
          ? 'bg-primary/15 text-primary ring-1 ring-inset ring-primary/25'
          : 'hover:bg-surface-container-high hover:ring-1 hover:ring-inset hover:ring-[var(--glass-edge)] text-on-surface'
      }`}
    >
      <div className="w-6 text-center flex-shrink-0">
        {isLoading ? (
          <Loader2 size={14} className="mx-auto text-primary animate-spin playback-spinner" aria-label="Starting track" />
        ) : isActive ? (
          isPlaying ? (
            <Pause size={14} className="mx-auto text-primary" />
          ) : (
            <Play size={14} className="mx-auto text-primary" />
          )
        ) : (
          <>
            {showIndex && (
              <span className="text-xs text-on-surface-variant group-hover:hidden">
                {index + 1}
              </span>
            )}
            <Play
              size={14}
              className={`mx-auto text-on-surface-variant ${
                showIndex ? 'hidden group-hover:block' : ''
              }`}
            />
          </>
        )}
      </div>

      <div className="w-10 h-10 rounded-lg overflow-hidden bg-surface-container-high flex-shrink-0">
        <SmartImage
          src={track.thumbnail}
          alt={track.title}
          sizeHint={96}
          wrapperClassName="w-full h-full"
          className="w-full h-full object-cover"
          fallback={
            <div className="w-full h-full flex items-center justify-center text-on-surface-variant">
              <Music size={16} aria-hidden="true" />
            </div>
          }
        />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2">
          <p className={`text-sm font-semibold truncate ${isActive ? 'text-primary' : 'text-on-surface'}`}>
            {track.title}
          </p>
          {isLoading ? (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0 bg-primary/20 text-primary">
              Starting…
            </span>
          ) : hasError ? (
            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0 bg-error/20 text-error">
              Error · retry
            </span>
          ) : badgeText ? (
            <span
              className={`text-[10px] font-bold px-1.5 py-0.5 rounded flex-shrink-0 uppercase border ${
                track.lossless
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                  : 'bg-surface-container-highest text-primary border-[var(--glass-edge)]'
              }`}
            >
              {badgeText}
            </span>
          ) : null}
        </div>
        <p className="text-xs text-on-surface-variant truncate">{track.artist}</p>
      </div>

      {track.album && (
        <p className="text-xs text-on-surface-variant truncate hidden md:block w-36">
          {track.album}
        </p>
      )}

      <span className="text-xs text-on-surface-variant w-10 text-right flex-shrink-0 tabular-nums">
        {formatDuration(track.duration)}
      </span>


      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void toggleLikeCurrent(track);
        }}
        className={`p-1.5 rounded-full hover:bg-surface-container-highest transition-all ${
          liked
            ? 'text-primary opacity-100'
            : 'text-on-surface-variant opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto hover:text-on-surface'
        }`}
        aria-label={liked ? 'Remove from Liked' : 'Add to Liked'}
        title={liked ? 'Remove from Liked' : 'Add to Liked'}
      >
        <Heart size={14} fill={liked ? 'currentColor' : 'none'} />
      </button>

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          addToQueue(track);
          pushToast(`"${track.title}" added to queue`, 'info');
        }}
        className="opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto p-1.5 rounded-full hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-all"
        aria-label="Add to queue"
        title="Add to Queue"
      >
        <Plus size={14} />
      </button>

      <button
        type="button"
        onClick={(event) => openTrackContextMenu(event, track)}
        className="opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto p-1.5 rounded-full hover:bg-surface-container-highest text-on-surface-variant hover:text-on-surface transition-all"
        aria-label="Track actions"
        title="Actions (Right-click)"
      >
        <MoreVertical size={14} />
      </button>
    </div>
  );
});
