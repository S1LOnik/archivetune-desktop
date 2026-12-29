import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Play, Disc, Plus, Loader2 } from 'lucide-react';
import TrackRow from '../components/TrackRow';
import { usePlayer } from '../lib/usePlayer';
import { usePlayerStore, useUIStore } from '../store';
import type { Track } from '../types/electron';

export default function AlbumPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { playFromQueue } = usePlayer();
  const savePlaylist = usePlayerStore((s) => s.savePlaylist);
  const pushToast = useUIStore((s) => s.pushToast);

  const [loading, setLoading] = useState(true);
  const [album, setAlbum] = useState<{
    title: string;
    artist?: string;
    subtitle?: string;
    thumbnail: string;
    year?: string;
    tracks: Track[];
  } | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    window.electronAPI?.ytmusic
      ?.getAlbum(decodeURIComponent(id))
      .then((res) => {
        if (!cancelled) setAlbum(res);
      })
      .catch(() => {
        if (!cancelled) setAlbum(null);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) {
    return (
      <div className="p-8 flex items-center gap-2.5 text-sm text-on-surface-variant" role="status">
        <Loader2 size={16} aria-hidden="true" className="text-primary animate-spin motion-reduce:animate-none" />
        <span>Loading album…</span>
      </div>
    );
  }

  if (!album) {
    return (
      <div className="p-8 space-y-3">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="text-xs font-semibold text-primary flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ArrowLeft size={14} /> Back
        </button>
        <p className="text-sm text-on-surface-variant">Failed to load album.</p>
      </div>
    );
  }

  const tracks = Array.isArray(album.tracks) ? album.tracks : [];
  const metaLine =
    [album.artist, album.year].filter(Boolean).join(' • ') || album.subtitle || '';

  return (
    <div className="screen">
      <div className="max-w-5xl mx-auto w-full space-y-6">
      <button
        type="button"
        onClick={() => navigate(-1)}
        className="text-xs font-semibold text-on-surface-variant hover:text-on-surface flex items-center gap-1.5 rounded-lg px-2 py-1 -ml-2 hover:bg-surface-container/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <ArrowLeft size={15} /> Back
      </button>

      <div className="flex flex-col sm:flex-row gap-6 items-start sm:items-end bg-surface-container/[0.68] border border-[var(--glass-edge)] rounded-[14px] p-6">
        <div className="w-44 h-44 rounded-2xl overflow-hidden bg-surface-container-high shadow-xl flex-shrink-0 border border-[var(--glass-edge)]">
          {album.thumbnail ? (
            <img src={album.thumbnail} alt={album.title} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center text-4xl">
              <Disc size={44} className="text-primary" />
            </div>
          )}
        </div>
        <div className="space-y-2 flex-1 min-w-0">
          <span className="text-[11px] font-bold uppercase tracking-widest text-primary">Album</span>
          <h1 className="text-2xl sm:text-3xl font-black text-on-surface leading-tight break-words">
            {album.title}
          </h1>
          <p className="text-sm text-on-surface-variant">
            {metaLine ? `${metaLine} • ` : ''}
            {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
          </p>
          <div className="flex items-center flex-wrap gap-3 pt-2">
            <button
              type="button"
              onClick={() => void playFromQueue(tracks, 0)}
              disabled={tracks.length === 0}
              className="px-5 py-2.5 rounded-2xl bg-primary text-on-primary text-xs font-bold inline-flex items-center gap-2 shadow-lg hover:opacity-90 disabled:opacity-50 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              <Play size={15} /> Play
            </button>
            <button
              type="button"
              onClick={() => {
                savePlaylist({
                  id: `album:${id}`,
                  name: album.title,
                  description: album.artist || album.subtitle || '',
                  thumbnail: album.thumbnail,
                  source: id?.startsWith('apple:') ? 'imported' : 'youtube',
                  tags: ['Album'],
                  trackCount: tracks.length,
                  tracks,
                  updatedAt: Date.now(),
                });
                pushToast(`Album "${album.title}" saved to playlists`, 'info');
              }}
              className="px-4 py-2.5 rounded-2xl bg-surface-container-high hover:bg-surface-container-highest border border-[var(--glass-edge)] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Plus size={14} /> Add to Library
            </button>
          </div>
        </div>
      </div>

      <div className="space-y-1">
        {tracks.map((t, i) => (
          <TrackRow key={`${t.id}_${i}`} track={t} index={i} showIndex queue={tracks} />
        ))}
      </div>
      </div>
    </div>
  );
}
