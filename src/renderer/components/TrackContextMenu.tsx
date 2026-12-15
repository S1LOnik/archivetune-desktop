import { downloadAudioLabel } from '../../shared/downloadAudio';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Play,
  ListPlus,
  ListStart,
  ArrowLeftRight,
  Radio,
  Disc,
  User,
  Activity,
  Download,
  Ban,
  FolderPlus,
  Tag,
  Heart,
  Music2,
  ChevronDown,
} from 'lucide-react';
import { useUIStore, usePlayerStore } from '../store';
import { usePlayer } from '../lib/usePlayer';

export default function TrackContextMenu() {
  const {
    contextMenu,
    setContextMenu,
    setSourceSwitcherTrack,
    setAuditTarget,
    setTagEditorTrack,
    pushToast,
  } = useUIStore();
  const {
    playlists,
    addToQueue,
    insertNextInQueue,
    addTrackToPlaylist,
    toggleBlockArtist,
    toggleLike,
    isTrackLiked,
  } = usePlayerStore();
  const { playTrack, startRadio } = usePlayer();
  const navigate = useNavigate();

  const [showPlaylistSub, setShowPlaylistSub] = useState(false);

  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!contextMenu || !menu) return;
    const position = () => {
      menu.style.left = `${Math.max(8, Math.min(contextMenu.x, window.innerWidth - menu.offsetWidth - 8))}px`;
      menu.style.top = `${Math.max(8, Math.min(contextMenu.y, window.innerHeight - menu.offsetHeight - 8))}px`;
    };
    position();
    menu.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(menu);
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [contextMenu]);

  useEffect(() => {
    setShowPlaylistSub(false);
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener('click', close);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [contextMenu, setContextMenu]);

  if (!contextMenu) return null;

  const { track } = contextMenu;
  const liked = isTrackLiked(track);

  const handleDownload = async () => {
    setContextMenu(null);
    pushToast(`Downloading "${track.title}"...`, 'info');
    try {
      const res = await window.electronAPI.player.downloadTrack(track);
      if (res.ok) {
        const label = res.attribution ? downloadAudioLabel(res.attribution) : 'Audio saved';
        pushToast([label, res.warning].filter(Boolean).join(' · '), res.attribution?.lossless ? 'lossless' : 'info');
      }
      else pushToast(res.error || 'Download failed', 'error');
    } catch {
      pushToast('Failed to download track', 'error');
    }
  };

  return (
    <div
      ref={menuRef}
      tabIndex={-1}
      role="group"
      aria-label="Track actions"
      className="fixed z-[130] w-[min(21rem,calc(100vw-16px))] max-h-[calc(100vh-16px)] overflow-y-auto rounded-2xl border border-outline-variant/30 bg-surface-container-high shadow-2xl p-2 text-xs text-on-surface outline-none"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-center gap-3 p-2 pb-3">
        {track.thumbnail ? (
          <img src={track.thumbnail} alt="" className="size-12 shrink-0 rounded-lg object-cover" />
        ) : (
          <div className="grid size-12 shrink-0 place-items-center rounded-lg bg-surface-container-highest">
            <Music2 size={20} />
          </div>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-bold" title={track.title}>{track.title}</p>
          <p className="truncate text-on-surface-variant" title={track.artist}>{track.artist}</p>
        </div>
      </div>
      <div className={`grid gap-1.5 px-1 pb-2 ${track.source === 'local' ? 'grid-cols-3' : 'grid-cols-4'}`}>
        <ActionTile
          icon={<ListStart size={19} />}
          label="Play Next"
          onClick={() => {
            insertNextInQueue(track);
            setContextMenu(null);
            pushToast('Added next in queue', 'info');
          }}
        />
        {track.source !== 'local' && <ActionTile
          icon={<Download size={19} />}
          label="Save Offline"
          onClick={async () => {
            setContextMenu(null);
            pushToast(`Saving "${track.title}" to device…`, 'info');
            try {
              const result = await window.electronAPI.offline.save(track);
              if (!result.ok) {
                pushToast(result.error || 'Save failed', 'error');
                return;
              }
              const audio = result.entry?.attribution;
              pushToast(audio ? downloadAudioLabel(audio) : 'Track saved to Offline Downloads', audio?.lossless ? 'lossless' : 'success');
            } catch { pushToast('Failed to save track offline', 'error'); }
          }}
        />}
        <ActionTile
          icon={<Heart size={19} fill={liked ? 'currentColor' : 'none'} className={liked ? 'text-pink-400' : ''} />}
          label={liked ? 'Unlike' : 'Like'}
          onClick={() => {
            toggleLike(track);
            setContextMenu(null);
          }}
        />
        <ActionTile
          icon={<ListPlus size={19} />}
          label="Add to Queue"
          onClick={() => {
            addToQueue(track);
            setContextMenu(null);
            pushToast('Added to queue', 'info');
          }}
        />
      </div>
      <MenuDivider />
      <MenuBtn
        icon={<Play size={14} />}
        label="Play Now"
        onClick={() => {
          setContextMenu(null);
          void playTrack(track);
        }}
      />
      <div className="relative">
        <MenuBtn
          icon={<FolderPlus size={14} />}
          label="Add to Playlist"
          expanded={showPlaylistSub}
          onClick={() => setShowPlaylistSub((s) => !s)}
        />
        {showPlaylistSub && (
          <div className="mx-2 my-1 p-1 rounded-xl bg-surface-container max-h-36 overflow-y-auto space-y-0.5  ">
            {playlists.length === 0 ? (
              <div className="px-2 py-1 text-[11px] text-on-surface-variant">No playlists</div>
            ) : (
              playlists.map((pl) => (
                <button
                  key={pl.id}
                  onClick={() => {
                    addTrackToPlaylist(pl.id, track);
                    setContextMenu(null);
                    pushToast(`Added to "${pl.name}"`, 'info');
                  }}
                  className="w-full text-left px-2 py-1 rounded-lg hover:bg-surface-container-high truncate"
                >
                  {pl.name}
                </button>
              ))
            )}
          </div>
        )}
      </div>

      <MenuDivider />

      <MenuBtn
        icon={<ArrowLeftRight size={14} className="text-primary" />}
        label="Switch Source"
        onClick={() => {
          setSourceSwitcherTrack(track);
          setContextMenu(null);
        }}
      />
      <MenuBtn
        icon={<Radio size={14} />}
        label="Start Track Radio"
        onClick={() => {
          setContextMenu(null);
          void startRadio(track);
        }}
      />
      {track.albumId && (
        <MenuBtn
          icon={<Disc size={14} />}
          label="Go to Album"
          onClick={() => {
            setContextMenu(null);
            navigate(`/album/${encodeURIComponent(track.albumId!)}`);
          }}
        />
      )}
      {track.artistId && (
        <MenuBtn
          icon={<User size={14} />}
          label="Go to Artist"
          onClick={() => {
            setContextMenu(null);
            navigate(`/artist/${encodeURIComponent(track.artistId!)}`);
          }}
        />
      )}

      <MenuDivider />

      <MenuBtn
        icon={<Activity size={14} />}
        label="Acoustic Audit"
        onClick={() => {
          setAuditTarget({ track, urlOrPath: track.path });
          setContextMenu(null);
        }}
      />
      {track.source === 'local' && track.path && (
        <MenuBtn
          icon={<Tag size={14} />}
          label="Edit Tags and Cover"
          onClick={() => {
            setTagEditorTrack(track);
            setContextMenu(null);
          }}
        />
      )}
      {track.source !== 'local' && (
        <MenuBtn icon={<Download size={14} />} label="Download" onClick={handleDownload} />
      )}
      <MenuBtn
        icon={<Ban size={14} className="text-red-400" />}
        label="Hide Artist"
        onClick={() => {
          toggleBlockArtist(track.artist);
          setContextMenu(null);
          pushToast(`Artist "${track.artist}" added to blocklist`, 'info');
        }}
      />
    </div>
  );
}

function MenuBtn({
  icon,
  label,
  onClick,
  expanded,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={expanded}
      className="flex min-h-8 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left hover:bg-surface-container-highest focus-visible:bg-primary/15"
    >
      <span className="text-on-surface-variant">{icon}</span>
      <span className="flex-1 truncate">{label}</span>
      {expanded !== undefined && <ChevronDown size={14} className={expanded ? 'rotate-180' : undefined} />}
    </button>
  );
}

function MenuDivider() {
  return <div className="mx-1 my-1 border-t border-outline-variant/30" />;
}

function ActionTile({ icon, label, onClick }: { icon: React.ReactNode; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-[3.75rem] min-w-0 flex-col items-center justify-center gap-1 rounded-xl bg-surface-container-highest px-1 py-1.5 text-center text-[11px] font-semibold leading-tight hover:bg-primary/20 focus-visible:bg-primary/20"
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
