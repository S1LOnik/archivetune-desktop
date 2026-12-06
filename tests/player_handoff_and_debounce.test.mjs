import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  shouldEmitPlayerEnded,
  computeHandoffStartPositionSec,
  createTrailingDebounce,
} = require('../dist/shared/playerHelpers.js');

test('shouldEmitPlayerEnded ignores loadfile replace (reason: stop) and only emits on eof', () => {
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'stop' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'redirect' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'quit' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'error' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'file-loaded' }), false);
  assert.equal(shouldEmitPlayerEnded(null), false);

  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'eof' }), true);
});

test('computeHandoffStartPositionSec compensates yt-dlp resolution lag', () => {
  const baseSnap = {
    deviceId: 'android-1',
    deviceName: 'Phone',
    platform: 'android',
    isActive: true,
    currentTrack: {
      id: 't1',
      title: 'Track',
      artist: 'Artist',
      durationMs: 180_000,
      source: 'youtube',
    },
    positionMs: 40_000,
    updatedAtMs: 1_000_000,
    isPlaying: true,
    queue: [],
    currentIndex: 0,
    volume: 0.8,
    repeatMode: 'off',
    shuffle: false,
  };

  // Suppose yt-dlp stream resolution took 2400ms after snapshot.updatedAtMs
  const startSec = computeHandoffStartPositionSec(baseSnap, 1_002_400, 0);
  assert.equal(startSec, 42.4);

  // Clamps to track duration
  const clampedSec = computeHandoffStartPositionSec(baseSnap, 1_300_000, 0);
  assert.equal(clampedSec, 180);

  // When paused, does not advance position with wall clock
  const pausedSnap = { ...baseSnap, isPlaying: false };
  assert.equal(computeHandoffStartPositionSec(pausedSnap, 1_005_000, 0), 40);

  // Respects clock offset between devices
  assert.equal(computeHandoffStartPositionSec(baseSnap, 1_002_000, 500), 42.5);
});

test('createTrailingDebounce coalesces rapid volume/seek slider drags', async () => {
  const calls = [];
  const debounced = createTrailingDebounce(40, (val) => {
    calls.push(val);
  });

  debounced.call(0.1);
  debounced.call(0.3);
  debounced.call(0.65);
  assert.equal(calls.length, 0);

  await new Promise((r) => setTimeout(r, 70));
  assert.deepEqual(calls, [0.65]);

  // Flush dispatches immediately
  debounced.call(0.8);
  debounced.flush();
  assert.deepEqual(calls, [0.65, 0.8]);

  // Cancel drops pending call
  debounced.call(0.2);
  debounced.cancel();
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(calls, [0.65, 0.8]);
});
