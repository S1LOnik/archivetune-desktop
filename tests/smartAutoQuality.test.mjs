import Module, { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import test from 'node:test';
import { initialQuality, qualityStatus, rankAudio, SmartAutoQuality } from '../dist/shared/smartAutoQuality.js';

const sample = (state, now, kbps, buffering = false, stream = 'a') =>
  SmartAutoQuality(state, { now, stream, bytesPerSecond: kbps * 125, buffering });

test('converts bytes per second to kbps and smooths independent one-second windows', () => {
  const first = sample(Object.freeze({ ...initialQuality }), 0, 4000);
  assert.equal(first.kbps, 4000);
  assert.equal(sample(first, 250, 1).kbps, 4000);
  assert.equal(sample(first, 1000, 2000).kbps, 3500);
  assert.equal(first.kbps, 4000);
  assert.equal(sample(first, 31000, 100).kbps, 100);
});

test('idle cache and invalid readings cannot create a downgrade or an upgrade', () => {
  const state = sample(initialQuality, 0, 90);
  for (const speed of [0, -10, NaN, Infinity, undefined]) {
    assert.deepEqual(sample(state, 50000, speed), state);
  }
});

test('each rebuffer edge downgrades immediately, including on a new stream', () => {
  const stalled = sample(initialQuality, 0, 8000, true);
  assert.equal(stalled.tier, 'standard');
  const held = sample(stalled, 250, 0, true);
  assert.equal(held.stalls, 1);
  assert.equal(held.tier, 'standard');
  assert.equal(sample(held, 500, 0, true, 'b').stalls, 2);
  const second = sample(sample(held, 500, 0), 750, 0, true);
  assert.equal(second.tier, 'low');
  assert.equal(second.stalls, 2);
});

test('bandwidth oscillating around downgrade thresholds does not cause ping-pong', () => {
  for (const [speed, tier] of [[1790, 'standard'], [210, 'low']]) {
    let state = initialQuality;
    for (let i = 0; i < 120; i++) {
      state = sample(state, i * 1000, speed + i % 2 * 40);
      assert.equal(state.tier, tier);
    }
  }
});

test('recovery requires sustained headroom and proceeds one tier per cooldown', () => {
  let state = sample(initialQuality, 0, 100);
  for (let i = 1; i <= 60; i++) {
    state = sample(state, i * 1000, 6000);
    assert.equal(state.tier, i < 30 ? 'low' : i < 60 ? 'standard' : 'high');
  }
});

test('a late dip resets the stable period even when the stall cooldown expires', () => {
  let state = sample(initialQuality, 0, 6000, true);
  for (let i = 1; i <= 56; i++) {
    state = sample(state, i * 1000, i === 40 ? 1000 : 6000);
    assert.equal(state.tier, i < 56 ? 'standard' : 'high');
  }
});

test('a stall holds the lower tier for 45 seconds despite strong samples', () => {
  let state = sample(initialQuality, 0, 6000, true);
  for (let i = 1; i <= 45; i++) {
    state = sample(state, i * 1000, 6000);
    assert.equal(state.tier, i < 45 ? 'standard' : 'high');
  }
});

test('manual and max override adaptation without resetting measurements', () => {
  const state = sample(initialQuality, 0, 100);
  for (const mode of ['manual', 'max']) {
    assert.equal(qualityStatus(state, mode).tier, mode);
    assert.equal(qualityStatus(state, mode).kbps, 100);
  }
  assert.equal(qualityStatus(state, 'auto').tier, 'low');
});

test('format ranking respects caps, uses the smallest fallback and keeps input intact', () => {
  const rates = [320, 64, 128, 48, 160];
  assert.deepEqual(rankAudio(rates, 'low', Number), [64, 48]);
  assert.deepEqual(rankAudio(rates, 'standard', Number), [160, 128, 64, 48]);
  assert.equal(rankAudio(rates, 'high', Number)[0], 320);
  assert.deepEqual(rankAudio([160, 128], 'low', Number), [128, 160]);
  assert.deepEqual(rates, [320, 64, 128, 48, 160]);
});

test('resolver isolates prefetch tiers and preserves manual, forced and download choices', async t => {
  const require = createRequire(import.meta.url);
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { on() {}, getPath: () => process.cwd() }, ipcMain: { handle() {} } };
    return load.call(this, name, ...args);
  });
  const db = require('../dist/main/db.js');
  const { resolveUniversalStream } = require('../dist/main/providers.js');
  const { observeStream } = require('../dist/main/streamQuality.js');
  const { getWarmedStreamCache } = require('../dist/main/warmedStreamCache.js');
  const yt = require('../dist/main/ytmusic.js');
  const settings = {
    preferredAudioSource: 'youtube', audioQualityMode: 'auto', enabledSources: {},
    tidalQuality: 'LOSSLESS', sourceOrder: [], autoUpgradeLossless: false,
  };
  t.mock.method(db, 'getDb', () => ({ settings, likedSongs: [] }));
  t.mock.method(yt, 'ytmusicGetStreamUrl', async (_id, _signal, tier) => 'https://example.invalid/' + tier);
  const track = { source: 'youtube', id: 'abcdefghijk', artist: 'Artist', title: 'Title', duration: 180 };
  const high = await resolveUniversalStream(track, undefined, [], { priority: 'prebuffer' });
  assert.equal(high.qualityTier, 'high');
  getWarmedStreamCache().set(track, high);
  observeStream('a', true);
  assert.equal((await resolveUniversalStream(track)).qualityTier, 'standard');
  assert.equal((await resolveUniversalStream(track, 'youtube')).qualityTier, 'manual');
  assert.equal((await resolveUniversalStream(track, undefined, [], { priority: 'download' })).qualityTier, 'manual');
  settings.audioQualityMode = 'max';
  assert.equal((await resolveUniversalStream(track)).qualityTier, 'max');
  settings.audioQualityMode = 'manual';
  assert.equal((await resolveUniversalStream(track)).streamUrl, 'https://example.invalid/manual');
  assert.equal(settings.tidalQuality, 'LOSSLESS');
});
