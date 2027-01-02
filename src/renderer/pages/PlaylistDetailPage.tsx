import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { ArrowLeft, Play, Download, Plus, Tag, ListMusic, Loader2 } from 'lucide-react';
import TrackRow from '../components/TrackRow';
import { SmartImage } from '../components/SmartImage';
import { usePlayer } from '../lib/usePlayer';
import { usePlayerStore, useUIStore } from '../store';
import type { Track, PlaylistItem } from '../types/electron';

export default function PlaylistDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { playFromQueue } = usePlayer();
  const { playlists, savePlaylist } = usePlayerStore();
  const pushToast = useUIStore((s) => s.pushToast);

  const decodedId = id ? decodeURIComponent(id) : '';
  const isSpotifyPlaylist =
    decodedId.startsWith('sp_pl_') || decodedId.startsWith('spotify:playlist:');
  const spotifyRawId = isSpotifyPlaylist
    ? decodedId.replace(/^spotify:playlist:/, '').replace(/^sp_pl_/, '')
    : '';
  const routePlaylist = (location.state as { playlist?: any } | null)?.playlist;
  const localPlaylist = playlists.find((p) => p.id === decodedId);

  const [loading, setLoading] = useState(!localPlaylist);
  const [remoteData, setRemoteData] = useState<{
    title: string;
    author?: string;
    thumbnail?: string;
    tracks: Track[];
  } | null>(null);
  const [newTag, setNewTag] = useState('');

  useEffect(() => {
    if (localPlaylist || !decodedId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    if (isSpotifyPlaylist) {
      window.electronAPI?.spotify
        ?.getPlaylistTracks(spotifyRawId)
        .then((spTracks) => {
          if (cancelled) return;
          setRemoteData({
            title: routePlaylist?.title || 'Spotify Playlist',
            author: routePlaylist?.author || 'Spotify',
            thumbnail: routePlaylist?.thumbnail,
            tracks: Array.isArray(spTracks) ? spTracks : [],
          });
        })
        .catch(() => {
          if (!cancelled) {
            setRemoteData({
              title: routePlaylist?.title || 'Spotify Playlist',
              author: routePlaylist?.author || 'Spotify',
              thumbnail: routePlaylist?.thumbnail,
              tracks: [],
            });
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    } else {
      window.electronAPI?.ytmusic
        ?.getPlaylist(decodedId)
        .then((res) => {
          if (!cancelled) setRemoteData(res);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [decodedId, Boolean(localPlaylist), isSpotifyPlaylist, spotifyRawId, routePlaylist?.title, routePlaylist?.author, routePlaylist?.thumbnail]);

  const title = localPlaylist?.name || remoteData?.title || routePlaylist?.title || 'Playlist';
  const subtitle = localPlaylist?.description || remoteData?.author || routePlaylist?.description || routePlaylist?.author || '';
  const thumbnail = localPlaylist?.thumbnail || remoteData?.thumbnail || routePlaylist?.thumbnail;
  const tracks = localPlaylist?.tracks || remoteData?.tracks || [];

  const handleExport = async (fmt: 'm3u8' | 'json') => {
    if (!localPlaylist) return;
    const res = await window.electronAPI?.playlists?.export(localPlaylist.id, fmt);
    if (res?.ok) pushToast(`Exported: ${res.filePath}`, 'info');
  };

  const handleAddTag = () => {
    if (!localPlaylist || !newTag.trim()) return;
    const tags = Array.from(new Set([...(localPlaylist.tags || []), newTag.trim()]));
    const updated: PlaylistItem = { ...localPlaylist, tags, updatedAt: Date.now() };
    savePlaylist(updated);
    setNewTag('');
  };

  if (loading) {
    return (
      <div className="p-8 flex items-center gap-2.5 text-sm text-on-surface-variant" role="status">
        <Loader2 size={16} aria-hidden="true" className="text-primary animate-spin motion-reduce:animate-none" />
        <span>Loading playlist…</span>
      </div>
    );
  }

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
        <div className="w-40 h-40 rounded-2xl overflow-hidden bg-surface-container-high shadow-xl flex-shrink-0 border border-[var(--glass-edge)]">
          <SmartImage
            src={thumbnail}
            alt={title}
            eager
            sizeHint={384}
            wrapperClassName="w-full h-full"
            className="w-full h-full object-cover"
            fallback={
              <div className="w-full h-full flex items-center justify-center text-primary">
                <ListMusic size={40} aria-hidden="true" />
              </div>
            }
          />
        </div>
        <div className="space-y-2 flex-1 min-w-0">
          <span className="text-[11px] font-bold uppercase tracking-widest text-primary">
            Playlist
          </span>
          <h1 className="text-2xl sm:text-3xl font-black text-on-surface">{title}</h1>
          <p className="text-xs text-on-surface-variant">
            {subtitle ? `${subtitle} • ` : ''}
            {tracks.length} {tracks.length === 1 ? 'track' : 'tracks'}
          </p>

          {localPlaylist && (
            <div className="flex items-center gap-1.5 flex-wrap pt-1">
              {(localPlaylist.tags || []).map((tag) => (
                <span
                  key={tag}
                  className="px-2 py-0.5 rounded-full bg-primary/15 text-primary text-[10px] font-bold inline-flex items-center gap-1"
                >
                  <Tag size={10} /> {tag}
                </span>
              ))}
              <input
                value={newTag}
                onChange={(e) => setNewTag(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddTag()}
                aria-label="Add playlist tag"
                placeholder="+ tag"
                className="px-2.5 py-0.5 text-[11px] rounded-full bg-surface-container-high border border-[var(--glass-edge)] text-on-surface w-24 outline-none focus-visible:ring-2 focus-visible:ring-primary"
              />
            </div>
          )}

          <div className="flex items-center gap-2.5 pt-2 flex-wrap">
            {tracks.length > 0 && (
              <button
                type="button"
                onClick={() => void playFromQueue(tracks, 0)}
                className="px-5 py-2.5 rounded-2xl bg-primary text-on-primary text-xs font-bold inline-flex items-center gap-2 shadow-lg hover:opacity-90 transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
              >
                <Play size={15} /> Play
              </button>
            )}
            {!localPlaylist && remoteData && (
              <button
                onClick={() => {
                  savePlaylist({
                    id: decodedId,
                    name: title,
                    description: subtitle,
                    thumbnail,
                    source: isSpotifyPlaylist ? 'spotify' : 'youtube',
                    ...(isSpotifyPlaylist ? { externalId: spotifyRawId } : {}),
                    tags: [isSpotifyPlaylist ? 'Spotify' : 'YouTube'],
                    trackCount: tracks.length,
                    tracks,
                    updatedAt: Date.now(),
                  });
                  pushToast(`Playlist "${title}" saved to library`, 'info');
                }}
                className="px-4 py-2.5 rounded-2xl bg-surface-container-high text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus size={14} /> Save
              </button>
            )}
            {localPlaylist && (
              <>
                <button
                  onClick={() => void handleExport('m3u8')}
                  className="px-3.5 py-2 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download size={13} /> M3U8
                </button>
                <button
                  onClick={() => void handleExport('json')}
                  className="px-3.5 py-2 rounded-xl bg-surface-container-high hover:bg-surface-container-highest text-xs font-semibold inline-flex items-center gap-1.5"
                >
                  <Download size={13} /> JSON
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {tracks.length > 0 && <TripPreview key={decodedId} id={decodedId} tracks={tracks} />}
      <div className="space-y-1">
        {tracks.map((t, i) => (
          <TrackRow key={`${t.id}_${i}`} track={t} index={i} showIndex queue={tracks} />
        ))}
      </div>
      </div>
    </div>
  );
}

function TripPreview({ id, tracks }: { id: string; tracks: Track[] }) {
  const cache = window.electronAPI?.playbackCache;
  const [minutes, setMinutes] = useState(45);
  const [budget, setBudget] = useState(500);
  const [pinned, setPinned] = useState<boolean>();
  const [plan, setPlan] = useState<ReturnType<typeof import('../../main/tripPack').previewTripPack>>();
  const [error, setError] = useState('');
  useEffect(() => {
    void cache?.isPinned(id).then(setPinned).catch(() => setError('Could not read mix pins.'));
  }, [cache, id]);
  if (!cache) return null;
  const titles = new Map(tracks.map(track => [track.id, track.title]));
  const pin = async () => {
    try {
      await cache.pinMix(id, pinned ? [] : tracks.map(track => track.id));
      setPinned(!pinned);
      setError('');
    } catch { setError('Could not change mix pins.'); }
  };
  return (
    <details className="mb-4 rounded-xl bg-surface-container-high p-4 text-xs">
      <summary className="cursor-pointer font-semibold">Offline Trip Pack{pinned ? ' · Pinned mix' : ''}</summary>
      <p className="my-3">Pin this mix to keep cached tracks through cleanup. Preview estimates missing copies at the listed bitrate or 256 kbps. Manual downloads use no temporary space.</p>
      <form className="flex flex-wrap gap-4 items-center" onSubmit={async event => {
        event.preventDefault();
        try {
          setPlan(await cache.previewTrip({
            targetMinutes: minutes, byteCap: budget * 1024 ** 2,
            tracks: tracks.map((track, i) => ({
              id: track.id, duration: track.duration, priority: -i,
              bytes: Math.ceil(track.duration * (track.bitrate || 256) * 125),
            })),
          }));
          setError('');
        } catch { setError('Could not preview this budget.'); }
      }}>
        <label>Minutes <input className="w-20 rounded bg-surface p-2" type="number" required min={1} value={minutes}
          onChange={event => { setMinutes(Number(event.target.value)); setPlan(undefined); }} /></label>
        <label>MiB <input className="w-20 rounded bg-surface p-2" type="number" required min={0} value={budget}
          onChange={event => { setBudget(Number(event.target.value)); setPlan(undefined); }} /></label>
        <button className="font-bold text-primary">Preview</button>
        <button type="button" className="font-bold text-primary" disabled={pinned === undefined} onClick={pin}>
          {pinned ? 'Unpin mix' : 'Pin mix'}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {plan && <>
        <p className="my-3 font-semibold">{plan.readyMinutes.toFixed(1)} min ready · {plan.minutes.toFixed(1)} min planned · {(plan.bytes / 1024 ** 2).toFixed(1)} MiB temporary · {plan.downloads.length} downloads needed</p>
        <ul className="max-h-52 overflow-auto">{plan.rows.map((row, i) =>
          <li className="py-1" key={i}>{titles.get(row.id)} · {row.included ? 'Include' : 'Skip'} · {row.reason.replaceAll('-', ' ')}</li>)}</ul>
      </>}
    </details>
  );
}
