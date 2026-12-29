import { available, musicSources } from '../../shared/musicSources';
import { useMusicStatus } from '../components/MusicAccounts';
import { useShallow } from 'zustand/react/shallow';
import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import {
  Search,
  Loader2,
  Disc3,
  User,
  ListMusic,
  Album as AlbumIcon,
  X,
  ArrowUpRight,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { trackCount } from '../lib/interfaceText';
import TrackRow from '../components/TrackRow';
import { Track, useSearchStore, usePlayerStore, AudioSourceId } from '../store';

type SearchSourceTab = 'all' | AudioSourceId;
type EntityFilter = 'all' | 'songs' | 'albums' | 'artists' | 'playlists';

const SOURCE_TABS: Array<{ id: SearchSourceTab; label: string }> = [
  { id: 'all', label: 'All Sources' },
  { id: 'tidal', label: 'Tidal' },
  { id: 'qobuz', label: 'Qobuz' },
  { id: 'youtube', label: 'YouTube Music' },
  { id: 'soundcloud', label: 'SoundCloud' },
  { id: 'deezer', label: 'Deezer' },
  { id: 'jiosaavn', label: 'JioSaavn' },
  { id: 'spotify', label: 'Spotify' },
  ...musicSources,
];

let searchRequest = 0;

const AI_SPAM_PATTERNS = /\b(ai generated|suno ai|udio ai|10 hours|8d audio|slowed \+ reverb loop)\b/i;

export default function SearchPage() {
  const navigate = useNavigate();
  const {
    query,
    submittedQuery,
    searchError,
    results,
    albums: foundAlbums,
    artists: foundArtists,
    playlists: foundPlaylists,
    sourceFilter,
    suggestions,
    searching,
    setQuery,
    setSubmittedQuery,
    setSearchError,
    setSearchAllResults,
    setSourceFilter,
    setSuggestions,
    setSearching,
  } = useSearchStore();
  const { blockedArtists, aiContentFilter } = usePlayerStore(useShallow((state) => ({
    blockedArtists: state.blockedArtists,
    aiContentFilter: state.aiContentFilter,
  })));

  const enabled = usePlayerStore(state => state.enabledSources);
  const playlists = foundPlaylists.filter(
    (pl: any) => !pl.source || enabled[pl.source as AudioSourceId] !== false
  );
  const { status } = useMusicStatus();
  const tabs = SOURCE_TABS.filter(({ id }) => id === 'all' || (enabled[id] !== false && available(id, status)));
  const activeSourceTab = tabs.some(tab => tab.id === sourceFilter) ? sourceFilter : 'all';

  const [searchHistory, setSearchHistory] = useState<string[]>(() => {
    try { const saved = JSON.parse(localStorage.getItem('archivetune.searchHistory') || '[]'); return Array.isArray(saved) ? saved.filter((item): item is string => typeof item === 'string').slice(0, 20) : []; } catch { return []; }
  });
  const [entityFilter, setEntityFilter] = useState<EntityFilter>('all');
  const searched = Boolean(submittedQuery);
  const suggestionRequest = useRef(0);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputWrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (inputWrapperRef.current && !inputWrapperRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      suggestionRequest.current++;
    };
  }, []);

  const handleQueryChange = (val: string) => {
    setQuery(val);
    setShowSuggestions(false);
    setSuggestions([]);
    const request = ++suggestionRequest.current;
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!enabled.youtube || val.trim().length < 2) return;
    debounceRef.current = setTimeout(async () => {
      try {
        const list = (await window.electronAPI?.ytmusic?.getSuggestions(val.trim())) ?? [];
        if (request !== suggestionRequest.current) return;
        setSuggestions(list.slice(0, 7));
        setShowSuggestions(list.length > 0);
      } catch {
        if (request === suggestionRequest.current) setSuggestions([]);
      }
    }, 240);
  };

  const runSearch = useCallback(
    async (rawQ: string, src: SearchSourceTab) => {
      const q = rawQ.trim();
      if (!q) return;
      setSearchHistory((previous) => {
        const next = [q, ...previous.filter((item) => item.toLocaleLowerCase() !== q.toLocaleLowerCase())].slice(0, 20);
        try { localStorage.setItem('archivetune.searchHistory', JSON.stringify(next)); } catch { /* storage unavailable */ }
        return next;
      });
      setSearching(true);
      setSubmittedQuery(q);
      setSearchError(false);
      setEntityFilter('all');
      const request = ++searchRequest;
      suggestionRequest.current++;
      setSuggestions([]);
      const publish = (data: Parameters<typeof setSearchAllResults>[0]) => {
        if (request === searchRequest) setSearchAllResults(data);
      };
      setShowSuggestions(false);
      try {
        if (src === 'spotify') {
          const [spRes, spPlaylists] = await Promise.all([
            window.electronAPI?.spotify?.search(q, 30),
            window.electronAPI?.spotify?.searchPlaylists?.(q, 20),
          ]);
          publish({ songs: spRes ?? [], albums: [], artists: [], playlists: spPlaylists ?? [] });
        } else if (src === 'youtube') {
          const ytmAll = await window.electronAPI?.ytmusic?.searchAll(q);
          publish(ytmAll || { songs: [], albums: [], artists: [], playlists: [] });
        } else if (src === 'all') {
          const [multiRes, ytmAll, catalog, spPlaylistsRes] = await Promise.allSettled([
            window.electronAPI?.providers?.searchMulti(q, 'all'),
            enabled.youtube ? window.electronAPI?.ytmusic?.searchAll(q) : undefined,
            enabled.apple ? window.electronAPI?.providers.appleEntities(q) : undefined,
            enabled.spotify ? window.electronAPI?.spotify?.searchPlaylists?.(q, 12) : undefined,
          ]);
          if (multiRes.status === 'rejected' && ytmAll.status === 'rejected') throw ytmAll.reason;
          const tracks =
            multiRes.status === 'fulfilled' && Array.isArray(multiRes.value)
              ? multiRes.value
              : ytmAll.status === 'fulfilled'
                ? ytmAll.value?.songs || []
                : [];
          const entities = catalog.status === 'fulfilled' ? catalog.value : undefined;
          const ytmData = ytmAll.status === 'fulfilled' ? ytmAll.value : null;
          const spPlaylists =
            spPlaylistsRes.status === 'fulfilled' && Array.isArray(spPlaylistsRes.value)
              ? spPlaylistsRes.value
              : [];
          const mergedPlaylists: any[] = [...(ytmData?.playlists || [])];
          for (const pl of spPlaylists) {
            if (!mergedPlaylists.some((existing) => existing.id === pl.id)) {
              mergedPlaylists.push(pl);
            }
          }
          publish({
            songs: [...(ytmData?.songs || []), ...tracks.filter((track) => !(ytmData?.songs || []).some((song) => song.id === track.id && song.source === track.source))],
            albums: [...(ytmData?.albums || []), ...(entities?.albums || [])],
            artists: [...(ytmData?.artists || []), ...(entities?.artists || [])],
            playlists: mergedPlaylists,
          });
        } else {
          const [tracks, entities] = await Promise.all([
            window.electronAPI?.providers.searchMulti(q, src),
            src === 'apple' ? window.electronAPI?.providers.appleEntities(q) : undefined,
          ]);
          publish({ songs: tracks ?? [], albums: entities?.albums ?? [], artists: entities?.artists ?? [], playlists: [] });
        }
      } catch (err) {
        console.error('Search error', err);
        if (request === searchRequest) {
          publish({ songs: [], albums: [], artists: [], playlists: [] });
          setSearchError(true);
        }
      } finally {
        if (request === searchRequest) setSearching(false);
      }
    },
    [enabled, setSearchAllResults, setSearchError, setSearching, setSubmittedQuery, setSuggestions]
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runSearch(query, activeSourceTab);
  };

  const albums = foundAlbums.filter(album => enabled[album.id.startsWith('apple:') ? 'apple' : 'youtube'] !== false);
  const artists = foundArtists.filter(artist => enabled[artist.id.startsWith('apple:') ? 'apple' : 'youtube'] !== false);
  const filteredSongs = useMemo(() => {
    return results.filter((t) => {
      if (t.source !== 'local' && (enabled[t.source] === false || !available(t.source, status))) return false;
      if (blockedArtists.some((b) => t.artist.toLowerCase().includes(b.toLowerCase()))) return false;
      if (aiContentFilter && (AI_SPAM_PATTERNS.test(t.title) || AI_SPAM_PATTERNS.test(t.artist))) return false;
      return true;
    });
  }, [results, blockedArtists, aiContentFilter, enabled, status]);

  return (
    <div className="screen">
      <header className="screen-header">
        <h1>Search</h1>
      </header>

      {/* Search bar + live suggestions dropdown */}
      <div ref={inputWrapperRef} className="relative">
        <form onSubmit={handleSubmit} className="flex gap-3">
          <div className="search-field flex-1 flex items-center gap-3 bg-surface-container-high rounded-2xl px-4 py-3 transition-colors shadow-sm">
            <Search size={18} className="text-on-surface-variant flex-shrink-0" />
            <input
              type="text"
              value={query}
              onFocus={() => {
                if (suggestions.length > 0) setShowSuggestions(true);
              }}
              onChange={(e) => handleQueryChange(e.target.value)}
              aria-label="Search query"
              placeholder="Track, album, artist, or playlist"
              className="search-input min-w-0 flex-1 bg-transparent text-on-surface placeholder-on-surface-variant text-sm outline-none focus-visible:outline-none"
              autoFocus
            />
            {query && !searching && (
              <button
                type="button"
                aria-label="Clear query"
                onClick={() => {
                  handleQueryChange('');
                  setSubmittedQuery('');
                  setSearchError(false);
                  setSearchAllResults({ songs: [], albums: [], artists: [], playlists: [] });
                  setShowSuggestions(false);
                }}
                className="p-1 rounded-full hover:bg-surface-container text-on-surface-variant"
              >
                <X size={14} />
              </button>
            )}
            {searching && <Loader2 size={16} className="text-primary animate-spin motion-reduce:animate-none flex-shrink-0" />}
          </div>
          <button
            type="submit"
            disabled={!query.trim()}
            className="px-6 py-3 bg-primary text-on-primary rounded-2xl text-sm font-bold hover:opacity-90 transition-all disabled:bg-surface-container-highest disabled:text-on-surface-variant disabled:shadow-none disabled:opacity-90 shadow-md shadow-primary/20 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            Search
          </button>
        </form>

        {showSuggestions && suggestions.length > 0 && (
          <div className="search-suggestions absolute left-0 right-0 sm:right-24 top-full mt-2 z-40 rounded-2xl bg-surface-container-high/95 backdrop-blur-md border border-[var(--glass-edge)] shadow-xl overflow-hidden py-1">
            {suggestions.map((sug, idx) => (
              <button
                key={`${sug}-${idx}`}
                type="button"
                onClick={() => {
                  setQuery(sug);
                  setShowSuggestions(false);
                  void runSearch(sug, activeSourceTab);
                }}
                className="w-full flex items-center justify-between px-4 py-2.5 text-left text-sm text-on-surface hover:bg-primary/10 transition-colors"
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Search size={14} className="text-on-surface-variant shrink-0" />
                  <span className="truncate">{sug}</span>
                </span>
                <ArrowUpRight size={14} className="text-on-surface-variant shrink-0" />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Source Filter Pills */}
      <div role="group" aria-label="Search sources" className="filter-group">
        {tabs.map((tab) => {
          const active = activeSourceTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              aria-pressed={active}
              onClick={() => {
                setSourceFilter(tab.id as 'all' | AudioSourceId);
                if (query.trim()) void runSearch(query, tab.id);
              }}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                active
                  ? 'bg-primary text-on-primary shadow-md shadow-primary/20'
                  : 'bg-surface-container text-on-surface-variant hover:bg-surface-container-high hover:text-on-surface'
              }`}
            >
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {!searched && searchHistory.length > 0 && (
        <section aria-label="Search history" className="space-y-2">
          <div className="flex items-center justify-between"><h2 className="text-base font-semibold">Recent Searches</h2><button type="button" className="text-xs text-on-surface-variant hover:text-primary" onClick={() => { setSearchHistory([]); try { localStorage.removeItem('archivetune.searchHistory'); } catch { /* storage unavailable */ } }}>Clear</button></div>
          <div className="flex flex-wrap gap-2">{searchHistory.map((item) => <button type="button" key={item} onClick={() => { setQuery(item); void runSearch(item, activeSourceTab); }} className="rounded-full bg-surface-container-high px-3 py-1.5 text-xs hover:bg-primary/20 transition-colors">{item}</button>)}</div>
        </section>
      )}

      {/* Entity filter tabs when albums/artists/playlists exist */}
      {!searching && (filteredSongs.length > 0 || albums.length > 0 || artists.length > 0 || playlists.length > 0) && (
        <div className="flex items-center gap-2 flex-wrap">
          {(
            [
              { id: 'all', label: 'All' },
              { id: 'songs', label: `Tracks (${filteredSongs.length})` },
              { id: 'albums', label: `Albums (${albums.length})` },
              { id: 'artists', label: `Artists (${artists.length})` },
              { id: 'playlists', label: `Playlists (${playlists.length})` },
            ] as Array<{ id: EntityFilter; label: string }>
          ).map((et) => (
            <button
              key={et.id}
              type="button"
              aria-pressed={entityFilter === et.id}
              onClick={() => setEntityFilter(et.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                entityFilter === et.id
                  ? 'bg-surface-container-highest border-primary/40 text-primary'
                  : 'bg-surface-container/60 border-[var(--glass-edge)] text-on-surface-variant hover:text-on-surface hover:bg-surface-container-high/80'
              }`}
            >
              {et.label}
            </button>
          ))}
        </div>
      )}

      {/* Results sections */}
      {searching ? (
        <div className="status-panel" role="status">
          <Loader2 size={20} aria-hidden="true" className="text-primary animate-spin motion-reduce:animate-none" />
          <span>Searching selected sources…</span>
        </div>
      ) : searchError ? (
        <div className="status-panel" role="status">
          <p>Search failed to load</p>
          <button
            type="button"
            className="text-primary font-semibold hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-md px-2 py-1"
            onClick={() => void runSearch(submittedQuery, activeSourceTab)}
          >
            Retry Search
          </button>
        </div>
      ) : searched && filteredSongs.length === 0 && albums.length === 0 && artists.length === 0 && playlists.length === 0 ? (
        <div className="status-panel" role="status">
          <Disc3 size={28} aria-hidden="true" className="text-primary" />
          <p>No results found for "{submittedQuery}"</p>
          <p className="screen-description">Refine your query or select another source.</p>
        </div>
      ) : searched && (
        <div className="space-y-8">
          {/* Artists Grid */}
          {artists.length > 0 && (entityFilter === 'all' || entityFilter === 'artists') && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider flex items-center gap-2">
                <User size={15} className="text-primary" /> Artists
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-3">
                {artists.slice(0, entityFilter === 'artists' ? 24 : 6).map((art: any, idx: number) => {
                  const artistName = art.name || art.title || 'Artist';
                  const artistMeta = art.subscribers || art.subtitle || '';
                  return (
                    <button
                      key={`art-${art.id}-${idx}`}
                      type="button"
                      onClick={() => navigate(`/artist/${encodeURIComponent(art.id)}`)}
                      className="group p-3 rounded-2xl bg-surface-container/[0.72] hover:bg-surface-container-high/[0.92] border border-[var(--glass-edge)] text-center transition-all flex flex-col items-center gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <div className="w-20 h-20 rounded-full overflow-hidden bg-surface-container-highest shadow shrink-0">
                        {art.thumbnail ? (
                          <img
                            src={art.thumbnail}
                            alt={artistName}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform motion-reduce:transform-none"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-on-surface-variant">
                            <User size={28} />
                          </div>
                        )}
                      </div>
                      <p className="text-xs font-bold text-on-surface truncate w-full">{artistName}</p>
                      {artistMeta && (
                        <p className="text-[10px] text-on-surface-variant truncate w-full">{artistMeta}</p>
                      )}
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Albums Grid */}
          {albums.length > 0 && (entityFilter === 'all' || entityFilter === 'albums') && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider flex items-center gap-2">
                <AlbumIcon size={15} className="text-primary" /> Albums
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                {albums.slice(0, entityFilter === 'albums' ? 25 : 5).map((alb: any, idx: number) => {
                  const albumMeta = alb.artist || alb.subtitle || alb.year || 'Album';
                  return (
                    <button
                      key={`alb-${alb.id}-${idx}`}
                      type="button"
                      onClick={() => navigate(`/album/${encodeURIComponent(alb.id)}`)}
                      className="group p-3 rounded-2xl bg-surface-container/[0.72] hover:bg-surface-container-high/[0.92] border border-[var(--glass-edge)] text-left transition-all flex flex-col gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <div className="aspect-square rounded-xl overflow-hidden bg-surface-container-highest w-full">
                        {alb.thumbnail ? (
                          <img
                            src={alb.thumbnail}
                            alt={alb.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform motion-reduce:transform-none"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-on-surface-variant">
                            <Disc3 size={28} aria-hidden="true" />
                          </div>
                        )}
                      </div>
                      <p className="text-xs font-bold text-on-surface truncate w-full">{alb.title}</p>
                      <p className="text-[11px] text-on-surface-variant truncate w-full">{albumMeta}</p>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Playlists Grid */}
          {playlists.length > 0 && (entityFilter === 'all' || entityFilter === 'playlists') && (
            <section className="space-y-3">
              <h2 className="text-sm font-bold text-on-surface-variant uppercase tracking-wider flex items-center gap-2">
                <ListMusic size={15} className="text-primary" /> Playlists
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
                {playlists.slice(0, entityFilter === 'playlists' ? 25 : 5).map((pl: any, idx: number) => {
                  const playlistMeta = pl.author || pl.subtitle || 'Playlist';
                  return (
                    <button
                      key={`pl-${pl.id}-${idx}`}
                      type="button"
                      onClick={() => navigate(`/playlist/${encodeURIComponent(pl.id)}`, { state: { playlist: pl } })}
                      className="group p-3 rounded-2xl bg-surface-container/[0.72] hover:bg-surface-container-high/[0.92] border border-[var(--glass-edge)] text-left transition-all flex flex-col gap-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                    >
                      <div className="aspect-square rounded-xl overflow-hidden bg-surface-container-highest w-full">
                        {pl.thumbnail ? (
                          <img
                            src={pl.thumbnail}
                            alt={pl.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform motion-reduce:transform-none"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-on-surface-variant">
                            <ListMusic size={28} aria-hidden="true" />
                          </div>
                        )}
                      </div>
                      <p className="text-xs font-bold text-on-surface truncate w-full">{pl.title}</p>
                      <p className="text-[11px] text-on-surface-variant truncate w-full">{playlistMeta}</p>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {/* Tracks list */}
          {filteredSongs.length > 0 && (entityFilter === 'all' || entityFilter === 'songs') && (
            <section className="space-y-2">
              <p className="text-xs text-on-surface-variant px-2 font-semibold">
                {trackCount(filteredSongs.length)} for "{submittedQuery}"
              </p>
              <div className="space-y-1">
                {filteredSongs.map((track: Track, i: number) => (
                  <TrackRow
                    key={`${track.source}-${track.id}-${i}`}
                    track={track}
                    index={i}
                    showIndex
                    queue={filteredSongs}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
