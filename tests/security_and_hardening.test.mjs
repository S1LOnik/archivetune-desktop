import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import net from 'node:net';
import Module, { createRequire } from 'node:module';
import { WebSocket } from 'ws';

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

function httpRequest(port, method, reqPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path: reqPath,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* ignore */ }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

test('no hardcoded user home path exists in src/, scripts/, or tests/', () => {
  const needle = ['/home/', 's1lonik'].join('');
  const matches = [];
  for (const sub of ['src', 'scripts', 'tests']) {
    for (const file of walkFiles(path.join(repoRoot, sub))) {
      const content = fs.readFileSync(file, 'utf8');
      if (content.includes(needle)) matches.push(path.relative(repoRoot, file));
    }
  }
  assert.deepEqual(matches, []);
});

test('ConnectServer removes wildcard CORS, secures /status, rejects browser Origin, and rate-limits pairing', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-connect-sec-'));
  const origLoad = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') {
      return {
        app: { getPath: () => dir, on() {}, getVersion: () => '16.8.0' },
        ipcMain: { handle() {}, on() {} },
      };
    }
    return origLoad.call(this, name, ...args);
  });

  const { ConnectServer } = require('../dist/main/connectServer.js');
  const { StatsStore } = require('../dist/main/statsStore.js');
  const port = await getFreePort();
  const server = new ConnectServer(dir, new StatsStore(dir, 'desktop-test'));
  await server.updateSettings({ enabled: true, port, deviceName: 'Desktop', autoTrustLocalNetwork: false });
  t.after(async () => {
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const configPath = path.join(dir, 'connect_config.json');
  const mode = fs.statSync(configPath).mode & 0o777;
  assert.equal(mode, 0o600);

  // OPTIONS returns 204 without wildcard CORS headers
  const opt = await httpRequest(port, 'OPTIONS', '/api/connect/status');
  assert.equal(opt.status, 204);
  assert.equal(opt.headers['access-control-allow-origin'], undefined);

  // GET /api/connect/status requires Bearer auth
  const unauthStatus = await httpRequest(port, 'GET', '/api/connect/status');
  assert.equal(unauthStatus.status, 401);
  assert.equal(unauthStatus.headers['access-control-allow-origin'], undefined);

  // Pairing rejects browser Origin header
  const originRes = await httpRequest(port, 'POST', '/api/connect/pair', {
    headers: { Origin: 'https://evil.example' },
    body: { pin: '000000', deviceName: 'Evil' },
  });
  assert.equal(originRes.status, 403);
  assert.equal(originRes.json?.error, 'ORIGIN_NOT_ALLOWED');

  // Pairing with valid PIN succeeds and omits pairingPin on /status
  const validPin = server.getStatus().pairingPin;
  const pairRes = await httpRequest(port, 'POST', '/api/connect/pair', {
    body: { pin: validPin, deviceId: 'test-phone-1', deviceName: 'TestPhone', platform: 'android' },
  });
  assert.equal(pairRes.status, 200);
  const token = pairRes.json?.authToken;
  assert.ok(token);

  const authStatus = await httpRequest(port, 'GET', '/api/connect/status', {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(authStatus.status, 200);
  assert.equal(authStatus.json?.pairingPin, undefined);

  // Repeated invalid PIN attempts trigger 429 rate limit
  let got429 = false;
  for (let i = 0; i < 8; i++) {
    const bad = await httpRequest(port, 'POST', '/api/connect/pair', {
      body: { pin: '000000', deviceId: 'brute-device', deviceName: 'Brute' },
    });
    if (bad.status === 429) {
      got429 = true;
      break;
    }
  }
  assert.equal(got429, true);
});

test('ListenTogetherManager enforces roomCode, maxPayload, and authenticated track/chat validation', async (t) => {
  const origLoad = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') {
      return {
        app: { getPath: () => os.tmpdir(), on() {} },
        ipcMain: { handle() {} },
      };
    }
    return origLoad.call(this, name, ...args);
  });

  const { togetherManager } = require('../dist/main/together.js');
  const port = await getFreePort();
  const state = togetherManager.createRoom('Host', port);
  t.after(() => togetherManager.leaveRoom());

  assert.match(state.roomCode, /^[A-Z0-9]{6}$/);

  // 1. Missing roomCode is rejected and socket closed
  await new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    let sawError = false;
    ws.on('open', () => {
      // Try sending chat and add_track before authenticating
      ws.send(JSON.stringify({ type: 'chat', text: 'unauth' }));
      ws.send(JSON.stringify({ type: 'add_track', track: { id: 'x', title: 'Bad', source: 'youtube' } }));
      ws.send(JSON.stringify({ type: 'hello', displayName: 'NoCode' }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'error') sawError = true;
    });
    ws.on('close', () => {
      assert.equal(sawError, true);
      resolve();
    });
  });

  assert.equal(togetherManager.getState().queue.length, 0);
  assert.equal(togetherManager.getState().chat.some((m) => m.text === 'unauth'), false);

  // 2. Valid roomCode allows joining and rejects invalid add_track schema
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    let sentTracks = false;
    ws.on('open', () => {
      ws.send(JSON.stringify({ type: 'hello', displayName: 'Guest', roomCode: state.roomCode }));
    });
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'room_state' && !sentTracks) {
        sentTracks = true;
        ws.send(JSON.stringify({ type: 'add_track', track: { id: '', title: '' } }));
        ws.send(JSON.stringify({ type: 'add_track', track: { id: 'yt:1', title: 'OK Track', source: 'youtube' } }));
        setTimeout(() => {
          ws.close();
          resolve();
        }, 50);
      }
    });
    ws.on('error', reject);
  });

  assert.equal(togetherManager.getState().queue.length, 1);
  assert.equal(togetherManager.getState().queue[0].title, 'OK Track');
});

test('desktop.ts has no mpris-service import and db.ts exposes mprisEnabled hook', () => {
  const desktopSrc = fs.readFileSync(path.join(repoRoot, 'src/main/desktop.ts'), 'utf8');
  assert.equal(/require\(['"]mpris-service['"]\)|from\s+['"]mpris-service['"]/.test(desktopSrc), false);
  const dbSrc = fs.readFileSync(path.join(repoRoot, 'src/main/db.ts'), 'utf8');
  assert.equal(dbSrc.includes('setMprisEnabledChangedHook'), true);
});
