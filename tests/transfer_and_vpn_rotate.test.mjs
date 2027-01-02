import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { execFile } from 'node:child_process';

const require = createRequire(import.meta.url);
const { ConnectServer } = require('../dist/main/connectServer.js');
const { StatsStore } = require('../dist/main/statsStore.js');

function makeTempDir(prefix = 'archivetune-transfer-vpn-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runHelper(helperPath, args, env) {
  return new Promise((resolve) => {
    execFile(helperPath, args, { env, timeout: 10_000 }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

test('local desktop Transfer to PC handoff starts promptly (<500ms) with 20s lease and completes cleanly', async (t) => {
  const startNow = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: startNow });

  const dir = makeTempDir();
  const assume = t.mock.fn();
  const pause = t.mock.fn();
  const server = new ConnectServer(dir, new StatsStore(dir, 'desktop-test'), {
    onAssumePlayback: assume,
    onPauseForHandoff: pause,
  });
  t.after(() => {
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const messages = [];
  const phone = {
    id: 'phone-ws',
    auth: { deviceId: 'phone-1', deviceName: 'Pixel', platform: 'android' },
    socket: { destroyed: false, writable: true },
    sendJson: (msg) => {
      messages.push(msg);
      return true;
    },
    close() {},
  };

  server.handleWsConnection(phone);
  server.handleWsMessage(phone, { type: 'hello', capabilities: { transactionalHandoff: true } });

  const welcome = messages.find((m) => m.type === 'welcome');
  assert.ok(welcome, 'welcome message must be sent to phone');
  const desktopId = server.getStatus().deviceId;

  const track = {
    id: 'youtube:dQw4w9WgXcQ',
    title: 'Never Gonna Give You Up',
    artist: 'Rick Astley',
    durationMs: 213_000,
    source: 'youtube',
  };
  const phoneState = {
    currentTrack: track,
    positionMs: 12_000,
    updatedAtMs: Date.now(),
    isPlaying: true,
    queue: [track],
    currentIndex: 0,
    volume: 0.8,
    repeatMode: 'off',
    shuffle: false,
    isActive: true,
  };
  server.handleWsMessage(phone, { type: 'state_update', state: phoneState });
  assert.equal(server.getStatus().activeDeviceId, 'phone-1');

  const beforeTransfer = Date.now();
  const transferPromise = server.awaitDesktopTransfer(desktopId, true);

  // Let prepareDesktop microtask complete before checking scheduled timer.
  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(server.pendingTransfer, 'desktop handoff lease should be active');
  const startDelta = server.pendingTransfer.frame.startAtMs - beforeTransfer;
  const leaseDuration = server.pendingTransfer.frame.expiresAtMs - beforeTransfer;
  assert.ok(startDelta >= 0 && startDelta < 500, `expected startAtMs - now < 500ms, got ${startDelta}ms`);
  assert.equal(startDelta, 50);
  assert.equal(leaseDuration, 20_000);

  // Does not fire before startAtMs.
  t.mock.timers.tick(49);
  assert.equal(assume.mock.callCount(), 0);

  // Fires promptly at 50ms.
  t.mock.timers.tick(1);
  assert.equal(assume.mock.callCount(), 1);
  assert.equal(assume.mock.calls[0].arguments[0].snapshot.currentTrack.id, track.id);

  // Simulate YouTube resolution + mpv cold start taking 10.5s (would have failed old 9s lease).
  t.mock.timers.tick(10_500);
  assert.ok(server.pendingTransfer, '20s lease must still be alive after 10.5s');

  server.updateDesktopState({
    ...phoneState,
    updatedAtMs: Date.now(),
    isPlaying: true,
  });

  const result = await transferPromise;
  assert.equal(result.ok, true);
  assert.equal(server.pendingTransfer, undefined);
  assert.equal(server.getStatus().activeDeviceId, desktopId);
  assert.ok(
    messages.some((m) => m.type === 'pause_for_handoff' && m.newActiveDeviceId === desktopId),
    'phone should receive pause_for_handoff for desktop'
  );
});

test('phone-initiated transfer_request to desktop starts promptly (<500ms) with 20s lease and triggers pause_for_handoff', async (t) => {
  const startNow = Date.now();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: startNow });

  const dir = makeTempDir();
  const assume = t.mock.fn();
  const pause = t.mock.fn();
  const server = new ConnectServer(dir, new StatsStore(dir, 'desktop-test'), {
    onAssumePlayback: assume,
    onPauseForHandoff: pause,
  });
  t.after(() => {
    server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const messages = [];
  const phone = {
    id: 'phone-ws',
    auth: { deviceId: 'phone-1', deviceName: 'Pixel', platform: 'android' },
    socket: { destroyed: false, writable: true },
    sendJson: (msg) => {
      messages.push(msg);
      return true;
    },
    close() {},
  };

  server.handleWsConnection(phone);
  server.handleWsMessage(phone, { type: 'hello', capabilities: { transactionalHandoff: true } });

  const desktopId = server.getStatus().deviceId;
  const track = {
    id: 'youtube:dQw4w9WgXcQ',
    title: 'Never Gonna Give You Up',
    artist: 'Rick Astley',
    durationMs: 213_000,
    source: 'youtube',
  };
  const phoneState = {
    currentTrack: track,
    positionMs: 25_000,
    updatedAtMs: Date.now(),
    isPlaying: true,
    queue: [track],
    currentIndex: 0,
    volume: 0.9,
    repeatMode: 'off',
    shuffle: false,
    isActive: true,
  };
  server.handleWsMessage(phone, { type: 'state_update', state: phoneState });
  assert.equal(server.getStatus().activeDeviceId, 'phone-1');

  const beforeTransfer = Date.now();
  const res = server.handleTransferRequest(
    {
      type: 'transfer_request',
      transferId: 'phone-to-pc-1',
      fromDeviceId: 'phone-1',
      targetDeviceId: desktopId,
      snapshot: phoneState,
      playImmediately: true,
    },
    phone,
  );
  assert.equal(res.ok, true);

  await new Promise((resolve) => setImmediate(resolve));

  assert.ok(server.pendingTransfer, 'phone-initiated desktop handoff lease should be active');
  const startDelta = server.pendingTransfer.frame.startAtMs - beforeTransfer;
  const leaseDuration = server.pendingTransfer.frame.expiresAtMs - beforeTransfer;
  assert.ok(startDelta >= 0 && startDelta < 500, `expected startAtMs - now < 500ms, got ${startDelta}ms`);
  assert.equal(startDelta, 50);
  assert.equal(leaseDuration, 20_000);

  // Does not fire before startAtMs.
  t.mock.timers.tick(49);
  assert.equal(assume.mock.callCount(), 0);

  // Fires promptly at 50ms.
  t.mock.timers.tick(1);
  assert.equal(assume.mock.callCount(), 1);
  assert.equal(assume.mock.calls[0].arguments[0].snapshot.currentTrack.id, track.id);

  // Once desktop reports playing, completeLease sends pause_for_handoff to phone.
  assert.equal(
    messages.some((m) => m.type === 'pause_for_handoff'),
    false,
    'phone must not be paused before desktop confirms playback',
  );
  server.updateDesktopState({
    ...phoneState,
    updatedAtMs: Date.now(),
    isPlaying: true,
  });

  assert.equal(server.pendingTransfer, undefined);
  assert.equal(server.getStatus().activeDeviceId, desktopId);
  assert.ok(
    messages.some(
      (m) =>
        m.type === 'pause_for_handoff' &&
        m.transferId === 'phone-to-pc-1' &&
        m.newActiveDeviceId === desktopId,
    ),
    'phone should receive pause_for_handoff for desktop after desktop starts playing',
  );
});

test('vpnAutoRotate deduplicates concurrent calls (single-flight) and enforces 60s cooldown', async (t) => {
  const vpnMod = require('../dist/main/vpnAutoRotate.js');
  t.after(() => vpnMod.resetVpnAutoRotateForTest());

  let now = 1_000_000;
  let calls = 0;
  let resolveRun;
  vpnMod.resetVpnAutoRotateForTest();
  vpnMod.setVpnAutoRotateRunnerForTest(
    () => {
      calls += 1;
      return new Promise((resolve) => {
        resolveRun = resolve;
      });
    },
    () => now,
  );

  // Single-flight deduplication: 3 concurrent calls trigger only 1 runner invocation.
  const p1 = vpnMod.tryAutoRotateVpnForBotCheck('youtube_bot_check');
  const p2 = vpnMod.tryAutoRotateVpnForBotCheck('youtube_bot_check');
  const p3 = vpnMod.tryAutoRotateVpnForBotCheck('youtube_bot_check');
  assert.equal(calls, 1);

  resolveRun({ rotated: true, reason: 'rotated' });
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.deepEqual(r1, { rotated: true, reason: 'rotated' });
  assert.deepEqual(r2, { rotated: true, reason: 'rotated' });
  assert.deepEqual(r3, { rotated: true, reason: 'rotated' });

  // Cooldown: call within 60s is skipped without invoking runner.
  now += 30_000;
  const duringCooldown = await vpnMod.tryAutoRotateVpnForBotCheck('youtube_bot_check');
  assert.deepEqual(duringCooldown, { rotated: false, reason: 'cooldown' });
  assert.equal(calls, 1);

  // After 60s cooldown expires, runner is invoked again.
  now += 30_000;
  const afterCooldownPromise = vpnMod.tryAutoRotateVpnForBotCheck('youtube_bot_check');
  assert.equal(calls, 2);
  resolveRun({ rotated: false, reason: 'not_connected' });
  const afterCooldown = await afterCooldownPromise;
  assert.deepEqual(afterCooldown, { rotated: false, reason: 'not_connected' });

  // Failed rotation starts a 30s failure cooldown (does NOT start a 60s success cooldown).
  now += 1_000;
  const duringFailureCooldown = await vpnMod.tryAutoRotateVpnForBotCheck('youtube_bot_check');
  assert.deepEqual(duringFailureCooldown, { rotated: false, reason: 'cooldown' });
  assert.equal(calls, 2);

  now += 30_000;
  const retryAfterFailPromise = vpnMod.tryAutoRotateVpnForBotCheck('youtube_bot_check');
  assert.equal(calls, 3);
  resolveRun({ rotated: true, reason: 'rotated' });
  assert.deepEqual(await retryAfterFailPromise, { rotated: true, reason: 'rotated' });
});

test('vpn-auto-rotate bash helper handles disconnected VPN, single-flight rotation, and cooldown safely', async (t) => {
  const dir = makeTempDir('vpn-helper-test-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const helperPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../scripts/vpn-auto-rotate.sh');
  const stateFile = path.join(dir, 'rotate.state');
  const countFile = path.join(dir, 'rotate.count');
  const fakeCtl = path.join(dir, 'fake-caelestia-vpnctl');

  fs.writeFileSync(countFile, '0\n');
  fs.writeFileSync(
    fakeCtl,
    `#!/usr/bin/env bash
set -euo pipefail
while [[ $# -gt 0 ]]; do
  case "$1" in
    --socket) shift 2 ;;
    *) break ;;
  esac
done
if [[ "$1" == "status" ]]; then
  printf '{"phase":"%s","capabilities":{"can_rotate_ip":true}}\n' "\${MOCK_PHASE:-Connected}"
  exit 0
fi
if [[ "$1" == "ip" && "$2" == "rotate" ]]; then
  if [[ -n "\${MOCK_DELAY:-}" ]]; then sleep "\${MOCK_DELAY}"; fi
  n="$(cat "${countFile}")"
  printf '%s\n' "$((n + 1))" > "${countFile}"
  printf 'null\n'
  exit 0
fi
exit 1
`,
    { mode: 0o755 },
  );

  const baseEnv = {
    ...process.env,
    VPN_AUTO_ROTATE_STATE_FILE: stateFile,
    VPN_AUTO_ROTATE_CTL_BIN: fakeCtl,
    VPN_AUTO_ROTATE_COOLDOWN_SEC: '60',
    CAELESTIA_VPN_SOCKET: path.join(dir, 'unused.sock'),
  };

  // 1. Disconnected VPN exits non-zero cleanly without rotating.
  const disconnected = await runHelper(helperPath, ['youtube_bot_check'], {
    ...baseEnv,
    MOCK_PHASE: 'Disconnected',
  });
  assert.notEqual(disconnected.code, 0);
  assert.deepEqual(JSON.parse(disconnected.stdout.trim()), { rotated: false, reason: 'not_connected' });
  assert.equal(fs.readFileSync(countFile, 'utf8').trim(), '0');

  // 2. Concurrent callers on Connected VPN share flock; only one rotates, second hits cooldown.
  const [c1, c2] = await Promise.all([
    runHelper(helperPath, ['youtube_bot_check'], { ...baseEnv, MOCK_PHASE: 'Connected', MOCK_DELAY: '0.2' }),
    runHelper(helperPath, ['youtube_bot_check'], { ...baseEnv, MOCK_PHASE: 'Connected', MOCK_DELAY: '0.2' }),
  ]);
  assert.equal(c1.code, 0);
  assert.equal(c2.code, 0);
  const results = [JSON.parse(c1.stdout.trim()), JSON.parse(c2.stdout.trim())];
  assert.equal(results.filter((r) => r.rotated).length, 1);
  assert.equal(results.filter((r) => !r.rotated && r.reason === 'cooldown').length, 1);
  assert.equal(fs.readFileSync(countFile, 'utf8').trim(), '1');
});

function loadProvidersWithMocks(t) {
  const origLoad = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') {
      return {
        app: { getPath: () => '/tmp', on() {} },
        ipcMain: { handle() {} },
      };
    }
    return origLoad.call(this, name, ...args);
  });

  const dbMod = require('../dist/main/db.js');
  const ytMod = require('../dist/main/ytmusic.js');
  const vpnMod = require('../dist/main/vpnAutoRotate.js');
  const providersMod = require('../dist/main/providers.js');

  t.mock.method(dbMod, 'getDb', () => ({
    settings: {
      audioQualityMode: 'manual',
      preferredAudioSource: 'youtube',
      sourceOrder: ['youtube'],
      enabledSources: {
        youtube: true,
        spotify: false,
        tidal: false,
        qobuz: false,
        deezer: false,
        jiosaavn: false,
        soundcloud: false,
        apple: false,
        yandex: false,
        vk: false,
        zvuk: false,
      },
      autoUpgradeLossless: false,
      nativeSpotifyEnabled: false,
      tidalQuality: 'HIGH',
      qobuzQuality: 'MP3_320',
      deezerQuality: 'MP3_320',
      saavnQuality: '160',
    },
    likedSongs: [],
    youtubeAuth: null,
  }));

  t.after(() => vpnMod.resetVpnAutoRotateForTest());
  vpnMod.resetVpnAutoRotateForTest();

  return { ytMod, vpnMod, providersMod };
}

test('resolveUniversalStream auto-rotates VPN on YouTube bot_check, clears cache, and retries once', async (t) => {
  const { ytMod, vpnMod, providersMod } = loadProvidersWithMocks(t);
  const videoId = 'dQw4w9WgXcQ';
  const recoveredUrl = 'https://audio.example.invalid/after-vpn-rotate';

  let streamAttempts = 0;
  let lastErr = null;
  let invalidatedIds = [];
  let rotateCalls = 0;

  t.mock.method(ytMod, 'ytmusicGetStreamUrl', async () => {
    streamAttempts += 1;
    if (streamAttempts === 1) {
      lastErr = { code: 'bot_check', detail: 'Sign in to confirm you are not a bot' };
      return null;
    }
    lastErr = null;
    return recoveredUrl;
  });
  t.mock.method(ytMod, 'ytmusicGetLastStreamError', (id) => (id === videoId ? lastErr : null));
  t.mock.method(ytMod, 'ytmusicInvalidateStreamCache', (id) => {
    invalidatedIds.push(id);
    if (id === videoId) lastErr = null;
  });

  vpnMod.setVpnAutoRotateRunnerForTest(async (reason) => {
    rotateCalls += 1;
    assert.equal(reason, 'youtube_bot_check');
    return { rotated: true, reason: 'rotated' };
  });

  const result = await providersMod.resolveUniversalStream(
    {
      id: `youtube:${videoId}`,
      title: 'Retry Success Track',
      artist: 'Test Artist',
      duration: 213,
      source: 'youtube',
    },
    'youtube',
    [],
    { priority: 'playback' },
  );

  assert.equal(result.streamUrl, recoveredUrl);
  assert.equal(result.actualSource, 'youtube');
  assert.equal(rotateCalls, 1);
  assert.equal(streamAttempts, 2);
  assert.deepEqual(invalidatedIds, [videoId]);
});

test('resolveUniversalStream retries only once if bot_check persists and skips VPN rotation on prebuffer', async (t) => {
  const { ytMod, vpnMod, providersMod } = loadProvidersWithMocks(t);
  const videoId1 = 'abcdefghijk';
  const videoId2 = 'lmnopqrstuv';

  let streamAttempts = 0;
  let rotateCalls = 0;

  t.mock.method(ytMod, 'ytmusicGetStreamUrl', async () => {
    streamAttempts += 1;
    return null;
  });
  t.mock.method(ytMod, 'ytmusicGetLastStreamError', () => ({
    code: 'bot_check',
    detail: 'Sign in to confirm you are not a bot',
  }));
  t.mock.method(ytMod, 'ytmusicInvalidateStreamCache', () => {});

  vpnMod.setVpnAutoRotateRunnerForTest(async () => {
    rotateCalls += 1;
    return { rotated: true, reason: 'rotated' };
  });

  // 1. Playback fails twice (initial + 1 retry), must NOT loop infinitely.
  const failed = await providersMod.resolveUniversalStream(
    {
      id: `youtube:${videoId1}`,
      title: 'Persistent Bot Check',
      artist: 'Test Artist',
      duration: 200,
      source: 'youtube',
    },
    'youtube',
    [],
    { priority: 'playback' },
  );

  assert.equal(failed.streamUrl, null);
  assert.match(failed.error ?? '', /bot check/i);
  assert.equal(rotateCalls, 1);
  assert.equal(streamAttempts, 2);

  // 2. Prebuffer priority must NOT trigger VPN rotation.
  vpnMod.resetVpnAutoRotateForTest();
  vpnMod.setVpnAutoRotateRunnerForTest(async () => {
    rotateCalls += 1;
    return { rotated: true, reason: 'rotated' };
  });

  const prebuffer = await providersMod.resolveUniversalStream(
    {
      id: `youtube:${videoId2}`,
      title: 'Prebuffer Bot Check',
      artist: 'Test Artist',
      duration: 200,
      source: 'youtube',
    },
    'youtube',
    [],
    { priority: 'prebuffer' },
  );

  assert.equal(prebuffer.streamUrl, null);
  assert.equal(rotateCalls, 1, 'prebuffer must not invoke VPN rotation');
  assert.equal(streamAttempts, 3, 'prebuffer must only attempt YouTube once');
});
