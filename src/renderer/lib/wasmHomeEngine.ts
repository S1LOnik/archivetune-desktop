/**
 * wasmHomeEngine.ts — Rust/WASM-accelerated Home recommendation engines with clean TS fallbacks:
 * 1. Mixes for you (History 30 / 60 / 90, 3 pages x 9 tiles, no cross-page duplicates)
 * 2. Speed dial (YTM + Spotify semi-random discovery, 3 pages x 9 tiles)
 */

import type { LibrarySortableTrack } from '../../shared/libraryHelpers';
import {
  buildMixesForYouPagesTS,
  buildSpeedDialPagesTS,
} from '../../shared/recommendationEngine';
import { getWasmExports, hashTrackId } from './wasmVisualizer';

const MAX_HOME_CANDIDATES = 512;
const HOME_PAGES = 3;
const HOME_TILES_PER_PAGE = 9;

export interface WeightedDiscoveryTrack<T extends LibrarySortableTrack = LibrarySortableTrack> {
  track: T;
  weight?: number;
}

function normalizePrimaryArtistHash(artist: string | undefined): number {
  const key = (artist || 'unknown').split(',')[0].trim().toLowerCase() || 'unknown';
  return hashTrackId(key) || 1;
}

function readWasmPages<T>(
  candidates: T[],
  buffer: ArrayBuffer,
  outIndicesPtr: number,
  outCountsPtr: number
): T[][] {
  const indices = new Int32Array(buffer, outIndicesPtr, HOME_PAGES * HOME_TILES_PER_PAGE);
  const counts = new Uint32Array(buffer, outCountsPtr, HOME_PAGES);
  const pages: T[][] = [];

  for (let p = 0; p < HOME_PAGES; p++) {
    const count = Math.min(HOME_TILES_PER_PAGE, counts[p] ?? 0);
    const page: T[] = [];
    for (let s = 0; s < count; s++) {
      const idx = indices[p * HOME_TILES_PER_PAGE + s];
      if (idx >= 0 && idx < candidates.length) {
        page.push(candidates[idx]);
      }
    }
    pages.push(page);
  }
  return pages;
}

export function generateMixesForYouPages<T extends LibrarySortableTrack>(params: {
  historyPool: T[];
  spotifyRatio: number;
  seed: number;
}): { pages: T[][]; engine: 'wasm' | 'ts' } {
  const { historyPool, spotifyRatio, seed } = params;
  const exp = getWasmExports();
  const candidates = historyPool.filter((t) => t && t.id).slice(0, MAX_HOME_CANDIDATES);

  if (exp && typeof exp.mixes_generate === 'function' && candidates.length > 0) {
    try {
      const mem = exp.memory.buffer;
      const sources = new Uint8Array(mem, exp.mixes_sources_ptr(), MAX_HOME_CANDIDATES);
      const artistHashes = new Uint32Array(mem, exp.mixes_artist_hashes_ptr(), MAX_HOME_CANDIDATES);
      const trackHashes = new Uint32Array(mem, exp.mixes_track_hashes_ptr(), MAX_HOME_CANDIDATES);

      for (let i = 0; i < candidates.length; i++) {
        const t = candidates[i];
        sources[i] = t.source === 'spotify' ? 1 : 0;
        artistHashes[i] = normalizePrimaryArtistHash(t.artist);
        trackHashes[i] = hashTrackId(t.id) || i + 1;
      }

      const ratio = Math.max(0, Math.min(100, Math.round(spotifyRatio)));
      exp.mixes_generate(candidates.length, ratio, seed >>> 0);

      return {
        pages: readWasmPages(
          candidates,
          exp.memory.buffer,
          exp.mixes_out_indices_ptr(),
          exp.mixes_out_counts_ptr()
        ),
        engine: 'wasm',
      };
    } catch (err) {
      console.warn('WASM mixes_generate failed, falling back to TS:', err);
    }
  }

  return {
    pages: buildMixesForYouPagesTS({ historyPool: candidates, spotifyRatio, seed }),
    engine: 'ts',
  };
}

export function generateSpeedDialPages<T extends LibrarySortableTrack>(params: {
  youtubeDiscoveryPool: Array<T | WeightedDiscoveryTrack<T>>;
  spotifyDiscoveryPool: Array<T | WeightedDiscoveryTrack<T>>;
  spotifyRatio: number;
  seed: number;
}): { pages: T[][]; engine: 'wasm' | 'ts' } {
  const { youtubeDiscoveryPool, spotifyDiscoveryPool, spotifyRatio, seed } = params;
  const exp = getWasmExports();

  const normalizeEntries = (
    items: Array<T | WeightedDiscoveryTrack<T>>
  ): Array<{ track: T; weight: number }> =>
    items
      .map((item) =>
        'track' in item
          ? { track: item.track, weight: item.weight ?? 1.0 }
          : { track: item, weight: 1.0 }
      )
      .filter((entry) => entry.track && entry.track.id);

  const ytEntries = normalizeEntries(youtubeDiscoveryPool);
  const spEntries = normalizeEntries(spotifyDiscoveryPool);

  // Interleave inputs up to MAX_HOME_CANDIDATES so both sources are well-represented
  const combined: Array<{ track: T; weight: number }> = [];
  const maxLen = Math.max(ytEntries.length, spEntries.length);
  for (let i = 0; i < maxLen && combined.length < MAX_HOME_CANDIDATES; i++) {
    if (i < spEntries.length && combined.length < MAX_HOME_CANDIDATES) {
      combined.push(spEntries[i]);
    }
    if (i < ytEntries.length && combined.length < MAX_HOME_CANDIDATES) {
      combined.push(ytEntries[i]);
    }
  }

  if (exp && typeof exp.sd_generate === 'function' && combined.length > 0) {
    try {
      const mem = exp.memory.buffer;
      const sources = new Uint8Array(mem, exp.sd_sources_ptr(), MAX_HOME_CANDIDATES);
      const artistHashes = new Uint32Array(mem, exp.sd_artist_hashes_ptr(), MAX_HOME_CANDIDATES);
      const trackHashes = new Uint32Array(mem, exp.sd_track_hashes_ptr(), MAX_HOME_CANDIDATES);
      const weights = new Float32Array(mem, exp.sd_weights_ptr(), MAX_HOME_CANDIDATES);

      for (let i = 0; i < combined.length; i++) {
        const { track, weight } = combined[i];
        sources[i] = track.source === 'spotify' ? 1 : 0;
        artistHashes[i] = normalizePrimaryArtistHash(track.artist);
        trackHashes[i] = hashTrackId(track.id) || i + 1;
        weights[i] = weight;
      }

      const ratio = Math.max(0, Math.min(100, Math.round(spotifyRatio)));
      exp.sd_generate(combined.length, ratio, seed >>> 0);

      const candidateTracks = combined.map((c) => c.track);
      return {
        pages: readWasmPages(
          candidateTracks,
          exp.memory.buffer,
          exp.sd_out_indices_ptr(),
          exp.sd_out_counts_ptr()
        ),
        engine: 'wasm',
      };
    } catch (err) {
      console.warn('WASM sd_generate failed, falling back to TS:', err);
    }
  }

  return {
    pages: buildSpeedDialPagesTS({
      youtubeDiscoveryPool: ytEntries.map((e) => e.track),
      spotifyDiscoveryPool: spEntries.map((e) => e.track),
      spotifyRatio,
      seed,
    }),
    engine: 'ts',
  };
}
