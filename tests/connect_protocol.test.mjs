import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  ConnectServer,
  ipv4ToBroadcast,
  getBroadcastAddresses,
  getLocalAddresses,
} = require('../dist/main/connectServer.js');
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'archivetune-connect-test-'));
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const messages = [];
    const waiters = [];

    ws.addEventListener('message', (ev) => {
      const parsed = JSON.parse(String(ev.data));
      if (waiters.length > 0) {
        const idx = waiters.findIndex((w) => w.pred(parsed));
        if (idx >= 0) {
          const [w] = waiters.splice(idx, 1);
          clearTimeout(w.timer);
          w.resolve(parsed);
          return;
        }
      }
      messages.push(parsed);
    });

    ws.addEventListener('open', () => {
      resolve({
        ws,
        nextMessage(pred = () => true, timeoutMs = 3000) {
          const existingIdx = messages.findIndex(pred);
          if (existingIdx >= 0) {
            return Promise.resolve(messages.splice(existingIdx, 1)[0]);
          }
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              const i = waiters.findIndex((w) => w.resolve === res);
              if (i >= 0) waiters.splice(i, 1);
              rej(new Error('Timed out waiting for WS message'));
            }, timeoutMs);
            waiters.push({ pred, resolve: res, timer });
          });
        },
        sendJson(obj) {
          ws.send(JSON.stringify(obj));
        },
        close() {
          ws.close();
        },
      });
    });

    ws.addEventListener('error', (err) => reject(err));
  });
}

test('ipv4ToBroadcast & getBroadcastAddresses compute subnet broadcasts', () => {
  assert.equal(ipv4ToBroadcast('192.168.1.42', '255.255.255.0'), '192.168.1.255');
  assert.equal(ipv4ToBroadcast('100.64.12.5', '255.192.0.0'), '100.127.255.255');
  assert.equal(ipv4ToBroadcast('10.0.5.10', '255.255.0.0'), '10.0.255.255');
  assert.equal(ipv4ToBroadcast('invalid', '255.255.255.0'), null);

  const bcasts = getBroadcastAddresses();
  assert.ok(bcasts.includes('255.255.255.255'));
});

test('ConnectServer binds hello and playback state to the paired identity', (t) => {
  const tmpDir = makeTempDir();
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const server = new ConnectServer(tmpDir, new StatsStore(tmpDir, 'desktop-test'));
  const makeClient = (id, name, platform) => ({
    id: `${id}-socket`,
    auth: { deviceId: id, deviceName: name, platform },
    sendJson: t.mock.fn(),
    close: t.mock.fn(),
  });
  const phone = makeClient('phone', 'Paired phone', 'android');
  const tablet = makeClient('tablet', 'Paired tablet', 'desktop');
  const state = {
    isActive: false,
    currentTrack: null,
    positionMs: 42,
    updatedAtMs: 100,
    isPlaying: false,
    queue: [],
    currentIndex: -1,
    volume: 0.8,
    repeatMode: 'off',
    shuffle: false,
  };

  server.handleWsConnection(tablet);
  server.handleWsConnection(phone);
  server.handleWsMessage(phone, {
    type: 'hello',
    protocolVersion: 1,
    ...tablet.auth,
    state: { ...state, ...tablet.auth },
  });

  const welcome = phone.sendJson.mock.calls[0].arguments[0];
  assert.equal(welcome.type, 'welcome');
  assert.deepEqual(welcome.states.phone, { ...state, ...phone.auth });
  assert.equal(welcome.states.tablet, undefined);
  assert.equal(welcome.devices.find((device) => device.deviceId === 'phone').deviceName, 'Paired phone');
  assert.equal(tablet.close.mock.callCount(), 0);
  assert.equal(server.sendCommandFromDesktop('tablet', 'pause').ok, true);
  assert.equal(tablet.sendJson.mock.callCount(), 1);

  server.handleWsMessage(phone, {
    type: 'state_update',
    state: { ...state, ...tablet.auth, positionMs: 84 },
  });
  const { states } = server.getStatus();
  assert.deepEqual(states.phone, { ...state, ...phone.auth, positionMs: 84 });
  assert.equal(states.tablet, undefined);
});

test('ConnectServer HTTP pairing, auth, WS hello/state/pause/handoff flow', async () => {
  const tmpDir = makeTempDir();
  const port = await getFreePort();
  const stats = new StatsStore(tmpDir, 'desktop-test');

  let assumedPlayback = null;
  const server = new ConnectServer(tmpDir, stats, {
    onAssumePlayback: (msg) => {
      assumedPlayback = msg;
      server.desktopHandoffProgress(msg.transferId, msg.snapshot.currentTrack.id, msg.snapshot.positionMs);
    },
  });

  await server.updateSettings({
    enabled: true,
    port,
    deviceName: 'Test-PC',
    autoTrustLocalNetwork: false,
  });

  try {
    const status = server.getStatus();
    assert.equal(status.running, true);
    assert.equal(status.port, port);

    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. /api/connect/info
    const infoRes = await fetch(`${baseUrl}/api/connect/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.equal(info.protocolVersion, 1);
    assert.equal(info.deviceName, 'Test-PC');
    assert.equal(info.requiresPin, true);

    // 2. /api/connect/pair with wrong PIN -> 401
    const badPairRes = await fetch(`${baseUrl}/api/connect/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'android-1',
        deviceName: 'Test phone',
        platform: 'android',
        pin: '000000',
      }),
    });
    assert.equal(badPairRes.status, 401);

    // 3. /api/connect/pair with valid PIN -> 200 + authToken
    const pairRes = await fetch(`${baseUrl}/api/connect/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'android-1',
        deviceName: 'Test phone',
        platform: 'android',
        pin: status.pairingPin,
      }),
    });
    assert.equal(pairRes.status, 200);
    const pairData = await pairRes.json();
    assert.ok(pairData.authToken);

    // 4. Protected endpoint rejects missing token
    const unauthState = await fetch(`${baseUrl}/api/connect/state`);
    assert.equal(unauthState.status, 401);

    // 5. Protected endpoint accepts Bearer token
    const authState = await fetch(`${baseUrl}/api/connect/state`, {
      headers: { Authorization: `Bearer ${pairData.authToken}` },
    });
    assert.equal(authState.status, 200);

    // 6. WebSocket hello -> welcome
    const client = await connectWs(`ws://127.0.0.1:${port}/ws/connect?token=${pairData.authToken}`);
    const track = {
      id: 'yt-123',
      title: 'Night Drive',
      artist: 'Synthwave',
      durationMs: 210_000,
      source: 'youtube',
    };

    client.sendJson({
      type: 'hello',
      protocolVersion: 1,
      deviceId: 'android-1',
      deviceName: 'Test phone',
      platform: 'android',
      state: {
        deviceId: 'android-1',
        deviceName: 'Test phone',
        platform: 'android',
        isActive: false,
        currentTrack: track,
        positionMs: 12_000,
        updatedAtMs: Date.now(),
        isPlaying: false,
        queue: [track],
        currentIndex: 0,
        volume: 0.7,
        repeatMode: 'off',
        shuffle: false,
      },
    });

    const welcome = await client.nextMessage((m) => m.type === 'welcome');
    assert.equal(welcome.protocolVersion, 1);
    assert.equal(welcome.devices.length, 2);

    // 7. Android starts playing -> Desktop must switch activeDeviceId & broadcast devices_update
    client.sendJson({
      type: 'state_update',
      state: {
        deviceId: 'android-1',
        deviceName: 'Test phone',
        platform: 'android',
        isActive: true,
        currentTrack: track,
        positionMs: 45_000,
        updatedAtMs: Date.now(),
        isPlaying: true,
        queue: [track],
        currentIndex: 0,
        volume: 0.75,
        repeatMode: 'off',
        shuffle: false,
      },
    });

    const devUpdate = await client.nextMessage(
      (m) => m.type === 'devices_update' && m.activeDeviceId === 'android-1',
    );
    assert.equal(devUpdate.activeDeviceId, 'android-1');

    // 8. Android pauses -> activeDeviceId MUST remain 'android-1' and isActive remains true
    client.sendJson({
      type: 'state_update',
      state: {
        deviceId: 'android-1',
        deviceName: 'Test phone',
        platform: 'android',
        isActive: false,
        currentTrack: track,
        positionMs: 50_000,
        updatedAtMs: Date.now(),
        isPlaying: false,
        queue: [track],
        currentIndex: 0,
        volume: 0.75,
        repeatMode: 'off',
        shuffle: false,
      },
    });
    await new Promise((r) => setTimeout(r, 50));
    const afterPause = server.getStatus();
    assert.equal(afterPause.activeDeviceId, 'android-1');
    assert.equal(afterPause.states['android-1'].isActive, true);
    assert.equal(afterPause.states['android-1'].isPlaying, false);

    // 9. Desktop sends remote command to paused Android device -> Android receives it
    const cmdRes = server.sendCommandFromDesktop('android-1', 'toggle_play');
    assert.equal(cmdRes.ok, true);
    const receivedCmd = await client.nextMessage((m) => m.type === 'command');
    assert.equal(receivedCmd.action, 'toggle_play');

    // 10. Transfer playback from Android to Desktop
    const transferRes = server.transferFromDesktop(status.deviceId, true);
    assert.equal(transferRes.ok, true);
    const pauseHandoff = await client.nextMessage((m) => m.type === 'pause_for_handoff');
    assert.equal(pauseHandoff.newActiveDeviceId, status.deviceId);
    assert.ok(assumedPlayback);
    assert.equal(assumedPlayback.snapshot.currentTrack.id, 'yt-123');
    assert.equal(assumedPlayback.snapshot.positionMs, 50_000);

    client.close();
  } finally {
    server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('two phones see each other and transfer playback between phones and desktop', async (t) => {
  const tmpDir = makeTempDir();
  const port = await getFreePort();
  const onAssumePlayback = t.mock.fn(msg => server.desktopHandoffProgress(msg.transferId,
    msg.snapshot.currentTrack.id, msg.snapshot.positionMs + Date.now() - msg.snapshot.updatedAtMs));
  const onPauseForHandoff = t.mock.fn();
  const server = new ConnectServer(tmpDir, new StatsStore(tmpDir, 'desktop-test'), {
    onAssumePlayback,
    onPauseForHandoff,
  });
  t.after(() => {
    server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  await server.updateSettings({ enabled: true, port });
  const { deviceId: desktopId, pairingPin } = server.getStatus();
  const currentTrack = { id: 'song', title: 'Song', artist: 'Artist', durationMs: 120_000, source: 'youtube' };
  const playback = {
    currentTrack,
    positionMs: 15_000,
    updatedAtMs: Date.now(),
    isPlaying: true,
    queue: [currentTrack],
    currentIndex: 0,
    volume: 0.75,
    repeatMode: 'off',
    shuffle: false,
  };

  async function connectPhone(deviceId, deviceName) {
    const identity = { deviceId, deviceName, platform: 'android' };
    const response = await fetch(`http://127.0.0.1:${port}/api/connect/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...identity, pin: pairingPin }),
    });
    assert.equal(response.status, 200);
    const { authToken } = await response.json();
    assert.equal(server.getStatus().devices.find((peer) => peer.deviceId === deviceId).isOnline, false);
    const phone = await connectWs(`ws://127.0.0.1:${port}/ws/connect?token=${authToken}`);
    phone.sendJson({ type: 'hello', protocolVersion: 1, ...identity });
    return {
      ...phone,
      deviceId,
      publishPlayback() {
        phone.sendJson({ type: 'state_update', state: { ...identity, ...playback, updatedAtMs: Date.now(), isActive: true } });
      },
      handoff(targetDeviceId, transferId) {
        phone.sendJson({ type: 'handoff_to_device', transferId, fromDeviceId: deviceId, targetDeviceId, playImmediately: true });
      },
    };
  }

  const a = await connectPhone('phone-a', 'Test phone A');
  await a.nextMessage((message) => message.type === 'welcome');
  const b = await connectPhone('phone-b', 'Test phone B');
  const [listForA, listForB] = await Promise.all([
    a.nextMessage((message) => message.type === 'devices_update' && message.devices.filter((peer) => peer.isOnline).length === 3),
    b.nextMessage((message) => message.type === 'welcome'),
  ]);
  for (const { devices } of [listForA, listForB]) {
    assert.deepEqual(devices.map(({ deviceId }) => deviceId).sort(), [desktopId, a.deviceId, b.deviceId].sort());
    assert.ok(devices.every((peer) => peer.isOnline && peer.lastSeenAtMs > 0));
    assert.equal(devices.find((peer) => peer.isActive).deviceId, desktopId);
  }

  a.publishPlayback();
  await a.nextMessage((message) => message.type === 'devices_update' && message.activeDeviceId === a.deviceId);
  a.handoff(b.deviceId, 'a-to-b');
  const assumedB = await b.nextMessage(message => message.type === 'assume_playback' && message.transferId === 'a-to-b');
  assert.equal(server.getStatus().activeDeviceId, a.deviceId);
  b.publishPlayback();
  const pausedA = await a.nextMessage(message => message.type === 'pause_for_handoff' && message.transferId === 'a-to-b');
  assert.equal(pausedA.newActiveDeviceId, b.deviceId);
  assert.equal(assumedB.sourceDeviceId, a.deviceId);
  assert.deepEqual(assumedB.snapshot.queue, [currentTrack]);
  assert.equal(assumedB.snapshot.positionMs, playback.positionMs);
  assert.equal(assumedB.snapshot.isPlaying, true);

  b.publishPlayback();
  b.handoff(desktopId, 'b-to-desktop');
  await b.nextMessage((message) => message.type === 'pause_for_handoff' && message.transferId === 'b-to-desktop');
  assert.equal(onAssumePlayback.mock.calls[0].arguments[0].sourceDeviceId, b.deviceId);
  assert.equal(server.getStatus().activeDeviceId, desktopId);

  server.updateDesktopState({...playback, updatedAtMs:Date.now()});
  assert.equal(server.transferFromDesktop(a.deviceId).ok, true);
  const assumedA = await a.nextMessage((message) => message.type === 'assume_playback');
  assert.equal(assumedA.sourceDeviceId, desktopId);
  a.publishPlayback();
  await a.nextMessage(m => m.type === 'devices_update' && m.activeDeviceId === a.deviceId);
  assert.equal(onPauseForHandoff.mock.calls.at(-1).arguments[0].newActiveDeviceId, a.deviceId);

  b.close();
  const { devices } = await a.nextMessage((message) => message.type === 'devices_update' &&
    message.devices.find((peer) => peer.deviceId === b.deviceId)?.isOnline === false &&
    message.activeDeviceId === a.deviceId);
  assert.ok(devices.find((peer) => peer.deviceId === b.deviceId).lastSeenAtMs >= playback.updatedAtMs);
  a.handoff(b.deviceId, 'to-offline');
  const error = await a.nextMessage((message) => message.type === 'error' && message.refId === 'to-offline');
  assert.equal(error.code, 'DEVICE_OFFLINE');
  assert.equal(server.getStatus().activeDeviceId, a.deviceId);
  a.close();
});

test('Connect live sync coalesces queue, lyrics and volume and interops with legacy peers', async (t) => {
  const tmpDir = makeTempDir();
  const port = await getFreePort();
  const onLiveSync = t.mock.fn();
  const server = new ConnectServer(tmpDir, new StatsStore(tmpDir, 'desktop-test'), { onLiveSync });
  const sockets = [];
  t.after(() => {
    for (const socket of sockets) socket.close();
    server.stop();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
  await server.updateSettings({ enabled: true, port });
  const { deviceId: desktopId, pairingPin } = server.getStatus();
  const base = `http://127.0.0.1:${port}`;
  const websocketUrl = `ws://127.0.0.1:${port}/ws/connect`;
  const first = { id: 'song-a', title: 'First', artist: 'Artist', source: 'youtube', durationMs: 120_000 };
  const second = { ...first, id: 'song-b', title: 'Second' };
  const playback = {
    currentTrack: first, positionMs: 13_000, updatedAtMs: Date.now(), isPlaying: true, queue: [first],
    currentIndex: 0, volume: 0.6, repeatMode: 'off', shuffle: false,
  };
  server.updateDesktopState(playback);

  async function connect(deviceId, platform, liveSync, playbackState) {
    const identity = { deviceId, deviceName: deviceId, platform };
    const response = await fetch(`${base}/api/connect/pair`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...identity, pin: pairingPin }),
    });
    assert.equal(response.status, 200);
    const { authToken } = await response.json();
    const peer = await connectWs(`${websocketUrl}?token=${authToken}`);
    sockets.push(peer);
    peer.sendJson({
      type: 'hello', protocolVersion: 1, ...identity, capabilities: liveSync ? { liveSync } : undefined,
      state: playbackState && { ...playbackState, ...identity },
    });
    const welcome = await peer.nextMessage(message => message.type === 'welcome');
    return { ...peer, identity, welcome, authToken };
  }

  const liveUpdate = message => message.type === 'live_sync_update';
  const phone = await connect('phone-live', 'android', true);
  const pi = await connect('pi-live', 'desktop', true);
  const legacyPi = await connect('pi-legacy', 'desktop', false);
  const legacy = await connect('phone-legacy', 'android', false);
  assert.ok(phone.welcome.liveSync);
  assert.equal(legacy.welcome.liveSync, undefined);
  const queue = { tracks: [first, second], currentIndex: 0 };
  const lyrics = { trackId: first.id, offsetMs: -120, tempoRatio: 1.08, tempoMode: 'manual' };
  const publish = (peer, sequence, patch) => peer.sendJson({
    type: 'live_sync', sequence, patch, originPeerId: 'spoofed',
  });
  publish(phone, 1, { queue, volume: 0.2 });
  publish(phone, 2, { lyrics, volume: 0.45 });
  publish(phone, 1, { volume: 0.1 });
  const update = await pi.nextMessage(message => liveUpdate(message) && message.originPeerId === phone.identity.deviceId);
  assert.equal(update.patch.volume, 0.45);
  assert.deepEqual(update.patch.lyrics, lyrics);
  assert.deepEqual(update.patch.queue.tracks.map(track => track.id), [first.id, second.id]);
  assert.deepEqual(onLiveSync.mock.calls.at(-1).arguments, [update]);
  const oldState = await legacy.nextMessage(message => message.type === 'state_update' && message.state.volume === 0.45);
  assert.equal(oldState.state.deviceId, desktopId);
  assert.deepEqual(oldState.state.queue.map(track => track.id), [first.id, second.id]);
  assert.equal(oldState.state.positionMs, playback.positionMs);

  publish(pi, 1, update.patch);
  await assert.rejects(phone.nextMessage(message => liveUpdate(message) && message.revision >= update.revision, 220), /Timed out/);
  assert.equal(onLiveSync.mock.calls.length, 1);
  const late = await connect('late-pi', 'desktop', true);
  assert.deepEqual(late.welcome.liveSync, { revision: update.revision, patch: update.patch });

  legacy.sendJson({ type: 'state_update', state: { ...playback, ...legacy.identity, isActive: true, volume: 0.3 } });
  const legacyEdit = await pi.nextMessage(message => liveUpdate(message) && message.originPeerId === legacy.identity.deviceId);
  assert.equal(legacyEdit.patch.volume, 0.3);
  assert.ok(legacyEdit.revision > update.revision);
  assert.equal(server.getStatus().activeDeviceId, legacy.identity.deviceId);
  server.updateDesktopLiveSync({ volume: 0.8 });
  const volumeCommand = await legacy.nextMessage(message => message.type === 'command' && message.action === 'set_volume');
  assert.equal(volumeCommand.value, 0.8);
  const fromDesktop = await pi.nextMessage(message => liveUpdate(message) && message.originPeerId === desktopId && message.patch.volume === 0.8);
  assert.ok(fromDesktop.revision > legacyEdit.revision);
  legacy.sendJson({ type: 'state_update', state: { ...playback, ...legacy.identity, isActive: true, volume: 0.8 } });
  await assert.rejects(pi.nextMessage(message => liveUpdate(message) && message.revision > fromDesktop.revision, 220), /Timed out/);
  await assert.rejects(legacy.nextMessage(liveUpdate, 100), /Timed out/);
  assert.equal(legacyPi.welcome.liveSync, undefined);
  const stateResponse = await fetch(`${base}/api/connect/state`, { headers: { Authorization: `Bearer ${legacyPi.authToken}` } });
  assert.equal(stateResponse.status, 200);
  const state = await stateResponse.json();
  assert.equal(state.states[legacy.identity.deviceId].volume, 0.8);

  const takeover = await connect('legacy-takeover', 'android', false, {
    ...playback, currentTrack: second, queue: [second], isActive: true, volume: 0.55,
  });
  const initialState = await pi.nextMessage(message => liveUpdate(message) &&
    message.originPeerId === takeover.identity.deviceId);
  assert.equal(takeover.welcome.activeDeviceId, takeover.identity.deviceId);
  assert.equal(initialState.patch.volume, 0.55);
  assert.deepEqual(initialState.patch.queue.tracks.map(track => track.id), [second.id]);

  takeover.sendJson({
    type: 'transfer_request', transferId: 'legacy-fresh-snapshot', fromDeviceId: takeover.identity.deviceId,
    targetDeviceId: pi.identity.deviceId, playImmediately: true,
    snapshot: { ...playback, ...takeover.identity, queue: [first, second], isActive: true, volume: 0.7 },
  });
  const handoff = await pi.nextMessage(message => message.type === 'assume_playback' &&
    message.transferId === 'legacy-fresh-snapshot');
  assert.equal(handoff.snapshot.volume, 0.7);
  assert.deepEqual(handoff.snapshot.queue.map(track => track.id), [first.id, second.id]);
});

test('ConnectServer cleans up stale sockets on rapid reconnect without duplicate device entries', (t) => {
  const tmpDir = makeTempDir();
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const server = new ConnectServer(tmpDir, new StatsStore(tmpDir, 'desktop-test'));
  const makeClient = (socketId, deviceId) => ({
    id: socketId,
    auth: { deviceId, deviceName: 'Phone', platform: 'android' },
    socket: { destroyed: false, writable: true },
    sendJson: t.mock.fn(() => true),
    close: t.mock.fn(),
  });

  const first = makeClient('sock-1', 'phone-rapid');
  const second = makeClient('sock-2', 'phone-rapid');

  server.handleWsConnection(first);
  // Rapid reconnect before `first` disconnects or `second` sends `hello`
  server.handleWsConnection(second);

  assert.equal(first.close.mock.callCount(), 1);
  assert.equal(server.getStatus().devices.filter((d) => d.deviceId === 'phone-rapid').length, 1);

  // Late disconnect event from `first` must not mark `phone-rapid` offline
  server.handleWsDisconnect(first);
  assert.equal(server.getStatus().devices.find((d) => d.deviceId === 'phone-rapid').isOnline, true);

  // Commands must route to `second`, not `first`
  assert.equal(server.sendCommandFromDesktop('phone-rapid', 'pause').ok, true);
  assert.equal(first.sendJson.mock.callCount(), 0);
  assert.equal(second.sendJson.mock.callCount(), 1);
});

test('ConnectServer rolls back activeDeviceId when target handoff device goes offline mid-request', (t) => {
  const tmpDir = makeTempDir();
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const server = new ConnectServer(tmpDir, new StatsStore(tmpDir, 'desktop-test'));
  const desktopId = server.getStatus().deviceId;

  const track = { id: 'yt-99', title: 'Track', artist: 'Artist', durationMs: 180_000, source: 'youtube' };
  server.updateDesktopState({
    currentTrack: track,
    positionMs: 10_000,
    updatedAtMs: Date.now(),
    isPlaying: true,
    queue: [track],
    currentIndex: 0,
    volume: 0.8,
    repeatMode: 'off',
    shuffle: false,
  });

  // Case 1: target socket is already destroyed before transfer starts
  const deadTarget = {
    id: 'sock-dead',
    auth: { deviceId: 'phone-dead', deviceName: 'Dead Phone', platform: 'android' },
    socket: { destroyed: true, writable: false },
    sendJson: t.mock.fn(() => false),
    close: t.mock.fn(),
  };
  server.handleWsConnection(deadTarget);
  const res1 = server.transferFromDesktop('phone-dead', true);
  assert.equal(res1.ok, false);
  assert.equal(server.getStatus().activeDeviceId, desktopId);
  assert.equal(server.getStatus().devices.some((d) => d.deviceId === 'phone-dead' && d.isOnline), false);

  // Case 2: target socket appears alive initially but sendJson fails mid-request
  const droppingTarget = {
    id: 'sock-drop',
    auth: { deviceId: 'phone-drop', deviceName: 'Dropping Phone', platform: 'android' },
    socket: { destroyed: false, writable: true },
    sendJson: t.mock.fn(() => false),
    close: t.mock.fn(),
  };
  server.handleWsConnection(droppingTarget);
  const res2 = server.transferFromDesktop('phone-drop', true);
  assert.equal(res2.ok, false);
  assert.equal(server.getStatus().activeDeviceId, desktopId);
  assert.equal(server.getStatus().states[desktopId].isActive, true);
  assert.equal(server.getStatus().devices.some((d) => d.deviceId === 'phone-drop' && d.isOnline), false);
});

test('getLocalAddresses prioritizes physical LAN RFC1918 over VPN/CGNAT and virtual interfaces', () => {
  const mkAddr = (address) => ({
    address,
    netmask: '255.255.255.0',
    family: 'IPv4',
    mac: '00:00:00:00:00:00',
    internal: false,
    cidr: `${address}/24`,
  });

  const ranked = getLocalAddresses({
    lo: [{ ...mkAddr('127.0.0.1'), internal: true }],
    utun420: [mkAddr('100.126.154.26')],
    docker0: [mkAddr('172.17.0.1')],
    tailscale0: [mkAddr('100.80.1.2')],
    wlan0: [mkAddr('192.168.178.22')],
  });

  assert.equal(ranked[0].iface, 'wlan0');
  assert.equal(ranked[0].address, '192.168.178.22');
  assert.equal(ranked[0].isTailscale, false);

  // Virtual bridge RFC1918 comes before CGNAT/VPN fallback
  assert.equal(ranked[1].iface, 'docker0');
  // CGNAT/VPN addresses are kept as fallback at the end
  assert.deepEqual(
    ranked.slice(2).map((a) => a.address),
    ['100.126.154.26', '100.80.1.2'],
  );

  // When only VPN/CGNAT exists, it is still returned as fallback
  const vpnOnly = getLocalAddresses({
    utun420: [mkAddr('100.126.154.26')],
  });
  assert.equal(vpnOnly.length, 1);
  assert.equal(vpnOnly[0].address, '100.126.154.26');
  assert.equal(vpnOnly[0].isTailscale, true);
});

async function transaction(t, local = false, controlled = false) {
  const dir = makeTempDir();
  const pause = t.mock.fn();
  const assume = t.mock.fn();
  const server = new ConnectServer(dir, new StatsStore(dir, 'desktop-test'), {
    onPauseForHandoff: pause, onAssumePlayback: assume,
    localCopy: async () => ({ id: 'song', hash: 'a'.repeat(64) }),
  });
  t.after(() => { server.stop(); fs.rmSync(dir, { recursive:true, force:true }); });
  const track = { id:'song', title:'Song', artist:'Artist', durationMs:90000,
    source: local ? 'local' : 'youtube' };
  const state = { currentTrack:track, positionMs:1000, updatedAtMs:Date.now(), isPlaying:true,
    queue:[track], currentIndex:0, volume:1, repeatMode:'off', shuffle:false };
  server.updateDesktopState(state);
  const messages = [];
  const phone = { id:'socket', auth:{deviceId:'phone',deviceName:'Phone',platform:'android'},
    socket:{destroyed:false,writable:true},sendJson:msg=>{ messages.push(msg); return true; },close(){} };
  server.handleWsConnection(phone);
  server.handleWsMessage(phone,{type:'hello',capabilities:{transactionalHandoff:true}});
  const events = [];
  const hub = { ...phone, id:'hub', auth:{deviceId:'hub',deviceName:'Pi',platform:'rpi'},
    sendJson:msg=>{ events.push(msg); return true; } };
  const req = {type:'transfer_request',transferId:'move',fromDeviceId:'hub',targetDeviceId:'phone',
    atomicHandoff:true,expectedSourceDeviceId:server.getStatus().deviceId,expectedTrackId:'song',playImmediately:true};
  if (controlled) server.handleWsConnection(hub);
  const result = controlled ? server.handleTransferRequest(req,hub) : server.awaitDesktopTransfer('phone',true);
  if (local) await new Promise(resolve => setImmediate(resolve));
  const prepare = messages.find(m=>m.type==='handoff' && m.phase==='prepare');
  const reply = (phase,extra={})=>server.handleWsMessage(phone,phase==='state_update'
    ? { type:phase,...extra } : {...prepare,snapshot:null,phase,
      ...(phase === 'started' ? {trackId:track.id,positionMs:state.positionMs + Date.now() - state.updatedAtMs} : {}), ...extra});
  return { server, messages, reply, pause, result, state, phone, assume, prepare, events, hub, req };
}

test('transactional transfer only pauses after a matching, on-time started', async t => {
  let now = Date.now();
  t.mock.method(Date,'now',()=>now);
  const { server, messages, reply, pause, result, state } = await transaction(t);
  reply('started');
  reply('ready');
  reply('ready');
  reply('state_update',{state:{...state,isActive:true}});
  assert.equal(messages.filter(m=>m.phase==='commit').length,1);
  now = messages.find(m=>m.phase==='commit').startAtMs;
  reply('started',{transferId:'wrong'});
  assert.equal(pause.mock.callCount(),0);
  reply('started');
  reply('started');
  assert.equal((await result).ok,true);
  assert.equal(server.getStatus().activeDeviceId,'phone');
  assert.equal(pause.mock.callCount(),1);
});

for (const reason of ['failed','timeout','disconnect','hash','pause']) {
  test('transaction rolls back without pausing or restarting source on '+reason, async t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
    const { server, messages, reply, pause, result, state, phone } = await transaction(t,reason==='hash');
    if (reason==='failed') reply('rollback');
    else if (reason==='pause') server.updateDesktopState({...state,isPlaying:false});
    else if (reason==='disconnect') server.handleWsDisconnect(phone);
    else reply('ready',reason==='hash'?{contentHash:'b'.repeat(64)}:{});
    if (reason==='timeout') t.mock.timers.tick(10001);
    reply('started');
    assert.equal((await result).ok,false);
    assert.ok(messages.some(m=>m.phase==='rollback'));
    assert.equal(pause.mock.callCount(),0);
    const status = server.getStatus();
    assert.equal(status.activeDeviceId,status.deviceId);
    assert.equal(status.states[status.deviceId].isPlaying,reason!=='pause');
  });
}

test('v2 desktop target enforces the lease and waits for matching playback', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const { server, messages, phone, state, assume, prepare, reply, result } = await transaction(t);
  const welcome = messages.find(m => m.type === 'welcome');
  assert.equal(welcome.protocolVersion, 2);
  assert.equal(welcome.capabilities.transactionalHandoff, true);
  assert.ok(prepare.expiresAtMs - Date.now() <= 10000);
  reply('ready');
  t.mock.timers.tick(prepare.startAtMs - Date.now());
  reply('started');
  assert.equal((await result).ok, true);
  server.updateDesktopState({...state,isPlaying:false});
  const send = msg => server.handleWsMessage(phone,msg);
  send({type:'state_update',state:{...state,isActive:true}});
  send({type:'offline_plan',version:1,readyMs:125000,decisions:[]});
  assert.equal(server.getStatus().states.phone.offlineReadyMinutes,2);
  const frame = {...prepare, transferId:'back', fromDeviceId:'phone', targetDeviceId:welcome.activeDeviceId,
    startAtMs:Date.now()+500, expiresAtMs:Date.now()+5000, snapshot:state};
  send({...frame,expiresAtMs:Date.now()+10001});
  assert.ok(messages.some(m => m.transferId==='back' && m.phase==='rollback'));
  send(frame);
  assert.ok(messages.some(m => m.transferId==='back' && m.phase==='ready'));
  send({...frame,phase:'commit',snapshot:null});
  t.mock.timers.tick(499);
  assert.equal(assume.mock.callCount(),0);
  t.mock.timers.tick(1);
  assert.equal(assume.mock.callCount(),1);
  assert.equal(server.getStatus().activeDeviceId,'phone');
  server.updateDesktopState(state);
  assert.equal(server.getStatus().activeDeviceId,'phone');
  server.desktopHandoffProgress('back','song',state.positionMs+Date.now()-state.updatedAtMs);
  assert.ok(messages.some(m => m.transferId==='back' && m.phase==='started'));
  assert.equal(server.getStatus().activeDeviceId,welcome.activeDeviceId);
});

test('Android local transfer to Desktop resolves contentHash against the indexed copy', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {server, prepare, reply, result, state, phone, assume, messages} = await transaction(t,true);
  assert.equal(prepare.contentHash,'a'.repeat(64));
  assert.equal('sha256' in prepare.snapshot.currentTrack,false);
  reply('ready',{startAtMs:prepare.startAtMs+1});
  assert.equal(messages.some(m=>m.phase==='commit'),false);
  reply('ready');
  t.mock.timers.tick(prepare.startAtMs-Date.now());
  reply('started');
  assert.equal((await result).ok,true);
  server.updateDesktopState({...state,isPlaying:false});
  const remoteTrack = {...state.currentTrack,id:'android-library-id'};
  const snapshot = {...state,currentTrack:remoteTrack,queue:[remoteTrack]};
  server.handleWsMessage(phone,{type:'transfer_request',transferId:'local-back',
    fromDeviceId:'phone',targetDeviceId:prepare.fromDeviceId,snapshot,playImmediately:true,
    contentHash:prepare.contentHash});
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(4000);
  assert.equal(assume.mock.calls[0].arguments[0].snapshot.currentTrack.id,'song');
  server.updateDesktopState(state);
  server.desktopHandoffProgress('local-back','song',state.positionMs+Date.now()-state.updatedAtMs);
  assert.ok(messages.some(m=>m.phase==='started' && m.transferId==='local-back'));
});

test('pairing replaces offline namesakes only on the same platform and persists the change', (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = new ConnectServer(dir, new StatsStore(dir, 'desktop-test'));
  server.registerPairedDevice('old', 'Phone', 'android');
  server.registerPairedDevice('other', 'Tablet', 'android');
  server.registerPairedDevice('desktop', 'Phone', 'desktop');
  server.registerPairedDevice('new', 'Phone', 'android');

  const restored = new ConnectServer(dir, new StatsStore(dir, 'desktop-test'));
  assert.deepEqual(restored.getStatus().pairedDevices.map(d => d.deviceId), ['other', 'desktop', 'new']);
});

test('Connect keeps online namesakes, hides offline duplicates and prunes them on reconnect', (t) => {
  const dir = makeTempDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const server = new ConnectServer(dir, new StatsStore(dir, 'desktop-test'));
  const connect = (deviceId, id) => {
    const client = {
      id, auth: { deviceId, deviceName: 'Phone', platform: 'android' },
      socket: { destroyed: false, writable: true },
      sendJson: () => true, close: t.mock.fn(),
    };
    server.handleWsConnection(client);
    return client;
  };
  const phones = () => server.getStatus().devices.filter(d => d.platform === 'android').map(d => d.deviceId);
  server.registerPairedDevice('first', 'Phone', 'android');
  const first = connect('first', 'a');
  server.registerPairedDevice('second', 'Phone', 'android');
  const second = connect('second', 'b');
  assert.deepEqual(phones(), ['first', 'second']);
  assert.equal(server.getStatus().pairedDevices.length, 2);

  server.handleWsDisconnect(first);
  assert.deepEqual(phones(), ['second']);
  server.handleWsDisconnect(second);
  assert.deepEqual(phones(), ['first', 'second']);
  connect('second', 'c');
  assert.deepEqual(server.getStatus().pairedDevices.map(d => d.deviceId), ['second']);
});

test('Pi transaction commits once after token, track and position match', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {server, req, hub, result, reply, state, events, messages, pause} = await transaction(t,false,true);
  assert.equal(result.ok,true);
  assert.equal(server.handleTransferRequest(req,hub).ok,true);
  assert.equal(server.handleTransferRequest({...req,transferId:'second'},hub).ok,false);
  assert.equal(messages.filter(m=>m.phase==='prepare').length,1);
  reply('ready');
  t.mock.timers.tick(1500);
  reply('started',{transferId:'old'});
  reply('started',{trackId:'wrong'});
  reply('state_update',{state:{...state,updatedAtMs:Date.now(),positionMs:60000}});
  assert.equal(pause.mock.callCount(),0);
  reply('state_update',{state:{...state,updatedAtMs:Date.now(),positionMs:2500}});
  reply('started');
  assert.equal(server.handleTransferRequest(req,hub).ok,false);
  assert.equal(pause.mock.callCount(),1);
  const phases = events.filter(m=>m.type==='handoff_status');
  assert.deepEqual(phases.map(m=>m.phase),['prepare','target_ack','commit_pause_source','committed']);
  assert.ok(phases.every(m=>m.fromDeviceId===req.expectedSourceDeviceId && m.trackId==='song' &&
    m.transferId==='move' && m.targetDeviceId==='phone'));
});

for (const reason of ['TIMEOUT','DISCONNECTED','LOCAL_TRACK_UNSUPPORTED','TARGET_REJECTED','SOURCE_CHANGED']) {
  test('Pi rollback keeps source playing on ' + reason, async t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
    const {server,phone,req,reply,events,pause,state} = await transaction(t,false,true);
    reply('ready');
    t.mock.timers.tick(1500);
    reply('started',{positionMs:80000});
    assert.equal(pause.mock.callCount(),0);
    if (reason==='DISCONNECTED') server.handleWsDisconnect(phone);
    if (reason==='LOCAL_TRACK_UNSUPPORTED')
      server.handleWsMessage(phone,{type:'error',refId:'move',code:reason,message:'Missing copy'});
    if (reason==='TARGET_REJECTED') reply('rollback');
    if (reason==='SOURCE_CHANGED') server.updateDesktopState({...state,currentTrack:{...state.currentTrack,id:'new'}});
    t.mock.timers.tick(6500);
    reply('started');
    const source = req.expectedSourceDeviceId;
    assert.equal(server.getStatus().activeDeviceId,source);
    assert.equal(server.getStatus().states[source].isPlaying,true);
    assert.equal(pause.mock.callCount(),0);
    assert.deepEqual(events.filter(m=>m.phase==='rollback').map(m=>m.reason),[reason]);
    assert.match(server.handleTransferRequest({...req,transferId:'offline',targetDeviceId:'absent'}).error,/DEVICE_OFFLINE/);
    assert.match(server.handleTransferRequest({...req,transferId:'self',targetDeviceId:source}).error,/already active/);
  });
}

test('failed Desktop load cancels speculative playback and leaves phone untouched', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {server,prepare,result,reply,state,assume,messages} = await transaction(t);
  reply('ready');
  t.mock.timers.tick(1500);
  reply('started');
  assert.equal((await result).ok,true);
  server.updateDesktopState({...state,isPlaying:false});
  reply('state_update',{state:{...state,isActive:true}});
  const back = server.awaitDesktopTransfer(prepare.fromDeviceId,true);
  t.mock.timers.tick(1500);
  const {transferId} = assume.mock.calls[0].arguments[0];
  server.desktopHandoffProgress('old','song',4000);
  server.desktopHandoffProgress(transferId,'song',null);
  server.desktopHandoffProgress(transferId,'song',4000);
  assert.match((await back).error,/LOAD_FAILED/);
  assert.equal(server.getStatus().activeDeviceId,'phone');
  assert.ok(!messages.some(m=>m.type==='pause_for_handoff'));
});

test('paused target invalidates earlier evidence before a metadata-free started', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {server,reply,state,result,pause,phone} = await transaction(t);
  reply('ready');
  t.mock.timers.tick(1500);
  const synced = {...state,updatedAtMs:Date.now(),positionMs:2500};
  reply('state_update',{state:synced});
  reply('state_update',{state:{...synced,isPlaying:false}});
  reply('started',{trackId:undefined,positionMs:undefined});
  t.mock.timers.tick(6500);
  assert.match((await result).error,/TIMEOUT/);
  assert.equal(pause.mock.callCount(),0);
  server.handleWsMessage(phone,{type:'state_update',state:{...synced,isActive:false}});
  assert.match(server.transferFromDesktop('phone').error,/already active or playing/);
});

test('a source seek invalidates the snapshot and stale controller retries fail', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {server,state,hub,req,reply,pause,events} = await transaction(t,false,true);
  reply('ready');
  server.updateDesktopState({...state,positionMs:45000});
  t.mock.timers.tick(1500);
  reply('started');
  assert.equal(events.find(m=>m.phase==='rollback').reason,'SOURCE_CHANGED');
  assert.equal(pause.mock.callCount(),0);
  assert.match(server.handleTransferRequest({...req,transferId:'retry',expectedTrackId:'old'},hub).error,/Source changed/);
});

test('failed pause delivery rolls back the prepared target without clearing the source', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {server,reply,pause,result,messages,prepare} = await transaction(t);
  pause.mock.mockImplementation(()=>false);
  reply('ready');
  t.mock.timers.tick(1500);
  reply('started');
  assert.match((await result).error,/SOURCE_OFFLINE/);
  assert.equal(server.getStatus().states[prepare.fromDeviceId].isPlaying,true);
  assert.equal(messages.filter(m=>m.phase==='rollback').length,1);
});

test('hung local verification fails before sending a prepare', async t => {
  t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.now()});
  const {server,reply,state,events,req} = await transaction(t,false,true);
  reply('rollback');
  server.hooks.localCopy = () => new Promise(()=>{});
  server.updateDesktopState({...state,currentTrack:{...state.currentTrack,source:'local'}});
  const result = server.awaitDesktopTransfer('phone',true);
  t.mock.timers.tick(1500);
  assert.match((await result).error,/TIMEOUT/);
  assert.equal(server.getStatus().activeDeviceId,req.expectedSourceDeviceId);
  assert.equal(events.filter(m=>m.phase==='prepare').length,1);
});
