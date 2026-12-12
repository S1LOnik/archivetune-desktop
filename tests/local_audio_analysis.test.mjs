import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { DownloadAuditBatch, SmartDjPreAnalyzer } = require('../dist/main/backgroundAudioAnalysis.js');
const { downloadVerdict, acousticAuditFilters, matchesAcousticAuditFilter } = require('../dist/shared/acousticAudit.js');

test('download filters cover verified, suspected, lossy and unscanned results', () => {
  const verdicts = [
    'TRUE_LOSSLESS', 'VERIFIED_LOSSLESS', 'UPSCALED_LOSSY', 'SUSPECTED_FAKE', 'SUSPECTED_TRANSCODE',
    'HIGH_QUALITY_LOSSY', 'UNKNOWN', undefined,
  ];
  const labels = verdicts.map(verdict => verdict && downloadVerdict({ verdict, sampleRate: 44100, bitDepth: 16 }));
  assert.deepEqual(acousticAuditFilters, ['All', 'Verified Lossless', 'Fake / Downgraded']);
  const matching = acousticAuditFilters.map(filter => verdicts.filter((_, i) => matchesAcousticAuditFilter(filter, labels[i])));
  assert.deepEqual(matching, [verdicts, verdicts.slice(0, 2), verdicts.slice(2, 5)]);
  assert.equal(labels[5], 'Lossy');
  assert.equal(labels[4], 'Downgraded');
  const flac = { verdict: 'TRUE_LOSSLESS', sampleRate: 96000, bitDepth: 24, codec: 'flac' };
  assert.equal(downloadVerdict({ ...flac, cutoffHz: 35000 }), 'Authentic Hi-Res');
  assert.equal(downloadVerdict({ ...flac, cutoffHz: 21800 }), 'Upsampled or Fake FLAC');
  assert.equal(downloadVerdict({ ...flac, declaredLossless: false }), 'Lossy');
});

test('batch yields after each track and cancellation interrupts the delay', async () => {
  const calls = [];
  const batch = new DownloadAuditBatch({
    list: () => [1, 2],
    delay: () => 60000,
    audit: async id => { calls.push(id); return 'TRUE_LOSSLESS'; },
    save: () => true,
  });
  batch.start();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(batch.getStatus().scanned, 1);
  batch.cancel();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, [1]);
  assert.equal(batch.getStatus().phase, 'cancelled');
});

test('idle queue defers library work during playback and skips cached tracks on resume', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const calls = [];
  let playing = true;
  const worker = new SmartDjPreAnalyzer({
    list: () => [{ identity: 'cached' }, { identity: 'new' }],
    isAnalyzed: entry => entry.identity === 'cached',
    busy: () => playing,
    delay: () => 100,
    analyze: async entry => { calls.push(entry.identity); return true; },
  });
  worker.setEnabled(true);
  t.mock.timers.tick(100);
  assert.equal(worker.getStatus().phase, 'paused');
  playing = false;
  t.mock.timers.tick(99);
  assert.deepEqual(calls, []);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.deepEqual(calls, ['new']);
  assert.equal(worker.getStatus().analyzed, 2);
  worker.setEnabled(false);
});

test('cancelling an audit retains completed verdicts, discards late results, and allows a new scan', async (t) => {
  const saved = new Map();
  const pause = t.mock.fn();
  const attempts = [];
  const batch = new DownloadAuditBatch({
    list: () => ['first', 'second', 'third'],
    audit: (entry, signal) => {
      const { promise, resolve } = Promise.withResolvers();
      attempts.push({ entry, signal, resolve });
      return promise;
    },
    save: (entry, verdict) => {
      saved.set(entry, verdict);
      return true;
    },
    pauseOtherAnalysis: () => pause,
  });
  assert.deepEqual(batch.start(), { phase: 'running', total: 3, scanned: 0, failed: 0 });
  assert.equal(batch.start().phase, 'running');
  assert.equal(attempts.length, 1);
  attempts[0].resolve('VERIFIED_LOSSLESS');
  await Promise.resolve();
  assert.equal(attempts[1].entry, 'second');
  assert.deepEqual(batch.cancel(), { phase: 'cancelled', total: 3, scanned: 1, failed: 0 });
  assert.equal(attempts[1].signal.aborted, true);
  attempts[1].resolve('HIGH_QUALITY_LOSSY');
  await Promise.resolve();
  assert.equal(attempts.length, 2);
  assert.deepEqual([...saved], [['first', 'VERIFIED_LOSSLESS']]);
  assert.equal(pause.mock.calls.length, 1);

  assert.equal(batch.start().phase, 'running');
  attempts[2].resolve('VERIFIED_LOSSLESS');
  await Promise.resolve();
  attempts[3].resolve(undefined);
  await Promise.resolve();
  attempts[4].resolve('SUSPECTED_TRANSCODE');
  await Promise.resolve();
  assert.deepEqual(batch.getStatus(), { phase: 'completed', total: 3, scanned: 3, failed: 1 });
  assert.deepEqual([...saved], [['first', 'VERIFIED_LOSSLESS'], ['third', 'SUSPECTED_TRANSCODE']]);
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
