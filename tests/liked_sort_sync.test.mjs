import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = await mkdtemp(path.join(process.cwd(), '.liked-sort-test-'));
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') {
    return {
      app: { getPath: () => root, isPackaged: false },
      ipcMain: { handle: () => {}, on: () => {} },
      BrowserWindow: { getAllWindows: () => [] },
    };
  }
  return originalLoad.call(this, name, ...args);
};

const {
  getLikedTimestamp,
  reconcileLikedTimestamps,
  sortLikedByAddedAt,
} = require('../dist/shared/libraryHelpers.js');
const {
  getDb,
  ensureHeavyStateLoadedSync,
  flushDb,
  upsertLikedSongsBatch,
  toggleLikeSong,
  __resetDbCacheForTests,
} = require('../dist/main/db.js');

test.after(async () => {
  await flushDb();
  __resetDbCacheForTests();
  return rm(root, { recursive: true, force: true });
});

function makeTrack(source, id, extra = {}) {
  return {
    id,
    title: `${source}-${id}`,
    artist: 'Artist',
    duration: 180,
    source,
    ...extra,
  };
}

test('sortLikedByAddedAt interleaves dated Spotify and completely undated YouTube Music instead of grouping all Spotify first', () => {
  const spotify = Array.from({ length: 10 }, (_, i) =>
    makeTrack('spotify', `sp-${i}`, { addedAt: 2000 - i * 100, likedAt: 2000 - i * 100 }),
  );
  const youtube = Array.from({ length: 20 }, (_, i) => makeTrack('youtube', `yt-${i}`));
  const sorted = sortLikedByAddedAt([...spotify, ...youtube]);

  assert.equal(sorted.length, 30);
  // Top 6 entries must include both youtube and spotify (never a 10-track spotify block at the top).
  const top6Sources = new Set(sorted.slice(0, 6).map((t) => t.source));
  assert.deepEqual([...top6Sources].sort(), ['spotify', 'youtube']);
  // Per-platform relative order must remain intact.
  const spOrder = sorted.filter((t) => t.source === 'spotify').map((t) => t.id);
  const ytOrder = sorted.filter((t) => t.source === 'youtube').map((t) => t.id);
  assert.deepEqual(spOrder, spotify.map((t) => t.id));
  assert.deepEqual(ytOrder, youtube.map((t) => t.id));
});

test('sortLikedByAddedAt merges Spotify, YouTube Music, SoundCloud, and Local tracks chronologically by effective date', () => {
  const input = [
    makeTrack('local', 'loc-old', { addedAt: 100 }),
    makeTrack('youtube', 'yt-mid', { addedAt: 300, likedAt: 300 }),
    makeTrack('soundcloud', 'sc-top', { addedAt: 500, likedAt: 500 }),
    makeTrack('spotify', 'sp-high', { addedAt: 400, likedAt: 400 }),
    makeTrack('youtube', 'yt-legacy-ignored', { likedAt: 9999 }), // ignored when addedAt missing on youtube
  ];
  const sorted = sortLikedByAddedAt(input);
  assert.equal(getLikedTimestamp(input[4]), 0);
  assert.deepEqual(
    sorted.map((t) => `${t.source}:${t.id}`),
    ['soundcloud:sc-top', 'spotify:sp-high', 'youtube:yt-mid', 'local:loc-old', 'youtube:yt-legacy-ignored'],
  );
});

test('getDb migrates legacy persisted state with dated Spotify + undated YouTube cleanly and preserves real Spotify timestamps', async () => {
  __resetDbCacheForTests();
  const spotifyTracks = Array.from({ length: 38 }, (_, i) =>
    makeTrack('spotify', `sp-${i}`, {
      addedAt: 1_796_000_000_000 - i * 86_400_000,
      likedAt: 1_796_000_000_000 - i * 86_400_000,
    }),
  );
  const youtubeTracks = Array.from({ length: 67 }, (_, i) => makeTrack('youtube', `yt-${i}`));
  const statePath = path.join(root, 'archivetune-state.json');
  await writeFile(
    statePath,
    JSON.stringify({
      likedSongs: [...spotifyTracks, ...youtubeTracks],
    }),
    'utf-8',
  );

  const db = getDb();
  assert.equal(db.likedSongs.length, 105);

  // Every Spotify timestamp is preserved verbatim and un-estimated.
  const loadedSpotify = db.likedSongs.filter((t) => t.source === 'spotify');
  assert.deepEqual(
    loadedSpotify.map((t) => [t.id, t.addedAt, Boolean(t.timestampEstimated)]),
    spotifyTracks.map((t) => [t.id, t.addedAt, false]),
  );

  // Top 10 contains interleaved Spotify and YouTube Music tracks in monotonically non-increasing timestamp order.
  const top10 = db.likedSongs.slice(0, 10);
  assert.ok(top10.some((t) => t.source === 'spotify'));
  assert.ok(top10.some((t) => t.source === 'youtube'));
  for (let i = 1; i < db.likedSongs.length; i++) {
    assert.ok(getLikedTimestamp(db.likedSongs[i - 1]) >= getLikedTimestamp(db.likedSongs[i]));
  }

  // Flush the debounced migration save and verify split sidecar JSON matches migrated state.
  await flushDb();
  const leanState = JSON.parse(await readFile(statePath, 'utf-8'));
  assert.equal('likedSongs' in leanState, false);
  const libraryPath = path.join(root, 'archivetune-library.json');
  const saved = JSON.parse(await readFile(libraryPath, 'utf-8'));
  assert.equal(saved.likedSongs.length, 105);
  assert.ok(saved.likedSongs.slice(0, 10).some((t) => t.source === 'youtube'));
});

test('upsertLikedSongsBatch anchors newly liked YouTube tracks at now, interpolates gap insertions, and re-anchors concurrent initial sync', () => {
  __resetDbCacheForTests();
  const db = ensureHeavyStateLoadedSync();
  db.likedSongs = [];

  // 1. Concurrent initial sync: YouTube arrives first (undated) while no Spotify exists yet.
  const initialYt = [makeTrack('youtube', 'yt-1'), makeTrack('youtube', 'yt-2'), makeTrack('youtube', 'yt-3')];
  upsertLikedSongsBatch(initialYt);
  assert.ok(getDb().likedSongs.every((t) => t.timestampEstimated === true));

  // 2. Moments later Spotify arrives with historical timestamps much older than Date.now().
  const initialSp = [
    makeTrack('spotify', 'sp-1', { addedAt: 1_750_000_000_000, likedAt: 1_750_000_000_000 }),
    makeTrack('spotify', 'sp-2', { addedAt: 1_700_000_000_000, likedAt: 1_700_000_000_000 }),
  ];
  upsertLikedSongsBatch(initialSp);

  const afterConcurrent = getDb().likedSongs;
  assert.equal(afterConcurrent.length, 5);
  assert.ok(afterConcurrent.some((t) => t.source === 'spotify'));
  assert.ok(afterConcurrent.some((t) => t.source === 'youtube'));
  // Bulk-estimated YouTube tracks must be re-anchored onto Spotify's [1.70e12, 1.75e12] span, not stuck above sp-1 at ~now.
  assert.deepEqual(
    afterConcurrent.map((t) => t.id),
    ['sp-1', 'yt-1', 'yt-2', 'sp-2', 'yt-3'],
  );
  assert.equal(getLikedTimestamp(afterConcurrent[1]), 1_750_000_000_000);
  assert.equal(getLikedTimestamp(afterConcurrent[4]), 1_700_000_000_000);

  // 3. Re-sync YouTube with a brand new top like yt-0 AND an older gap track yt-gap between yt-1 and yt-2.
  const ytUpdated = [
    makeTrack('youtube', 'yt-0'),
    makeTrack('youtube', 'yt-1'),
    makeTrack('youtube', 'yt-gap'),
    makeTrack('youtube', 'yt-2'),
    makeTrack('youtube', 'yt-3'),
  ];
  const merged = upsertLikedSongsBatch(ytUpdated);
  const yt0 = merged.find((t) => t.id === 'yt-0');
  const yt1 = merged.find((t) => t.id === 'yt-1');
  const ytGap = merged.find((t) => t.id === 'yt-gap');
  const yt2 = merged.find((t) => t.id === 'yt-2');

  assert.equal(merged[0].id, 'yt-0');
  assert.equal(Boolean(yt0.timestampEstimated), false);
  assert.equal(getLikedTimestamp(yt1), 1_750_000_000_000);
  assert.ok(getLikedTimestamp(ytGap) < getLikedTimestamp(yt1));
  assert.ok(getLikedTimestamp(ytGap) > getLikedTimestamp(yt2));

  // 4. toggleLikeSong clears timestampEstimated on re-like and places at top.
  const toggled = toggleLikeSong(makeTrack('local', 'loc-new'));
  assert.equal(toggled.liked, true);
  assert.equal(toggled.likedSongs[0].id, 'loc-new');
  assert.equal(Boolean(toggled.likedSongs[0].timestampEstimated), false);
});

test('reconcileLikedTimestamps preserves distinct existing timestamps without shifting anchored runs', () => {
  const existing = new Map([
    ['youtube:yt-1', makeTrack('youtube', 'yt-1', { addedAt: 5000, likedAt: 5000 })],
    ['youtube:yt-3', makeTrack('youtube', 'yt-3', { addedAt: 3000, likedAt: 3000 })],
  ]);
  const incoming = [
    makeTrack('youtube', 'yt-0'),
    makeTrack('youtube', 'yt-1'),
    makeTrack('youtube', 'yt-2'),
    makeTrack('youtube', 'yt-3'),
    makeTrack('youtube', 'yt-4'),
  ];
  const out = reconcileLikedTimestamps(incoming, { previousByKey: existing, now: 9000 });
  assert.deepEqual(
    out.map((t) => [t.id, t.addedAt, Boolean(t.timestampEstimated)]),
    [
      ['yt-0', 9000, false],
      ['yt-1', 5000, false],
      ['yt-2', 4000, true],
      ['yt-3', 3000, false],
      ['yt-4', 2000, true],
    ],
  );
});

test('mixed ISO and epoch likes sort by instant and persist as milliseconds across refreshes', () => {
  getDb().likedSongs = [];
  const base = Date.parse('2026-03-01T00:00:00Z');
  const input = [
    makeTrack('spotify', 's1', { addedAt: '2026-03-01T01:00:03+01:00' }),
    makeTrack('spotify', 's2', { addedAt: base + 1000 }),
    makeTrack('youtube', 'y1', { addedAt: base + 4000 }),
    makeTrack('youtube', 'y2', { addedAt: '2026-03-01T00:00:02Z' }),
  ];
  const expected = ['y1', 's1', 'y2', 's2'];
  assert.deepEqual(sortLikedByAddedAt(input).map(t => t.id), expected);
  const merged = upsertLikedSongsBatch(input, true);
  assert.deepEqual(merged.map(t => [t.id, t.addedAt]),
    expected.map((id, i) => [id, base + (4 - i) * 1000]));
  const refreshed = upsertLikedSongsBatch([
    makeTrack('youtube', 'y1', { addedAt: 'invalid' }),
    makeTrack('youtube', 'y2'),
  ]);
  assert.deepEqual(refreshed, merged);
});

test('stale YouTube estimates below Spotify are redistributed by rank even across long gaps', () => {
  const youtube = Array.from({ length: 4 }, (_, i) =>
    makeTrack('youtube', 'y' + i, { addedAt: 900 - i, timestampEstimated: true }));
  getDb().likedSongs = youtube;
  const dates = [100000, 99000, 98000, 1000];
  const spotify = dates.map((addedAt, i) => makeTrack('spotify', 's' + i, { addedAt }));
  const merged = upsertLikedSongsBatch(spotify);
  assert.deepEqual(merged.map(t => t.id), ['s0', 'y0', 's1', 'y1', 's2', 'y2', 's3', 'y3']);
  assert.deepEqual(merged.map(t => t.addedAt), dates.flatMap(ts => [ts, ts]));
  assert.deepEqual(upsertLikedSongsBatch(youtube.map(t => makeTrack('youtube', t.id))), merged);
});

test('a single dated like anchors an undated import without using the current clock', () => {
  const tracks = ['a', 'b', 'c'].map(id => makeTrack('youtube', id));
  const result = reconcileLikedTimestamps(tracks, { referenceTimestamps: [5000], now: 90000 });
  assert.deepEqual(result.map(t => t.addedAt), [5000, 4999, 4998]);
  assert.ok(result.every(t => t.timestampEstimated));
});
