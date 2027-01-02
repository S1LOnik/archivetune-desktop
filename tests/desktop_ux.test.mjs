import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { rankSourceCandidates } from '../dist/shared/sourceCandidates.js';
import { uniqueHistoryTracks } from '../dist/shared/recommendationEngine.js';

const require = createRequire(import.meta.url);

test('DesktopIntegration no longer registers a duplicate mpris-service player', async t => {
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { on() {}, getPath: () => process.cwd() } };
    return load.call(this, name, ...args);
  });
  const { DesktopIntegration } = require('../dist/main/desktop.js');
  const desktop = new DesktopIntegration();
  assert.equal(typeof desktop.setupMpris, 'undefined');
  assert.equal(desktop.mprisPlayer, undefined);
});

test('Deezer catalog matches cannot outrank playable audio or verify another format', () => {
  const flac = { id: 'deezer:1', source: 'deezer', lossless: true };
  const yt = { id: 'video', source: 'youtube' };
  const result = rankSourceCandidates([flac, yt]);
  assert.deepEqual(result.ranked, [yt, flac]);
  assert.equal(result.recommended, yt);
  assert.equal(rankSourceCandidates([flac]).recommended, undefined);
  assert.equal(rankSourceCandidates([flac], { id: flac.id, lossless: false }).recommended, undefined);
  assert.equal(rankSourceCandidates([flac], flac).recommended, flac);
});

test('mix history keeps newest recording across service IDs and preserves other versions', () => {
  const newest = { id: 'yt', lastPlayed: 3, title: 'Bye Bye Bye', artist: '*NSYNC' };
  const other = { ...newest, id: 'other', lastPlayed: 2, artist: 'Other' };
  const live = { ...newest, id: 'live', title: 'Bye Bye Bye (Live)' };
  const old = { ...newest, id: 'deezer:1', lastPlayed: 1, title: ' bye  bye bye ' };
  assert.deepEqual(uniqueHistoryTracks([old, other, newest, newest], [live]), [newest, other, live]);
});

test('legacy playlist mirror gains data and accepts writes after restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'at-mirror-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const sql = query => execFileSync('sqlite3', [join(dir, 'archivetune.db'), query], { encoding: 'utf8' });
  try {
    sql('CREATE TABLE playlists(id TEXT PRIMARY KEY, name TEXT, source TEXT, track_count INTEGER, updated_at INTEGER);');
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('sqlite3 unavailable');
    throw error;
  }
  for (const revision of [1, 2]) {
    const playlist = { id: 'one', name: 'Mix ' + revision, tracks: [] };
    const worker = new Worker(require.resolve('../dist/main/dbWriter.js'));
    try {
      worker.postMessage({ revision, dir, mirror: true, db: { settings: {}, likedSongs: [], playlists: [playlist] } });
      assert.deepEqual(await once(worker, 'message'), [{ revision }]);
      assert.deepEqual(JSON.parse(sql('SELECT data FROM playlists;')), playlist);
    } finally {
      await worker.terminate();
    }
  }
});
