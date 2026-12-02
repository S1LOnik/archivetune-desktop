import { usePlaybackProgress, usePlayerStore } from '../store';
import { playerActions } from '../lib/player-controller';

function formatTime(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${minutes}:${String(remainder).padStart(2, '0')}`;
}

export function SeekBar({ compact = false }: { compact?: boolean }) {
  const { position, duration } = usePlaybackProgress();
  const unavailable = usePlayerStore((state) => state.loading || Boolean(state.playbackError));
  const value = Math.min(position, duration || 1);
  const slider = (
    <input
      type="range"
      min={0}
      max={duration || 1}
      step={0.5}
      value={value}
      disabled={unavailable || duration <= 0}
      aria-label="Seek"
      onChange={(event) => void playerActions.seek(Number(event.target.value))}
      className={compact ? 'absolute inset-0 opacity-0 w-full cursor-pointer' : 'w-full accent-primary cursor-pointer'}
    />
  );
  if (!compact) return slider;
  return (
    <div className="relative h-1 bg-surface-container-high group cursor-pointer">
      <div className="h-full bg-primary transition-all duration-300" style={{ width: `${duration > 0 ? value / duration * 100 : 0}%` }} />
      {slider}
    </div>
  );
}

export function PlaybackTimes({ compact = false }: { compact?: boolean }) {
  const position = usePlaybackProgress((state) => Math.floor(state.position));
  const duration = usePlaybackProgress((state) => Math.floor(state.duration));
  if (compact) {
    return (
      <div className="text-xs text-on-surface-variant shrink-0 w-20 text-right tabular-nums">
        {formatTime(position)} / {formatTime(duration)}
      </div>
    );
  }
  return (
    <div className="flex justify-between text-xs text-on-surface-variant mt-1 tabular-nums">
      <span>{formatTime(position)}</span>
      <span>{formatTime(duration)}</span>
    </div>
  );
}
