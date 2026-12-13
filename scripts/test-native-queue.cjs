// Exercise the managed process without a Spotify account or network.
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const Module = require('node:module');
const childProcess = require('node:child_process');

const load = Module._load;
const handlers = new Map();
Module._load = function (name, ...args) {
  if (name === 'electron') return {
    app: { on() {} },
    ipcMain: { handle(channel, handler) { handlers.set(channel, handler); } },
  };
  if (name === './db') return { getDb: () => ({ settings: {}, likedSongs: [] }) };
  return load.call(this, name, ...args);
};

const url = 'http://127.0.0.1:8000/550e8400-e29b-41d4-a716-446655440000';
const audio = { protocol: 1, ok: true, url, codec: 'vorbis', bitrate: 320 };
const bridge = new EventEmitter();
const processes = [];
const requests = [];
childProcess.spawn = () => {
  const proc = new EventEmitter();
  proc.killed = false;
  proc.stdout = new PassThrough();
  proc.stdin = new Writable({
    write(chunk, _encoding, done) {
      const request = JSON.parse(chunk.toString());
      const reply = (data = audio) => proc.stdout.write(JSON.stringify({ requestId: request.requestId, ...data }) + '\n');
      requests.push(request);
      bridge.emit('request', request, reply);
      done();
    },
  });
  proc.kill = (signal) => {
    assert.equal(signal, 'SIGKILL');
    proc.killed = true;
    proc.stdout.end();
    proc.stdin.end();
    proc.emit('exit');
  };
  processes.push(proc);
  return proc;
};

const { resolveNativeSpotify, shutdownNativeSpotify, setupNativeSpotifyIPC, spotifyTrackId } =
  require('../dist/main/spotifyNative.js');
const id = '03PBhCMyaun6MYvpwVE0PQ';
const credentials = { token: 'test' };
const resolve = (signal) => resolveNativeSpotify(id, credentials, true, signal);

(async () => {
  setupNativeSpotifyIPC(async () => credentials);
  const state = handlers.get('spotify:nativeStatus');
  const firstRequest = once(bridge, 'request');
  const controller = new AbortController();
  const first = resolve(controller.signal);
  const second = resolve();
  const [request, reply] = await firstRequest;
  assert.equal(request.uri, 'spotify:track:' + id);
  controller.abort();
  assert.equal(await first, null);
  assert.equal(requests.length, 1, 'Cancelling a caller must keep the bridge queue serial');
  const secondRequest = once(bridge, 'request');
  reply();
  const [, replySecond] = await secondRequest;
  replySecond();
  assert.deepEqual(await second, {
    url, codec: 'vorbis', qualityLabel: 'Spotify Vorbis 320 kbps', lossless: false, actualSource: 'spotify',
  });
  assert.equal(state().connected, true);

  for (const invalid of [{ codec: 'mp3' }, { bitrate: 160 }, { url: 'https://example.com/audio' }]) {
    const next = once(bridge, 'request');
    const pending = resolve();
    const [, respond] = await next;
    respond({ ...audio, ...invalid });
    assert.equal(await pending, null);
    assert.match(state().lastError, /invalid Vorbis/);
  }
  const denied = once(bridge, 'request');
  const pending = resolve();
  const [, deny] = await denied;
  deny({ protocol: 1, ok: false, code: 'AudioKeyDenied' });
  assert.equal(await pending, null);
  assert.match(state().lastError, /Spotify denied audio access/);

  const started = once(bridge, 'request');
  const inFlight = resolve();
  const queued = resolve();
  await started;
  shutdownNativeSpotify();
  assert.deepEqual(await Promise.all([inFlight, queued]), [null, null]);
  assert.ok(processes[0].killed);
  assert.equal(state().connected, false);
  assert.equal(requests.length, 7, 'Shutdown must drop requests still in the queue');

  for (const uri of [id, 'spotify:track:' + id, 'spotify://track/' + id, 'spotify://' + id,
    'https://open.spotify.com/intl-de/track/' + id + '?si=test']) assert.equal(spotifyTrackId(uri), id);
  assert.equal(spotifyTrackId('spotify:album:' + id), undefined);
  assert.equal(spotifyTrackId('https://example.invalid/' + id), undefined);
  console.log('Native Spotify bridge: queue, cancellation, attribution, errors, shutdown and track ID checks passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
