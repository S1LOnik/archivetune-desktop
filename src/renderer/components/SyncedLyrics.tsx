import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Music2 } from 'lucide-react';
import { usePlaybackProgress, type Track } from '../store';
import { activeLyricIndex } from '../lib/synced-lyrics';
import { playerActions } from '../lib/player-controller';

const EMPTY_LINES: Array<{ time: number; text: string }> = [];
const FONT_SIZES = {
  small: 'text-sm leading-relaxed',
  medium: 'text-base leading-relaxed',
  large: 'text-xl leading-relaxed',
};
const ACTIVE_FONT_SIZES = {
  small: 'text-base font-semibold',
  medium: 'text-xl font-bold',
  large: 'text-2xl font-black',
};

export default function SyncedLyrics({ track, fontSize, offset }: {
  track: Track;
  fontSize: keyof typeof FONT_SIZES;
  offset: number;
}) {
  const { title, artist, duration } = track;
  const { data, isPending } = useQuery({
    queryKey: ['lyrics', title, artist, duration],
    queryFn: () => window.electronAPI.lyrics.get(title, artist, duration),
    retry: false,
  });
  const lines = data?.synced ?? EMPTY_LINES;
  const active = usePlaybackProgress(({ position }) => activeLyricIndex(lines, position + offset));
  const activeRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [active, lines]);

  if (!lines.length) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center text-on-surface-variant gap-2">
        <Music2 size={36} className="text-primary/40" />
        <p role="status" className="text-sm">{isPending ? 'Looking up synced lyrics…' : 'No synced lyrics available for this track'}</p>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto lyrics-container pr-2">
      <div className="space-y-4 py-8">
        {lines.map((line, index) => (
          <div
            key={index}
            ref={index === active ? activeRef : null}
            onClick={() => void playerActions.seek(line.time)}
            className={`cursor-pointer transition-all duration-300 rounded-xl px-3 py-1.5 ${
              index === active
                ? `${ACTIVE_FONT_SIZES[fontSize]} text-primary scale-[1.03] shadow-sm bg-primary/10 font-bold`
                : `${FONT_SIZES[fontSize]} ${index < active ? 'text-on-surface-variant/40' : 'text-on-surface-variant hover:text-on-surface'}`
            }`}
          >
            {line.text}
          </div>
        ))}
        {data?.source && (
          <div className="text-[11px] text-on-surface-variant/60 pt-6 text-center italic">
            Lyrics provided via {data.source}
          </div>
        )}
      </div>
    </div>
  );
}
