import React, { useEffect, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Play, User, Disc, Loader2 } from 'lucide-react';
import TrackRow from '../components/TrackRow';
import { usePlayer } from '../lib/usePlayer';
import type { Track } from '../types/electron';

interface ArtistProfile {
  name: string;
  thumbnail: string;
  description?: string;
  subscribers?: string;
  songs?: Track[];
  topSongs?: Track[];
  albums?: any[];
  singles?: any[];
}

export default function ArtistPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { playFromQueue } = usePlayer();

  const [loading, setLoading] = useState(true);
  const [artist, setArtist] = useState<ArtistProfile | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    window.electronAPI?.ytmusic
      ?.getArtist(decodeURIComponent(id))
      .then((res) => {
        if (!cancelled) setArtist(res);
      })
      .catch(() => {
        if (!cancelled) setArtist(null);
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
        <span>Loading artist profile…</span>
      </div>
    );
  }

  if (!artist) {
    return (
      <div className="p-8 space-y-3">
        <button
          type="button"
          onClick={() => navigate(-1)}
          className="text-xs font-semibold text-primary flex items-center gap-1 rounded-lg px-2 py-1 hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ArrowLeft size={14} /> Back
        </button>
        <p className="text-sm text-on-surface-variant">Artist not found.</p>
      </div>
    );
  }

  const songs = Array.isArray(artist.songs)
    ? artist.songs
    : Array.isArray(artist.topSongs)
      ? artist.topSongs
      : [];
  const albums = Array.isArray(artist.albums) ? artist.albums : [];
  const singles = Array.isArray(artist.singles) ? artist.singles : [];

  const renderReleaseGrid = (title: string, items: any[]) => (
    <section className="space-y-3">
      <h2 className="text-sm font-bold uppercase tracking-wider text-on-surface-variant flex items-center gap-1.5">
        <Disc size={15} className="text-primary" /> {title}
      </h2>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
        {items.map((al, i) => (
          <button
            key={`${al.id}_${i}`}
            type="button"
            onClick={() => navigate(`/album/${encodeURIComponent(al.id)}`)}
            className="group p-3 rounded-[14px] bg-surface-container/[0.72] hover:bg-surface-container-high/[0.92] border border-[var(--glass-edge)] text-left transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            <div className="aspect-square rounded-xl overflow-hidden bg-surface-container-highest mb-2">
              {al.thumbnail ? (
                <img
                  src={al.thumbnail}
                  alt={al.title}
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform motion-reduce:transform-none"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-on-surface-variant">
                  <Disc size={28} aria-hidden="true" />
                </div>
              )}
            </div>
            <p className="text-xs font-bold text-on-surface truncate">{al.title}</p>
            <p className="text-[11px] text-on-surface-variant truncate">{al.subtitle}</p>
          </button>
        ))}
      </div>
    </section>
  );

  return (
    <div className="screen">
      <div className="max-w-5xl mx-auto w-full space-y-7">
      <button
        type="button"
        onClick={() => navigate(-1)}
        className="text-xs font-semibold text-on-surface-variant hover:text-on-surface flex items-center gap-1.5 rounded-lg px-2 py-1 -ml-2 hover:bg-surface-container/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <ArrowLeft size={15} /> Back
      </button>

      <div className="flex flex-col sm:flex-row items-center gap-6 text-center sm:text-left bg-surface-container/[0.68] border border-[var(--glass-edge)] rounded-[14px] p-6">
        <div className="w-36 h-36 rounded-full overflow-hidden bg-surface-container-high shadow-xl flex-shrink-0 border border-[var(--glass-edge)]">
          {artist.thumbnail ? (
            <img src={artist.thumbnail} alt={artist.name} className="w-full h-full object-cover" />
          ) : (
            <div className="w-full h-full flex items-center justify-center">
              <User size={42} className="text-primary" />
            </div>
          )}
        </div>
        <div className="space-y-2 flex-1 min-w-0">
          <span className="text-[11px] font-bold uppercase tracking-widest text-primary">
            Artist
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-on-surface leading-tight break-words">
            {artist.name}
          </h1>
          {artist.subscribers && (
            <p className="text-xs text-on-surface-variant">{artist.subscribers}</p>
          )}
          {artist.description && (
            <p className="text-xs text-on-surface-variant line-clamp-2 max-w-2xl">
              {artist.description}
            </p>
          )}
          {songs.length > 0 && (
            <button
              type="button"
              onClick={() => void playFromQueue(songs, 0)}
              className="mt-2 px-5 py-2.5 rounded-2xl bg-primary text-on-primary text-xs font-bold inline-flex items-center gap-2 shadow-lg hover:opacity-90 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              <Play size={15} /> Play Top Tracks
            </button>
          )}
        </div>
      </div>

      {songs.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-sm font-bold uppercase tracking-wider text-on-surface-variant">
            Top Tracks
          </h2>
          {songs.map((t, i) => (
            <TrackRow key={`${t.id}_${i}`} track={t} index={i} showIndex queue={songs} />
          ))}
        </section>
      )}

      {albums.length > 0 && renderReleaseGrid('Discography & Releases', albums)}
      {singles.length > 0 && renderReleaseGrid('Singles & EPs', singles)}
      </div>
    </div>
  );
}
