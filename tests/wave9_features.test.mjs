import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'at-wave9-'));
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') return { app: { getPath: () => root, isPackaged: false }, ipcMain: { handle() {}, on() {} } };
  return load.call(this, name, ...args);
};
const { OfflineLibrary } = require('../dist/main/offline.js');
const { exactRecording, downloadCandidate, verifiedHiRes } = require('../dist/main/hiRes.js');
const { audioFileStamp } = require('../dist/main/audioFileIdentity.js');
const { autoSet, compatible } = require('../dist/shared/autoSet.js');
const { wrapped } = require('../dist/shared/wrapped.js');
const { encodeHistory, decodeHistory } = require('../dist/main/historyBackup.js');
const { recordTrackPlayStats, __resetDbCacheForTests } = require('../dist/main/db.js');
test.after(() => {
  Module._load = load;
  __resetDbCacheForTests();
  fs.rmSync(root, { recursive: true, force: true });
});

const track = { id: 'song', title: 'Echo', artist: 'Iris', duration: 180, source: 'spotify', isrc: 'USABC2300001' };
test('Upgrade requires matching ISRC and rejects remix, live and artist swaps even with identical ISRC', () => {
  assert.ok(exactRecording(track, { ...track, isrc: 'us-abc-23-00001' }));
  for (const change of [{ isrc: undefined }, { isrc: 'USABC2300002' }, { title: 'Echo (Storm Remix)' },
    { title: 'Echo (Live)' }, { artist: 'Someone' }, { duration: 195 }]) {
    assert.equal(exactRecording(track, { ...track, ...change }), false);
  }
});

const report = { codec: 'flac', verdict: 'TRUE_LOSSLESS', isTrueLossless: true, declaredLossless: true,
  sampleRate: 96000, bitDepth: 24, cutoffHz: 30000 };
async function* streams() { yield 'test'; }
const candidate = (changes = {}) => async (_, url, temp) => {
  fs.writeFileSync(temp, 'new recording');
  return { ...report, ...changes };
};
function library() {
  const dir = fs.mkdtempSync(path.join(root, 'offline-'));
  const key = createHash('sha256').update(track.id).digest('hex');
  const filePath = path.join(dir, key + '.mka');
  fs.writeFileSync(filePath, 'old');
  const audit = { ...audioFileStamp(filePath), verdict: 'Lossy' };
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify({ [key]: { track, filePath, bytes: 3, audit } }));
  return { dir, filePath, lib: new OfflineLibrary(dir) };
}
test('CD, lossy, upsampled and inconclusive candidates leave the original intact', async () => {
  const { dir, filePath, lib } = library();
  for (const change of [{ bitDepth: 16, sampleRate: 44100, cutoffHz: 21000 }, { codec: 'aac' },
    { cutoffHz: 18000 }, { verdict: 'UNKNOWN' }, { verdict: 'SUSPECTED_TRANSCODE' }]) {
    assert.equal(await lib.upgrade(track.id, streams, candidate(change)), false);
  }
  assert.equal(fs.readFileSync(filePath, 'utf8'), 'old');
  assert.equal(fs.readdirSync(dir).length, 2);
});
test('Atomic replacement preserves open readers and persists the new file audit', async () => {
  const { dir, filePath, lib } = library();
  const fd = fs.openSync(filePath, 'r');
  try {
    assert.ok(await lib.upgrade(track.id, streams, candidate()));
    assert.equal(fs.readFileSync(fd, 'utf8'), 'old');
  } finally { fs.closeSync(fd); }
  assert.equal(fs.readFileSync(filePath, 'utf8'), 'new recording');
  const entry = new OfflineLibrary(dir).find(track.id);
  assert.equal(entry.audit.verdict, 'Authentic Hi-Res');
  assert.equal(entry.bytes, fs.statSync(filePath).size);
  assert.equal(await lib.upgrade(track.id, streams, candidate()), false);
  assert.equal(fs.readdirSync(dir).length, 2);
});
test('A real 24-bit FLAC passes the native audit after lossless remux', async () => {
  const input = path.join(root, 'audio.flac');
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'anoisesrc=r=96000:d=1:seed=8',
    '-c:a', 'flac', '-sample_fmt', 's32', input]);
  const result = await downloadCandidate({ ...track, duration: 1 }, input, input + '.part.mka');
  assert.ok(verifiedHiRes(result));
  assert.equal(result.bitDepth, 24);
});
test('Index commit failure rolls back the replacement', async () => {
  const { dir, filePath, lib } = library();
  fs.mkdirSync(path.join(dir, 'index.json.tmp'));
  await assert.rejects(lib.upgrade(track.id, streams, candidate()));
  assert.equal(fs.readFileSync(filePath, 'utf8'), 'old');
  assert.equal(new OfflineLibrary(dir).find(track.id).audit.verdict, 'Lossy');
});

test('Workout prefers nearby Camelot transitions and aligned phrase lengths within its BPM range', () => {
  assert.ok(compatible('1A', '12A') && compatible('8B', '8A'));
  assert.ok(!compatible('1A', '2B'));
  const item = (bpm, camelotKey, introPhraseMs) => ({ bpm, camelotKey, introPhraseMs, durationMs: 180000, outroPhraseMs: 172000 });
  const first = item(120, '8A'), best = item(123, '9A', 7805);
  const queue = autoSet('Workout', [item(121, '3B'), item(123, '9A', 3902), best, first, item(160, '8A')]);
  assert.deepEqual(queue.slice(0, 2), [first, best]);
  assert.equal(queue.length, 4);
});

test('Wrapped groups local dates across years, ranks artists and restores only history', () => {
  const stat = (id, artist, count) => ({ ...track, id, artist, count, totalSec: 600 * count, lastPlayedAt: 123 });
  const stats = { totalPlays: 6, totalSeconds: 3600, hourlyCounts: [6, ...Array(23).fill(0)],
    tracks: { a: stat('a', 'Iris', 3), b: stat('b', 'Bee', 2), c: stat('c', 'Iris', 1) },
    dailyMinutes: { '2025-12-30': 10, '2025-12-31': 30, '2026-01-01': 20 } };
  const data = wrapped(stats, new Date(2026, 0, 1));
  assert.deepEqual([data.hours, data.plays, data.hourly[0].value], [1, 6, 6]);
  assert.deepEqual(data.artists[0], ['Iris', 4]);
  assert.equal(data.tracks[0].id, 'a');
  assert.deepEqual(data.months.slice(-2).map(b => b.value), [40, 20]);
  assert.deepEqual(data.days.slice(-3).map(b => b.value), [10, 30, 20]);
  const backup = { stats, history: [track] };
  const json = encodeHistory({ ...backup, settings: { secret: true } });
  assert.ok(!json.includes('secret'));
  assert.deepEqual(decodeHistory(json), backup);
  assert.throws(() => decodeHistory(encodeHistory({ ...backup, stats: { ...stats, hourlyCounts: [] } })));
});
test('Playback ticks accumulate fractional minutes without extra plays', () => {
  recordTrackPlayStats(track, 10);
  const stats = recordTrackPlayStats(track, 15, false);
  assert.equal(stats.totalPlays, 1);
  assert.equal(stats.tracks.song.count, 1);
  assert.equal(stats.totalSeconds, 25);
  assert.ok(Math.abs(Object.values(stats.dailyMinutes).reduce((a,b) => a+b, 0) - 25/60) < 1e-8);
});
