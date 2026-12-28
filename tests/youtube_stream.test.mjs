import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import fs from 'node:fs';
import https from 'node:https';
import childProcess from 'node:child_process';

const require = createRequire(import.meta.url);
const url = 'https://audio.example.invalid/stream';

for (const status of [206, 403, 'ETIMEDOUT']) {
  test('InnerTube LOGIN_REQUIRED falls back to yt-dlp with probe ' + status, async t => {
    const load = Module._load;
    t.mock.method(Module, '_load', function (name, ...args) {
      if (name === 'electron') return { app: { getPath: () => '/tmp', on() {} }, ipcMain: { handle() {} } };
      return load.call(this, name, ...args);
    });
    const yt = require('../dist/main/ytmusic.js');
    const player = t.mock.method(https, 'request', (_, options, callback) => {
      const req = new EventEmitter();
      req.write = () => {};
      req.end = () => callback(Readable.from([JSON.stringify({ playabilityStatus: { status: 'LOGIN_REQUIRED' } })]));
      return req;
    });
    const extract = t.mock.method(childProcess, 'execFile', (_, args, options, callback) => {
      callback(null, JSON.stringify({ formats: [{ vcodec: 'none', acodec: 'opus', protocol: 'https', url }] }));
    });
    const probe = t.mock.method(https, 'get', (_, options, callback) => {
      const req = new EventEmitter();
      queueMicrotask(() => {
        if (typeof status === 'string') req.emit('error', Object.assign(new Error(), { code: status }));
        else callback({ statusCode: status, headers: {}, destroy() {} });
      });
      return req;
    });
    yt.ytmusicInvalidateStreamCache('r2dosVRzLSM');
    assert.equal(await yt.ytmusicGetStreamUrl('r2dosVRzLSM'), status === 403 ? null : url);
    assert.ok(player.mock.callCount());
    assert.equal(extract.mock.calls[0].arguments[0], 'yt-dlp');
    const { headers } = probe.mock.calls[0].arguments[1];
    assert.equal(headers.Range, 'bytes=0-16383');
    assert.equal(headers['User-Agent'], yt.STREAM_USER_AGENT);
    if (status === 'ETIMEDOUT') {
      await yt.ytmusicGetStreamUrl('r2dosVRzLSM');
      assert.equal(extract.mock.callCount(), 2, 'unverified streams must not be cached');
    }
  });
}

test('Authenticated session tries unauthenticated visionos first and clears earlier bot_check error', async t => {
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { getPath: () => '/tmp', on() {} }, ipcMain: { handle() {} } };
    return load.call(this, name, ...args);
  });
  const dbMod = require('../dist/main/db.js');
  t.mock.method(dbMod, 'getDb', () => ({
    youtubeAuth: {
      activeAccountId: 'acc-1',
      savedAccounts: [{ id: 'acc-1', cookie: 'SAPISID=s1; LOGIN_INFO=l1; SID=d1' }],
    },
    settings: {},
  }));
  const yt = require('../dist/main/ytmusic.js');

  t.mock.method(https, 'request', (_, options, callback) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => callback(Readable.from([JSON.stringify({
      playabilityStatus: { status: 'LOGIN_REQUIRED', reason: "Sign in to confirm you're not a bot" },
    })]));
    return req;
  });

  let seenArgs = [];
  const extract = t.mock.method(childProcess, 'execFile', (_, args, options, callback) => {
    seenArgs = args;
    callback(null, JSON.stringify({ formats: [{ vcodec: 'none', acodec: 'opus', protocol: 'https', url }] }));
  });

  t.mock.method(https, 'get', (_, options, callback) => {
    const req = new EventEmitter();
    queueMicrotask(() => callback({ statusCode: 206, headers: {}, destroy() {} }));
    return req;
  });

  yt.ytmusicInvalidateStreamCache('zoUGq5m8PEY');
  const resolved = await yt.ytmusicGetStreamUrl('zoUGq5m8PEY');
  assert.equal(resolved, url);
  assert.equal(extract.mock.callCount(), 1);
  assert.equal(seenArgs.includes('--cookies'), false, 'fast visionos run must not pass --cookies');
  const extIdx = seenArgs.indexOf('--extractor-args');
  assert.equal(seenArgs[extIdx + 1], 'youtube:player_client=visionos;skip=hls,dash');
  assert.equal(yt.ytmusicGetLastStreamError('zoUGq5m8PEY'), null);
});

test('Bot-check failure records sanitized error when extraction fails without cookies', async t => {
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { getPath: () => '/tmp', on() {} }, ipcMain: { handle() {} } };
    return load.call(this, name, ...args);
  });
  const dbMod = require('../dist/main/db.js');
  t.mock.method(dbMod, 'getDb', () => ({
    youtubeAuth: { activeAccountId: null, savedAccounts: [] },
    settings: {},
  }));
  const yt = require('../dist/main/ytmusic.js');

  t.mock.method(https, 'request', (_, options, callback) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => callback(Readable.from([JSON.stringify({
      playabilityStatus: { status: 'LOGIN_REQUIRED', reason: "Sign in to confirm you're not a bot" },
    })]));
    return req;
  });

  const extract = t.mock.method(childProcess, 'execFile', (_, args, options, callback) => {
    callback(new Error('Command failed'), '', "ERROR: [youtube] zoUGq5m8PEY: Sign in to confirm you're not a bot.\n");
  });

  yt.ytmusicInvalidateStreamCache('zoUGq5m8PEY');
  assert.equal(await yt.ytmusicGetStreamUrl('zoUGq5m8PEY'), null);
  assert.ok(extract.mock.callCount() >= 1);
  assert.equal(yt.ytmusicGetLastStreamError('zoUGq5m8PEY')?.code, 'bot_check');
});

test('yt-dlp gates -4 behind ARCHIVETUNE_YTDLP_FORCE_IPV4 and uses cookies only on the fallback run', async t => {
  const prevForceIpv4 = process.env.ARCHIVETUNE_YTDLP_FORCE_IPV4;
  delete process.env.ARCHIVETUNE_YTDLP_FORCE_IPV4;
  t.after(() => {
    if (prevForceIpv4 === undefined) delete process.env.ARCHIVETUNE_YTDLP_FORCE_IPV4;
    else process.env.ARCHIVETUNE_YTDLP_FORCE_IPV4 = prevForceIpv4;
  });

  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { getPath: () => '/tmp', on() {} }, ipcMain: { handle() {} } };
    return load.call(this, name, ...args);
  });
  const dbMod = require('../dist/main/db.js');
  t.mock.method(dbMod, 'getDb', () => ({
    youtubeAuth: {
      activeAccountId: 'acc-1',
      savedAccounts: [{ id: 'acc-1', cookie: 'SAPISID=s1; LOGIN_INFO=l1; SID=d1' }],
    },
    settings: {},
  }));
  const yt = require('../dist/main/ytmusic.js');

  t.mock.method(https, 'request', (_, options, callback) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => callback(Readable.from([JSON.stringify({
      playabilityStatus: { status: 'LOGIN_REQUIRED', reason: "Sign in to confirm you're not a bot" },
    })]));
    return req;
  });

  const calls = [];
  let seenCookiePath = '';
  let seenCookieContent = '';
  t.mock.method(childProcess, 'execFile', (_, args, options, callback) => {
    calls.push(args);
    if (calls.length === 1) {
      callback(new Error('Command failed'), '', 'ERROR: temporary failure\n');
    } else {
      const cookieIdx = args.indexOf('--cookies');
      seenCookiePath = cookieIdx >= 0 ? args[cookieIdx + 1] : '';
      seenCookieContent = seenCookiePath && fs.existsSync(seenCookiePath) ? fs.readFileSync(seenCookiePath, 'utf8') : '';
      callback(null, JSON.stringify({ formats: [{ vcodec: 'none', acodec: 'opus', protocol: 'https', url }] }));
    }
  });

  t.mock.method(https, 'get', (_, options, callback) => {
    const req = new EventEmitter();
    queueMicrotask(() => callback({ statusCode: 206, headers: {}, destroy() {} }));
    return req;
  });

  yt.ytmusicInvalidateStreamCache('cookiesFb01');
  assert.equal(await yt.ytmusicGetStreamUrl('cookiesFb01'), url);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].includes('-4'), false, 'fast yt-dlp run omits -4 by default');
  assert.equal(calls[1].includes('-4'), false, 'fallback yt-dlp run omits -4 by default');
  assert.equal(calls[0].includes('--cookies'), false, 'fast visionos run must not include --cookies');
  assert.equal(calls[0][calls[0].indexOf('--extractor-args') + 1], 'youtube:player_client=visionos;skip=hls,dash');
  assert.ok(calls[1].includes('--cookies'), 'fallback yt-dlp run must include --cookies');
  assert.equal(calls[1][calls[1].indexOf('--extractor-args') + 1], 'youtube:skip=hls,dash');
  assert.match(seenCookieContent, /^\.youtube\.com\tTRUE\t\/\tTRUE\t\d+\tSAPISID\ts1$/m);
  assert.match(seenCookieContent, /^\.youtube\.com\tTRUE\t\/\tTRUE\t\d+\tLOGIN_INFO\tl1$/m);
  assert.equal(fs.existsSync(seenCookiePath), false, 'temporary cookie file must be deleted after yt-dlp finishes');
  assert.equal(yt.ytmusicGetLastStreamError('cookiesFb01'), null);

  calls.length = 0;
  process.env.ARCHIVETUNE_YTDLP_FORCE_IPV4 = '1';
  yt.ytmusicInvalidateStreamCache('cookiesFb02');
  assert.equal(await yt.ytmusicGetStreamUrl('cookiesFb02'), url);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].includes('-4'), 'fast yt-dlp run includes -4 when ARCHIVETUNE_YTDLP_FORCE_IPV4=1');
  assert.ok(calls[1].includes('-4'), 'fallback yt-dlp run includes -4 when ARCHIVETUNE_YTDLP_FORCE_IPV4=1');
});

test('generic unavailable yt-dlp failure does not overwrite bot_check error', async t => {
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { getPath: () => '/tmp', on() {} }, ipcMain: { handle() {} } };
    return load.call(this, name, ...args);
  });
  const dbMod = require('../dist/main/db.js');
  t.mock.method(dbMod, 'getDb', () => ({
    youtubeAuth: { activeAccountId: null, savedAccounts: [] },
    settings: {},
  }));
  const yt = require('../dist/main/ytmusic.js');

  t.mock.method(https, 'request', (_, options, callback) => {
    const req = new EventEmitter();
    req.write = () => {};
    req.end = () => callback(Readable.from([JSON.stringify({
      playabilityStatus: { status: 'LOGIN_REQUIRED', reason: "Sign in to confirm you're not a bot" },
    })]));
    return req;
  });

  t.mock.method(childProcess, 'execFile', (_, args, options, callback) => {
    // Empty stderr / timeout maps to generic 'unavailable' in classifyYouTubeError.
    callback(new Error('ETIMEDOUT'), '', '');
  });

  yt.ytmusicInvalidateStreamCache('botPreserve');
  assert.equal(await yt.ytmusicGetStreamUrl('botPreserve'), null);
  assert.equal(yt.ytmusicGetLastStreamError('botPreserve')?.code, 'bot_check');
});
