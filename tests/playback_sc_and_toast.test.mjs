import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  isSoundCloudTrackId,
  soundCloudTrackId,
} = require('../dist/shared/soundcloudTrackId.js');
const { upsertToast } = require('../dist/shared/toastDedupe.js');

test('SoundCloud track ID normalization handles URNs and distinguishes non-track IDs', () => {
  assert.equal(soundCloudTrackId('soundcloud:tracks:2419552194'), '2419552194');
  assert.equal(soundCloudTrackId('soundcloud:track:2419552194'), '2419552194');
  assert.equal(soundCloudTrackId('soundcloud:2419552194'), '2419552194');
  assert.equal(soundCloudTrackId('2419552194'), '2419552194');

  assert.equal(isSoundCloudTrackId('soundcloud:tracks:2419552194'), true);
  assert.equal(isSoundCloudTrackId('soundcloud:2419552194'), true);
  assert.equal(isSoundCloudTrackId('soundcloud:playlist:12345'), false);
  assert.equal(isSoundCloudTrackId('soundcloud:genres:electronic'), false);
  assert.equal(isSoundCloudTrackId('youtube:dQw4w9WgXcQ'), false);
  assert.equal(isSoundCloudTrackId(null), false);
});

test('upsertToast deduplicates identical error toasts within dedupe window', () => {
  const errMsg = 'Playback error: Could not play track from available sources.';
  const r1 = upsertToast([], { id: 't1', message: errMsg, kind: 'error', timestamp: 1000 });
  assert.equal(r1.toasts.length, 1);
  assert.equal(r1.activeId, 't1');

  // Two rapid duplicate failures collapse onto the existing toast and refresh its timestamp
  const r2 = upsertToast(r1.toasts, { id: 't2', message: errMsg, kind: 'error', timestamp: 1200 });
  const r3 = upsertToast(r2.toasts, { id: 't3', message: errMsg, kind: 'error', timestamp: 1400 });
  assert.equal(r3.toasts.length, 1);
  assert.equal(r3.activeId, 't1');
  assert.equal(r3.replacedId, 't1');
  assert.equal(r3.toasts[0].timestamp, 1400);

  // Distinct message or kind stacks normally
  const r4 = upsertToast(r3.toasts, { id: 't4', message: 'Different error', kind: 'error', timestamp: 1500 });
  const r5 = upsertToast(r4.toasts, { id: 't5', message: errMsg, kind: 'info', timestamp: 1600 });
  assert.equal(r5.toasts.length, 3);

  // Same message after dedupeWindowMs (default 5000ms) creates a new toast, capped at maxToasts
  const r6 = upsertToast(r5.toasts, { id: 't6', message: errMsg, kind: 'error', timestamp: 7000 });
  assert.equal(r6.toasts.length, 4);
  assert.equal(r6.activeId, 't6');
});
