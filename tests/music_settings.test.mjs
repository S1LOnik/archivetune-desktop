import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'archivetune-sources-'));
process.env.ARCHIVETUNE_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));
let file = join(dir, 'backup.json');
const handlers = new Map();
const electron = {
  app: { getPath: () => dir, on() {} }, BrowserWindow: class {},
  ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
  dialog: { showOpenDialog: () => ({ filePaths: [file] }), showSaveDialog: () => ({ filePath: file }) },
};
const require = createRequire(import.meta.url);
const load = Module._load;
Module._load = function (name, ...args) {
  return name === 'electron' ? electron : load.call(this, name, ...args);
};
writeFileSync(join(dir, 'archivetune-state.json'), JSON.stringify({
  settings: {
    sourceOrder: ['youtube', 'spotify', 'youtube', 'obsolete'], enabledSources: { spotify: false },
    themeColorSource: 'wallpaper', musicCredentials: { vk: 'opaque' },
  }, likedSongs: [], lyricsAlignments: {},
}));
const db = require('../dist/main/db');
db.setupDatabaseIPC();
require('../dist/main/playlists_io').setupPlaylistsIoIPC();
Module._load = load;
const invoke = (key, ...args) => handlers.get(key)(null, ...args);
const tracks = ['apple:4', 'vk:-7_3', 'yandex:23', 'zvuk:89'].map(id =>
  ({ id, source: id.split(':')[0], title: 'Ocean', artist: 'Clouds', duration: 180 }));

test('legacy settings keep priority, theme and opt-outs while adding all providers exactly once', async () => {
  const { settings } = await invoke('db:getInitialState');
  assert.deepEqual(settings.sourceOrder, ['youtube', 'spotify', ...db.DEFAULT_SOURCE_ORDER.slice(2)]);
  assert.equal(settings.enabledSources.spotify, false);
  assert.equal(settings.themeColorSource, 'wallpaper');
  assert.equal(settings.musicCredentials, undefined);
  for (const { source } of tracks) assert.equal(settings.enabledSources[source], true);
});

test('backup import migrates source preferences and keeps local credentials private', async () => {
  assert.equal((await invoke('db:exportBackup')).ok, true);
  const backup = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(backup.settings.musicCredentials, undefined);
  backup.settings = { sourceOrder: ['vk'], enabledSources: { vk: false }, musicCredentials: { vk: 'replacement' } };
  writeFileSync(file, JSON.stringify(backup));
  const { state } = await invoke('db:importBackup');
  assert.deepEqual(state.settings.sourceOrder, ['vk', ...db.DEFAULT_SOURCE_ORDER.filter(id => id !== 'vk')]);
  assert.equal(state.settings.enabledSources.vk, false);
  assert.equal(state.settings.enabledSources.youtube, true);
  assert.equal(state.settings.musicCredentials, undefined);
  assert.deepEqual(db.getDb().settings.musicCredentials, { vk: 'opaque' });
});

for (const format of ['m3u8', 'json']) {
  test(format + ' playlists preserve provider IDs, credits and duration', async () => {
    file = join(dir, 'playlist.' + format);
    db.getDb().playlists = [{ id: 'saved', name: 'Saved', tracks }];
    assert.equal((await invoke('playlists:export', 'saved', format)).ok, true);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /youtube|opaque/);
    const { playlist } = await invoke('playlists:importFromFile');
    assert.deepEqual(JSON.parse(JSON.stringify(playlist.tracks)), tracks);
  });
}

test('Connect accepts all four sources and keeps only valid YouTube handoffs', () => {
  const { ConnectLiveSync } = require('../dist/main/connectLiveSync');
  const sync = new ConnectLiveSync(() => {});
  const queue = tracks.map((track, i) => ({
    ...track, durationMs: 180000, resolvedSource: 'youtube', videoId: i ? 'abcDEFG1234' : 'invalid',
  }));
  sync.update('peer', { queue: { tracks: queue, currentIndex: 1 } });
  sync.flush();
  const received = sync.snapshot().patch.queue.tracks;
  assert.deepEqual(received.map(t => t.source), tracks.map(t => t.source));
  assert.equal(received[0].videoId, undefined);
  assert.equal(received[0].resolvedSource, undefined);
  assert.equal(received[1].videoId, 'abcDEFG1234');
  assert.equal(received[1].resolvedSource, 'youtube');
});
