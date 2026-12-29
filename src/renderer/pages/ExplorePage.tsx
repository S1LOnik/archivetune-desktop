import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Flame, Disc, RefreshCw, Play, Loader2 } from 'lucide-react';
import TrackRow from '../components/TrackRow';
import { usePlayer } from '../lib/usePlayer';
import type { Track } from '../types/electron';

const FALLBACK_MOODS: Array<{ title: string; query: string }> = [
  { title: 'Trending', query: 'top hits 2026' },
  { title: 'Phonk', query: 'phonk night drive' },
  { title: 'Electronic', query: 'electronic dance mix' },
  { title: 'Chill', query: 'chill lo-fi beats' },
  { title: 'Hip-Hop', query: 'hip hop rap hits' },
  { title: 'Rock', query: 'alternative rock hits' },
  { title: 'Pop', query: 'pop hits' },
  { title: 'Focus', query: 'instrumental focus music' },
];

function toDisplayText(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value && typeof value === 'object') {
    const obj = value as { text?: unknown; runs?: Array<{ text?: unknown }>; name?: unknown };
    if (typeof obj.text === 'string' && obj.text.trim()) return obj.text;
    if (Array.isArray(obj.runs)) {
      const joined = obj.runs
        .map((r) => (typeof r?.text === 'string' ? r.text : ''))
        .join('')
        .trim();
      if (joined) return joined;
    }
    if (typeof obj.name === 'string' && obj.name.trim()) return obj.name;
  }
  return fallback;
}

export default function ExplorePage() {
  const navigate = useNavigate();
  const { playFromQueue } = usePlayer();

  const [loading, setLoading] = useState(true);
  const [moodLoading, setMoodLoading] = useState(false);
  const [error, setError] = useState('');
  const [charts, setCharts] = useState<Track[]>([]);
  const [moods, setMoods] = useState<Array<{ title: string; query: string }>>([]);
  const [newReleases, setNewReleases] = useState<any[]>([]);
  const [activeGenreTracks, setActiveGenreTracks] = useState<Track[]>([]);
  const [selectedMood, setSelectedMood] = useState<string | null>(null);

  const loadAll = async () => {
    setLoading(true);
    setError('');
    try {
      const explore = await window.electronAPI?.ytmusic?.getExplore?.();
      if (!explore) {
        setCharts([]);
        setMoods([]);
        setNewReleases([]);
        setError('Explore data is currently unavailable.');
        return;
      }

      let nextCharts: Track[] = (explore.charts || []).map((t) => ({
        ...t,
        title: toDisplayText(t?.title, 'Unknown'),
        artist: toDisplayText(t?.artist, 'YouTube Music'),
        album: toDisplayText(t?.album, 'Explore'),
      }));
      let nextReleases: any[] = (explore.newReleases || []).map((rel: any) => ({
        ...rel,
        title: toDisplayText(rel?.title, 'Release'),
        subtitle: toDisplayText(rel?.subtitle, rel?.type === 'album' ? 'Album' : 'Playlist'),
      }));
      const nextMoods: Array<{ title: string; query: string }> = (explore.moods || [])
        .map((m) => ({
          title: toDisplayText(m?.title),
          query: toDisplayText(m?.query),
        }))
        .filter((m) => Boolean(m.title));

      if (nextCharts.length === 0 && nextReleases.length === 0 && Array.isArray(explore.sections)) {
        const seenSongs = new Set<string>();
        const seenReleases = new Set<string>();
        const songs: Track[] = [];
        const releases: any[] = [];

        for (const section of explore.sections) {
          const sectionTitle = toDisplayText(section?.title, 'Explore');
          for (const item of section.items || []) {
            const itemId = toDisplayText(item?.id);
            if (!itemId) continue;
            const itemTitle = toDisplayText(item?.title, 'Mix');
            const itemSubtitle = toDisplayText(item?.subtitle);
            if (item.type === 'song') {
              if (seenSongs.has(itemId)) continue;
              seenSongs.add(itemId);
              songs.push({
                id: itemId,
                title: itemTitle,
                artist: itemSubtitle || 'YouTube Music',
                album: sectionTitle,
                duration: item.duration || 0,
                thumbnail: item.thumbnail,
                source: 'youtube',
                path: itemId,
              });
            } else if (!seenReleases.has(itemId)) {
              seenReleases.add(itemId);
              releases.push({
                id: itemId,
                title: itemTitle,
                subtitle: itemSubtitle || (item.type === 'album' ? 'Album' : 'Playlist'),
                thumbnail: item.thumbnail,
                type: item.type,
              });
            }
          }
        }
        nextCharts = songs;
        nextReleases = releases;
      }

      setCharts(nextCharts);
      setNewReleases(nextReleases);
      setMoods(nextMoods.length > 0 ? nextMoods : nextCharts.length > 0 || nextReleases.length > 0 ? FALLBACK_MOODS : []);
    } catch {
      setError('Failed to load explore feed. Check your connection and try again.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, []);

  const handleSelectMood = async (m: { title: string; query: string }) => {
    setSelectedMood(m.title);
    setMoodLoading(true);
    try {
      const list = await window.electronAPI?.ytmusic?.search?.(m.query).catch(() => []);
      setActiveGenreTracks(list || []);
    } finally {
      setMoodLoading(false);
    }
  };

  return (
    <div className="screen">
      <header className="screen-header">
        <h1>Explore</h1>
        <button
          type="button"
          onClick={() => void loadAll()}
          disabled={loading}
          className="px-3.5 py-2 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-xs font-semibold flex items-center gap-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary disabled:opacity-60"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin motion-reduce:animate-none' : ''} /> Refresh
        </button>
      </header>

      {/* Moods & Genres */}
      {moods.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-on-surface">
            Moods &amp; Genres
          </h2>
          <div className="flex flex-wrap gap-2">
            {moods.map((m) => (
              <button
                key={m.title}
                type="button"
                aria-pressed={selectedMood === m.title}
                onClick={() => void handleSelectMood(m)}
                className={`px-4 py-2 rounded-2xl text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary ${
                  selectedMood === m.title
                    ? 'bg-primary text-on-primary'
                    : 'bg-surface-container-high text-on-surface hover:bg-surface-container-highest'
                }`}
              >
                {m.title}
              </button>
            ))}
          </div>
          {selectedMood && (
            <div className="mt-4 bg-surface-container rounded-2xl p-3 space-y-1">
              <div className="flex items-center justify-between px-2 py-1">
                <span className="text-xs font-bold text-primary">Mix: {selectedMood}</span>
                {activeGenreTracks.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void playFromQueue(activeGenreTracks, 0)}
                    className="text-xs font-bold text-primary hover:underline flex items-center gap-1 rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
                  >
                    <Play size={12} /> Play All
                  </button>
                )}
              </div>
              {moodLoading ? (
                <div className="flex items-center justify-center gap-2 py-6 text-xs text-on-surface-variant">
                  <Loader2 size={14} className="animate-spin motion-reduce:animate-none text-primary" /> Loading {selectedMood} tracks…
                </div>
              ) : activeGenreTracks.length > 0 ? (
                activeGenreTracks.slice(0, 10).map((t, i) => (
                  <TrackRow key={`${t.id}_${i}`} track={t} index={i} showIndex queue={activeGenreTracks} />
                ))
              ) : (
                <p className="text-xs text-on-surface-variant py-4 text-center">No tracks found for {selectedMood}.</p>
              )}
            </div>
          )}
        </section>
      )}

      {/* New Releases */}
      {newReleases.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-on-surface flex items-center gap-2">
            <Disc size={15} className="text-primary" /> New Releases &amp; Albums
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
            {newReleases.slice(0, 10).map((rel, idx) => (
              <button
                key={`${rel.id}_${idx}`}
                type="button"
                onClick={() =>
                  navigate(
                    rel.type === 'playlist'
                      ? `/playlist/${encodeURIComponent(rel.id)}`
                      : `/album/${encodeURIComponent(rel.id)}`
                  )
                }
                className="group p-3 rounded-2xl bg-surface-container hover:bg-surface-container-high text-left cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              >
                <div className="aspect-square rounded-xl overflow-hidden bg-surface-container-highest mb-2.5 flex items-center justify-center">
                  {rel.thumbnail ? (
                    <img
                      src={rel.thumbnail}
                      alt={rel.title}
                      className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                    />
                  ) : (
                    <Disc size={28} className="text-on-surface-variant/60" />
                  )}
                </div>
                <p className="text-xs font-bold text-on-surface truncate">{rel.title}</p>
                <p className="text-[11px] text-on-surface-variant truncate">{rel.subtitle}</p>
              </button>
            ))}
          </div>
        </section>
      )}

      {/* YTM charts */}
      <div className="grid grid-cols-1 gap-6">
        <section className="bg-surface-container/[0.55] border border-[var(--glass-edge)] rounded-[14px] p-4 space-y-2">
          <div className="flex items-center justify-between px-2 pb-1">
            <h2 className="text-base font-bold text-on-surface flex items-center gap-2">
              <Flame size={17} className="text-error" /> YouTube Music Global Charts
            </h2>
            {charts.length > 0 && (
              <button
                type="button"
                onClick={() => void playFromQueue(charts, 0)}
                className="text-xs font-bold text-primary hover:underline rounded focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              >
                Play All
              </button>
            )}
          </div>
          {loading && charts.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-on-surface-variant">
              <Loader2 size={16} className="animate-spin motion-reduce:animate-none text-primary" />
              <span>Loading charts…</span>
            </div>
          ) : charts.length === 0 ? (
            <div className="py-8 px-4 text-center space-y-3">
              <p className="text-xs text-on-surface-variant">
                {error || 'Charts are currently unavailable.'}
              </p>
              <button
                type="button"
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-xs font-semibold text-on-surface transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary"
              >
                <RefreshCw size={13} /> Retry
              </button>
            </div>
          ) : (
            charts.slice(0, 15).map((t, i) => (
              <TrackRow key={`${t.id}_${i}`} track={t} index={i} showIndex queue={charts} />
            ))
          )}
        </section>
      </div>
    </div>
  );
}
