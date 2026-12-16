import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Module, { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const { buildSonicTransitionRoute: route, camelotDistance, compactFeatures, SonicIndex, planInWorker } =
  require('../dist/main/sonicIndex.js');

const track = (id, bpm = 120, energy = 0.5, camelotKey = '1A', duration = 180) =>
  ({ id, bpm, energy, camelotKey, duration });

test('Camelot wraps at 12 and counts relative major/minor as one step', () => {
  for (const [a, b, steps] of [['1A', '1a', 0], ['12A', '1A', 1], ['8A', '8B', 1],
    ['12B', '1A', 2], ['2A', '8B', 7], [null, '5A', 2], ['13B', '1B', 2]]) {
    assert.equal(camelotDistance(a, b), steps);
    assert.equal(camelotDistance(b, a), steps);
  }
});

test('both edges matter when selecting a harmonic bridge', () => {
  assert.deepEqual(route('a', 'b', 9, [
    track('a'), track('wrong', 120, 0.5, '12A'), track('bridge', 120, 0.5, '2A'),
    track('b', 120, 0.5, '3A'),
  ]), ['a', 'bridge', 'b']);
});

test('smooth tempo and energy in either direction and avoid adjacent artist repeats', async () => {
  const pool = [track('a', 90, 0.2), track('b', 150, 0.8), track('spike', 105, 1),
    track('jump', 175, 0.35), track('later', 135, 0.65), track('early', 105, 0.35)];
  assert.deepEqual(await planInWorker('a', 'b', 12, pool), ['a', 'early', 'later', 'b']);
  assert.deepEqual(route('b', 'a', 12, pool), ['b', 'later', 'early', 'a']);
  assert.deepEqual(route('a', 'b', 9, [{ ...track('a'), artist: 'DJ' },
    { ...track('repeat'), artist: 'dj' }, track('fresh'), track('b')]), ['a', 'fresh', 'b']);
});

test('a one-second difference does not force a harsh tempo and key change', () => {
  const pool = [track('a'), track('b'), track('clash', 185, 0.9, '7B'),
    track('smooth', 120, 0.5, '1A', 179)];
  assert.deepEqual(route('a', 'b', 9, pool), ['a', 'smooth', 'b']);
});

test('target includes both endpoints and never repeats tracks', () => {
  const pool = Array.from({ length: 18 }, (_, i) => track(String(i)));
  for (const minutes of [15, 30, 45]) {
    const ids = route('2', '1', minutes, [...pool, ...pool]);
    assert.equal(ids.length * 3, minutes);
    assert.equal(new Set(ids).size, ids.length);
    assert.equal(ids[0], '2');
    assert.equal(ids.at(-1), '1');
  }
});

test('keeps alternate lengths and returns nearest feasible time for sparse pools', () => {
  const pool = [track('a'), track('b'), { id: 'short', duration: 110 },
    { id: 'long', duration: 130 }, { id: 'invalid', duration: 0 }, track('other')];
  const ids = route('a', 'b', 10, pool);
  assert.deepEqual(new Set(ids), new Set(['a', 'short', 'long', 'b']));
  assert.deepEqual(route('a', 'b', 8.2, pool), ['a', 'long', 'b']);
  assert.deepEqual(route('a', 'b', 4, pool), ['a', 'b']);
  assert.deepEqual(route('a', 'b', 45, pool.slice(0, 2)), ['a', 'b']);
  assert.deepEqual(route('a', 'a', 15, pool), ['a']);
  assert.throws(() => route('a', 'missing', 15, pool), /available/);
  assert.throws(() => route('a', 'b', NaN, pool), /duration/);
});

test('SQLite persists compact features across reopen and invalidates replaced files', async t => {
  const dir = await mkdtemp(join(process.cwd(), '.sonic-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'music.sqlite');
  const index = await SonicIndex.open(file);
  const features = compactFeatures({ trackId: "it's\n音楽", durationMs: 180000, energyCurve: [0.1, 0.1],
    bpm: 105, camelotKey: '8A' }, -16);
  assert.equal(features.rmsDbfs, -20);
  assert.equal(features.lufs, -16);
  assert.ok(features.energy > 0 && features.energy < 1);
  assert.equal(features.duration, 180);
  await index.put('first', features);
  const reopened = await SonicIndex.open(file);
  assert.deepEqual(reopened.get(features.id, 'first'), features);
  assert.equal(reopened.get(features.id, 'replacement'), undefined);
  await reopened.put('replacement', { ...features, bpm: 130 });
  assert.equal(reopened.get(features.id, 'first'), undefined);
  assert.equal((await SonicIndex.open(file)).get(features.id, 'replacement').bpm, 130);
});

test('IPC indexes local audio through the one-shot scheduler and excludes evicted files', async t => {
  const dir = await mkdtemp(join(process.cwd(), '.sonic-ipc-'));
  const handlers = new Map();
  const original = Module._load;
  Module._load = function (name, ...args) {
    if (name === 'electron') return {
      app: { getPath: () => dir, isPackaged: false },
      ipcMain: { handle: (name, fn) => handlers.set(name, fn), on() {} },
      BrowserWindow: { getAllWindows: () => [] },
    };
    return original.call(this, name, ...args);
  };
  t.after(() => { Module._load = original; return rm(dir, { recursive: true, force: true }); });
  const { setupLocalAudioAnalysisIPC, stopLocalAudioAnalysis } = require('../dist/main/localAudioAnalysis.js');
  const { getDb } = require('../dist/main/db.js');
  const { localAudioIdentity } = require('../dist/main/automix.js');
  const file = join(dir, 'test.wav');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4', file]);
  const second = join(dir, 'second.wav');
  await writeFile(second, 'metadata only');
  getDb().localTracks = [file, second, join(dir, 'gone')].map((path, i) => ({
    id: String(i), title: 'Track ' + i, artist: 'Artist', duration: 4, path, source: 'local',
  }));
  setupLocalAudioAnalysisIPC(() => false);
  t.after(stopLocalAudioAnalysis);
  const call = (name, ...args) => handlers.get(name)(null, ...args);
  assert.deepEqual((await call('sonic:list')).map(t => t.id), ['0', '1']);
  call('smartDjBackground:preAnalyze', ['0']);
  for (let i = 0; i < 100 && call('smartDjBackground:status').phase !== 'off'; i++) await delay(100);
  const index = await SonicIndex.open(join(dir, 'sonic.sqlite'));
  assert.ok(index.get('0', localAudioIdentity(file))?.energy > 0);
  assert.deepEqual((await call('sonic:plan', '0', '1', 15)).map(t => t.id), ['0', '1']);
  await rm(second);
  await assert.rejects(call('sonic:plan', '0', '1', 15), /available/);
});
