import React, { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import TrackRow from '../components/TrackRow';
import RetryNotice from '../components/RetryNotice';
import { Track } from '../store';
import { readResult } from '../lib/request-result';

const SEARCH_DELAY_MS = 250;
let nextRequestId = 0;

export default function SearchPage() {
  const [query, setQuery] = useState('');
  const [requested, setRequested] = useState('');
  const [composing, setComposing] = useState(false);
  const normalized = query.trim();
  const activeQuery = !composing && requested === normalized ? requested : '';

  useEffect(() => {
    if (composing || normalized === requested) return;
    const timer = setTimeout(() => setRequested(normalized), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [composing, normalized, requested]);

  const { data: results = [], isLoading, isError, isFetching, refetch } = useQuery<Track[]>({
    queryKey: ['search', activeQuery],
    queryFn: async ({ signal }) => {
      const api = window.electronAPI?.ytmusic;
      const id = ++nextRequestId;
      const cancel = () => api?.cancelSearch(id);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const tracks = readResult(await api?.search(activeQuery, id));
        return tracks.map((track) => ({ ...track, source: 'youtube' }));
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    enabled: Boolean(activeQuery),
    retry: false,
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (composing) return;
    if (activeQuery && isError) void refetch({ cancelRefetch: false });
    else setRequested(normalized);
  };

  return (
    <div className="p-6 space-y-6">
      <h1 className="text-2xl font-bold text-on-surface">Search</h1>

      {/* Search bar */}
      <form onSubmit={handleSubmit} className="relative">
        <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-on-surface-variant" />
        <input
          type="search"
          aria-label="Search YouTube Music"
          value={query}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={() => setComposing(false)}
          onChange={(e) => {
            const value = e.target.value;
            if (value.trim() !== normalized) setRequested('');
            setQuery(value);
          }}
          placeholder="Songs, artists, albums…"
          className="w-full pl-11 pr-4 py-3 rounded-xl bg-surface-container text-on-surface placeholder-on-surface-variant outline-none focus:ring-2 focus:ring-primary transition-shadow text-sm"
          autoFocus
        />
      </form>

      {/* Results */}
      {normalized && (!activeQuery || isLoading || (isFetching && !results.length)) ? (
        <div className="space-y-2" role="status" aria-label="Searching YouTube Music">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="flex items-center gap-3 p-2">
              <div className="skeleton w-10 h-10 rounded-lg shrink-0" />
              <div className="flex-1 space-y-2">
                <div className="skeleton h-3 rounded w-2/3" />
                <div className="skeleton h-3 rounded w-1/3" />
              </div>
            </div>
          ))}
        </div>
      ) : isError ? (
        <RetryNotice message="Could not search YouTube Music. Check your connection and try again."
          onRetry={() => void refetch({ cancelRefetch: false })} busy={isFetching} label="Retry Search" />
      ) : results.length > 0 ? (
        <div className="space-y-1">
          <p className="text-xs text-on-surface-variant mb-3">{results.length} results for "{activeQuery}"</p>
          {results.map((track, i) => (
            <TrackRow key={`${track.id}-${i}`} track={track} index={i} queue={results} />
          ))}
        </div>
      ) : activeQuery ? (
        <div className="flex flex-col items-center justify-center py-16 text-on-surface-variant">
          <span className="text-5xl mb-4">🔍</span>
          <p className="text-base">No results for "{activeQuery}"</p>
          <p className="text-sm mt-1">Try different keywords</p>
        </div>
      ) : (
        <div className="flex flex-col items-center justify-center py-16 text-on-surface-variant">
          <span className="text-5xl mb-4">🎵</span>
          <p className="text-base">Search YouTube Music</p>
          <p className="text-sm mt-1">Find songs, artists, and albums</p>
        </div>
      )}
    </div>
  );
}
