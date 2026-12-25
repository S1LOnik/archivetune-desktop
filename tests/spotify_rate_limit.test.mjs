import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-sp-rl-'));
fs.writeFileSync(
  path.join(tmpDir, 'spotify.json'),
  JSON.stringify({
    accessToken: 'fake-token-for-rate-limit-test-1234567890',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: { id: 'u1', displayName: 'Tester' },
  }),
  'utf-8'
);

const require = createRequire(import.meta.url);
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') {
    return {
      app: { getPath: () => tmpDir, on() {} },
      ipcMain: { handle() {} },
      BrowserWindow: class {},
      session: { fromPartition: () => ({ cookies: { get: async () => [], set: async () => {} } }) },
    };
  }
  return load.call(this, name, ...args);
};
const { spotifyGetPlaylistTracks, fetchSpotifyRecentlyPlayed } = require('../dist/main/spotify.js');
Module._load = load;

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('spotifyGetPlaylistTracks returns [] without REST fallback when GQL succeeds with 0 items', async () => {
  const origRequest = https.request;
  const origGet = https.get;
  let gqlCalls = 0;
  let restCalls = 0;

  https.request = (_url, _opts, cb) => {
    gqlCalls += 1;
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = () => {};
    req.write = () => {};
    req.end = () => {
      const res = Readable.from([
        Buffer.from(JSON.stringify({ data: { playlistV2: { content: { items: [] } } } })),
      ]);
      res.statusCode = 200;
      res.headers = {};
      cb(res);
    };
    return req;
  };
  https.get = () => {
    restCalls += 1;
    throw new Error('REST must not be called when GQL returns empty playlist');
  };

  try {
    const [a, b] = await Promise.all([
      spotifyGetPlaylistTracks('emptyPlaylistId00001'),
      spotifyGetPlaylistTracks('sp_pl_emptyPlaylistId00001'),
    ]);
    assert.deepEqual(a, []);
    assert.deepEqual(b, []);
    assert.equal(gqlCalls, 1);
    assert.equal(restCalls, 0);
  } finally {
    https.request = origRequest;
    https.get = origGet;
  }
});

test('Spotify REST 429 Retry-After cooldown suppresses repeat REST calls and deduplicates concurrent requests', async () => {
  const origRequest = https.request;
  const origGet = https.get;
  let restCalls = 0;

  // Force GQL to fail so playlist lookup attempts REST fallback.
  https.request = (_url, _opts, cb) => {
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = () => {};
    req.write = () => {};
    req.end = () => {
      const res = Readable.from([Buffer.from('{"error":"gql down"}')]);
      res.statusCode = 500;
      res.headers = {};
      cb(res);
    };
    return req;
  };

  https.get = (_url, _opts, cb) => {
    restCalls += 1;
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = () => {};
    setImmediate(() => {
      const res = Readable.from([Buffer.from('Too many requests')]);
      res.statusCode = 429;
      res.headers = { 'retry-after': '25' };
      cb(res);
    });
    return req;
  };

  try {
    // Two concurrent calls to the same endpoint should dedup to 1 HTTP GET.
    const [r1, r2] = await Promise.all([
      fetchSpotifyRecentlyPlayed(20),
      fetchSpotifyRecentlyPlayed(20),
    ]);
    assert.deepEqual(r1, []);
    assert.deepEqual(r2, []);
    assert.equal(restCalls, 1);

    // Subsequent REST calls during the 25s cooldown must NOT hit the network.
    const r3 = await fetchSpotifyRecentlyPlayed(20);
    const pl = await spotifyGetPlaylistTracks('fallbackRateLimited01');
    assert.deepEqual(r3, []);
    assert.deepEqual(pl, []);
    assert.equal(restCalls, 1);
  } finally {
    https.request = origRequest;
    https.get = origGet;
  }
});
