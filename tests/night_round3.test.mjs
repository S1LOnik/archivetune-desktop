import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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
