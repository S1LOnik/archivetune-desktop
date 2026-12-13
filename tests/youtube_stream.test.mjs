import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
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
