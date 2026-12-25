import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-sp-pl-'));
fs.writeFileSync(
  path.join(tmpDir, 'spotify.json'),
  JSON.stringify({
    accessToken: 'fake-token-for-test-12345678901234567890',
    expiresAt: Date.now() + 60 * 60 * 1000,
    user: { id: 'u1', displayName: 'Tester' },
  }),
  'utf-8'
);

const require = createRequire(import.meta.url);
const load = Module._load;
const ipcHandlers = new Map();
Module._load = function (name, ...args) {
  if (name === 'electron') {
    return {
      app: { getPath: () => tmpDir, on() {} },
      ipcMain: { handle: (ch, fn) => ipcHandlers.set(ch, fn) },
      BrowserWindow: class {},
      session: { fromPartition: () => ({ cookies: { get: async () => [], set: async () => {} } }) },
    };
  }
  return load.call(this, name, ...args);
};
const { parseSpotifyPlaylistSearchItems, spotifySearchPlaylists, setupSpotifyIPC } = require('../dist/main/spotify.js');
Module._load = load;

const sampleGqlResponse = {
  data: {
    searchV2: {
      playlists: {
        items: [
          null,
          { __typename: 'RestrictedContent', data: { __typename: 'RestrictedContent' } },
          {
            __typename: 'Playlist',
            data: {
              __typename: 'Playlist',
              name: 'PHONK DRIFT',
              uri: 'spotify:playlist:37i9dQZF1DWWY64wDtewQt',
              description: 'Aggressive phonk beats',
              ownerV2: { data: { name: 'Spotify' } },
              images: {
                items: [
                  {
                    sources: [
                      { url: 'https://i.scdn.co/small.jpg', width: 64 },
                      { url: 'https://i.scdn.co/large.jpg', width: 640 },
                    ],
                  },
                ],
              },
            },
          },
          {
            __typename: 'Playlist',
            data: {
              __typename: 'Playlist',
              name: '',
              uri: 'spotify:playlist:missingName',
            },
          },
        ],
      },
    },
  },
};

test.after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('parseSpotifyPlaylistSearchItems filters null/restricted items and maps best thumbnail', () => {
  const parsed = parseSpotifyPlaylistSearchItems(sampleGqlResponse);
  assert.equal(parsed.length, 1);
  assert.deepEqual(parsed[0], {
    id: 'sp_pl_37i9dQZF1DWWY64wDtewQt',
    externalId: '37i9dQZF1DWWY64wDtewQt',
    uri: 'spotify:playlist:37i9dQZF1DWWY64wDtewQt',
    title: 'PHONK DRIFT',
    author: 'Spotify',
    description: 'Aggressive phonk beats',
    thumbnail: 'https://i.scdn.co/large.jpg',
    source: 'spotify',
    type: 'playlist',
  });
});

test('spotifySearchPlaylists uses GQL searchDesktop, avoids REST, and caches repeat queries', async () => {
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
      const res = Readable.from([Buffer.from(JSON.stringify(sampleGqlResponse))]);
      res.statusCode = 200;
      res.headers = {};
      cb(res);
    };
    return req;
  };
  https.get = () => {
    restCalls += 1;
    throw new Error('REST should not be called for playlist search');
  };

  try {
    const first = await spotifySearchPlaylists('phonk', 20);
    const second = await spotifySearchPlaylists('  PHONK ', 20);
    assert.equal(first.length, 1);
    assert.equal(first[0].id, 'sp_pl_37i9dQZF1DWWY64wDtewQt');
    assert.equal(second.length, 1);
    assert.equal(gqlCalls, 1);
    assert.equal(restCalls, 0);

    setupSpotifyIPC();
    assert.equal(typeof ipcHandlers.get('spotify:searchPlaylists'), 'function');
    const viaIpc = await ipcHandlers.get('spotify:searchPlaylists')(null, 'phonk', 20);
    assert.equal(viaIpc.length, 1);
    assert.equal(gqlCalls, 1);
  } finally {
    https.request = origRequest;
    https.get = origGet;
  }
});
