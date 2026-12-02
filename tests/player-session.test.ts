import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextQueueIndex, usePlayerStore as store, type Track } from '../src/renderer/store';
import { readPlayerSession, writePlayerSession } from '../src/renderer/store/player-session';

const song = (id: string, thumbnail?: string): Track => ({ id, title: id, artist: 'Fixture', source: 'youtube', duration: 35, thumbnail });

test('queue edits preserve the playing occurrence, including duplicate songs', () => {
  const songA = song('a');
  store.getState().setQueue([songA, song('b'), songA, song('c')], 2);
  const selected = store.getState().queue[2];
  store.getState().reorderQueue(2, 1);
  assert.strictEqual(store.getState().queue[store.getState().queueIndex], selected);
  store.getState().toggleShuffle();
  const firstCopy = store.getState().queue.findIndex((entry) => entry.id === 'a' && entry !== selected);
  store.getState().removeFromQueue(firstCopy);
  store.getState().toggleShuffle();
  assert.deepEqual(store.getState().queue.map(({ id }) => id), ['a', 'b', 'c']);
  assert.strictEqual(store.getState().queue[0], selected);
  store.getState().removeFromQueue(0);
  assert.equal(store.getState().queueDetached, true);
  assert.equal(nextQueueIndex(store.getState(), true), 0);
  store.getState().selectQueueIndex(1);
  assert.equal(nextQueueIndex(store.getState(), true), -1);
  store.getState().clearQueue();
  assert.equal(nextQueueIndex(store.getState(), true), -1);
});

test('one shuffled order is traversed without reselecting a track, with separate manual repeat semantics', () => {
  store.getState().setQueue([song('a'), song('b'), song('c')], 1);
  store.getState().toggleShuffle();
  const state = store.getState();
  assert.equal(state.queue[0].id, 'b');
  assert.equal(nextQueueIndex(state, true), 1);
  store.getState().setRepeat('one');
  assert.equal(nextQueueIndex(store.getState(), true), 0);
  assert.equal(nextQueueIndex(store.getState(), false), 1);
  store.getState().selectQueueIndex(2);
  store.getState().setRepeat('all');
  assert.equal(nextQueueIndex(store.getState(), true), 0);
  store.getState().toggleShuffle();
});

test('session restore preserves artwork, settings, and original ordering without reviving playback', () => {
  const cover = 'https://example.test/cover.png';
  store.getState().setQueue([song('a'), song('same', cover), song('same')], 1);
  store.getState().toggleShuffle();
  store.setState({ currentTrack: store.getState().queue[0], volume: 0.41, speed: 1.5, normalization: true, isPlaying: true });
  let data = '';
  writePlayerSession({ setItem: (_key, value) => { data = value; } }, store.getState());
  const restored = readPlayerSession({ getItem: () => data });
  assert.equal(restored.currentTrack?.thumbnail, cover);
  assert.equal(restored.queue?.[0].thumbnail, cover);
  assert.deepEqual(restored.originalQueue?.map(({ id, thumbnail }) => [id, thumbnail]), [['a', undefined], ['same', cover], ['same', undefined]]);
  assert.strictEqual(restored.originalQueue?.[1], restored.queue?.[0]);
  assert.equal(restored.volume, 0.41);
  assert.equal(restored.speed, 1.5);
  assert.equal(restored.normalization, true);
  assert.equal(Object.hasOwn(restored, 'isPlaying'), false);
});

test('corrupt entries and unavailable storage are recoverable without losing valid queue entries', () => {
  assert.deepEqual(readPlayerSession({ getItem: () => '{' }), {});
  assert.deepEqual(readPlayerSession({ getItem: () => { throw new Error('disabled'); } }), {});
  assert.doesNotThrow(() => writePlayerSession({ setItem: () => { throw new Error('quota'); } }, store.getState()));
  const restored = readPlayerSession({ getItem: () => JSON.stringify({
    queue: [song('a'), null, song('b')], queueIndex: 1, originalOrder: [2, 2, '0', 17], speed: 900,
  }) });
  assert.deepEqual(restored.queue?.map(({ id }) => id), ['a', 'b']);
  assert.deepEqual(restored.originalQueue?.map(({ id }) => id), ['b', 'a']);
  assert.equal(restored.queueIndex, 0);
  assert.equal(restored.queueDetached, true);
  assert.equal(restored.speed, 1);
});
