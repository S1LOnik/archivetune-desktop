import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activeLyricIndex } from '../src/renderer/lib/synced-lyrics';

test('the active lyric changes at line boundaries in both playback directions', () => {
  const lines = [{ time: 1 }, { time: 2 }, { time: 2 }, { time: 5 }];
  assert.equal(activeLyricIndex([], 10), -1);
  assert.equal(activeLyricIndex(lines, 0.75), -1);
  assert.equal(activeLyricIndex(lines, 1), 0);
  assert.equal(activeLyricIndex(lines, 1.99), 0);
  assert.equal(activeLyricIndex(lines, 2), 2);
  assert.equal(activeLyricIndex(lines, 10), 3);
  assert.equal(activeLyricIndex(lines, 2.5), 2);
});
