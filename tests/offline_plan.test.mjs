import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateAudioBytes, planOffline } from '../dist/main/offlinePlan.js';

const gb = 1024 ** 3;
const track = (id, duration = 180) => ({ id, duration, source: 'youtube', codec: 'opus' });
const library = (overrides = {}) => ({
  likedSongs: [], queueState: { queue: [], queueIndex: -1 }, history: [],
  playlists: [], settings: {}, ...overrides,
});
const entry = (id, savedAt = 0, bytes = gb / 2) => ({ track: track(id), bytes, savedAt });
const plan = (minutes, cap, entries = [], db = library(), protectedIds = []) =>
  planOffline(db, entries, new Set(protectedIds), minutes, cap);

test('whole tracks fit either bound or the tighter combination, including exact equality', () => {
  const entries = [entry('a'), entry('b'), entry('c')];
  for (const [minutes, bytes, count] of [[5, null, 1], [null, gb, 2], [3, gb, 1], [10, gb, 2], [null, null, 3]]) {
    const result = plan(minutes, bytes, entries);
    assert.equal(result.count, count);
    assert.equal(result.seconds, count * 180);
    assert.equal(result.bytes, count * gb / 2);
    assert.equal(result.evict.length, 3 - count);
  }
});

test('estimated payload uses codec defaults, quality settings and observed kbps or bps', () => {
  for (const [codec, size] of [['FLAC',7500000], ['opus',1200000], ['AAC',1920000], ['MP3',2400000]]) {
    assert.equal(estimateAudioBytes(60, codec), size);
    assert.equal(estimateAudioBytes(60, codec, 128000), 960000);
    assert.equal(estimateAudioBytes(60, codec, 128), 960000);
  }
  const db = library({ likedSongs: [{ id: 'a', duration: 60, source: 'deezer' }], settings: { deezerQuality: 'MP3_128' } });
  assert.equal(plan(null, gb, [], db).bytes, 960000);
  db.settings.deezerQuality = 'FLAC';
  assert.equal(plan(null, gb, [], db).bytes, 7500000);
});

test('deduplicates across sources and scores likes, upcoming, recent and playlist signals', () => {
  const db = library({
    likedSongs: [track('z'), track('a'), track('z')],
    queueState: { queue: [track('playing'), track('b'), track('z')], queueIndex: 0 },
    history: [track('c'), track('c')],
    playlists: [{ tracks: [track('e'), track('d'), { ...track('local'), source: 'local' }] }],
  });
  assert.deepEqual(plan(null, gb, [], db).fetch.map(t => t.id), ['z','a','b','c','d','e']);
  const result = plan(6, gb, [entry('b', 1, 123)], db, ['z']);
  assert.deepEqual(result.fetch.map(t => t.id), ['a']);
  assert.equal(result.bytes, 123 + 3600000);
  assert.deepEqual(result.evict, []);
});

test('eviction prioritizes favorites then LRU and never drops active, pinned or downloaded copies', () => {
  const protectedIds = ['active', 'pinned', 'download'];
  const entries = [entry('liked'), { ...entry('recent', 1), lastAccessed: 4 }, entry('old', 2)];
  const db = library({ likedSongs: [track('liked')] });
  assert.deepEqual(plan(6, null, entries, db).evict, ['old']);
  const result = plan(0, 0, [...entries, ...protectedIds.map(id => entry(id))], db, protectedIds);
  assert.deepEqual(result.evict.sort(), ['liked','old','recent']);
  assert.equal(result.count, 3);
  assert.equal(result.fetch.length, 0);
});

test('empty, tiny, invalid and oversized inputs', () => {
  assert.equal(plan(60, gb).count, 0);
  const db = library({ likedSongs: [track('a', 0), track('b', NaN), track('c'), track('d', 60)] });
  assert.equal(plan(null, 1, [], db).count, 0);
  assert.equal(plan(0, null, [], db).count, 0);
  assert.deepEqual(plan(1, null, [], db).fetch.map(t => t.id), ['d']);
});
