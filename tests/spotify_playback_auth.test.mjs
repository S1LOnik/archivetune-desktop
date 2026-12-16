import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const client = '65b708073fc0480ea92a077233ca87bd';
const redirect = 'http://127.0.0.1:8898/login';

function setup(t, safeStorage = { isEncryptionAvailable: () => false }) {
  let intercept;
  let challenge;
  const isolated = {
    webRequest: { onBeforeRequest(_, callback) { intercept = callback; } },
    clearStorageData: async () => {},
  };
  class Window extends EventEmitter {
    webContents = { on() {}, setWindowOpenHandler() {} };
    isDestroyed() { return false; }
    destroy() { this.emit('closed'); }
    async loadURL(url) {
      const q = new URL(url).searchParams;
      assert.equal(q.get('scope'), 'streaming');
      assert.equal(q.get('client_id'), client);
      assert.equal(q.get('redirect_uri'), redirect);
      assert.equal(q.get('code_challenge_method'), 'S256');
      challenge = q.get('code_challenge');
      intercept({ resourceType: 'mainFrame', url: redirect + '?code=fixture&state=' + q.get('state') },
        decision => assert.equal(decision.cancel, true));
    }
  }
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return {
      session: { fromPartition: () => isolated }, BrowserWindow: Window,
      safeStorage,
    };
    return load.call(this, name, ...args);
  });
  const path = require.resolve('../dist/main/spotifyPlaybackAuth.js');
  delete require.cache[path];
  return { ...require(path), challenge: () => challenge };
}

test('playback callback requires the exact redirect and matching OAuth state', t => {
  const { playbackCode } = setup(t);
  const query = '?code=fixture&state=expected';
  assert.equal(playbackCode(redirect + query, 'expected'), 'fixture');
  for (const url of [redirect + query + '&error=denied', redirect + '/other' + query,
    redirect.replace('8898', '9000') + query, redirect + '?code=fixture&state=other']) {
    assert.equal(playbackCode(url, 'expected'), null);
  }
});

test('PKCE uses the desktop client, refreshes once on expiry and keeps grants in memory without a keyring', async t => {
  const { playbackGrant, resetPlaybackAuth, challenge } = setup(t);
  const saved = [];
  const get = interactive => playbackGrant(interactive, undefined, undefined, value => saved.push(value));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const request = t.mock.method(global, 'fetch', async (url, { body }) => {
    assert.equal(url, 'https://accounts.spotify.com/api/token');
    assert.equal(body.get('client_id'), client);
    if (body.get('grant_type') === 'authorization_code') {
      assert.equal(createHash('sha256').update(body.get('code_verifier')).digest('base64url'), challenge());
    } else {
      assert.equal(body.get('grant_type'), 'refresh_token');
      assert.equal(body.get('refresh_token'), 'fixture');
    }
    return Response.json({ access_token: 'fixture', refresh_token: 'fixture', expires_in: 3600, scope: 'streaming' });
  });
  assert.equal(await get(false), null);
  assert.ok(await get(true));
  assert.ok(await get(false));
  assert.equal(request.mock.callCount(), 1);
  now += 3600000;
  assert.ok((await Promise.all([get(false), get(false)])).every(Boolean));
  assert.equal(request.mock.callCount(), 2);
  assert.deepEqual(saved, [undefined, undefined]);
  resetPlaybackAuth();
  assert.equal(await get(false), null);
});

test('playback rejects wrong scope and ignores a late grant after disconnect', async t => {
  const { playbackGrant, resetPlaybackAuth } = setup(t);
  const get = () => playbackGrant(true, undefined, undefined, () => assert.fail());
  const request = t.mock.method(global, 'fetch', async () =>
    Response.json({ access_token: 'fixture', expires_in: 3600, scope: 'user-read-email' }));
  assert.equal(await get(), null);
  request.mock.mockImplementation(async () => {
    resetPlaybackAuth();
    return Response.json({ access_token: 'fixture', expires_in: 3600, scope: 'streaming' });
  });
  assert.equal(await get(), null);
  assert.equal(request.mock.callCount(), 2);
});

test('keyring-backed playback survives restart and clears revoked authorization', async t => {
  const { playbackGrant, resetPlaybackAuth } = setup(t, {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: value => Buffer.from('sealed-' + value),
    decryptString: bytes => bytes.toString().slice('sealed-'.length),
  });
  let stored;
  const get = interactive => playbackGrant(interactive, undefined, stored, value => { stored = value; });
  const request = t.mock.method(global, 'fetch', async () =>
    Response.json({ access_token: 'fixture', refresh_token: 'fixture', expires_in: 3600 }));
  assert.ok(await get(true));
  assert.equal(stored, Buffer.from('sealed-fixture').toString('base64'));
  resetPlaybackAuth();
  request.mock.mockImplementation(async (_, { body }) => {
    assert.equal(body.get('grant_type'), 'refresh_token');
    assert.equal(body.get('refresh_token'), 'fixture');
    return Response.json({ access_token: 'fixture', expires_in: 3600 });
  });
  assert.ok(await get(false));
  resetPlaybackAuth();
  request.mock.mockImplementation(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }));
  assert.equal(await get(false), null);
  assert.equal(stored, undefined);
  assert.equal(await get(false), null);
  assert.equal(request.mock.callCount(), 3);
});
