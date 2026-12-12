import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const { DownloadAuditBatch } = require('../dist/main/backgroundAudioAnalysis.js');
const {
  auditCategory,
  clampAuditConcurrency,
  formatAuditSummary,
  summarizeBatchAudit,
} = require('../dist/shared/downloadAudit.js');

function runner(paths, options) {
  return new DownloadAuditBatch({
    list: () => paths.map(filePath => ({ filePath })),
    identity: path => path,
    native: async () => null,
    audit: async () => null,
    save: () => {},
    ...options,
  });
}

test('Core batch reports retain input order and use Core Hi-Res thresholds and English counts', async () => {
  const reports = {
    hi: { verdict: 'TRUE_LOSSLESS', bitDepth: 24, sampleRate: 44100 },
    cd: { verdict: 'TRUE_LOSSLESS', bitDepth: 16, sampleRate: 48000 },
    up: { verdict: 'UPSCALED_LOSSY' },
    transcode: { verdict: 'SUSPECTED_TRANSCODE' },
    lossy: { verdict: 'HIGH_QUALITY_LOSSY' },
    broken: null,
  };
  const paths = Object.keys(reports).reverse();
  const calls = [];
  const fallback = [];
  const batch = runner(paths, {
    native: async (group, limit) => {
      calls.push([group, limit]);
      return group.map(path => reports[path]);
    },
    audit: async path => { fallback.push(path); return null; },
  });
  const result = await batch.auditDownloadsBatch(paths, 100);
  assert.deepEqual(calls, [[paths.slice(0, 4), 4], [paths.slice(4), 4]]);
  assert.deepEqual(fallback, ['broken']);
  assert.deepEqual(result.results.map(file => file.path), paths);
  assert.deepEqual(result.results.map(file => file.verdict), paths.map(path => reports[path]?.verdict ?? 'ERROR'));
  assert.deepEqual(result.summary, {
    genuineHiRes: 1, genuineCd: 1, upscaledLossy: 1, transcoded: 1, highQualityLossy: 1, errors: 1,
  });
  assert.equal(formatAuditSummary(result.summary),
    '1 Genuine Hi-Res · 1 Genuine CD · 1 Upscaled Lossy · 1 Transcoded · 1 High Quality Lossy · 1 Error');
  assert.equal(auditCategory({ verdict: 'VERIFIED_LOSSLESS', sampleRate: 96000 }), 'genuineHiRes');
  assert.equal(auditCategory({ verdict: 'SUSPECTED_FAKE' }), 'transcoded');
});

test('missing or throwing addon uses bounded fallback and isolates corrupt files and replacements', async () => {
  const paths = ['slow', 'bad', 'empty', 'changed', 'last'];
  let active = 0, peak = 0, changed = false;
  const batch = runner(paths, {
    identity: path => changed && path === 'changed' ? 'replacement' : path,
    native: async group => {
      if (group.includes('slow')) throw new Error('Batch unavailable');
      return null;
    },
    audit: async path => {
      peak = Math.max(peak, ++active);
      await delay(path === 'slow' ? 20 : 1);
      active--;
      if (path === 'bad') throw new Error('Decode failed');
      if (path === 'empty') return null;
      if (path === 'changed') changed = true;
      return { verdict: 'HIGH_QUALITY_LOSSY' };
    },
  });
  const result = await batch.auditDownloadsBatch(paths, 2);
  assert.equal(peak, 2);
  assert.deepEqual(result.results.map(file => file.verdict),
    ['HIGH_QUALITY_LOSSY', 'ERROR', 'ERROR', 'ERROR', 'HIGH_QUALITY_LOSSY']);
  assert.equal(result.summary.errors, 3);
  assert.equal(result.summary.highQualityLossy, 2);
  assert.match(formatAuditSummary(result.summary), /3 Errors$/);
});

test('empty library completes without native work and arbitrary paths are rejected', async t => {
  const native = t.mock.fn();
  const batch = runner([], { native });
  const result = await batch.auditDownloadsBatch([], 0);
  assert.deepEqual(result.results, []);
  assert.ok(Object.values(result.summary).every(count => count === 0));
  assert.deepEqual(result.batchSummary, {
    totalTracks: 0,
    authenticLossless: 0,
    upsampledOrTranscoded: 0,
    lossyOrDowngraded: 0,
    inconclusive: 0,
    failedCount: 0,
    genuineLosslessRatio: 0,
    minCutoffHz: null,
    maxCutoffHz: null,
    medianCutoffHz: null,
  });
  assert.equal(batch.getStatus().phase, 'completed');
  assert.throws(() => batch.auditDownloadsBatch(['/outside-library'], 2), /saved downloads/);
  assert.equal(native.mock.calls.length, 0);
});

test('summarizeBatchAudit handles empty, mixed verdicts, invalid cutoffs, and odd/even medians', () => {
  assert.deepEqual(summarizeBatchAudit([]), {
    totalTracks: 0,
    authenticLossless: 0,
    upsampledOrTranscoded: 0,
    lossyOrDowngraded: 0,
    inconclusive: 0,
    failedCount: 0,
    genuineLosslessRatio: 0,
    minCutoffHz: null,
    maxCutoffHz: null,
    medianCutoffHz: null,
  });

  const mixed = [
    { verdict: 'TRUE_LOSSLESS', cutoffHz: 21500 },
    { verdict: 'VERIFIED_LOSSLESS', cutoffHz: 20000 },
    { verdict: 'UPSCALED_LOSSY', cutoffHz: 16000 },
    { verdict: 'SUSPECTED_TRANSCODE', cutoffHz: 15500 },
    { verdict: 'SUSPECTED_FAKE', cutoffHz: -0 },
    { verdict: 'HIGH_QUALITY_LOSSY', cutoffHz: 18500 },
    { verdict: 'UNKNOWN', cutoffHz: Number.NaN },
    { verdict: 'ERROR', error: 'missing file', cutoffHz: 99999 },
    null,
  ];
  const evenMedian = summarizeBatchAudit(mixed);
  assert.deepEqual(evenMedian, {
    totalTracks: 9,
    authenticLossless: 2,
    upsampledOrTranscoded: 3,
    lossyOrDowngraded: 1,
    inconclusive: 1,
    failedCount: 2,
    genuineLosslessRatio: 2 / 9,
    minCutoffHz: 0,
    maxCutoffHz: 21500,
    // Sorted valid cutoffs: [0, 15500, 16000, 18500, 20000, 21500] -> avg(16000, 18500) = 17250
    medianCutoffHz: 17250,
  });

  // Permutation invariance and odd median cutoff check
  const permutedOdd = summarizeBatchAudit([
    { verdict: 'HIGH_QUALITY_LOSSY', cutoffHz: 16000 },
    { verdict: 'TRUE_LOSSLESS', cutoffHz: 22000 },
    { verdict: 'UPSCALED_LOSSY', cutoffHz: 19000 },
    { verdict: 'UNKNOWN', cutoffHz: Number.POSITIVE_INFINITY },
    { verdict: 'SUSPECTED_FAKE', cutoffHz: -5 },
  ]);
  assert.equal(permutedOdd.minCutoffHz, 16000);
  assert.equal(permutedOdd.maxCutoffHz, 22000);
  assert.equal(permutedOdd.medianCutoffHz, 19000);
  assert.equal(permutedOdd.inconclusive, 1);
  assert.equal(permutedOdd.authenticLossless, 1);
  assert.equal(permutedOdd.upsampledOrTranscoded, 2);
});

test('bounded concurrency clamps to 2..4 and never exceeds limit in fallback scans', async () => {
  assert.equal(clampAuditConcurrency(undefined), 2);
  assert.equal(clampAuditConcurrency(Number.NaN), 2);
  assert.equal(clampAuditConcurrency(1), 2);
  assert.equal(clampAuditConcurrency(0), 2);
  assert.equal(clampAuditConcurrency(3), 3);
  assert.equal(clampAuditConcurrency(99), 4);

  const paths = ['a', 'b', 'c', 'd', 'e', 'f'];
  let active = 0;
  let peak = 0;
  const nativeLimits = [];
  const batch = runner(paths, {
    native: async (group, limit) => {
      nativeLimits.push([group.length, limit]);
      return null;
    },
    audit: async path => {
      active++;
      peak = Math.max(peak, active);
      await delay(5);
      active--;
      return { verdict: 'VERIFIED_LOSSLESS', sampleRate: 44100, cutoffHz: path === 'a' ? 20000 : 21000 };
    },
  });

  const lowClamp = await batch.auditDownloadsBatch(paths, 1);
  assert.equal(peak, 2);
  assert.deepEqual(nativeLimits, [[2, 2], [2, 2], [2, 2]]);
  assert.equal(lowClamp.batchSummary.authenticLossless, 6);
  assert.equal(lowClamp.batchSummary.genuineLosslessRatio, 1);
  assert.equal(lowClamp.batchSummary.minCutoffHz, 20000);
  assert.equal(lowClamp.batchSummary.maxCutoffHz, 21000);
  assert.equal(lowClamp.batchSummary.medianCutoffHz, 21000);
});

test('cached verdicts reuse metadata without rescanning unless identity changes or force is enabled', async () => {
  const audited = [];
  const detailUpdates = [];
  const entries = [
    {
      filePath: 'cached-lossless.flac',
      acousticVerdict: 'TRUE_LOSSLESS',
      acousticCutoffHz: 21800,
      acousticSampleRate: 96000,
      acousticBitDepth: 24,
      acousticIdentity: 'sig-1',
    },
    {
      filePath: 'stale-cache.flac',
      acousticVerdict: 'VERIFIED_LOSSLESS',
      acousticCutoffHz: 19500,
      acousticSampleRate: 44100,
      acousticIdentity: 'old-sig',
    },
    {
      filePath: 'uncached-unknown.flac',
    },
  ];
  const identities = {
    'cached-lossless.flac': 'sig-1',
    'stale-cache.flac': 'new-sig',
    'uncached-unknown.flac': 'sig-3',
  };

  const batch = new DownloadAuditBatch({
    list: () => entries,
    identity: path => identities[path],
    native: async () => null,
    audit: async path => {
      audited.push(path);
      if (path === 'stale-cache.flac') {
        return { verdict: 'UPSCALED_LOSSY', sampleRate: 44100, cutoffHz: 16000 };
      }
      return { verdict: 'UNKNOWN', sampleRate: 44100, cutoffHz: 14000 };
    },
    save: () => {},
    saveDetails: updates => {
      for (const [entry, info] of updates) detailUpdates.push([entry.filePath, info.verdict, info.identity]);
    },
  });

  const cachedRun = await batch.auditDownloadsBatch(entries.map(e => e.filePath), 3);
  assert.deepEqual(audited, ['stale-cache.flac', 'uncached-unknown.flac']);
  assert.equal(cachedRun.results[0].cached, true);
  assert.equal(cachedRun.results[0].verdict, 'TRUE_LOSSLESS');
  assert.equal(cachedRun.results[0].category, 'genuineHiRes');
  assert.equal(cachedRun.results[1].verdict, 'UPSCALED_LOSSY');
  assert.equal(cachedRun.results[2].verdict, 'UNKNOWN');
  assert.deepEqual(detailUpdates, [['stale-cache.flac', 'UPSCALED_LOSSY', 'new-sig']]);
  assert.deepEqual(cachedRun.batchSummary, {
    totalTracks: 3,
    authenticLossless: 1,
    upsampledOrTranscoded: 1,
    lossyOrDowngraded: 0,
    inconclusive: 1,
    failedCount: 0,
    genuineLosslessRatio: 1 / 3,
    minCutoffHz: 14000,
    maxCutoffHz: 21800,
    medianCutoffHz: 16000,
  });

  audited.length = 0;
  const forcedRun = await batch.auditDownloadsBatch(entries.map(e => e.filePath), 3, { force: true });
  assert.deepEqual(audited, ['cached-lossless.flac', 'stale-cache.flac', 'uncached-unknown.flac']);
  assert.equal(forcedRun.results.every(file => !file.cached), true);
});
