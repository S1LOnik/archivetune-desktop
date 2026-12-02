import React from 'react';
import { FolderOpen, RefreshCw, Music2 } from 'lucide-react';
import { useLibraryStore } from '../store';
import TrackRow from '../components/TrackRow';
import { Track } from '../store';
import { readResult } from '../lib/request-result';

async function updateLibrary(chooseFolder: boolean) {
  const { tracks, directories, isScanning, addDirectory, setTracks } = useLibraryStore.getState();
  if (isScanning) return;
  useLibraryStore.setState({ isScanning: true });
  try {
    const library = window.electronAPI.library;
    let folders = directories;
    if (chooseFolder) {
      const directory = await library.addDirectory();
      if (!directory) return;
      addDirectory(directory);
      folders = [directory];
    }
    useLibraryStore.setState({ scanError: null });
    const next = new Map<string, Track>();
    if (chooseFolder) {
      for (const track of tracks) next.set(track.id, track);
    }
    for (const folder of folders) {
      for (const metadata of readResult(await library.scan(folder))) {
        next.set(metadata.path, { ...metadata, id: metadata.path, source: 'local' });
      }
    }
    setTracks([...next.values()]);
  } catch {
    useLibraryStore.setState({ scanError: 'Could not scan the music folder. Check that it is accessible and try again.' });
  } finally {
    useLibraryStore.setState({ isScanning: false });
  }
}

export default function LibraryPage() {
  const { tracks, directories, isScanning, scanError } = useLibraryStore();
  const handleAddDirectory = () => void updateLibrary(true);
  const handleRescan = () => void updateLibrary(false);

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-on-surface">Library</h1>
          <p className="text-sm text-on-surface-variant mt-1">
            {tracks.length} songs{directories.length > 0 ? ` from ${directories.length} folder${directories.length > 1 ? 's' : ''}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {directories.length > 0 && (
            <button
              onClick={handleRescan}
              disabled={isScanning}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-surface-container text-on-surface-variant hover:bg-surface-container-high transition-colors text-sm disabled:opacity-50"
            >
              <RefreshCw size={16} className={isScanning ? 'animate-spin' : ''} />
              Rescan
            </button>
          )}
          <button
            onClick={handleAddDirectory}
            disabled={isScanning}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-primary text-on-primary hover:opacity-90 transition-opacity text-sm disabled:opacity-50"
          >
            <FolderOpen size={16} />
            Add Folder
          </button>
        </div>
      </div>

      {/* Loading state */}
      {isScanning && (
        <div className="flex items-center gap-3 text-on-surface-variant bg-surface-container rounded-xl p-4">
          <RefreshCw size={16} className="animate-spin text-primary" />
          <span className="text-sm">Scanning library…</span>
        </div>
      )}
      {scanError && <p role="alert" className="text-sm text-error">{scanError}</p>}

      {/* Tracks */}
      {tracks.length > 0 ? (
        <div className="space-y-1">
          {tracks.map((track, i) => (
            <TrackRow key={track.id} track={track} index={i} showIndex queue={tracks} />
          ))}
        </div>
      ) : !isScanning && !scanError ? (
        <div className="flex flex-col items-center justify-center py-24 text-on-surface-variant gap-4">
          <Music2 size={48} className="text-primary/40" />
          <div className="text-center">
            <p className="text-base font-medium">Your library is empty</p>
            <p className="text-sm mt-1">
              {directories.length ? 'No supported audio files were found in your folders' : 'Add a folder containing your music files'}
            </p>
          </div>
          <button
            onClick={handleAddDirectory}
            className="flex items-center gap-2 px-6 py-3 rounded-xl bg-primary text-on-primary hover:opacity-90 transition-opacity text-sm font-medium"
          >
            <FolderOpen size={18} />
            Choose Music Folder
          </button>
        </div>
      ) : null}
    </div>
  );
}
