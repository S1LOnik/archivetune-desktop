import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = await mkdtemp(path.join(process.cwd(), '.performance-test-'));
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
import { execFileSync, spawnSync } from 'node:child_process';

process.env.ARCHIVETUNE_DATA_DIR = root;
const { getDb, saveDbImmediate, flushDb, __resetDbCacheForTests } = require('../dist/main/db.js');
const { PlaybackCache } = require('../dist/main/playbackCache.js');
const { playerInstance } = require('../dist/main/player.js');

test.after(async () => {
  await flushDb();
  Module._load = originalLoad;
  await rm(root, { recursive: true, force: true });
});

test('flat EQ bypasses the filter chain and sparse EQ preserves other filters', () => {
  playerInstance.eqConfig = { enabled: true, bands: Array(10).fill(0) };
  assert.equal(playerInstance.buildAudioFilterString(), '');
  playerInstance.eqConfig.bands.splice(0, 3, 2, 0, -3);
  const filters = playerInstance.buildAudioFilterString(true);
  assert.match(filters, /highpass/);
  assert.equal(filters.match(/equalizer=/g).length, 2);
});

test('cache only sorts above the limit and evicts the oldest entry first', () => {
  const entries = [2, 1].map(id => ({ track: { id }, savedAt: id, bytes: 10 }));
  const removed = [];
  let limit = 20;
  const cache = new PlaybackCache({ list: () => entries, remove: id => removed.push(id) }, () => limit);
  cache.trim();
  assert.equal(entries[0].savedAt, 2);
  limit--;
  cache.trim();
  assert.deepEqual(removed, [1]);
});

test('rapid saves preserve the latest snapshot without rewriting unchanged rows',
  { skip: spawnSync('sqlite3', ['-version']).status !== 0 }, async () => {
    const db = getDb();
    db.likedSongs = ['a', 'b', 'c'].map(id => ({ id, title: id, artist: 'Artist', source: 'local', duration: 10 }));
    await flushDb();
    const sql = query => execFileSync('sqlite3', [path.join(root, 'archivetune.db'), query], { encoding: 'utf8' }).trim();
    sql('CREATE TABLE touched(id TEXT); CREATE TRIGGER changes AFTER UPDATE ON liked_songs BEGIN INSERT INTO touched VALUES(new.id); END;');
    for (let i = 0; i < 50; i++) {
      db.likedSongs[0].title = String(i);
      saveDbImmediate();
    }
    db.likedSongs.splice(1, 1);
    await flushDb();
    assert.equal(sql('SELECT id,title FROM liked_songs ORDER BY id'), 'a|49\nc|c');
    assert.equal(sql('SELECT DISTINCT id FROM touched'), 'a');
    const file = path.join(root, 'archivetune-state.json');
    const snapshot = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(snapshot.likedSongs[0].title, '49');
    __resetDbCacheForTests();
    await writeFile(file + '.tmp', '{');
    assert.equal(getDb().likedSongs[0].title, '49');
    __resetDbCacheForTests();
    snapshot.likedSongs[0].title = 'Recovered';
    await writeFile(file + '.tmp', JSON.stringify(snapshot));
    assert.equal(getDb().likedSongs[0].title, 'Recovered');
  });

test('cache fill skips saved copies, continues past provider failures and releases protection on stop', async () => {
  const db = getDb();
  const previous = db.likedSongs;
  const previousMinutes = db.settings.playbackCacheMinutes;
  const entries = [];
  const pins = new Set(['manual']);
  const cache = new PlaybackCache({
    list: () => [...entries],
    find: id => entries.find(e => e.track.id === id),
    save: async track => {
      const entry = { track, bytes: 42, savedAt: 1 };
      entries.push(entry);
      return entry;
    },
    remove: id => entries.splice(entries.findIndex(e => e.track.id === id), 1),
  }, () => Infinity, () => pins);
  try {
    db.likedSongs = ['bad', 'manual', 'next'].map(id => ({ id, duration: 180, source: 'youtube' }));
    db.settings.playbackCacheMinutes = 60;
    const calls = [];
    const result = await cache.fill(async track => {
      calls.push(track.id);
      if (track.id === 'bad') throw new Error('Unavailable');
      return { streamUrl: 'https://example.org/audio' };
    });
    assert.deepEqual(calls, ['bad', 'next']);
    assert.equal(result.saved, 1);
    assert.equal(result.bytes, 42);
    pins.add('next');
    db.settings.playbackCacheMinutes = 0;
    cache.enforceLimit();
    assert.equal(entries.length, 1);
    pins.delete('next');
    cache.enforceLimit();
    assert.equal(entries.length, 0);
  } finally {
    db.settings.playbackCacheMinutes = previousMinutes;
    db.likedSongs = previous;
  }
});
