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
const { getDb, ensureHeavyStateLoadedSync, saveDbImmediate, flushDb, __resetDbCacheForTests } = require('../dist/main/db.js');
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
    const db = ensureHeavyStateLoadedSync();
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
    const file = path.join(root, 'archivetune-library.json');
    const snapshot = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(snapshot.likedSongs[0].title, '49');
    __resetDbCacheForTests();
    await writeFile(file + '.tmp', '{');
    assert.equal(ensureHeavyStateLoadedSync().likedSongs[0].title, '49');
    __resetDbCacheForTests();
    snapshot.likedSongs[0].title = 'Recovered';
    await writeFile(file + '.tmp', JSON.stringify(snapshot));
    assert.equal(ensureHeavyStateLoadedSync().likedSongs[0].title, 'Recovered');
  });
