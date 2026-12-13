import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'w26-hunt-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const dir = () => fs.mkdtempSync(path.join(root, 'case-'));
const handlers = new Map();
const jobs = [];
const original = Module._load;
const previous = require.extensions['.ts'];
const nativeFlag = process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE;
process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE = '1';
test.after(() => {
  if (nativeFlag === undefined) delete process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE;
  else process.env.ARCHIVETUNE_DISABLE_NATIVE_CORE = nativeFlag;
});

// Load the checkout directly so stale dist files cannot mask a regression.
require.extensions['.ts'] = (mod, file) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  });
  mod._compile(outputText, file);
};
Module._load = function (id, ...args) {
  if (id === 'electron') return {
    app: { getPath: () => root },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  };
  if (id === 'child_process') return {
    ...original.call(this, id, ...args),
    execFile: (_, argv, options, done) => jobs.push(() => {
      fs.writeFileSync(argv.at(-1), 'audio');
      done(null);
    }),
  };
  return original.call(this, id, ...args);
};
const { ConnectServer } = require('../src/main/connectServer.ts');
const { StatsStore } = require('../src/main/statsStore.ts');
const { OfflineLibrary, setupOfflineIPC } = require('../src/main/offline.ts');
const { planOffline } = require('../src/main/offlinePlan.ts');
const core = require('../src/main/archivetuneCore.ts');
const timing = require('../src/shared/lyricsTempoSync.ts');
const search = require('../src/shared/lyricsSearch.ts');
Module._load = original;
if (previous) require.extensions['.ts'] = previous;
else delete require.extensions['.ts'];

function lease(t, hooks = {}) {
  const home = dir();
  const server = new ConnectServer(home, new StatsStore(home, 'desktop'), hooks);
  const frame = {
    type: 'handoff', phase: 'prepare', transferId: 'generation-2',
    fromDeviceId: server.config.deviceId, targetDeviceId: 'phone',
    startAtMs: Date.now() + 5000, expiresAtMs: Date.now() + 10000,
  };
  const snapshot = { currentTrack: { id: 'song' }, isPlaying: false, positionMs: 2000, queue: [] };
  const sent = [];
  const target = { id: 'new', auth: { deviceId: 'phone' }, sendJson: msg => {
    sent.push(msg.phase);
    return true;
  }};
  t.after(() => {
    clearTimeout(server.pendingTransfer?.timer);
    clearTimeout(server.pendingTransfer?.startTimer);
  });
  return { server, frame, snapshot, sent, target };
}

test('failed commit rolls back and quarantines the target', t => {
  const { server, frame, snapshot, target, sent } = lease(t);
  server.beginLease(frame, snapshot, undefined, target);
  const send = target.sendJson;
  target.sendJson = msg => send(msg) && msg.phase !== 'commit';
  server.receiveHandoff(target, { ...frame, phase: 'ready' });
  assert.deepEqual(sent, ['prepare', 'commit', 'rollback']);
  assert.equal(server.canClaim('phone'), false);
  assert.equal(server.pendingTransfer, undefined);
});

test('failure notification cannot strand a prepared target', t => {
  const { server, frame, snapshot, target, sent } = lease(t, {
    onHandoffFailure() { throw new Error('renderer unavailable'); },
  });
  server.beginLease(frame, snapshot, undefined, target);
  try {
    server.cancelForDevice('phone');
  } catch (error) {
    assert.equal(error.message, 'renderer unavailable');
  }
  assert.deepEqual(sent, ['prepare', 'rollback']);
});

test('replaced connection cannot cancel the next generation', t => {
  const { server, frame, snapshot, target } = lease(t);
  const old = { ...target, id: 'old', close() {} };
  server.connectedClients.set(old.id, { deviceId: 'phone', client: old });
  server.closeStaleConnectionsForDevice('phone', target.id);
  server.beginLease(frame, snapshot, undefined, target);
  server.handleWsDisconnect(old);
  server.receiveHandoff(old, { ...frame, phase: 'rollback' });
  server.receiveHandoff(target, { ...frame, transferId: 'generation-1', phase: 'rollback' });
  assert.equal(server.pendingTransfer.id, frame.transferId);
});

test('unrelated load failure cannot cancel dispatched playback', t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const { server, frame, snapshot } = lease(t, { onAssumePlayback() {} });
  frame.targetDeviceId = server.config.deviceId;
  frame.fromDeviceId = 'phone';
  server.beginLease(frame, snapshot);
  t.mock.timers.tick(5000);
  assert.equal(server.pendingTransfer.dispatched, true);
  server.desktopHandoffProgress(frame.transferId, 'previous-song', null);
  assert.equal(server.pendingTransfer?.id, frame.transferId);
});

const gb = 1024 ** 3;
const track = id => ({ id, duration: 60, source: 'youtube' });
const entry = (id, bytes, savedAt = 0) => ({ track: track(id), bytes, savedAt });
const db = { likedSongs: [track('liked')], history: [], playlists: [], settings: {},
  queueState: { queue: [], queueIndex: -1 } };

test('pinned then liked win on exact minute and GiB boundaries', () => {
  const result = planOffline(db, [entry('new', gb / 2, 9), entry('liked', gb / 2),
    entry('pinned', gb / 2)], new Set(['pinned']), 2, gb);
  assert.deepEqual(result, { count: 2, bytes: gb, seconds: 120, fetch: [], evict: ['new'] });
});

test('negative cached bytes cannot fund a download at zero quota', () => {
  const result = planOffline(db, [entry('bad', -gb)], new Set(), null, 0);
  assert.deepEqual(result.fetch, []);
});

test('concurrent saves share one write and survive reopening', async () => {
  const home = dir();
  const library = new OfflineLibrary(home);
  const saves = [1, 2].map(() => library.save(track('one'), 'fixture'));
  assert.equal(jobs.length, 1);
  jobs.shift()();
  const [a, b] = await Promise.all(saves);
  assert.equal(a, b);
  assert.equal(new OfflineLibrary(home).find('one').bytes, 5);
});

test('offline list IPC tolerates a null index after restart', () => {
  fs.mkdirSync(path.join(root, 'offline-audio'));
  fs.writeFileSync(path.join(root, 'offline-audio/index.json'), 'null');
  setupOfflineIPC(async () => null);
  assert.deepEqual(handlers.get('offline:list')({}), []);
});

for (const second of [10, 11]) {
  test('legacy stats pagination preserves both events at timestamps 10 and ' + second, () => {
    const home = dir();
    const events = [10, second].map((updatedAtMs, i) => ({
      eventUuid: String(i), songId: 'song', updatedAtMs, playTimeMs: 100,
    }));
    fs.writeFileSync(path.join(home, 'connect_stats.json'), JSON.stringify({ events }));
    const store = new StatsStore(home, 'desktop');
    const req = { deviceId: 'peer', events: [], limit: 1 };
    const first = store.sync(req);
    const next = store.sync({ ...req, sinceServerCursorMs: first.serverCursorMs });
    assert.deepEqual([...first.events, ...next.events].map(e => e.eventUuid), ['0', '1']);
  });
}

test('core bridge preserves fallback alignment for silence', () => {
  const args = [new Float32Array(8000), 8000, [{ startMs: 0, endMs: 500 }], 1000, 1];
  assert.deepEqual(core.alignLyricsToAudioNative(...args), {
    engine: 'ts-fallback', result: timing.alignLyricsToAudioFallback(...args),
  });
});

test('invalid millisecond timestamps match the seconds sanitizer', () => {
  assert.equal(timing.scaleTimestampMs(NaN, 1, 0), timing.scaleTimestampSec(NaN, 1, 0) * 1000);
});

test('malformed artist cannot hide a valid synced search result', () => {
  const valid = { trackName: 'Song', artistName: 'Artist', syncedLyrics: '[00:01]Hi' };
  const results = [{ ...valid, artistName: 123 }, valid];
  assert.equal(search.bestLyricsSearchResult(results, 'Song', 'Artist', 60), valid);
});

test('fallback replicas converge after simultaneous head inserts', () => {
  const a = core.createQueueCrdt('a');
  const b = core.createQueueCrdt('b');
  const first = a.localInsert('one', null, '{}');
  const second = b.localInsert('two', null, '{}');
  assert.ok(a.applyOpJson(second));
  assert.ok(b.applyOpJson(first));
  assert.equal(a.materializeJson(), b.materializeJson());
});

test('out-of-order insert cannot resurrect a later removal', () => {
  const writer = core.createQueueCrdt('writer');
  const reader = core.createQueueCrdt('reader');
  const add = writer.localInsert('one', null, '{}');
  const remove = writer.localRemove('one');
  reader.applyOpJson(remove);
  reader.applyOpJson(add);
  assert.equal(reader.materializeJson(), writer.materializeJson());
});

test('rejected operation does not consume the next valid operation ID', () => {
  const op = core.createQueueCrdt('writer').localInsert('one', null, '{}');
  const reader = core.createQueueCrdt('reader');
  assert.equal(reader.applyOpJson(JSON.stringify({ ...JSON.parse(op), op: 'unknown' })), false);
  assert.equal(reader.applyOpJson(op), true);
});

test('in-order replay is idempotent', () => {
  const writer = core.createQueueCrdt('writer');
  const reader = core.createQueueCrdt('reader');
  const op = writer.localInsert('one', null, '{}');
  assert.equal(reader.applyOpJson(op), true);
  assert.equal(reader.applyOpJson(op), false);
  assert.equal(reader.materializeJson(), writer.materializeJson());
});
