import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { PassThrough } from 'node:stream';
import { setImmediate as tick } from 'node:timers/promises';
import Module, { createRequire } from 'node:module';
import childProcess from 'node:child_process';
import https from 'node:https';

const require = createRequire(import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'archive #'));
process.env.ARCHIVETUNE_DATA_DIR = root;
const file = path.join(root, 'import.json');
const handlers = new Map();
const invoke = (name, ...args) => handlers.get(name)(null, ...args);
const original = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') return {
    app: { getPath: () => root, on() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
    BrowserWindow: { getAllWindows: () => [] },
    dialog: {
      showOpenDialog: async () => ({ filePaths: [file] }),
      showSaveDialog: async () => ({ filePath: file }),
    },
  };
  return original.call(this, name, ...args);
};
const sources = ['youtube', 'spotify', 'apple', 'yandex', 'vk', 'zvuk'];
const db = require('../dist/main/db.js');
const offline = require('../dist/main/offline.js');
const { PlaybackCache } = require('../dist/main/playbackCache.js');
const { LyricsArchive } = require('../dist/main/lyricsArchive.js');
const { playerInstance: player, setupPlayerIPC } = require('../dist/main/player.js');
require('../dist/main/library.js').setupLibraryIPC();
require('../dist/main/lyrics.js').setupLyricsIPC();
db.setupDatabaseIPC();
test.after(() => {
  Module._load = original;
  db.__resetDbCacheForTests();
  fs.rmSync(root, { recursive: true, force: true });
});

test('overlapping scans share traversal, skip symlink cycles and rescan after completion', async t => {
  const dir = path.join(root, 'music');
  const nested = path.join(dir, 'album');
  fs.mkdirSync(nested, { recursive: true });
  fs.symlinkSync(dir, path.join(nested, 'loop'), 'junction');
  fs.writeFileSync(path.join(dir, 'notes.txt'), '');
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(nested, i + '.MP3'), '');
  const read = t.mock.method(fs.promises, 'readdir');
  const scan = () => invoke('library:scan', dir);
  const [a, b] = await Promise.all([scan(), scan()]);
  assert.equal(read.mock.callCount(), 2);
  assert.equal(a.length, 20);
  assert.deepEqual(a, b);
  fs.rmSync(nested, { recursive: true });
  assert.deepEqual(await scan(), []);
  assert.deepEqual(await invoke('library:scan', nested), []);
});

test('unwritable cover cache preserves tags, repairs truncated covers and shares writes', async t => {
  const song = path.join(root, 'song.mp3');
  childProcess.execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'sine=d=0.1',
    '-f', 'lavfi', '-i', 'color=c=red:s=16x16', '-map', '0:a', '-map', '1:v',
    '-c:v', 'png', '-frames:v', '1', '-metadata', 'title=Tagged', '-disposition:v', 'attached_pic', song]);
  const dir = path.join(root, 'artwork-cache');
  fs.writeFileSync(dir, '');
  const read = () => invoke('library:getMetadata', song);
  assert.equal((await read()).title, 'Tagged');
  fs.unlinkSync(dir);
  const writes = t.mock.method(fs.promises, 'writeFile');
  const [a, b] = await Promise.all([read(), read()]);
  assert.equal(writes.mock.callCount(), 1);
  assert.equal(a.thumbnail, b.thumbnail);
  const cover = fileURLToPath(a.thumbnail);
  const original = fs.readFileSync(cover);
  fs.truncateSync(cover);
  await read();
  assert.ok(original.length > 0);
  assert.deepEqual(fs.readFileSync(cover), original);
  assert.deepEqual(fs.readdirSync(dir), [path.basename(cover)]);
});

test('offline listing ignores invalid index rows, missing files and directories without per-track sync probes', async t => {
  const dir = path.join(root, 'copies');
  fs.mkdirSync(dir);
  const index = { malformed: null };
  for (const id of ['valid', 'gone', 'directory', 'wrong', 'empty']) {
    const key = createHash('sha256').update(id).digest('hex');
    const filePath = path.join(dir, key + '.mka');
    index[key] = { track: { id }, filePath, bytes: id === 'empty' ? 0 : 1 };
    if (id === 'directory') fs.mkdirSync(filePath);
    else if (id !== 'gone') fs.writeFileSync(filePath, 'x');
    if (id === 'wrong') index[key].filePath = path.join(dir, 'other.mka');
  }
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  const lib = new offline.OfflineLibrary(dir);
  const exists = t.mock.method(fs, 'existsSync');
  assert.deepEqual((await lib.listAsync()).map(e => e.track.id), ['valid']);
  assert.equal(exists.mock.callCount(), 0);
  assert.equal(lib.find('wrong'), null);
  fs.rmSync(dir, { recursive: true });
  assert.deepEqual(await lib.listAsync(), []);
});

test('offline saves share resolution, cap concurrent jobs and retry after misses', async () => {
  let active = 0, peak = 0, calls = 0;
  offline.setupOfflineIPC(async () => {
    calls++;
    peak = Math.max(peak, ++active);
    await tick();
    active--;
    return { streamUrl: null };
  });
  const save = source => invoke('offline:save', { source, id: source + ':42' });
  const results = await Promise.all([...sources, ...sources].map(save));
  assert.ok(results.every(r => !r.ok));
  assert.equal(calls, sources.length);
  assert.equal(peak, 3);
  await save('apple');
  assert.equal(calls, sources.length + 1);
});

test('cache cancellation reaches every overlapping download and disabled cache exposes only pins', async () => {
  let limit = 100;
  const entries = ['a', 'b'].map(id => ({ track: { id } }));
  const signals = [];
  const cache = new PlaybackCache({
    analysisEntries: () => entries, find: () => null,
    save: (_, url, headers, signal) => new Promise((resolve, reject) => {
      signals.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason));
    }),
  }, () => limit, () => new Set(['b']));
  const pending = Promise.allSettled(entries.map(e => cache.store(e.track, 'url')));
  cache.cancel();
  assert.deepEqual(signals.map(s => s.aborted), [true, true]);
  assert.ok((await pending).every(r => r.status === 'rejected'));
  limit = 0;
  assert.deepEqual([...cache.analysisEntries()], [entries[1]]);
});

test('backup import restores nested defaults and rejects malformed settings without replacing state', async () => {
  fs.writeFileSync(file, JSON.stringify({ settings: { sourceOrder: [], enabledSources: { youtube: false } } }));
  const result = await invoke('db:importBackup');
  assert.equal(result.ok, true);
  assert.deepEqual(result.state.settings.sourceOrder, db.DEFAULT_SOURCE_ORDER);
  assert.deepEqual(result.state.settings.enabledSources, { ...db.DEFAULT_SETTINGS.enabledSources, youtube: false });
  await invoke('db:exportBackup');
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).settings.sourceOrder, db.DEFAULT_SOURCE_ORDER);
  const beforeInvalidImport = db.getDb();
  assert.equal('musicCredentials' in result.state.settings, false);
  fs.writeFileSync(file, '{"settings":[]}');
  assert.equal((await invoke('db:importBackup')).ok, false);
  assert.equal(db.getDb(), beforeInvalidImport);

  // Secret stripping, 0o600 backup mode, secret preservation, and top-level schema validation
  db.updateSettings({
    lastfmApiKey: 'secret-api-key',
    lastfmSecret: 'secret-shared',
    lastfmSessionKey: 'secret-session',
    listenBrainzToken: 'secret-lb-token',
    poToken: 'secret-po-token',
  });
  const liveDb = db.getDb();
  liveDb.youtubeAuth.savedAccounts = [{
    id: 'yt-1',
    name: 'Test',
    cookie: 'SAPISID=secret-cookie',
    visitorData: 'secret-visitor',
    dataSyncId: 'secret-sync',
    addedAt: Date.now(),
  }];
  liveDb.soundcloudAuth.oauthToken = 'secret-sc-token';

  const initial = await invoke('db:getInitialState');
  for (const key of ['musicCredentials', 'lastfmApiKey', 'lastfmSecret', 'lastfmSessionKey', 'listenBrainzToken', 'poToken']) {
    assert.equal(key in initial.settings, false);
  }
  assert.equal(initial.youtubeAuth.savedAccounts[0].cookie, '');
  assert.equal('visitorData' in initial.youtubeAuth.savedAccounts[0], false);
  assert.equal('dataSyncId' in initial.youtubeAuth.savedAccounts[0], false);
  assert.equal(initial.soundcloudAuth.oauthToken, '');

  if (fs.existsSync(file)) fs.unlinkSync(file);
  const exp = await invoke('db:exportBackup');
  assert.equal(exp.ok, true);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  const exported = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal('lastfmApiKey' in exported.settings, false);
  assert.equal('listenBrainzToken' in exported.settings, false);
  assert.equal('poToken' in exported.settings, false);
  assert.equal(exported.youtubeAuth.savedAccounts[0].cookie, '');
  assert.equal(exported.soundcloudAuth.oauthToken, '');

  fs.writeFileSync(file, JSON.stringify({
    settings: { lastfmApiKey: 'attacker-key', enabledSources: { youtube: true } },
    youtubeAuth: { activeAccountId: 'evil', savedAccounts: [{ id: 'evil', name: 'Evil', cookie: 'BAD=1', addedAt: 1 }] },
    soundcloudAuth: { oauthToken: 'evil-sc' },
  }));
  const imp = await invoke('db:importBackup');
  assert.equal(imp.ok, true);
  assert.equal(db.getDb().settings.lastfmApiKey, 'secret-api-key');
  assert.equal(db.getDb().settings.listenBrainzToken, 'secret-lb-token');
  assert.equal(db.getDb().youtubeAuth.savedAccounts[0].cookie, 'SAPISID=secret-cookie');
  assert.equal(db.getDb().soundcloudAuth.oauthToken, 'secret-sc-token');

  const beforeMalformed = db.getDb();
  fs.writeFileSync(file, JSON.stringify({ settings: {}, likedSongs: {} }));
  assert.equal((await invoke('db:importBackup')).ok, false);
  assert.equal(db.getDb(), beforeMalformed);
  fs.writeFileSync(file, JSON.stringify({ settings: {}, stats: [] }));
  assert.equal((await invoke('db:importBackup')).ok, false);
  assert.equal(db.getDb(), beforeMalformed);

  await db.flushDb();
});

test('canonical and legacy lyrics share eight network slots and keep pending entries under eviction pressure', async () => {
  let active = 0, peak = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const archive = new LyricsArchive(path.join(root, 'absent'), async () => {
    peak = Math.max(peak, ++active);
    await gate;
    active--;
    return null;
  });
  const requests = [];
  for (let i = 0; i < 110; i++) {
    requests.push(archive.canonicalFile(i + '/index.json'), archive.getShard('owner/repo', String(i)));
  }
  await tick();
  release();
  assert.equal(archive.canonicalFile('0/index.json'), requests[0]);
  assert.equal(archive.getShard('owner/repo', '0'), requests[1]);
  await Promise.all(requests);
  assert.equal(peak, 8);
  assert.equal(archive.canonical.size, 96);
  assert.equal(archive.shards.size, 96);
});

test('invalid archive payload does not cause conditional retries without a cached body', async () => {
  let now = 0;
  const headers = [];
  const archive = new LyricsArchive(path.join(root, 'absent'), async (_, opts) => {
    headers.push(opts);
    return new Response('{}', { headers: { etag: '"invalid"' } });
  }, () => now);
  await archive.canonicalFile('example/index.json');
  now += 61000;
  await archive.canonicalFile('example/index.json');
  assert.deepEqual(headers, [undefined, undefined]);
});

test('import separates pending provider lookups and prevents a late result repopulating health data', async t => {
  Object.assign(db.getDb().settings, { lyricsGithubEnabled: false, lyricsPreferredProvider: 'LRCLIB', lyricsPrioritizeWords: false });
  const resolvers = [];
  t.mock.method(require('../dist/shared/lyricsPriority.js'), 'chooseLyrics',
    () => new Promise(resolve => resolvers.push(resolve)));
  const get = () => invoke('lyrics:get', 'Older', 'Artist', 180, 'old');
  const pending = Promise.all([get(), get()]);
  await tick();
  assert.equal(resolvers.length, 1);
  fs.writeFileSync(file, JSON.stringify([{ title: 'Imported', artist: 'Artist', duration: 180, syncedLyrics: '[00:01.00]New' }]));
  assert.deepEqual(await invoke('lyrics:importArchive'), { count: 1 });
  const current = get();
  await tick();
  assert.equal(resolvers.length, 2);
  resolvers[1](null);
  assert.equal((await current).source, 'none');
  resolvers[0]({ synced: [], plain: 'Obsolete', source: 'LRCLIB', hasWordSync: false });
  await pending;
  const lookup = require('../dist/main/lyrics.js').cachedLyricsLookup();
  assert.equal(lookup({ id: 'old', title: 'Older', artist: 'Artist', duration: 180 }), false);
});

test('simultaneous archive hits share translation work', async t => {
  Object.assign(db.getDb().settings, { lyricsGithubEnabled: false, lyricsPreferredProvider: 'Lyrics Archive',
    lyricsPrioritizeWords: false, lyricsTranslate: true });
  const record = { syncedLyrics: '[00:01.00]New', duration: 180 };
  t.mock.method(LyricsArchive.prototype, 'lookupLocal', () => record);
  const calls = t.mock.method(https, 'get', (url, opts, callback) => {
    const response = new EventEmitter();
    callback(response);
    queueMicrotask(() => {
      response.emit('data', '[[["Translated"]]]');
      response.emit('end');
    });
    return Object.assign(new EventEmitter(), { setTimeout() {} });
  });
  const get = source => invoke('lyrics:get', 'Imported', 'Artist', 180, source + ':42');
  const results = await Promise.all(sources.flatMap(source => [get(source), get(source)]));
  assert.equal(calls.mock.callCount(), sources.length);
  assert.equal(results[0].synced[0].text, 'New');
  assert.deepEqual(results[0], results[1]);
});

test('MPRIS publishes status on track changes and metadata only when duration changes', () => {
  const { MprisService } = require('../dist/main/mpris.js');
  const service = new MprisService({});
  const changes = [];
  service.emitPropertiesChanged = (_, props) => changes.push(...props.map(([name]) => name));
  service.updateTrack({ id: 'one', duration: 0 }, true, 12);
  assert.equal(service.playbackStatus(), 'Playing');
  assert.equal(service.positionSec, 12);
  service.updatePlayback(true, 13, 184);
  service.updatePlayback(true, 14, 184);
  assert.equal(service.track.duration, 184);
  service.updateTrack({ id: 'two' }, false);
  assert.equal(service.playbackStatus(), 'Paused');
  service.updateTrack(null);
  assert.equal(service.playbackStatus(), 'Stopped');
  assert.equal(service.positionSec, 0);
  assert.equal(changes.filter(k => k === 'Metadata').length, 4);
  assert.equal(changes.filter(k => k === 'PlaybackStatus').length, 3);
});

test('pause, resume and seek notify immediately and late seek completion cannot override stop', async t => {
  const changes = [];
  t.mock.method(player, 'prewarm', () => {});
  let finish;
  t.mock.method(player, 'sendDeckCommand', async (_, cmd) => {
    if (cmd[1] === 'time-pos') await new Promise(resolve => { finish = resolve; });
  });
  setupPlayerIPC(undefined, {
    onProgressUpdate: info => changes.push(info.isPlaying),
    onSeek: sec => changes.push(sec),
    onTrackStop: () => changes.push('stop'),
  });
  player.getActiveDeck().currentTrackId = 'song';
  await player.pause();
  await player.resume();
  await player.seek(NaN);
  const seek = invoke('player:seek', -1);
  await player.stop();
  finish();
  await seek;
  assert.deepEqual(changes, [false, true, 0, 'stop']);
});

test('health uses the asynchronous offline listing', async t => {
  require('../dist/main/localAudioAnalysis.js').setupLocalAudioAnalysisIPC(() => false);
  const lib = offline.getOfflineLibrary();
  t.mock.method(lib, 'list', () => assert.fail('synchronous health scan'));
  const listed = t.mock.method(lib, 'listAsync');
  await invoke('library:health', []);
  assert.equal(listed.mock.callCount(), 1);
});

test('late YouTube segments cannot skip playback after switching providers', async t => {
  db.getDb().settings.sponsorBlockEnabled = true;
  const replies = [];
  t.mock.method(https, 'get', (url, opts, callback) => {
    assert.match(url, /videoID=abcdefghijk&/);
    replies.push(() => {
      const response = Object.assign(new EventEmitter(), { statusCode: 200 });
      callback(response);
      response.emit('data', Buffer.from('[{"segment":[0,15]}]'));
      response.emit('end');
    });
    return new EventEmitter();
  });
  const load = meta => player.loadSponsorBlockSegments(player.activeMeta = meta);
  const video = { source: 'youtube', id: 'youtube:abcdefghijk' };
  for (const source of sources.slice(1)) {
    await load(video);
    await load({ source, id: 'abcdefghijk', resolvedVideoId: 'abcdefghijk' });
    assert.equal(replies.length, 1);
    replies.pop()();
    assert.deepEqual(player.sponsorSegments, []);
  }
  await load({ source: 'youtube', originalSource: 'vk', id: 'vk:42', resolvedVideoId: 'abcdefghijk' });
  replies.pop()();
  assert.equal(player.sponsorSegments[0].end, 15);
});

test('failed fallback evicts only its own original-source URL and never a newer playback revision', async t => {
  const cache = require('../dist/main/warmedStreamCache.js').getWarmedStreamCache();
  t.mock.method(player, 'ensureDeckSpawned', async () => { throw new Error('load failed'); });
  for (const source of sources) {
    const key = { id: 'track', source };
    const meta = { ...key, originalSource: source, source: 'youtube' };
    cache.set(key, { streamUrl: 'new' });
    await player.playAttempt('old', meta);
    assert.ok(cache.hasFresh(key));
    const pending = player.playAttempt('new', meta);
    player.playbackRevision++;
    await pending;
    assert.ok(cache.hasFresh(key));
    await player.playAttempt('new', meta);
    assert.equal(cache.hasFresh(key), false);
  }
});

test('aborted native Spotify rejection cannot lock out the next playback request', async t => {
  const native = require('../dist/main/spotifyNative.js');
  const exists = fs.existsSync;
  t.mock.method(fs, 'existsSync', p => String(p).includes('archivetune-spotify') || exists(p));
  const proc = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} });
  t.mock.method(childProcess, 'spawn', () => proc);
  t.after(() => native.shutdownNativeSpotify());
  const resolve = signal => native.resolveNativeSpotify('1234567890123456789012', { token: 'test' }, false, signal);
  const readId = async () => JSON.parse((await once(proc.stdin, 'data'))[0]).requestId;
  const reply = (requestId, payload) => proc.stdout.write(JSON.stringify({ protocol: 1, requestId, ...payload }) + '\n');
  const controller = new AbortController();
  const first = resolve(controller.signal);
  const id = await readId();
  controller.abort();
  assert.equal(await first, null);
  reply(id, { ok: false, code: 'SessionRejected' });
  assert.equal(native.nativeSpotifyNeedsLogin(), false);
  const next = resolve();
  const url = 'http://127.0.0.1:1234/12345678-1234-1234-1234-123456789abc';
  reply(await readId(), { ok: true, url, codec: 'vorbis', bitrate: 320 });
  assert.equal((await next).url, url);
});

test('pause during mpv load survives startup and natural end publishes paused status', async t => {
  const commands = [];
  const statuses = [];
  t.mock.method(player, 'prewarm', () => {});
  setupPlayerIPC(undefined, { onProgressUpdate: info => statuses.push(info.isPlaying) });
  t.mock.method(player, 'ensureDeckSpawned', async () => {});
  t.mock.method(player, 'startProgressUpdates', () => {});
  t.mock.method(player, 'sendDeckCommand', async (deck, cmd) => {
    commands.push(cmd);
    if (cmd[0] === 'loadfile') {
      assert.deepEqual(player.sponsorSegments, []);
      await player.pause();
      deck.pendingLoad();
    }
    return true;
  });
  player.sponsorSegments = [{ start: 0, end: 15 }];
  player.smartDjEnabled = false;
  const result = await player.playAttempt('url', { id: 'song', source: 'spotify' });
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(commands.at(-1), ['set_property', 'pause', true]);
  await player.resume();
  player.handleNaturalEnd(player.getActiveDeck());
  assert.deepEqual(statuses, [false, true, false]);
});
