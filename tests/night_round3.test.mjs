import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

import { mergeAndSortLibraryTracks } from '../dist/shared/libraryHelpers.js';
import {
  resolveTrackSourceType,
  getLocalTrackFileUrl,
  extractYouTubeVideoId,
} from '../dist/shared/playerHelpers.js';
import {
  StatsStore,
  cleanArtistName,
  splitArtists,
} from '../dist/main/statsStore.js';
import {
  blendPoolsByRatio,
  buildPersonalMix,
  buildSmartMixClusters,
  buildMixesForYouPagesTS,
  buildSpeedDialPagesTS,
} from '../dist/shared/recommendationEngine.js';

test('Library merge interleaves Spotify and YouTube instead of dumping all Spotify first', () => {
  const sp1 = { id: 'spotify:1', title: 'S1', artist: 'A1', duration: 180, source: 'spotify' };
  const sp2 = { id: 'spotify:2', title: 'S2', artist: 'A2', duration: 180, source: 'spotify' };
  const yt1 = { id: 'yt1', title: 'Y1', artist: 'B1', duration: 180, source: 'youtube' };
  const yt2 = { id: 'yt2', title: 'Y2', artist: 'B2', duration: 180, source: 'youtube' };

  const mixed = mergeAndSortLibraryTracks([sp1, sp2, yt1, yt2], 'recent', 'all');
  assert.deepEqual(
    mixed.map((t) => t.source),
    ['spotify', 'youtube', 'spotify', 'youtube']
  );

  // When both have timestamps, sort chronologically descending across sources
  const chrono = mergeAndSortLibraryTracks(
    [
      { ...sp1, likedAt: 1000 },
      { ...yt1, lastPlayed: 3000 },
      { ...sp2, likedAt: 2000 },
    ],
    'recent',
    'all'
  );
  assert.deepEqual(
    chrono.map((t) => t.id),
    ['yt1', 'spotify:2', 'spotify:1']
  );
});

test('Repeat source resolution handles local, spotify, and youtube tracks reliably', () => {
  assert.equal(resolveTrackSourceType({ id: '/home/user/song.mp3', source: 'local' }), 'local');
  assert.equal(resolveTrackSourceType({ id: '/home/user/song.mp3' }), 'local');
  assert.equal(getLocalTrackFileUrl({ id: '/home/user/song.mp3' }), 'file:///home/user/song.mp3');

  assert.equal(resolveTrackSourceType({ id: 'spotify:abc', source: 'youtube' }), 'spotify');
  assert.equal(resolveTrackSourceType({ id: 'dQw4w9WgXcQ', source: 'youtube' }), 'youtube');
  assert.equal(extractYouTubeVideoId('yt:dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
});

test('StatsStore normalizes - Topic, VEVO, casing, and Unknown Artist titles', () => {
  assert.equal(cleanArtistName('The Weeknd - Topic'), 'The Weeknd');
  assert.equal(cleanArtistName('Daft Punk VEVO'), 'Daft Punk');
  assert.deepEqual(splitArtists('Artist A, Artist B feat. Artist C'), [
    'Artist A',
    'Artist B',
    'Artist C',
  ]);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'archivetune-stats-'));
  try {
    const store = new StatsStore(tmpDir, 'desktop-1');
    store.recordLocalEvent({
      eventUuid: 'u1',
      songId: 'yt1',
      timestampMs: 1000,
      playTimeMs: 30_000,
      songMeta: { title: 'Starboy', artist: 'the weeknd - Topic', source: 'youtube', durationMs: 200_000 },
    });
    store.recordLocalEvent({
      eventUuid: 'u2',
      songId: 'yt2',
      timestampMs: 2000,
      playTimeMs: 40_000,
      songMeta: { title: 'Blinding Lights', artist: 'The Weeknd VEVO', source: 'youtube', durationMs: 200_000 },
    });
    store.recordLocalEvent({
      eventUuid: 'u3',
      songId: 'yt3',
      timestampMs: 3000,
      playTimeMs: 25_000,
      songMeta: { title: 'Daft Punk - Instant Crush', artist: 'Unknown', source: 'youtube', durationMs: 250_000 },
    });

    const summary = store.getSummary();
    assert.equal(summary.topArtists[0].artist, 'The Weeknd');
    assert.equal(summary.topArtists[0].playCount, 2);
    assert.equal(summary.topArtists[0].totalPlayTimeMs, 70_000);

    const daftTrack = summary.topTracks.find((t) => t.songId === 'yt3');
    assert.equal(daftTrack?.artist, 'Daft Punk');
    assert.equal(daftTrack?.title, 'Instant Crush');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Recommendation engine respects Spotify/YouTube ratio and builds 9-track mixes', () => {
  const sp = Array.from({ length: 15 }, (_, i) => ({
    id: `spotify:${i}`,
    title: `SP ${i}`,
    artist: `SpArtist ${i}`,
    duration: 180,
    source: 'spotify',
  }));
  const yt = Array.from({ length: 15 }, (_, i) => ({
    id: `yt:${i}`,
    title: `YT ${i}`,
    artist: `YtArtist ${i}`,
    duration: 180,
    source: 'youtube',
  }));

  const blend70 = blendPoolsByRatio(sp, yt, 70, 10);
  assert.equal(blend70.length, 10);
  assert.equal(blend70.filter((t) => t.source === 'spotify').length, 7);
  assert.equal(blend70.filter((t) => t.source === 'youtube').length, 3);

  const mix30 = buildPersonalMix({
    mode: 'fresh30',
    recentPool: [...sp, ...yt],
    spotifyRatio: 50,
    seed: 42,
  });
  assert.equal(mix30.length, 9);

  const smart = buildSmartMixClusters({
    recentPool: [...sp.slice(0, 5), ...yt.slice(0, 5)],
    spotifyPool: sp,
    youtubePool: yt,
    spotifyRatio: 30,
    seed: 7,
  });
  assert.ok(smart.clusters.length >= 2);
  assert.equal(smart.blendedFeed.length, 24);
});

test('Mixes for you TS fallback builds 30/60/90 pages with no cross-page duplicates', () => {
  const historyPool = Array.from({ length: 100 }, (_, i) => ({
    id: `hist-${i}`,
    title: `Track ${i}`,
    artist: `Artist ${i}`,
    duration: 180,
    source: i % 2 === 0 ? 'spotify' : 'youtube',
  }));

  const pages = buildMixesForYouPagesTS({
    historyPool,
    spotifyRatio: 50,
    seed: 123,
    tileCount: 9,
  });

  assert.equal(pages.length, 3);
  const seenIds = new Set();
  const windows = [30, 60, 90];
  pages.forEach((page, pIdx) => {
    assert.equal(page.length, 9);
    for (const track of page) {
      const idx = Number(track.id.replace('hist-', ''));
      assert.ok(idx < windows[pIdx], `page ${pIdx} picked ${idx} >= ${windows[pIdx]}`);
      assert.ok(!seenIds.has(track.id), `duplicate ${track.id} across pages`);
      seenIds.add(track.id);
    }
  });
});

test('Speed dial TS fallback builds 3x9 semi-random discovery pages and varies on re-roll', () => {
  const sp = Array.from({ length: 30 }, (_, i) => ({
    id: `sp-${i}`,
    title: `SP ${i}`,
    artist: `SpArtist ${i}`,
    duration: 180,
    source: 'spotify',
  }));
  const yt = Array.from({ length: 30 }, (_, i) => ({
    id: `yt-${i}`,
    title: `YT ${i}`,
    artist: `YtArtist ${i}`,
    duration: 180,
    source: 'youtube',
  }));

  const pages1 = buildSpeedDialPagesTS({
    youtubeDiscoveryPool: yt,
    spotifyDiscoveryPool: sp,
    spotifyRatio: 50,
    seed: 1,
    tileCount: 9,
  });
  const pages2 = buildSpeedDialPagesTS({
    youtubeDiscoveryPool: yt,
    spotifyDiscoveryPool: sp,
    spotifyRatio: 50,
    seed: 2,
    tileCount: 9,
  });

  assert.equal(pages1.length, 3);
  const seen = new Set();
  for (const page of pages1) {
    assert.equal(page.length, 9);
    for (const track of page) {
      assert.ok(!seen.has(track.id), `duplicate ${track.id} in Speed dial`);
      seen.add(track.id);
    }
  }

  const ids1 = pages1.flat().map((t) => t.id);
  const ids2 = pages2.flat().map((t) => t.id);
  assert.notDeepEqual(ids1, ids2, 're-roll should produce different Speed dial selection');
});

const require = createRequire(import.meta.url);

function loadRendererModule(filename, globals) {
  const source = fs.readFileSync(new URL(`../src/renderer/lib/${filename}.ts`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  runInNewContext(outputText, { exports, ...globals });
  return exports;
}

function loadHomeEngine(visualizer) {
  return loadRendererModule('wasmHomeEngine', {
    require(id) {
      if (id === './wasmVisualizer') return visualizer;
      assert.equal(id, '../../shared/recommendationEngine');
      return require('../dist/shared/recommendationEngine.js');
    },
  });
}

test('Both Home widgets read every page correctly from the WASM output buffer', async () => {
  const wasmBytes = fs.readFileSync(new URL('../src/renderer/public/archivetune_viz.wasm', import.meta.url));
  const visualizer = loadRendererModule('wasmVisualizer', { fetch: async () => new Response(wasmBytes) });
  assert.ok(await visualizer.ensureWasmLoaded());
  const engine = loadHomeEngine(visualizer);
  const historyPool = Array.from({ length: 90 }, (_, i) => ({
    id: `track-${i}`,
    title: `Track ${i}`,
    artist: `Artist ${i}`,
    source: i % 2 === 0 ? 'spotify' : 'youtube',
  }));
  const youtubeDiscoveryPool = historyPool.filter((track) => track.source === 'youtube');
  const spotifyDiscoveryPool = historyPool.filter((track) => track.source === 'spotify');

  for (const tileCount of [9, 12, 16, 18, 24]) {
    const options = { spotifyRatio: 50, seed: 1, tileCount };
    const mixes = engine.generateMixesForYouPages({ ...options, historyPool });
    const speedDial = engine.generateSpeedDialPages({ ...options, youtubeDiscoveryPool, spotifyDiscoveryPool });

    for (const result of [mixes, speedDial]) {
      assert.equal(result.engine, 'wasm');
      assert.deepEqual(Array.from(result.pages, (page) => page.length), Array(3).fill(tileCount));
      const tracks = result.pages.flat();
      assert.equal(new Set(tracks.map((track) => track.id)).size, 3 * tileCount);
    }
  }
});

test('Speed dial preserves discovery weights when WASM is unavailable', () => {
  const engine = loadHomeEngine({ getWasmExports: () => null });

  const makePool = (source) => Array.from({ length: 30 }, (_, i) => ({
    id: `${source}-${i}`,
    title: `Discovery ${i}`,
    artist: `Artist ${i}`,
    duration: 180,
    source,
  }));
  const youtube = makePool('youtube');
  const spotify = makePool('spotify');
  const weighted = (pool, favorite) => pool.map((track) => ({
    track,
    weight: track === favorite ? 10 : 0.05,
  }));

  for (const index of [0, 29]) {
    const result = engine.generateSpeedDialPages({
      youtubeDiscoveryPool: weighted(youtube, youtube[index]),
      spotifyDiscoveryPool: weighted(spotify, spotify[index]),
      spotifyRatio: 50,
      seed: 1,
      tileCount: 16,
    });
    assert.equal(result.engine, 'ts');
    assert.equal(result.pages[0].length, 16);
    assert.equal(result.pages[0][0], spotify[index]);
    assert.equal(result.pages[0][1], youtube[index]);
  }
});
