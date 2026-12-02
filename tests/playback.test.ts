import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { resolve } from 'node:path';
import type { AudioTrack, PlayerEnded, PlayerStatus } from '../src/player-api';
import { startMpv, type MpvCommand, type MpvConnection, type MpvEvent } from '../src/main/mpv';
import { Playback } from '../src/main/playback';

function deferred<T>() {
  let complete!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { complete = resolve; });
  return { promise, complete };
}

function track(id: string, source: AudioTrack['source'] = 'local'): AudioTrack {
  return { id, source, title: id, artist: 'Fixture', duration: 40, path: resolve(id + ' # %.wav') };
}

function harness(lookup = async (item: AudioTrack, _signal: AbortSignal) => item.path!) {
  const statuses: PlayerStatus[] = [];
  const ended: PlayerEnded[] = [];
  const commands: MpvCommand[] = [];
  let receive!: (event: MpvEvent) => void;
  let disconnect!: (error: Error) => void;
  let lastEntry = 0;
  let starts = 0;
  let closes = 0;
  let legacy = false;
  const ready = deferred<void>();
  ready.complete();
  const hooks: { command?: (command: MpvCommand, entry: number) => void } = {};
  const playback = new Playback(lookup, (status) => statuses.push(status), (event) => ended.push(event),
    (onEvent, onDisconnect): MpvConnection => {
      starts++;
      receive = onEvent;
      disconnect = onDisconnect;
      return {
        ready: ready.promise,
        close: () => { closes++; },
        command: async (command) => {
          commands.push(command);
          if (command[0] === 'loadfile') {
            lastEntry++;
            hooks.command?.(command, lastEntry);
            return legacy ? undefined : { playlist_entry_id: lastEntry };
          }
          hooks.command?.(command, lastEntry);
          if (command[1] === 'playlist') return [{ id: lastEntry }];
        },
      };
    });
  const start = (entry = lastEntry) => {
    receive({ event: 'start-file', playlist_entry_id: entry });
    receive({ event: 'file-loaded' });
  };
  return {
    playback, statuses, ended, commands, hooks, start,
    get status() { return statuses.at(-1)!; },
    get starts() { return starts; },
    get closes() { return closes; },
    event: (event: MpvEvent) => receive(event),
    property: (name: string, data: unknown) => receive({ event: 'property-change', name, data }),
    end: (reason: string, entry = lastEntry) => receive({ event: 'end-file', playlist_entry_id: entry, reason }),
    disconnect: () => disconnect(new Error('mpv disconnected')),
    useLegacyReplies: () => { legacy = true; },
  };
}

test('rapid skips abort lookups and allow only the latest request to start mpv', async () => {
  const first = deferred<string>();
  const signals: AbortSignal[] = [];
  const h = harness((item, signal) => {
    signals.push(signal);
    return item.id === 'first' ? first.promise : Promise.resolve(item.path!);
  });
  const stale = h.playback.play(track('first'), 1);
  assert.deepEqual(await h.playback.play(track('second'), 2), { ok: true });
  assert.equal(signals[0].aborted, true);
  first.complete('stale-url');
  assert.equal((await stale).ok, false);
  assert.equal(h.starts, 1);
  assert.deepEqual(h.commands.filter(([name]) => name === 'loadfile'), [['loadfile', track('second').path, 'replace']]);
  assert.equal(h.status.requestId, 2);
});

test('legacy mpv binds immediate events to the playlist ID before publishing progress', async () => {
  const h = harness();
  h.useLegacyReplies();
  h.hooks.command = ([name], entry) => {
    if (name === 'loadfile') {
      h.start(entry);
      h.property('duration', 40);
    }
  };
  assert.equal((await h.playback.play(track('legacy'), 5)).ok, true);
  assert.deepEqual(h.status, { requestId: 5, phase: 'playing', duration: 40, position: 0 });
});

test('replacement clears progress, ignores stale events and unpauses the new track', async () => {
  const h = harness();
  await h.playback.play(track('first'), 1);
  h.start();
  h.property('duration', 30);
  h.property('time-pos', 19);
  await h.playback.pause(1, true);
  await h.playback.play(track('second'), 2);
  h.end('stop', 1);
  h.event({ event: 'start-file', playlist_entry_id: 1 });
  h.property('time-pos', 20);
  assert.deepEqual(h.status, { requestId: 2, phase: 'loading', duration: 0, position: 0 });
  assert.deepEqual(h.ended, []);
  h.start();
  assert.equal(h.status.phase, 'playing');
  assert.deepEqual(h.commands.filter(([, property]) => property === 'pause').at(-1), ['set_property', 'pause', false]);
});

test('seek honors exact mode, bounds and player rejection, and cannot target a replacement', async () => {
  const h = harness();
  await h.playback.play(track('seek'), 7);
  h.start();
  h.property('duration', 40);
  await h.playback.pause(7, true);
  h.event({ event: 'playback-restart' });
  assert.equal(h.status.phase, 'paused');
  h.hooks.command = ([name]) => {
    if (name === 'seek') throw new Error('property unavailable');
  };
  assert.deepEqual(await h.playback.seek(7, 100), { ok: false, error: 'property unavailable' });
  assert.deepEqual(h.commands.at(-1), ['seek', 40, 'absolute+exact']);
  assert.equal(h.status.position, 0);
  assert.equal(h.status.phase, 'paused');
  h.hooks.command = undefined;
  assert.equal((await h.playback.seek(7, -1)).ok, true);
  assert.deepEqual(h.commands.at(-1), ['seek', 0, 'absolute+exact']);
  assert.equal((await h.playback.seek(7, NaN)).ok, false);
  const staleSeek = h.playback.seek(7, 5);
  await h.playback.play(track('replacement'), 8);
  assert.equal((await staleSeek).ok, false);
});

test('mpv advances into the aligned prequeued entry only after a natural finish', async () => {
  const h = harness();
  await h.playback.play(track('a'), 1);
  h.start();
  await h.playback.prepare(1, { track: track('b'), requestId: 2 });
  h.end('eof', 1);
  h.end('eof', 1);
  h.start(2);
  h.property('time-pos', 2);
  assert.deepEqual(h.ended, [{ requestId: 1, nextRequestId: 2 }]);
  assert.deepEqual(h.status, { requestId: 2, phase: 'playing', duration: 0, position: 2 });
  assert.deepEqual(h.commands.filter(([name]) => name === 'loadfile').map(([, , mode]) => mode), ['replace', 'append']);
  h.end('error', 2);
  await setImmediate();
  assert.equal(h.status.phase, 'error');
  assert.equal(h.ended.length, 1);
});

test('editing the queue cancels an in-flight prefetch and clears the native playlist', async () => {
  const pending = deferred<string>();
  let oldSignal: AbortSignal | undefined;
  const h = harness((item, signal) => {
    if (item.id !== 'removed') return Promise.resolve(item.path!);
    oldSignal = signal;
    return pending.promise;
  });
  await h.playback.play(track('current'), 1);
  h.start();
  const old = h.playback.prepare(1, { track: track('removed'), requestId: 2 });
  assert.equal((await h.playback.prepare(1, { track: track('new'), requestId: 3 })).ok, true);
  assert.equal(oldSignal?.aborted, true);
  pending.complete('removed-url');
  assert.equal((await old).ok, false);
  assert.deepEqual(h.commands.filter(([name]) => name === 'loadfile').map((command) => command[1]),
    [track('current').path, track('new').path]);
  assert.equal((await h.playback.prepare(1, null)).ok, true);
  assert.deepEqual(h.commands.at(-1), ['playlist-clear']);
  h.end('eof', 1);
  assert.deepEqual(h.ended, [{ requestId: 1, nextRequestId: undefined }]);
});

test('a removed native entry is stopped if it starts before a queue edit takes effect', async () => {
  const h = harness();
  await h.playback.play(track('current'), 1);
  h.start();
  await h.playback.prepare(1, { track: track('removed'), requestId: 2 });
  const clear = h.playback.prepare(1, null);
  h.end('eof', 1);
  h.start(2);
  await clear;
  await setImmediate();
  assert.deepEqual(h.ended, [{ requestId: 1, nextRequestId: undefined }]);
  assert.equal(h.status.phase, 'ended');
  assert.deepEqual(h.commands.at(-1), ['stop']);
});

test('truncated network EOF refreshes the stream once and resumes at its last position', async () => {
  let lookups = 0;
  const h = harness(async () => `stream-${++lookups}`);
  await h.playback.play(track('stream', 'youtube'), 1);
  h.start();
  h.property('duration', 40);
  h.property('time-pos', 13);
  h.end('eof');
  await setImmediate();
  assert.equal(h.status.phase, 'loading');
  h.start();
  await setImmediate();
  assert.equal(h.status.phase, 'playing');
  assert.equal(lookups, 2);
  assert.deepEqual(h.commands.slice(-4), [
    ['set_property', 'pause', true], ['loadfile', 'stream-2', 'replace'],
    ['seek', 13, 'absolute+exact'], ['set_property', 'pause', false],
  ]);
  h.end('error');
  await setImmediate();
  assert.equal(h.status.phase, 'error');
  assert.equal(h.status.position, 13);
  assert.deepEqual(h.ended, []);
  assert.equal(lookups, 2);
});

test('recovery after a disconnect keeps a paused stream paused', async () => {
  const h = harness();
  await h.playback.play(track('paused', 'spotify'), 1);
  h.start();
  h.property('time-pos', 5);
  await h.playback.pause(1, true);
  h.disconnect();
  await setImmediate();
  h.start();
  await setImmediate();
  assert.equal(h.status.phase, 'paused');
  assert.deepEqual(h.commands.slice(-2), [['seek', 5, 'absolute+exact'], ['set_property', 'pause', true]]);
});

test('audio settings apply before load and survive an engine restart without clearing other filters', async () => {
  const h = harness();
  assert.equal((await h.playback.configure({ volume: 0.3, speed: 1.5, normalization: true })).ok, true);
  assert.equal(h.starts, 0);
  await h.playback.play(track('settings'), 1);
  h.start();
  const startup = h.commands.slice(0, 3);
  assert.deepEqual(startup.slice(0, 2), [['set_property', 'volume', 30], ['set_property', 'speed', 1.5]]);
  assert.match(String(startup[2][2]), /^@archivetune-normalize:/);
  h.disconnect();
  await setImmediate();
  assert.equal(h.status.phase, 'error');
  const offset = h.commands.length;
  await h.playback.play(track('restart'), 2);
  assert.equal(h.starts, 2);
  assert.deepEqual(h.commands.slice(offset, offset + 3), startup);
  assert.equal((await h.playback.configure({ normalization: false })).ok, true);
  assert.deepEqual(h.commands.at(-1), ['af', 'remove', '@archivetune-normalize']);
});

test('stop and window cleanup cancel ongoing work without publishing a natural end', async () => {
  const lookup = deferred<string>();
  let signal: AbortSignal | undefined;
  const h = harness((item, nextSignal) => {
    signal = nextSignal;
    return item.id === 'late' ? lookup.promise : Promise.resolve(item.path!);
  });
  await h.playback.play(track('current'), 1);
  h.start();
  await h.playback.stop(1);
  h.end('stop');
  assert.equal(h.status.phase, 'stopped');
  const loading = h.playback.play(track('late'), 2);
  h.playback.close();
  assert.equal(signal?.aborted, true);
  assert.equal(h.closes, 1);
  lookup.complete('late');
  assert.equal((await loading).ok, false);
  assert.deepEqual(h.ended, []);
});

test('missing mpv rejects socket startup with an actionable error', async () => {
  const path = process.env.PATH;
  process.env.PATH = resolve('dist/tests/missing-bin');
  try {
    let disconnected: Error | undefined;
    const client = startMpv(() => {}, (error) => { disconnected = error; });
    await assert.rejects(client.ready, /mpv was not found on PATH/);
    assert.match(disconnected?.message ?? '', /mpv was not found on PATH/);
    await assert.rejects(client.command(['stop']), /mpv is not connected/);
    client.close();
  } finally {
    if (path === undefined) delete process.env.PATH;
    else process.env.PATH = path;
  }
});
