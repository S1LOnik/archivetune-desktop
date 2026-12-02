import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { playerActions, registerPlayerEvents } from '../src/renderer/lib/player-controller';
import { usePlaybackProgress as progress, usePlayerStore as store, type Track } from '../src/renderer/store';
import type { AudioTrack, PlayerEnded, PlayerResult, PlayerStatus } from '../src/player-api';

const ok = { ok: true } as const;
const a: Track = { id: 'a', title: 'A', artist: 'Fixture', source: 'youtube', duration: 40, thumbnail: 'cover' };
const b: Track = { ...a, id: 'b', title: 'B' };
const c: Track = { ...a, id: 'c', title: 'C' };

function desktop() {
  const progresses = new Set<(status: PlayerStatus) => void>();
  const ends = new Set<(event: PlayerEnded) => void>();
  const plays: Array<[AudioTrack, number, number]> = [];
  const preloads: Array<{ requestId: number; track: AudioTrack } | null> = [];
  const scrobbles: object[] = [];
  const pauses: number[] = [];
  const stops: number[] = [];
  const api = {
    player: {
      play: async (track: AudioTrack, id: number, position = 0): Promise<PlayerResult> => {
        plays.push([track, id, position]);
        return ok;
      },
      prepare: async (_id: number, next: { track: AudioTrack; requestId: number } | null) => { preloads.push(next); return ok; },
      onProgress: (callback: (status: PlayerStatus) => void) => {
        progresses.add(callback);
        return () => { progresses.delete(callback); };
      },
      onEnded: (callback: (event: PlayerEnded) => void) => {
        ends.add(callback);
        return () => { ends.delete(callback); };
      },
      configure: async (_settings: object): Promise<PlayerResult> => ok,
      pause: async (id: number) => { pauses.push(id); return ok; },
      resume: async () => ok,
      downloadTrack: async () => ok,
      stop: async (id: number) => { stops.push(id); return ok; },
      seek: async (_id: number, _position: number): Promise<PlayerResult> => ({ ok: false, error: 'unseekable' }),
    },
    scrobble: {
      configure: async () => ok,
      updateNowPlaying: async () => ok,
      scrobble: async (track: object) => { scrobbles.push(track); return ok; },
    },
  };
  Object.assign(globalThis, { window: { electronAPI: api } });
  store.getState().setSleepTimer(null);
  store.getState().setQueue([a, b, c]);
  const unsubscribe = registerPlayerEvents(api);
  return {
    api, plays, preloads, scrobbles, pauses, stops, progresses, ends, unsubscribe,
    progress: (id: number, phase: PlayerStatus['phase'], position = 0, error?: string) => {
      for (const listener of progresses) listener({ requestId: id, phase, position, duration: 40, error });
    },
    end: (event: PlayerEnded) => { for (const listener of ends) listener(event); },
  };
}

test('stale failed invokes, progress, and EOF cannot mutate the latest queue selection', async (t) => {
  const d = desktop();
  t.after(d.unsubscribe);
  const play = d.api.player.play;
  let fail!: (reason: Error) => void;
  d.api.player.play = async (track, id, position) => {
    await play(track, id, position);
    if (track.id === 'a') return new Promise((_resolve, reject) => { fail = reject; });
    return ok;
  };
  const old = playerActions.playTrack(a);
  await playerActions.skipNext();
  await playerActions.skipNext();
  const oldId = d.plays[0][1];
  const newId = d.plays[2][1];
  d.progress(newId, 'playing', 4);
  d.progress(oldId, 'playing', 30);
  d.end({ requestId: oldId });
  fail(new Error('stale stream'));
  await old;
  assert.equal(store.getState().currentTrack?.id, 'c');
  assert.equal(progress.getState().position, 4);
  assert.equal(store.getState().playbackError, null);
  assert.equal(d.scrobbles.length, 0);
  assert.equal(Object.hasOwn(d.plays[0][0], 'thumbnail'), false);
});

test('native gapless promotion advances once, scrobbles the finished session and resets progress', async (t) => {
  const d = desktop();
  t.after(d.unsubscribe);
  await playerActions.playTrack(a);
  const id = d.plays[0][1];
  d.progress(id, 'playing', 39);
  const next = d.preloads.at(-1)!;
  assert.equal(next.track.id, 'b');
  d.progress(id, 'ended', 39);
  d.end({ requestId: id, nextRequestId: next.requestId });
  d.progress(next.requestId, 'playing', 0);
  assert.equal(d.plays.length, 1);
  assert.equal(store.getState().queueIndex, 1);
  assert.equal(store.getState().currentTrack?.id, 'b');
  assert.equal(progress.getState().position, 0);
  assert.equal(d.preloads.at(-1)?.track.id, 'c');
  assert.match(JSON.stringify(d.scrobbles), /"timestamp":[1-9]/);
});

test('end-of-track sleep clears prefetch and stops a native transition that has already started', async (t) => {
  const d = desktop();
  t.after(d.unsubscribe);
  await playerActions.playTrack(a);
  const id = d.plays[0][1];
  d.progress(id, 'playing');
  const nextId = d.preloads.at(-1)!.requestId;
  store.getState().setSleepTimer('track');
  await setImmediate();
  assert.equal(d.preloads.at(-1), null);
  d.progress(id, 'ended', 39);
  d.end({ requestId: id, nextRequestId: nextId });
  assert.deepEqual(d.stops, [nextId]);
  assert.equal(store.getState().queueIndex, 0);
  assert.equal(store.getState().isPlaying, false);
  assert.equal(store.getState().sleepTimer, null);
});

test('failed seeks and settings stay synchronized, and the play button can retry at the saved position', async (t) => {
  const d = desktop();
  t.after(d.unsubscribe);
  await playerActions.playTrack(a);
  const id = d.plays[0][1];
  d.progress(id, 'playing', 4);
  await playerActions.seek(25);
  assert.equal(progress.getState().position, 4);
  const volume = store.getState().volume;
  d.api.player.configure = async () => { throw new Error('bridge unavailable'); };
  await playerActions.changeVolume(0.1);
  assert.equal(store.getState().volume, volume);
  d.api.player.configure = async () => ok;
  await playerActions.changeVolume(0.2);
  assert.equal(store.getState().volume, 0.2);
  d.progress(id, 'error', 4, 'stream interrupted');
  assert.equal(store.getState().isPlaying, false);
  assert.equal(store.getState().playbackError, 'stream interrupted');
  await playerActions.resume();
  assert.equal(d.plays.at(-1)?.[2], 4);
});

test('rapid seeks collapse to the most recent target and drop queued work for a replaced track', async (t) => {
  const d = desktop();
  t.after(d.unsubscribe);
  await playerActions.playTrack(a);
  d.progress(d.plays[0][1], 'playing');
  const positions: number[] = [];
  let release!: () => void;
  d.api.player.seek = async (_id, position) => {
    positions.push(position);
    if (positions.length === 1 || positions.length === 3) await new Promise<void>((resolve) => { release = resolve; });
    return ok;
  };
  const first = playerActions.seek(1);
  await playerActions.seek(2);
  await playerActions.seek(3);
  release();
  await first;
  assert.deepEqual(positions, [1, 3]);
  const second = playerActions.seek(4);
  await playerActions.seek(5);
  await playerActions.skipNext();
  release();
  await second;
  assert.deepEqual(positions, [1, 3, 4]);
});

test('playback ticks only notify the progress store and queue edits still update prefetch', async (t) => {
  const d = desktop();
  t.after(d.unsubscribe);
  await playerActions.playTrack(a);
  const id = d.plays[0][1];
  d.progress(id, 'playing');
  await setImmediate();
  const state = store.getState();
  const positions: number[] = [];
  let playerUpdates = 0;
  t.after(progress.subscribe((value) => positions.push(value.position)));
  t.after(store.subscribe(() => playerUpdates++));
  d.progress(id, 'playing', 0.1);
  d.progress(id, 'playing', 0.1);
  d.progress(id, 'playing', 0.2);
  assert.deepEqual(positions, [0.1, 0.2]);
  assert.strictEqual(store.getState(), state);
  assert.equal(playerUpdates, 0);
  assert.equal(d.preloads.at(-1)?.track.id, 'b');

  state.reorderQueue(2, 1);
  await setImmediate();
  assert.equal(playerUpdates, 1);
  assert.strictEqual(store.getState().currentTrack, state.currentTrack);
  assert.equal(d.preloads.at(-1)?.track.id, 'c');
  assert.deepEqual(positions, [0.1, 0.2]);
});

test('the app owns one sleep countdown and removes listeners on unmount', async (t) => {
  const d = desktop();
  t.after(d.unsubscribe);
  assert.equal(d.progresses.size, 1);
  assert.equal(d.ends.size, 1);
  await playerActions.playTrack(a);
  const id = d.plays[0][1];
  d.progress(id, 'playing');
  store.setState({ sleepTimer: 1, sleepDeadline: Date.now() - 1 });
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.deepEqual(d.pauses, [id]);
  d.unsubscribe();
  assert.equal(d.progresses.size, 0);
  assert.equal(d.ends.size, 0);
});
