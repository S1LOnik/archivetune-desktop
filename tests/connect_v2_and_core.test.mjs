import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const core = require('../dist/main/archivetuneCore.js');
const { ConnectServer, probePeerCacheTrack } = require('../dist/main/connectServer.js');
const { StatsStore } = require('../dist/main/statsStore.js');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'archivetune-v2-test-'));
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];

    ws.addEventListener('message', (event) => {
      const parsed = JSON.parse(String(event.data));
      if (waiters.length > 0) {
        const next = waiters.shift();
        next(parsed);
      } else {
        messages.push(parsed);
      }
    });

    ws.addEventListener('open', () => {
      resolve({
        ws,
        nextMessage(timeoutMs = 2000) {
          if (messages.length > 0) return Promise.resolve(messages.shift());
          return new Promise((res, rej) => {
            const timer = setTimeout(() => rej(new Error('WS message timeout')), timeoutMs);
            waiters.push((msg) => {
              clearTimeout(timer);
              res(msg);
            });
          });
        },
        close() {
          try {
            ws.close();
          } catch {
            // ignore
          }
        },
      });
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

test('Connect keeps active playback through reconnect storms and expires an abandoned session', async () => {
  const dir = makeTempDir();
  const port = await getFreePort();
  const server = new ConnectServer(dir, new StatsStore(dir, 'reconnect-desktop'));
  const deviceId = 'reconnecting-phone';
  const url = `http://127.0.0.1:${port}`;
  const identity = { deviceId, deviceName: 'Phone', platform: 'android' };
  const state = {
    ...identity, isActive: true, isPlaying: true, positionMs: 42_000, updatedAtMs: Date.now(),
    currentTrack: null, queue: [], currentIndex: -1, volume: 0.5, repeatMode: 'none', shuffle: false,
  };
  let client;
  try {
    await server.updateSettings({ enabled: true, port, deviceName: 'Desktop', autoTrustLocalNetwork: false });
    const { pairingPin, deviceId: desktopId } = server.getStatus();
    const pair = await fetch(`${url}/api/connect/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...identity, pin: pairingPin }),
    });
    assert.equal(pair.status, 200);
    const { authToken } = await pair.json();
    const wsUrl = `ws://127.0.0.1:${port}/ws/connect?token=${encodeURIComponent(authToken)}`;
    const reconnect = async (initialState) => {
      client = await connectWs(wsUrl);
      client.ws.send(JSON.stringify({ type: 'hello', ...identity, state: initialState }));
      const welcome = await client.nextMessage();
      assert.equal(welcome.type, 'welcome');
      assert.equal(welcome.activeDeviceId, deviceId);
      assert.deepEqual(welcome.states[deviceId], state);
      assert.equal(welcome.states[desktopId].isActive, false);
      assert.deepEqual(welcome.devices.filter(device => device.deviceId === deviceId).map(device => device.isOnline), [true]);
    };
    const waitForStatus = async (predicate) => {
      for (let i = 0; i < 250; i++) {
        const status = server.getStatus();
        if (predicate(status)) return status;
        await delay(10);
      }
      assert.fail('Timed out waiting for Connect status');
    };

    await reconnect(state);
    for (let i = 0; i < 3; i++) {
      client.close();
      const offline = await waitForStatus(status => !status.devices.find(device => device.deviceId === deviceId)?.isOnline);
      assert.equal(offline.activeDeviceId, deviceId);
      await reconnect();
    }
    // Replace the socket without waiting for its close handler.
    await reconnect();
    await delay(1600);
    assert.deepEqual(server.getStatus().states[deviceId], state);

    client.close();
    const abandoned = await waitForStatus(status => status.activeDeviceId === desktopId);
    assert.equal(abandoned.states[deviceId], undefined);
    assert.equal(abandoned.states[desktopId].isActive, true);
  } finally {
    client?.close();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('at-napi loads in Node and exposes at-core / at-proto functions', () => {
  const nativeLoaded = core.isNativeCoreLoaded();
  if (nativeLoaded) {
    assert.equal(typeof core.getCoreVersion(), 'string');
    assert.ok(core.getCoreVersion().length > 0);

    const normalized = core.normalizeTrackTitleNative('Song Title (Official Music Video) [HD]');
    assert.equal(normalized, 'song title music video hd');

    const score = core.scoreTrackMatchNative(
      'Midnight City',
      'M83',
      'Midnight City (Remastered)',
      'M83',
      243_000,
      244_000
    );
    assert.ok(score !== null && score > 0.7, `expected strong match score > 0.7, got ${score}`);

    const romanized = core.romanizeTextNative('Привет мир');
    assert.ok(romanized && romanized.toLowerCase().includes('privet'));
  }

  const ranked = core.rankConnectEndpointsNative([
    { url: 'http://100.64.0.2:27481', host: '100.64.0.2', port: 27481, kind: 'tailscale', priority: 2 },
    { url: 'http://192.168.1.42:27481', host: '192.168.1.42', port: 27481, kind: 'lan', priority: 1 },
    { url: 'http://127.0.0.1:27481', host: '127.0.0.1', port: 27481, kind: 'usb_adb', priority: 0 },
  ]);
  assert.equal(ranked.length, 3);
  assert.equal(ranked[0].kind, 'usb_adb');
  assert.equal(ranked[1].kind, 'lan');
  assert.equal(ranked[2].kind, 'tailscale');

  const clockSync = core.createClockSync();
  if (nativeLoaded) {
    assert.ok(clockSync);
    assert.equal(Number.isFinite(clockSync.estimatedOffsetMs()), true);
    const offsetAfterPong = clockSync.recordWsPong(1000, 1050, 1020);
    assert.equal(Number.isFinite(offsetAfterPong), true);
    const handoff = JSON.parse(clockSync.scheduleHandoffJson(2000, 200));
    assert.equal(typeof handoff.targetServerTimeMs, 'number');
    assert.ok(handoff.targetServerTimeMs >= 2200);
  } else {
    assert.equal(clockSync, null);
  }
});

test('Connect v2 info advertises ranked endpoints, capabilities, and rejects ?token= on HTTP', async () => {
  const dir = makeTempDir();
  const port = await getFreePort();
  const cacheFile = path.join(dir, 'sample-track.mka');
  fs.writeFileSync(cacheFile, Buffer.from('0123456789abcdefghij', 'utf8'));

  const stats = new StatsStore(dir, 'desktop-test');
  const server = new ConnectServer(dir, stats, {
    resolveCacheFile: (atid) =>
      atid === 'track-123' ? { filePath: cacheFile, mimeType: 'audio/x-matroska' } : null,
  });
  await server.updateSettings({
    enabled: true,
    port,
    deviceName: 'Linux-V2-Test',
    autoTrustLocalNetwork: false,
  });

  try {
    const infoRes = await fetch(`http://127.0.0.1:${port}/api/connect/v2/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.protocolVersion, 2);
    assert.ok(Array.isArray(info.endpoints) && info.endpoints.length >= 1);
    assert.equal(info.endpoints[0].kind, 'usb_adb');
    assert.equal(info.capabilities.crdtQueue, core.isNativeCoreLoaded());
    assert.equal(info.capabilities.scheduledHandoff, core.isNativeCoreLoaded());
    assert.equal(info.capabilities.cacheServe, true);

    let authToken;
    if (core.isNativeCoreLoaded()) {
      assert.equal(info.capabilities.noisePairing, true);
      assert.equal(typeof info.publicKeyFingerprint, 'string');
      assert.ok(info.publicKeyFingerprint.length > 0);

      // Pair via SPAKE2 + Noise v2 endpoints
      const clientNoise = core.generateNoiseKeypairNative();
      assert.ok(clientNoise);

      const startRes = await fetch(`http://127.0.0.1:${port}/api/connect/v2/pair/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'pixel-9',
          deviceName: 'Pixel-9',
          platform: 'android',
          clientPublicKeyHex: clientNoise.publicKeyHex,
        }),
      });
      assert.equal(startRes.status, 200);
      const startBody = await startRes.json();
      assert.ok(startBody.sessionId);
      assert.ok(startBody.serverPublicKeyHex);
      assert.ok(startBody.serverFingerprint);

      const pairingPin = server.getStatus().pairingPin;
      const clientDerived = core.spake2RoundtripDeriveKeyNative(
        pairingPin,
        clientNoise.publicKeyHex,
        startBody.serverPublicKeyHex
      );
      assert.equal(typeof clientDerived, 'string');
      assert.equal(clientDerived.length, 64);

      const finishRes = await fetch(`http://127.0.0.1:${port}/api/connect/v2/pair/finish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: startBody.sessionId,
          pin: pairingPin,
        }),
      });
      assert.equal(finishRes.status, 200);
      const finishBody = await finishRes.json();
      assert.ok(finishBody.authToken);
      assert.equal(typeof finishBody.sessionKeyHex, 'string');
      assert.equal(finishBody.sessionKeyHex.length, 64);
      authToken = finishBody.authToken;
    } else {
      assert.equal(info.capabilities.noisePairing, false);
      const pairingPin = server.getStatus().pairingPin;
      const pairRes = await fetch(`http://127.0.0.1:${port}/api/connect/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId: 'pixel-9',
          pin: pairingPin,
          deviceName: 'Pixel-9',
          platform: 'android',
        }),
      });
      assert.equal(pairRes.status, 200);
      const pairBody = await pairRes.json();
      assert.ok(pairBody.authToken);
      authToken = pairBody.authToken;
    }

    // Security fix: ?token= must be rejected on regular HTTP endpoints
    const queryTokenRes = await fetch(
      `http://127.0.0.1:${port}/api/connect/state?token=${encodeURIComponent(authToken)}`
    );
    assert.equal(queryTokenRes.status, 401);
    const queryTokenErr = await queryTokenRes.json();
    assert.equal(queryTokenErr.error, 'QUERY_TOKEN_NOT_ALLOWED');

    // Authorization: Bearer must succeed on HTTP endpoints
    const bearerRes = await fetch(`http://127.0.0.1:${port}/api/connect/state`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(bearerRes.status, 200);

    // Cache v2 full GET and Range 206
    const cacheFullRes = await fetch(`http://127.0.0.1:${port}/api/connect/v2/cache/track-123`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert.equal(cacheFullRes.status, 200);
    assert.equal(await cacheFullRes.text(), '0123456789abcdefghij');

    const cacheRangeRes = await fetch(`http://127.0.0.1:${port}/api/connect/v2/cache/track-123`, {
      headers: {
        Authorization: `Bearer ${authToken}`,
        Range: 'bytes=0-9',
      },
    });
    assert.equal(cacheRangeRes.status, 206);
    assert.equal(cacheRangeRes.headers.get('content-range'), 'bytes 0-9/20');
    assert.equal(await cacheRangeRes.text(), '0123456789');

    const probe = await probePeerCacheTrack(
      `http://127.0.0.1:${port}`,
      'track-123',
      authToken
    );
    assert.equal(probe.available, true);
    assert.equal(probe.contentLength, 20);
  } finally {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Connect v2 WS supports ?token= upgrade, NTP clockOffsetMs pong, CRDT queue_op, and SQLite stats merge', async () => {
  const dir = makeTempDir();
  const port = await getFreePort();
  let resolveQueueOp;
  const queueOpReceived = new Promise((res) => {
    resolveQueueOp = res;
  });
  const stats = new StatsStore(dir, 'desktop-test');
  const server = new ConnectServer(dir, stats, {
    onQueueOp: (msg) => resolveQueueOp(msg),
  });
  await server.updateSettings({
    enabled: true,
    port,
    deviceName: 'Desktop-Sync',
    autoTrustLocalNetwork: false,
  });

  try {
    const status = server.getStatus();
    const pair = await fetch(`http://127.0.0.1:${port}/api/connect/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'sync-phone-1',
        pin: status.pairingPin,
        deviceName: 'Sync-Phone',
        platform: 'android',
      }),
    });
    assert.equal(pair.status, 200);
    const { authToken } = await pair.json();

    // WS upgrade with ?token= must still work for backward compatibility
    const client = await connectWs(`ws://127.0.0.1:${port}/ws/connect?token=${encodeURIComponent(authToken)}`);
    client.ws.send(
      JSON.stringify({
        type: 'hello',
        deviceId: 'sync-phone-1',
        deviceName: 'Sync-Phone',
        platform: 'android',
        capabilities: ['play', 'crdtQueue'],
        appVersion: '2.0.0',
      })
    );

    const welcome = await client.nextMessage();
    assert.equal(welcome.type, 'welcome');

    // Ping/pong carries clockOffsetMs computed by native ClockSyncHandle when loaded
    client.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() - 25 }));
    let pong = await client.nextMessage();
    while (pong.type !== 'pong') {
      pong = await client.nextMessage();
    }
    assert.equal(typeof pong.clockOffsetMs, 'number');
    assert.equal(Number.isFinite(pong.clockOffsetMs), true);

    const nowMs = Date.now();
    const handoff = server.scheduleHandoff(nowMs, 200);
    if (core.isNativeCoreLoaded()) {
      assert.ok(handoff && typeof handoff.targetServerTimeMs === 'number');
      assert.ok(handoff.targetServerTimeMs >= nowMs + 150);

      // CRDT queue operation updates server native CRDT handle
      const phoneCrdt = core.createQueueCrdt('sync-phone-1');
      assert.ok(phoneCrdt);
      const opJson = phoneCrdt.localInsert(
        'item-1',
        null,
        JSON.stringify({
          id: 'yt:abc123',
          title: 'Test',
          artist: 'Test Artist',
          durationMs: 180_000,
          source: 'youtube',
        })
      );
      client.ws.send(
        JSON.stringify({
          type: 'queue_op',
          deviceId: 'sync-phone-1',
          opJson,
        })
      );
      const ack = await queueOpReceived;
      assert.equal(typeof ack.materializedQueueJson, 'string');
      assert.ok(ack.materializedQueueJson.includes('yt:abc123'));
      assert.ok((server.getCrdtQueueJson() || '').includes('yt:abc123'));

      // Server local CRDT op broadcasts queue_op to connected clients
      server.applyLocalQueueOp({
        type: 'insert',
        itemId: 'item-2',
        afterItemId: 'item-1',
        trackJson: JSON.stringify({
          id: 'yt:def456',
          title: 'Second',
          artist: 'Artist 2',
          durationMs: 200_000,
          source: 'youtube',
        }),
      });
      let broadcastMsg = await client.nextMessage();
      while (broadcastMsg.type !== 'queue_op') {
        broadcastMsg = await client.nextMessage();
      }
      assert.ok((broadcastMsg.materializedQueueJson || '').includes('yt:def456'));
    } else {
      assert.equal(handoff, null);
      assert.equal(core.createQueueCrdt('sync-phone-1'), null);
      assert.equal(server.getCrdtQueueJson(), null);
      assert.equal(
        server.applyLocalQueueOp({
          type: 'insert',
          itemId: 'item-2',
          afterItemId: 'item-1',
          trackJson: JSON.stringify({
            id: 'yt:def456',
            title: 'Second',
            artist: 'Artist 2',
            durationMs: 200_000,
            source: 'youtube',
          }),
        }),
        null
      );
    }

    // SQLite CacheStoreHandle stats merge inside StatsStore
    const upsert = stats.upsertEvents(
      [
        {
          eventUuid: 'ev-sqlite-1',
          sourceDeviceId: 'sync-phone-1',
          songId: 'yt:abc123',
          timestampMs: 1_700_000_000_000,
          playTimeMs: 42_000,
          updatedAtMs: 1_700_000_000_000,
          songMeta: {
            title: 'Test Song',
            artist: 'Test Artist',
            durationMs: 180_000,
            source: 'youtube',
          },
        },
      ],
      'sync-phone-1'
    );
    assert.equal(upsert.acceptedCount, 1);

    if (core.isNativeCoreLoaded()) {
      const sqliteEvents = stats.getSqliteCacheEventsSince(0, 50);
      assert.equal(sqliteEvents.length, 1);
      assert.equal(sqliteEvents[0].eventUuid, 'ev-sqlite-1');
      assert.equal(sqliteEvents[0].playTimeMs, 42_000);
    }

    client.close();
  } finally {
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
