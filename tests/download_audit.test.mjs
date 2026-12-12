import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const { DownloadAuditBatch } = require('../dist/main/backgroundAudioAnalysis.js');
const { auditCategory, formatAuditSummary } = require('../dist/shared/downloadAudit.js');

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
  assert.equal(batch.getStatus().phase, 'completed');
  assert.throws(() => batch.auditDownloadsBatch(['/outside-library'], 2), /saved downloads/);
  assert.equal(native.mock.calls.length, 0);
});
