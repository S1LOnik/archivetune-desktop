import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DownloadAuditBatch, SmartDjPreAnalyzer } = require('../dist/main/backgroundAudioAnalysis.js');
const { acousticAuditFilters, matchesAcousticAuditFilter } = require('../dist/shared/acousticAudit.js');

test('download filters cover verified, suspected, lossy and unscanned results', () => {
  const verdicts = [
    'TRUE_LOSSLESS', 'VERIFIED_LOSSLESS', 'UPSCALED_LOSSY', 'SUSPECTED_FAKE', 'SUSPECTED_TRANSCODE',
    'HIGH_QUALITY_LOSSY', 'UNKNOWN', undefined,
  ];
  assert.deepEqual(acousticAuditFilters, ['All', 'Verified', 'Suspected', 'Lossy']);
  const matching = acousticAuditFilters.map(filter => verdicts.filter(verdict => matchesAcousticAuditFilter(filter, verdict)));
  assert.deepEqual(matching, [verdicts, verdicts.slice(0, 2), verdicts.slice(2, 5), verdicts.slice(5, 6)]);
});

test('cancelling an audit retains completed verdicts, discards late results, and allows a new scan', async (t) => {
  const saved = new Map();
  const pause = t.mock.fn();
  const attempts = [];
  const paths = ['first', 'second', 'third', 'fourth'];
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const batch = new DownloadAuditBatch({
    list: () => paths.map(filePath => ({ filePath })),
    identity: path => path,
    native: async () => null,
    audit: (entry, signal) => {
      const { promise, resolve } = Promise.withResolvers();
      attempts.push({ entry, signal, resolve });
      return promise.then(verdict => verdict ? { verdict } : null);
    },
    save: updates => {
      for (const [entry, verdict] of updates) saved.set(entry.filePath, verdict);
    },
    pauseOtherAnalysis: () => pause,
  });
  const first = batch.auditDownloadsBatch(paths, 2);
  assert.deepEqual(batch.getStatus(), { phase: 'running', total: 4, scanned: 0, failed: 0 });
  assert.equal(batch.start().phase, 'running');
  await tick();
  assert.equal(attempts.length, 2);
  attempts[0].resolve('VERIFIED_LOSSLESS');
  attempts[1].resolve('TRUE_LOSSLESS');
  await tick();
  assert.equal(attempts[2].entry, 'third');
  assert.equal(attempts[3].entry, 'fourth');
  assert.deepEqual(batch.cancel(), { phase: 'cancelled', total: 4, scanned: 2, failed: 0 });
  assert.equal(attempts[2].signal.aborted, true);
  assert.equal(attempts[3].signal.aborted, true);
  attempts[2].resolve('HIGH_QUALITY_LOSSY');
  attempts[3].resolve('SUSPECTED_TRANSCODE');
  const cancelledResult = await first;
  assert.equal(cancelledResult.cancelled, true);
  assert.equal(cancelledResult.batchSummary.totalTracks, 2);
  assert.equal(cancelledResult.batchSummary.authenticLossless, 2);
  assert.equal(attempts.length, 4);
  assert.deepEqual([...saved], [['first', 'VERIFIED_LOSSLESS'], ['second', 'TRUE_LOSSLESS']]);
  assert.equal(pause.mock.calls.length, 1);

  const second = batch.auditDownloadsBatch(paths, 2);
  await tick();
  attempts[4].resolve('VERIFIED_LOSSLESS');
  attempts[5].resolve(undefined);
  await tick();
  attempts[6].resolve('SUSPECTED_TRANSCODE');
  attempts[7].resolve('HIGH_QUALITY_LOSSY');
  await second;
  assert.deepEqual(batch.getStatus(), { phase: 'completed', total: 4, scanned: 4, failed: 1 });
  assert.deepEqual([...saved], [
    ['first', 'VERIFIED_LOSSLESS'],
    ['second', 'TRUE_LOSSLESS'],
    ['third', 'SUSPECTED_TRANSCODE'],
    ['fourth', 'HIGH_QUALITY_LOSSY'],
  ]);
  assert.equal(pause.mock.calls.length, 2);
});

test('Smart DJ is opt-in and preempts background work during overlapping playback transitions', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = duration => t.mock.timers.tick(duration);
  const candidates = ['download', 'cached'].map(id => ({ trackId: id, filePath: id, duration: 180, identity: id }));
  const attempts = [];
  const analyzed = new Set();
  let playing = false;
  const worker = new SmartDjPreAnalyzer({
    list: () => candidates,
    isAnalyzed: candidate => analyzed.has(candidate.identity),
    analyze: (candidate, signal) => {
      const { promise, resolve } = Promise.withResolvers();
      attempts.push({ candidate, signal, complete: () => {
        if (!signal.aborted) analyzed.add(candidate.identity);
        resolve(!signal.aborted);
      } });
      return promise;
    },
    delay: () => playing ? 5000 : 1500,
    rescanDelay: 15_000,
  });
  tick(20_000);
  assert.equal(worker.getStatus().phase, 'off');
  assert.equal(attempts.length, 0);
  worker.setEnabled(true);
  tick(1499);
  assert.equal(attempts.length, 0);
  tick(1);
  assert.equal(attempts[0].candidate.identity, 'download');
  const releaseTrackSwitch = worker.pause();
  const releaseCrossfade = worker.pause();
  assert.equal(attempts[0].signal.aborted, true);
  assert.equal(worker.getStatus().phase, 'paused');
  attempts[0].complete();
  await Promise.resolve();
  releaseTrackSwitch();
  tick(30_000);
  assert.equal(attempts.length, 1);

  playing = true;
  releaseCrossfade();
  releaseCrossfade();
  tick(4999);
  assert.equal(attempts.length, 1);
  tick(1);
  assert.equal(attempts[1].candidate.identity, 'download');
  attempts[1].complete();
  await Promise.resolve();
  assert.equal(worker.getStatus().analyzed, 1);
  tick(4999);
  assert.equal(attempts.length, 2);
  tick(1);
  assert.equal(attempts[2].candidate.identity, 'cached');
  attempts[2].complete();
  await Promise.resolve();
  tick(5000);
  assert.deepEqual(worker.getStatus(), { phase: 'complete', total: 2, analyzed: 2, failed: 0 });
  candidates.push({ trackId: 'new', filePath: 'new', duration: 180, identity: 'new' });
  tick(15_000);
  assert.equal(attempts[3].candidate.identity, 'new');
  assert.equal(worker.setEnabled(false).phase, 'off');
  assert.equal(attempts[3].signal.aborted, true);
  attempts[3].complete();
  await Promise.resolve();
  tick(30_000);
  assert.equal(attempts.length, 4);
});

test('Smart DJ processes one uncached track per delay and isolates cache and decoder failures', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = async ms => { t.mock.timers.tick(ms); await Promise.resolve(); };
  const tracks = ['saved', 'bad-cache', 'broken', 'broken', 'good', 'good'];
  const calls = [];
  const worker = new SmartDjPreAnalyzer({
    *list() {
      for (const id of tracks) yield { trackId: id, identity: id, filePath: id, duration: 100 };
    },
    isAnalyzed: ({ trackId }) => {
      if (trackId === 'bad-cache') throw new Error('Unreadable entry');
      return trackId === 'saved';
    },
    analyze: async ({ trackId }) => {
      calls.push(trackId);
      if (trackId === 'broken') throw new Error('Decode failed');
      return true;
    },
    delay: () => 50,
  });
  worker.setEnabled(true);
  await tick(50);
  assert.deepEqual(calls, ['broken']);
  await tick(49);
  assert.deepEqual(calls, ['broken']);
  await tick(1);
  await tick(50);
  assert.deepEqual(calls, ['broken', 'good']);
  assert.deepEqual(worker.getStatus(), { phase: 'complete', total: 4, analyzed: 2, failed: 2 });
  worker.setEnabled(false);
});

test('manual pause survives audit release, drains aborted work and cancel clears pending tracks', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const attempts = [];
  const worker = new SmartDjPreAnalyzer({
    list: () => ['first', 'second'].map(id => ({ trackId: id, identity: id, filePath: id, duration: 10 })),
    isAnalyzed: () => false,
    analyze: ({ trackId }, signal) => {
      const job = Promise.withResolvers();
      attempts.push({ trackId, signal, ...job });
      return job.promise;
    },
    delay: () => 10,
  });
  worker.setEnabled(true);
  t.mock.timers.tick(10);
  const release = worker.pause();
  worker.setPaused(true);
  release();
  assert.equal(worker.getStatus().manuallyPaused, true);
  assert.ok(attempts[0].signal.aborted);
  worker.setPaused(false);
  t.mock.timers.tick(100);
  assert.equal(attempts.length, 1);
  attempts[0].resolve(true);
  await Promise.resolve();
  t.mock.timers.tick(10);
  assert.equal(attempts[1].trackId, 'first');
  worker.setEnabled(false);
  assert.ok(attempts[1].signal.aborted);
  attempts[1].resolve(true);
  await Promise.resolve();
  t.mock.timers.tick(100);
  assert.equal(attempts.length, 2);
  assert.equal(worker.getStatus().analyzed, 0);
});

test('Smart DJ yields during a long scan of cache hits', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let visited = 0;
  const worker = new SmartDjPreAnalyzer({
    *list() {
      for (let i = 0; i < 500; i++) {
        visited++;
        yield { trackId: String(i), identity: String(i), filePath: String(i), duration: 100 };
      }
    },
    isAnalyzed: () => true,
    analyze: () => assert.fail('Unexpected decode'),
    delay: () => 10,
  });
  worker.setEnabled(true);
  t.mock.timers.tick(10);
  assert.ok(visited > 0 && visited < 500);
  worker.setPaused(true);
  const paused = visited;
  t.mock.timers.tick(1000);
  assert.equal(visited, paused);
  worker.setPaused(false);
  t.mock.timers.tick(10);
  assert.ok(visited > paused);
  worker.setEnabled(false);
});
