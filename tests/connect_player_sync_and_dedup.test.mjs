import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const {
  resolveConnectPlaybackDisplay,
  deduplicateConnectDevices,
  connectRepeatToLocal,
  formatConnectTrackToDisplay,
} = require('../dist/shared/connectDisplay.js');
const { ConnectServer } = require('../dist/main/connectServer.js');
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
  return fs.mkdtempSync(path.join(os.tmpdir(), 'archivetune-connect-sync-dedup-'));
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

test('resolveConnectPlaybackDisplay keeps expanded player synced to active remote Connect track instead of stale local track', () => {
  const localTrack = {
    id: 'local-undertale',
    title: 'Undertale - The Finale (Finale Remix)',
    artist: 'Toby Fox',
    duration: 210,
    source: 'local',
  };
  const remoteTrack = {
    id: 'yt-moonlight-shadow',
    title: 'nightcore-moonlight shadow',
    artist: 'Magoři CZ',
    album: 'Nightcore Hits',
    thumbnailUrl: 'https://example.com/moonlight.jpg',
    durationMs: 185_000,
    source: 'youtube',
  };
  const queueNext = {
    id: 'yt-next-song',
    title: 'Everytime We Touch',
    artist: 'Cascada',
    durationMs: 200_000,
    source: 'youtube',
  };

  const connectStatus = {
    enabled: true,
    port: 27481,
    deviceId: 'desktop-linux-1',
    deviceName: 'Arch Desktop',
    activeDeviceId: 'oppo-phone-2',
    pairedCount: 1,
    connectedCount: 1,
    devices: [
      {
        deviceId: 'desktop-linux-1',
        deviceName: 'Arch Desktop',
        platform: 'linux',
        isOnline: true,
        isActive: false,
        lastSeenAtMs: 1_000,
      },
      {
        deviceId: 'oppo-phone-2',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        isOnline: true,
        isActive: true,
        lastSeenAtMs: 2_000,
      },
    ],
    states: {
      'oppo-phone-2': {
        deviceId: 'oppo-phone-2',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        isActive: true,
        isPlaying: true,
        positionMs: 42_500,
        updatedAtMs: Date.now(),
        currentTrack: remoteTrack,
        queue: [remoteTrack, queueNext],
        currentIndex: 0,
        volume: 0.72,
        repeatMode: 'all',
        shuffle: true,
      },
    },
  };

  const resolvedWithLocalPaused = resolveConnectPlaybackDisplay({
    connectStatus,
    localTrack,
    localIsPlaying: false,
    localDurationSec: 0,
    localVolume: 0.4,
    localShuffle: false,
    localRepeat: 'none',
  });

  assert.equal(resolvedWithLocalPaused.isRemoteControl, true);
  assert.equal(resolvedWithLocalPaused.targetDeviceId, 'oppo-phone-2');
  assert.equal(resolvedWithLocalPaused.remoteDevice?.deviceName, 'OPPO Find X9 Pro');
  assert.deepEqual(resolvedWithLocalPaused.displayTrack, formatConnectTrackToDisplay(remoteTrack));
  assert.equal(resolvedWithLocalPaused.displayTrack?.title, 'nightcore-moonlight shadow');
  assert.equal(resolvedWithLocalPaused.displayTrack?.artist, 'Magoři CZ');
  assert.equal(resolvedWithLocalPaused.isPlaying, true);
  assert.equal(resolvedWithLocalPaused.durationSec, 185);
  assert.equal(resolvedWithLocalPaused.volume, 0.72);
  assert.equal(resolvedWithLocalPaused.shuffle, true);
  assert.equal(resolvedWithLocalPaused.repeat, 'all');
  assert.equal(resolvedWithLocalPaused.queue.length, 2);
  assert.equal(resolvedWithLocalPaused.queue[1].title, 'Everytime We Touch');
  assert.equal(resolvedWithLocalPaused.currentIndex, 0);

  // Also verify null localTrack (e.g. cold desktop start with remote playing) does not yield null displayTrack
  const resolvedWithNullLocal = resolveConnectPlaybackDisplay({
    connectStatus,
    localTrack: null,
    localIsPlaying: false,
    localDurationSec: 0,
  });
  assert.equal(resolvedWithNullLocal.isRemoteControl, true);
  assert.equal(resolvedWithNullLocal.displayTrack?.id, 'yt-moonlight-shadow');
});

test('resolveConnectPlaybackDisplay mirrors playing remote when desktop is idle and returns cleanly on transfer to PC', () => {
  const localTrack = {
    id: 'local-1',
    title: 'Local Symphony',
    artist: 'Orchestra',
    duration: 300,
    source: 'local',
  };
  const remoteTrack = {
    id: 'remote-1',
    title: 'Remote Nightcore',
    artist: 'Magoři CZ',
    durationMs: 150_000,
    source: 'youtube',
  };

  // Scenario A: activeDeviceId has not switched yet, but local is idle/paused and remote device is actively playing
  const handoffRaceStatus = {
    enabled: true,
    port: 27481,
    deviceId: 'desktop-1',
    deviceName: 'Arch Desktop',
    activeDeviceId: 'desktop-1',
    devices: [
      { deviceId: 'desktop-1', deviceName: 'Arch Desktop', platform: 'linux', isOnline: true, isActive: true, lastSeenAtMs: 1000 },
      { deviceId: 'oppo-1', deviceName: 'OPPO Find X9 Pro', platform: 'android', isOnline: true, isActive: false, lastSeenAtMs: 2000 },
    ],
    states: {
      'oppo-1': {
        deviceId: 'oppo-1',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        isActive: false,
        isPlaying: true,
        positionMs: 12_000,
        updatedAtMs: Date.now(),
        currentTrack: remoteTrack,
        queue: [remoteTrack],
        currentIndex: 0,
        volume: 0.9,
        repeatMode: 'one',
        shuffle: false,
      },
    },
  };

  const mirrored = resolveConnectPlaybackDisplay({
    connectStatus: handoffRaceStatus,
    localTrack,
    localIsPlaying: false,
    localDurationSec: 300,
    localVolume: 0.5,
    localShuffle: false,
    localRepeat: 'none',
  });
  assert.equal(mirrored.isRemoteControl, true);
  assert.equal(mirrored.displayTrack?.title, 'Remote Nightcore');
  assert.equal(mirrored.repeat, 'one');

  // Scenario B: User clicks "Transfer to PC" -> activeDeviceId is desktop-1 and remote is paused/offline
  const transferredBack = resolveConnectPlaybackDisplay({
    connectStatus: {
      ...handoffRaceStatus,
      states: {
        'oppo-1': {
          ...handoffRaceStatus.states['oppo-1'],
          isPlaying: false,
        },
      },
    },
    localTrack,
    localIsPlaying: true,
    localDurationSec: 300,
    localVolume: 0.65,
    localShuffle: true,
    localRepeat: 'all',
  });
  assert.equal(transferredBack.isRemoteControl, false);
  assert.equal(transferredBack.displayTrack?.id, 'local-1');
  assert.equal(transferredBack.isPlaying, true);
  assert.equal(transferredBack.volume, 0.65);
  assert.equal(transferredBack.shuffle, true);
  assert.equal(transferredBack.repeat, 'all');

  // Helper smoke check
  assert.equal(connectRepeatToLocal('off'), 'none');
  assert.equal(connectRepeatToLocal('one'), 'one');
  assert.equal(connectRepeatToLocal('all'), 'all');
});

test('deduplicateConnectDevices suppresses stale offline duplicate entries sharing platform and deviceName', () => {
  const deduped = deduplicateConnectDevices(
    [
      {
        deviceId: 'desktop-1',
        deviceName: 'Arch Desktop',
        platform: 'linux',
        isOnline: true,
        isActive: false,
        lastSeenAtMs: 1000,
      },
      {
        deviceId: 'oppo-stale-offline',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        isOnline: false,
        isActive: false,
        lastSeenAtMs: 1000,
      },
      {
        deviceId: 'oppo-live-online',
        deviceName: ' oppo find x9 pro ',
        platform: 'android',
        isOnline: true,
        isActive: true,
        lastSeenAtMs: 2000,
      },
      {
        deviceId: 'ipad-1',
        deviceName: 'iPad Pro',
        platform: 'ios',
        isOnline: false,
        isActive: false,
        lastSeenAtMs: 1500,
      },
    ],
    'oppo-live-online'
  );

  assert.equal(deduped.length, 3);
  const oppos = deduped.filter((d) => d.platform === 'android');
  assert.equal(oppos.length, 1);
  assert.equal(oppos[0].deviceId, 'oppo-live-online');
  assert.equal(oppos[0].isOnline, true);

  // Also works when online entry precedes stale offline entry
  const reverseOrder = deduplicateConnectDevices(
    [
      {
        deviceId: 'oppo-live-online',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        isOnline: true,
        isActive: false,
        lastSeenAtMs: 2000,
      },
      {
        deviceId: 'oppo-stale-offline',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        isOnline: false,
        isActive: false,
        lastSeenAtMs: 5000,
      },
    ],
    null
  );
  assert.equal(reverseOrder.length, 1);
  assert.equal(reverseOrder[0].deviceId, 'oppo-live-online');
});

test('ConnectServer prunes stale offline device duplicates when a device re-pairs with a new deviceId', async () => {
  const dir = makeTempDir();
  const port = await getFreePort();
  const server = new ConnectServer(dir, new StatsStore(dir, 'dedup-desktop'));
  const baseUrl = `http://127.0.0.1:${port}`;

  let client1 = null;
  let client2 = null;

  const waitFor = async (predicate) => {
    for (let i = 0; i < 200; i++) {
      const status = server.getStatus();
      if (predicate(status)) return status;
      await delay(10);
    }
    assert.fail('Timed out waiting for expected ConnectServer state');
  };

  try {
    await server.updateSettings({ enabled: true, port, deviceName: 'Arch Desktop', autoTrustLocalNetwork: false });
    const { pairingPin } = server.getStatus();

    // Pair first OPPO session and bring it online, then disconnect so it becomes offline stale entry
    const pair1 = await fetch(`${baseUrl}/api/connect/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'oppo-old-session',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        pin: pairingPin,
      }),
    });
    assert.equal(pair1.status, 200);
    const { authToken: token1 } = await pair1.json();
    client1 = await connectWs(`ws://127.0.0.1:${port}/ws/connect?token=${encodeURIComponent(token1)}`);
    client1.ws.send(JSON.stringify({
      type: 'hello',
      deviceId: 'oppo-old-session',
      deviceName: 'OPPO Find X9 Pro',
      platform: 'android',
    }));
    await client1.nextMessage();
    client1.close();
    await waitFor((s) => {
      const d = s.devices.find((x) => x.deviceId === 'oppo-old-session');
      return d && !d.isOnline;
    });

    // Re-pair same device name + platform with a fresh deviceId
    const { pairingPin: pin2 } = server.getStatus();
    const pair2 = await fetch(`${baseUrl}/api/connect/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        deviceId: 'oppo-new-session',
        deviceName: 'OPPO Find X9 Pro',
        platform: 'android',
        pin: pin2,
      }),
    });
    assert.equal(pair2.status, 200);
    const { authToken: token2 } = await pair2.json();
    client2 = await connectWs(`ws://127.0.0.1:${port}/ws/connect?token=${encodeURIComponent(token2)}`);
    client2.ws.send(JSON.stringify({
      type: 'hello',
      deviceId: 'oppo-new-session',
      deviceName: 'OPPO Find X9 Pro',
      platform: 'android',
    }));
    await client2.nextMessage();

    const finalStatus = await waitFor((s) => s.devices.some((x) => x.deviceId === 'oppo-new-session' && x.isOnline));
    const oppoEntries = finalStatus.devices.filter((d) => d.deviceName === 'OPPO Find X9 Pro');
    assert.equal(oppoEntries.length, 1);
    assert.equal(oppoEntries[0].deviceId, 'oppo-new-session');
    assert.equal(oppoEntries[0].isOnline, true);
  } finally {
    client1?.close();
    client2?.close();
    await server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
