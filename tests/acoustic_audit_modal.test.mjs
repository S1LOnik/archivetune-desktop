import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { formatAcousticAuditViewModel } = require('../dist/shared/acousticAudit.js');

test('formatAcousticAuditViewModel handles AcousticAuditReport from main process without codec/summary', () => {
  const report = {
    verdict: 'TRUE_LOSSLESS',
    cutoffHz: 21450,
    rollOffHz: 20100,
    nyquistHz: 22050,
    sampleRate: 44100,
    highBandEnergyRatio: 0.00042,
    isTrueLossless: true,
  };

  const view = formatAcousticAuditViewModel(report);
  assert.ok(view);
  assert.equal(view.verdictLabel, 'TRUE LOSSLESS');
  assert.equal(view.tone, 'lossless');
  assert.match(view.codecOrStreamValue, /True Lossless/);
  assert.match(view.sampleRateValue, /44\.1 kHz/);
  assert.match(view.sampleRateValue, /22\.1 kHz/);
  assert.equal(view.cutoffValue, '21.45 kHz');
  assert.match(view.rollOffValue, /20\.1 kHz/);
  assert.ok(view.summary.length > 0);
});

test('formatAcousticAuditViewModel handles UPSCALED_LOSSY and SUSPECTED_FAKE verdicts safely', () => {
  const lossy = formatAcousticAuditViewModel({
    verdict: 'UPSCALED_LOSSY',
    cutoffHz: 17500,
    rollOffHz: 16200,
    nyquistHz: 22050,
    sampleRate: 44100,
    highBandEnergyRatio: 0,
    isTrueLossless: false,
  });
  assert.equal(lossy.verdictLabel, 'UPSCALED LOSSY');
  assert.equal(lossy.tone, 'warning');
  assert.match(lossy.codecOrStreamValue, /Lossy Cutoff/);

  const fake = formatAcousticAuditViewModel({
    verdict: 'SUSPECTED_FAKE',
    cutoffHz: 15800,
    rollOffHz: 14900,
    nyquistHz: 22050,
    sampleRate: 44100,
    highBandEnergyRatio: 0,
    isTrueLossless: false,
  });
  assert.equal(fake.verdictLabel, 'SUSPECTED FAKE');
  assert.equal(fake.tone, 'warning');
  assert.match(fake.codecOrStreamValue, /Suspected Transcode/);
});

test('formatAcousticAuditViewModel shows native codec, container, and available metrics', () => {
  const view = formatAcousticAuditViewModel({
    verdict: 'HIGH_QUALITY_LOSSY', codec: 'Opus', container: 'Ogg', declaredLossless: false,
    cutoffHz: 20000, rollOffHz: 20000, nyquistHz: 24000, sampleRate: 48000,
    bitDepth: 0, bitrateKbps: 192, summary: 'OPUS / OGG',
  });
  assert.equal(view.verdictLabel, 'HIGH QUALITY LOSSY');
  assert.equal(view.codecOrStreamValue, 'OPUS (Lossy) / OGG');
  assert.equal(view.sampleRateValue, '48.0 kHz • Nyquist 24.0 kHz');
  assert.equal(view.rollOffValue, '192 kbps • 20.0 kHz');
  assert.equal(view.summary, 'OPUS / OGG');
});

test('formatAcousticAuditViewModel handles legacy codec payloads and malformed inputs without throwing', () => {
  const legacy = formatAcousticAuditViewModel({
    codec: 'flac',
    declaredLossless: true,
    sampleRate: 96000,
    bitDepth: 24,
    bitrateKbps: 2800,
    cutoffHz: 38000,
    rollOffHz: 34000,
    verdict: 'VERIFIED_LOSSLESS',
    summary: 'Verified 24-bit studio master',
  });
  assert.equal(legacy.tone, 'lossless');
  assert.equal(legacy.codecOrStreamValue, 'FLAC (Lossless)');
  assert.equal(legacy.sampleRateValue, '96.0 kHz • 24-bit');
  assert.equal(legacy.rollOffValue, '2800 kbps • 34.0 kHz');
  assert.equal(legacy.summary, 'Verified 24-bit studio master');

  assert.equal(formatAcousticAuditViewModel(null), null);
  assert.equal(formatAcousticAuditViewModel(undefined), null);

  const partial = formatAcousticAuditViewModel({
    cutoffHz: Number.NaN,
    rollOffHz: undefined,
  });
  assert.ok(partial);
  assert.equal(partial.verdictLabel, 'UNKNOWN');
  assert.equal(partial.cutoffValue, '—');
  assert.equal(partial.rollOffValue, '—');
});

test('AcousticAuditModal delegates formatting to formatAcousticAuditViewModel and avoids unsafe codec access', () => {
  const modalPath = path.resolve('src/renderer/components/AcousticAuditModal.tsx');
  const source = fs.readFileSync(modalPath, 'utf8');
  assert.match(source, /formatAcousticAuditViewModel/);
  assert.doesNotMatch(source, /result\.codec\.toUpperCase/);
  assert.doesNotMatch(source, /result\.verdict\.replace/);
});
