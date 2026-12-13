import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'at-deep-'));
const temporary = () => fs.mkdtempSync(path.join(home, 'case-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const handlers = new Map();
const db = { settings: {}, playlists: [], history: [], likedSongs: [], queueState: { queue: [], queueIndex: -1 } };
let selected;
const electron = {
  app: { getPath: () => home },
  ipcMain: { on() {}, handle: (name, fn) => handlers.set(name, fn) },
  dialog: {
    showOpenDialog: async () => ({ filePaths: [selected] }),
    showSaveDialog: async () => ({ filePath: selected }),
  },
};

// Run real source modules without starting Electron, providers or native workers.
function loadSources() {
  const load = Module._load;
  const previous = require.extensions['.ts'];
  const flag = process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE;
  process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE = '1';
  require.extensions['.ts'] = (mod, file) => {
    const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    mod._compile(outputText, file);
  };
  Module._load = function (id, ...args) {
    if (id === './waybar') return { onWaybarLyricsDemand: () => () => {}, isWaybarLyricsActive: () => false };
    if (id === './spotifyNative') return { spotifyTrackId: () => undefined };
    if (id === 'https') return { get() { throw new Error('Offline'); } };
    if (id === 'electron') return electron;
    if (id === './db') return { getDb: () => db, saveDbImmediate() {} };
    if (['./spotify', './player', './ytmusic', './audioDspClient'].includes(id)) return {};
    return load.call(this, id, ...args);
  };
  try {
    require('../src/main/playlists_io.ts').setupPlaylistsIoIPC();
    require('../src/main/lyrics.ts').setupLyricsIPC();
    return {
      database: require('../src/main/db.ts'),
      ...require('../src/main/lyricsArchive.ts'),
      ...require('../src/main/connectServer.ts'),
      ...require('../src/main/wsServer.ts'),
      ...require('../src/main/statsStore.ts'),
      ...require('../src/main/offlinePlan.ts'),
      ...require('../src/main/playbackCache.ts'),
      ...require('../src/main/lyrics.ts'),
      ...require('../src/main/automix.ts'),
      ...require('../src/shared/playerHelpers.ts'),
      ...require('../src/shared/lyricsTempoSync.ts'),
      ...require('../src/renderer/store/index.ts'),
    };
  } finally {
    Module._load = load;
    if (previous) require.extensions['.ts'] = previous;
    else delete require.extensions['.ts'];
    test.after(() => {
      if (flag === undefined) delete process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE;
      else process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE = flag;
    });
  }
}
const { database, LyricsArchive, ConnectServer, ZeroDepWsServer, StatsStore, planOffline, PlaybackCache, parseLRC,
  isSafeAudioAlignment, scaleTimestampMs, readBackgroundAnalysis, getLocalTrackFileUrl,
  computeHandoffStartPositionSec, usePlayerStore } = loadSources();

function peer(t) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const dir = temporary();
  const sent = [];
  const server = new ConnectServer(dir, new StatsStore(dir, 'desktop'), {
    onAssumePlayback: () => sent.push('play'),
    onPauseForHandoff: () => sent.push('pause'),
  });
  const client = { id: 'pi', auth: { deviceId: 'pi' }, sendJson: msg => {
    sent.push(msg.phase ?? msg.type);
    return true;
  }};
  server.connectedClients.set(client.id, { client, deviceId: 'pi', liveSequence: 4 });
  const frame = { type: 'handoff', phase: 'prepare', transferId: 'transfer',
    fromDeviceId: server.config.deviceId, targetDeviceId: 'pi', startAtMs: 102000, expiresAtMs: 106000 };
  const snapshot = { currentTrack: { id: 'song' }, queue: [], currentIndex: -1, positionMs: 500, isPlaying: false };
  return { server, client, frame, snapshot, sent, receive: msg => server.handleWsMessage(client, msg) };
}

test('C1 partial ACK times out once despite early started and duplicate ready', t => {
  const { server, client, frame, snapshot, sent, receive } = peer(t);
  server.beginLease(frame, snapshot, undefined, client);
  for (const phase of ['started', 'ready', 'ready']) receive({ ...frame, phase });
  t.mock.timers.tick(2000);
  receive({ ...frame, phase: 'started' });
  assert.deepEqual(sent, ['prepare', 'commit']);
  t.mock.timers.tick(4000);
  receive({ ...frame, phase: 'started', trackId: 'song', positionMs: 500 });
  assert.deepEqual(sent, ['prepare', 'commit', 'rollback']);
  assert.equal(server.pendingTransfer, undefined);
});

test('C2 malformed track cannot authorize desktop playback', t => {
  const { server, frame, snapshot, sent, receive } = peer(t);
  server.activeDeviceId = 'pi';
  const inbound = { ...frame, fromDeviceId: 'pi', targetDeviceId: server.config.deviceId };
  receive({ ...inbound, snapshot: { ...snapshot, currentTrack: {} } });
  receive({ ...inbound, phase: 'commit' });
  t.mock.timers.tick(2000);
  assert.deepEqual(sent, ['rollback']);
});

test('C3 malformed JSON does not break stale sequence filtering', t => {
  const { server, client, receive } = peer(t);
  const ws = new ZeroDepWsServer(new EventEmitter(), { authenticate: () => null });
  const seen = [];
  server.liveSync.update = (_, patch) => seen.push(patch.volume);
  ws.on('parseError', () => seen.push('invalid'));
  ws.on('message', (_, msg) => receive(msg));
  ws.emitTextMessage(client, '{"type":');
  for (const sequence of [4, 5, 3, 5, 6.5, 7]) {
    ws.emitTextMessage(client, JSON.stringify({ type: 'live_sync', sequence, patch: { volume: sequence / 10 } }));
  }
  assert.deepEqual(seen, ['invalid', 0.5, 0.7]);
});

const song = id => ({ id, title: '星 🎵', artist: 'Zoë', duration: 60, source: 'youtube' });
const liked = { ...db, likedSongs: [song('a')] };
test('O1 invalid duration cannot bypass a minute cap through cached NaN bytes', () => {
  const entry = { track: { ...song('bad'), duration: 0 }, bytes: NaN };
  const plan = planOffline(liked, [entry], new Set(), 0, 1024 ** 3);
  assert.equal(plan.count, 0);
});

test('O2 an unrepresentable payload cannot become an infinite download estimate', () => {
  const huge = { ...db, likedSongs: [{ ...song('huge'), duration: Number.MAX_VALUE }] };
  assert.equal(planOffline(huge, [], new Set(), null, null).count, 0);
});

test('O3 zero and negative minute caps preserve only the oversized pin', () => {
  const entries = ['a', 'pin'].map(id => ({ track: song(id), bytes: 1024 ** 3 }));
  for (const minutes of [0, -1]) {
    const plan = planOffline(liked, entries, new Set(['pin']), minutes, 1);
    assert.deepEqual([plan.evict, plan.count, plan.seconds], [['a'], 1, 60]);
  }
});

test('O4 replacement fill ignores a late resolution from the previous plan', async t => {
  const saved = [];
  const library = { list: () => [], find: () => null, save: async track => {
    saved.push(track.id);
    return { bytes: 1 };
  }};
  const cache = new PlaybackCache(library, () => 1024 ** 3);
  t.after(() => { db.likedSongs = []; });
  const first = Promise.withResolvers();
  db.likedSongs = [song('old')];
  const pending = cache.fill(() => first.promise);
  db.likedSongs = [song('new')];
  await cache.fill(async () => ({ streamUrl: 'https://example.invalid/new' }));
  first.resolve({ streamUrl: 'https://example.invalid/old' });
  await pending;
  assert.deepEqual(saved, ['new']);
});

test('L1 inferred line end includes the final highlighted word', () => {
  const [line] = parseLRC('[00:01]a <00:02>b\n[00:04]c').lines;
  assert.ok(line.endTime >= line.words.at(-1).endTime, JSON.stringify(line));
});

test('L2 descending inline tag never creates a negative word interval', () => {
  const [line] = parseLRC('[00:05]a <00:04>b').lines;
  assert.equal(line.text, 'a b');
  assert.ok(!line.words || line.words.every(w => w.endTime >= w.startTime), JSON.stringify(line));
});

test('L3 repeated enhanced lyrics shift explicit word ends with the chorus', () => {
  const { lines } = parseLRC('[00:01][00:11]星 <00:02>🎵<00:03>');
  assert.deepEqual(lines.map(l => [l.text, l.words[1].startTime, l.endTime]), [['星 🎵', 2, 3], ['星 🎵', 12, 13]]);
});

test('L4 offset after scaling clamps at zero and nonfinite confidence fails closed', () => {
  assert.equal(scaleTimestampMs(1200, 1.2, -1100), 0);
  assert.equal(isSafeAudioAlignment({ tempoRatio: 1, offsetMs: 0, confidence: Infinity }), false);
});

const record = { title: 'Moon', artist: 'Alice', duration: 60, syncedLyrics: '[00:01]Мир' };
test('L5 offline translation preserves the original and fallback romanization', async t => {
  fs.writeFileSync(path.join(home, 'lyrics-archive.jsonl'), JSON.stringify(record));
  db.settings = { lyricsRomanize: true, lyricsTranslate: true };
  t.after(() => { db.settings = {}; });
  const result = await handlers.get('lyrics:get')({}, record.title, record.artist, 60);
  const line = result.synced[0];
  assert.deepEqual([line.text, line.romanized, line.translation], ['Мир', 'Mir', undefined]);
});

test('L6 a truncated final JSONL row does not hide an intact lyric record', () => {
  const file = path.join(temporary(), 'archive.jsonl');
  fs.writeFileSync(file, JSON.stringify(record));
  assert.equal(new LyricsArchive(file).lookupLocal(record)?.syncedLyrics, record.syncedLyrics);
  fs.appendFileSync(file, '\n{"title":');
  assert.equal(new LyricsArchive(file).lookupLocal(record)?.syncedLyrics, record.syncedLyrics);
});

function queueFixture(t, queue, queueIndex, repeat = 'off') {
  const saved = [];
  const previous = globalThis.window;
  const initial = usePlayerStore.getState();
  globalThis.window = { electronAPI: { db: {
    saveQueueState: async state => saved.push(state), updateSettings() {},
  }}};
  t.after(() => {
    usePlayerStore.setState(initial, true);
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  usePlayerStore.setState({ queue, originalQueue: [...queue], queueIndex,
    currentTrack: queue[queueIndex] ?? null, repeat, shuffle: false });
  return saved;
}

test('Q1 empty queue stays empty and repeat all restarts a lone track', t => {
  queueFixture(t, [], -1, 'all');
  const { nextTrack, prevTrack } = usePlayerStore.getState();
  assert.equal(nextTrack(), null);
  assert.equal(prevTrack(), null);
  const track = song('one');
  usePlayerStore.setState({ queue: [track], queueIndex: 0, position: 58 });
  assert.equal(nextTrack(), track);
  assert.equal(usePlayerStore.getState().position, 0);
});

test('Q2 shuffle round trip preserves the second occurrence of a shared track', t => {
  const same = song('same');
  queueFixture(t, [same, song('other'), same], 2);
  const { toggleShuffle } = usePlayerStore.getState();
  toggleShuffle();
  toggleShuffle();
  assert.equal(usePlayerStore.getState().queueIndex, 2);
});

test('Q3 advancing past the persistence limit saves a restorable cursor', t => {
  const saved = queueFixture(t, Array.from({ length: 301 }, (_, i) => song(String(i))), 299);
  assert.equal(usePlayerStore.getState().nextTrack().id, '300');
  const state = saved.at(-1);
  assert.equal(state.queue[state.queueIndex]?.id, state.currentTrack.id);
});

test('Q4 local file URL round trips literal delimiters', () => {
  const file = '/Music/Zoë #1? 🎵.flac';
  assert.equal(fileURLToPath(getLocalTrackFileUrl({ path: file })), file);
});

test('Q5 negative duration metadata cannot produce a negative handoff seek', () => {
  const snapshot = { isPlaying: true, updatedAtMs: 100, positionMs: 500, currentTrack: { durationMs: -1 } };
  assert.ok(computeHandoffStartPositionSec(snapshot, 200) >= 0);
});

function analysisFile(id) {
  const dir = path.join(home, 'automix_analysis');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'v3-' + createHash('md5').update(id).digest('hex') + '.json');
}

test('Q6 missing and truncated AutoMix analyses remain cache misses', async () => {
  assert.equal(await readBackgroundAnalysis('missing'), undefined);
  fs.writeFileSync(analysisFile('broken'), '{"trackId":');
  assert.equal(await readBackgroundAnalysis('broken'), undefined);
});

test('Q7 negative BPM cannot mark an AutoMix analysis usable', async () => {
  const analysis = { trackId: 'mix', energyCurve: [0.2], outroCueMs: 42000,
    bpm: 120, firstDownbeatMs: 100, camelotKey: '8A' };
  const file = analysisFile('mix');
  fs.writeFileSync(file, JSON.stringify(analysis));
  assert.deepEqual(await readBackgroundAnalysis('mix'), analysis);
  fs.writeFileSync(file, JSON.stringify({ ...analysis, bpm: -120 }));
  assert.equal(await readBackgroundAnalysis('mix'), undefined);
});

function playlist(t, ext, content) {
  db.playlists = [];
  t.after(() => { db.playlists = []; });
  selected = path.join(temporary(), '音楽.' + ext);
  fs.writeFileSync(selected, content);
  return handlers.get('playlists:importFromFile')();
}

test('D1 distinct neighboring local files receive distinct M3U IDs', async t => {
  const dir = temporary();
  const files = ['a', 'b'].map(id => path.join(dir, id + '.flac'));
  for (const file of files) fs.writeFileSync(file, 'fixture');
  const result = await playlist(t, 'm3u8', files.join('\n'));
  assert.deepEqual(result.playlist.tracks.map(track => track.path), files);
  assert.equal(new Set(result.playlist.tracks.map(track => track.id)).size, 2);
});

test('D2 JSON export and import preserve Unicode titles and artist names', async t => {
  const tracks = [song('abcdefghijk')];
  const result = await playlist(t, 'json', JSON.stringify(tracks));
  selected = path.join(temporary(), 'copy.json');
  assert.ok((await handlers.get('playlists:export')({}, result.playlist.id, 'json')).ok);
  assert.deepEqual((await handlers.get('playlists:importFromFile')()).playlist.tracks, tracks);
});

test('D3 truncated JSON cannot mutate playlists', async t => {
  assert.equal((await playlist(t, 'json', '{"tracks":[')).ok, false);
  assert.deepEqual(db.playlists, []);
});

test('D4 imported non-string playlist name cannot break JSON export', async t => {
  const result = await playlist(t, 'json', JSON.stringify({ name: 7, tracks: [song('a')] }));
  if (!result.ok) return assert.deepEqual(db.playlists, []);
  selected = path.join(temporary(), 'copy.json');
  assert.ok((await handlers.get('playlists:export')({}, result.playlist.id, 'json')).ok);
});

test('D5 YouTube M3U round trip preserves playable video identity', async t => {
  t.mock.method(Math, 'random', () => 0.5);
  const track = song('abcdefghijk');
  const result = await playlist(t, 'json', JSON.stringify([track]));
  selected = path.join(temporary(), 'copy.m3u8');
  assert.ok((await handlers.get('playlists:export')({}, result.playlist.id, 'm3u8')).ok);
  const [copy] = (await handlers.get('playlists:importFromFile')()).playlist.tracks;
  assert.equal(copy.id.replace(/^(yt|youtube):/, ''), track.id);
});

const event = { eventUuid: 'one', songId: 'song', playTimeMs: 500, timestampMs: 0, updatedAtMs: 1 };
test('D6 Unix epoch remains midnight when synchronizing history', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 86400000 });
  const stats = new StatsStore(temporary(), 'desktop');
  t.after(() => stats.flush());
  stats.sync({ deviceId: 'pi', events: [event] });
  assert.equal(stats.getSummary().recentEvents[0].timestampMs, 0);
});

test('D7 history reload applies max merge to duplicate UUIDs', () => {
  const dir = temporary();
  const events = [event, { ...event, playTimeMs: 100 }];
  fs.writeFileSync(path.join(dir, 'connect_stats.json'), JSON.stringify({ events }));
  const summary = new StatsStore(dir, 'desktop').getSummary();
  assert.deepEqual([summary.totalEvents, summary.totalPlayTimeMs], [1, 500]);
});

test('D8 history orders both occurrences of the Berlin DST overlap by instant', () => {
  const dir = temporary();
  const events = ['+02:00', '+01:00'].map(zone => ({
    ...event, eventUuid: zone, timestampMs: Date.parse('2026-10-25T02:30:00' + zone),
  }));
  fs.writeFileSync(path.join(dir, 'connect_stats.json'), JSON.stringify({ events }));
  const summary = new StatsStore(dir, 'desktop').getSummary();
  assert.deepEqual(summary.recentEvents.map(e => e.eventUuid), ['+01:00', '+02:00']);
});

function recover(t, pending) {
  const prior = process.env.ARCHIVETUNE_DATA_DIR;
  const dir = temporary();
  process.env.ARCHIVETUNE_DATA_DIR = dir;
  t.after(() => {
    database.__resetDbCacheForTests();
    if (prior === undefined) delete process.env.ARCHIVETUNE_DATA_DIR;
    else process.env.ARCHIVETUNE_DATA_DIR = prior;
  });
  const file = path.join(dir, 'archivetune-state.json');
  fs.writeFileSync(file, JSON.stringify(liked));
  fs.utimesSync(file, 1, 1);
  fs.writeFileSync(file + '.tmp', pending);
  return database.getDb().likedSongs.map(track => track.id);
}

test('D9 truncated pending state preserves committed likes', t => {
  assert.deepEqual(recover(t, '{"settings":'), ['a']);
});

test('D10 malformed settings cannot replace a valid committed database', t => {
  assert.deepEqual(recover(t, JSON.stringify({ settings: 'broken', likedSongs: [] })), ['a']);
});

test('O5 provider rejection leaves the track eligible for a later retry', async t => {
  const calls = [];
  const library = {
    list: () => [], find: () => null,
    save: async track => { calls.push(track.id); return { bytes: 42 }; },
  };
  const cache = new PlaybackCache(library, () => 1024 ** 3);
  t.after(() => { db.likedSongs = []; });
  db.likedSongs = [song('retry')];
  await cache.fill(async () => { throw new Error('Unavailable'); });
  assert.deepEqual(calls, []);
  await cache.fill(async () => ({ streamUrl: 'https://example.invalid/retry' }));
  assert.deepEqual(calls, ['retry']);
});
