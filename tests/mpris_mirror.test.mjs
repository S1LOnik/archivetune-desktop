import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  deriveMprisQueueCapabilities,
  mprisLoopStatusToRepeat,
  repeatToMprisLoopStatus,
  resolveMprisMirrorState,
  applyMprisMirrorState,
  resolveMprisControlDispatch,
} = require('../dist/shared/mprisMirror.js');

function createMockMpris() {
  const calls = {
    updateTrack: [],
    updatePlayback: [],
    emitSeeked: [],
  };
  return {
    calls,
    target: {
      updateTrack(track) {
        calls.updateTrack.push(track);
      },
      updatePlayback(isPlaying, positionSec, durationSec) {
        calls.updatePlayback.push({ isPlaying, positionSec, durationSec });
      },
      emitSeeked(positionSec) {
        calls.emitSeeked.push(positionSec);
      },
    },
  };
}

function makeRemoteState(overrides = {}) {
  return {
    deviceId: 'oppo-find-x9-pro',
    deviceName: 'OPPO Find X9 Pro',
    platform: 'android',
    isActive: true,
    currentTrack: {
      id: 'yt-zany-speed-up',
      title: 'speed up',
      artist: 'zany',
      album: 'Speed Up Single',
      thumbnailUrl: 'https://example.com/zany.jpg',
      durationMs: 185_000,
      source: 'youtube',
    },
    positionMs: 30_000,
    updatedAtMs: 1_000_000,
    isPlaying: true,
    queue: [],
    currentIndex: 0,
    volume: 0.75,
    repeatMode: 'off',
    shuffle: false,
    ...overrides,
  };
}

test('local track is mirrored normally when desktop is active', () => {
  const localTrack = {
    id: 'local-nightcore',
    title: 'I Kissed A Girl',
    artist: 'Nightcore',
    album: 'Nightcore Classics',
    thumbnail: 'https://example.com/nightcore.jpg',
    duration: 180,
  };
  const state = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'desktop-1',
    remoteStates: { 'oppo-find-x9-pro': makeRemoteState() },
    devices: [
      { deviceId: 'desktop-1', deviceName: 'PC', platform: 'desktop', isOnline: true, isActive: true, lastSeenAtMs: 1000 },
      { deviceId: 'oppo-find-x9-pro', deviceName: 'OPPO Find X9 Pro', platform: 'android', isOnline: true, isActive: false, lastSeenAtMs: 1000 },
    ],
    localTrack,
    localPlayback: { isPlaying: true, positionSec: 42.5, durationSec: 180 },
    nowMs: 1_005_000,
  });

  assert.equal(state.mode, 'local');
  assert.deepEqual(state.track, localTrack);
  assert.equal(state.isPlaying, true);
  assert.equal(state.positionSec, 42.5);
  assert.equal(state.durationSec, 180);

  const mock = createMockMpris();
  applyMprisMirrorState(mock.target, null, state, 1_005_000);
  assert.equal(mock.calls.updateTrack.length, 1);
  assert.equal(mock.calls.updateTrack[0].title, 'I Kissed A Girl');
  assert.deepEqual(mock.calls.updatePlayback, [{ isPlaying: true, positionSec: 42.5, durationSec: 180 }]);
  assert.equal(mock.calls.emitSeeked.length, 0);
});

test('switching to remote device updates MPRIS with remote metadata, artwork, isPlaying, and effective position', () => {
  const localTrack = {
    id: 'local-nightcore',
    title: 'I Kissed A Girl',
    artist: 'Nightcore',
    duration: 180,
  };
  const localPlayback = { isPlaying: false, positionSec: 12, durationSec: 180 };

  const localResolved = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'desktop-1',
    remoteStates: {},
    localTrack,
    localPlayback,
    nowMs: 1_000_000,
  });

  const mock = createMockMpris();
  let snapshot = applyMprisMirrorState(mock.target, null, localResolved, 1_000_000);

  const remoteState = makeRemoteState({ positionMs: 30_000, updatedAtMs: 1_000_000, isPlaying: true });
  const remoteResolved = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: { 'oppo-find-x9-pro': remoteState },
    devices: [
      { deviceId: 'desktop-1', deviceName: 'PC', platform: 'desktop', isOnline: true, isActive: false, lastSeenAtMs: 1000 },
      { deviceId: 'oppo-find-x9-pro', deviceName: 'OPPO Find X9 Pro', platform: 'android', isOnline: true, isActive: true, lastSeenAtMs: 1000 },
    ],
    localTrack,
    localPlayback,
    nowMs: 1_004_000,
  });

  assert.equal(remoteResolved.mode, 'remote');
  assert.equal(remoteResolved.activeDeviceId, 'oppo-find-x9-pro');
  assert.deepEqual(remoteResolved.track, {
    id: 'yt-zany-speed-up',
    title: 'speed up',
    artist: 'zany',
    album: 'Speed Up Single',
    thumbnail: 'https://example.com/zany.jpg',
    duration: 185,
  });
  assert.equal(remoteResolved.isPlaying, true);
  assert.equal(remoteResolved.positionSec, 34);

  snapshot = applyMprisMirrorState(mock.target, snapshot, remoteResolved, 1_004_000);
  assert.equal(mock.calls.updateTrack.length, 2);
  assert.equal(mock.calls.updateTrack[1].title, 'speed up');
  assert.equal(mock.calls.updateTrack[1].thumbnail, 'https://example.com/zany.jpg');
  assert.deepEqual(mock.calls.updatePlayback[1], { isPlaying: true, positionSec: 34, durationSec: 185 });
  assert.equal(mock.calls.emitSeeked.length, 0);

  // Normal 1s tick should advance position without emitting Seeked or updateTrack
  const tickResolved = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: { 'oppo-find-x9-pro': remoteState },
    localTrack,
    localPlayback,
    nowMs: 1_005_000,
  });
  snapshot = applyMprisMirrorState(mock.target, snapshot, tickResolved, 1_005_000);
  assert.equal(mock.calls.updateTrack.length, 2);
  assert.equal(mock.calls.updatePlayback[2].positionSec, 35);
  assert.equal(mock.calls.emitSeeked.length, 0);

  // Remote position jump > 2s emits Seeked
  const jumpedRemote = makeRemoteState({ positionMs: 90_000, updatedAtMs: 1_006_000, isPlaying: true });
  const jumpedResolved = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: { 'oppo-find-x9-pro': jumpedRemote },
    localTrack,
    localPlayback,
    nowMs: 1_006_000,
  });
  snapshot = applyMprisMirrorState(mock.target, snapshot, jumpedResolved, 1_006_000);
  assert.deepEqual(mock.calls.emitSeeked, [90]);
});

test('track change on remote device updates MPRIS cleanly without Seeked', () => {
  const firstRemote = makeRemoteState();
  const secondRemote = makeRemoteState({
    currentTrack: {
      id: 'yt-next-track',
      title: 'After Dark',
      artist: 'Mr.Kitty',
      album: 'Time',
      thumbnailUrl: 'https://example.com/after-dark.jpg',
      durationMs: 259_000,
      source: 'youtube',
    },
    positionMs: 0,
    updatedAtMs: 1_010_000,
  });

  const mock = createMockMpris();
  const s1 = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: { 'oppo-find-x9-pro': firstRemote },
    localTrack: null,
    localPlayback: { isPlaying: false, positionSec: 0, durationSec: 0 },
    nowMs: 1_000_000,
  });
  let snap = applyMprisMirrorState(mock.target, null, s1, 1_000_000);

  const s2 = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: { 'oppo-find-x9-pro': secondRemote },
    localTrack: null,
    localPlayback: { isPlaying: false, positionSec: 0, durationSec: 0 },
    nowMs: 1_010_000,
  });
  snap = applyMprisMirrorState(mock.target, snap, s2, 1_010_000);

  assert.equal(mock.calls.updateTrack.length, 2);
  assert.equal(mock.calls.updateTrack[1].title, 'After Dark');
  assert.equal(mock.calls.updateTrack[1].artist, 'Mr.Kitty');
  assert.equal(mock.calls.emitSeeked.length, 0);
  assert.equal(snap.track.id, 'yt-next-track');
});

test('transfer back to PC or remote disconnect restores local track immediately', () => {
  const localTrack = {
    id: 'local-nightcore',
    title: 'I Kissed A Girl',
    artist: 'Nightcore',
    duration: 180,
  };
  const localPlayback = { isPlaying: true, positionSec: 55, durationSec: 180 };
  const remoteState = makeRemoteState();

  const mock = createMockMpris();
  const remoteResolved = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: { 'oppo-find-x9-pro': remoteState },
    devices: [
      { deviceId: 'desktop-1', deviceName: 'PC', platform: 'desktop', isOnline: true, isActive: false, lastSeenAtMs: 1000 },
      { deviceId: 'oppo-find-x9-pro', deviceName: 'OPPO Find X9 Pro', platform: 'android', isOnline: true, isActive: true, lastSeenAtMs: 1000 },
    ],
    localTrack,
    localPlayback,
    nowMs: 1_000_000,
  });
  const snap = applyMprisMirrorState(mock.target, null, remoteResolved, 1_000_000);

  // Case 1: Transfer to PC (activeDeviceId becomes localDeviceId)
  const transferredBack = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'desktop-1',
    remoteStates: { 'oppo-find-x9-pro': remoteState },
    localTrack,
    localPlayback,
    nowMs: 1_002_000,
  });
  assert.equal(transferredBack.mode, 'local');
  assert.equal(transferredBack.track.title, 'I Kissed A Girl');
  applyMprisMirrorState(mock.target, snap, transferredBack, 1_002_000);
  assert.equal(mock.calls.updateTrack.length, 2);
  assert.equal(mock.calls.updateTrack[1].title, 'I Kissed A Girl');
  assert.deepEqual(mock.calls.updatePlayback[1], { isPlaying: true, positionSec: 55, durationSec: 180 });

  // Case 2: Remote disconnects (device offline)
  const disconnected = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: { 'oppo-find-x9-pro': remoteState },
    devices: [
      { deviceId: 'desktop-1', deviceName: 'PC', platform: 'desktop', isOnline: true, isActive: false, lastSeenAtMs: 1000 },
      { deviceId: 'oppo-find-x9-pro', deviceName: 'OPPO Find X9 Pro', platform: 'android', isOnline: false, isActive: true, lastSeenAtMs: 1000 },
    ],
    localTrack,
    localPlayback,
    nowMs: 1_003_000,
  });
  assert.equal(disconnected.mode, 'local');
  assert.equal(disconnected.track.title, 'I Kissed A Girl');
});

test('MPRIS control commands route to remote device when remote is active and to local player when local is active', () => {
  const remoteMirror = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'oppo-find-x9-pro',
    remoteStates: {
      'oppo-find-x9-pro': makeRemoteState({ positionMs: 30_000, updatedAtMs: 1_000_000, isPlaying: true }),
    },
    localTrack: null,
    localPlayback: { isPlaying: false, positionSec: 0, durationSec: 0 },
    nowMs: 1_005_000, // effective pos = 35_000ms
  });

  assert.deepEqual(resolveMprisControlDispatch(remoteMirror, { type: 'play' }), {
    target: 'remote',
    deviceId: 'oppo-find-x9-pro',
    action: 'play',
  });
  assert.deepEqual(resolveMprisControlDispatch(remoteMirror, { type: 'pause' }), {
    target: 'remote',
    deviceId: 'oppo-find-x9-pro',
    action: 'pause',
  });
  assert.deepEqual(resolveMprisControlDispatch(remoteMirror, { type: 'playPause' }), {
    target: 'remote',
    deviceId: 'oppo-find-x9-pro',
    action: 'toggle_play',
  });
  assert.deepEqual(resolveMprisControlDispatch(remoteMirror, { type: 'stop' }), {
    target: 'remote',
    deviceId: 'oppo-find-x9-pro',
    action: 'pause',
  });
  assert.deepEqual(resolveMprisControlDispatch(remoteMirror, { type: 'next' }), {
    target: 'remote',
    deviceId: 'oppo-find-x9-pro',
    action: 'next',
  });
  assert.deepEqual(resolveMprisControlDispatch(remoteMirror, { type: 'previous' }), {
    target: 'remote',
    deviceId: 'oppo-find-x9-pro',
    action: 'previous',
  });
  assert.deepEqual(
    resolveMprisControlDispatch(remoteMirror, { type: 'seekRelative', offsetSeconds: 10 }, 1_005_000),
    {
      target: 'remote',
      deviceId: 'oppo-find-x9-pro',
      action: 'seek',
      value: 45_000,
    }
  );
  assert.deepEqual(
    resolveMprisControlDispatch(remoteMirror, { type: 'setPosition', positionSeconds: 60.5 }),
    {
      target: 'remote',
      deviceId: 'oppo-find-x9-pro',
      action: 'seek',
      value: 60_500,
    }
  );
  assert.deepEqual(resolveMprisControlDispatch(remoteMirror, { type: 'setVolume', volume: 0.6 }), {
    target: 'remote',
    deviceId: 'oppo-find-x9-pro',
    action: 'set_volume',
    value: 0.6,
  });

  // Local mode routing
  const localMirror = resolveMprisMirrorState({
    localDeviceId: 'desktop-1',
    activeDeviceId: 'desktop-1',
    remoteStates: {},
    localTrack: { id: 'local-1', title: 'Local', artist: 'Artist', duration: 120 },
    localPlayback: { isPlaying: true, positionSec: 10, durationSec: 120 },
    nowMs: 1_005_000,
  });

  assert.deepEqual(resolveMprisControlDispatch(localMirror, { type: 'playPause' }), {
    target: 'local',
    command: 'playPause',
  });
  assert.deepEqual(resolveMprisControlDispatch(localMirror, { type: 'next' }), {
    target: 'local',
    command: 'next',
  });
  assert.deepEqual(
    resolveMprisControlDispatch(localMirror, { type: 'seekRelative', offsetSeconds: -5 }),
    {
      target: 'local',
      command: 'seekRelative',
      value: -5,
    }
  );
  assert.deepEqual(
    resolveMprisControlDispatch(localMirror, { type: 'setPosition', positionSeconds: 42 }),
    {
      target: 'local',
      command: 'setPosition',
      value: 42,
    }
  );
  assert.deepEqual(
    resolveMprisControlDispatch(remoteMirror, { type: 'setLoopStatus', loopStatus: 'Track' }),
    {
      target: 'remote',
      deviceId: 'oppo-find-x9-pro',
      action: 'set_repeat',
      value: 'one',
    }
  );
  assert.deepEqual(
    resolveMprisControlDispatch(remoteMirror, { type: 'setShuffle', shuffle: true }),
    {
      target: 'remote',
      deviceId: 'oppo-find-x9-pro',
      action: 'set_shuffle',
      value: true,
    }
  );
  assert.deepEqual(
    resolveMprisControlDispatch(localMirror, { type: 'setLoopStatus', loopStatus: 'Playlist' }),
    {
      target: 'local',
      command: 'setRepeat',
      value: 'all',
    }
  );
  assert.deepEqual(
    resolveMprisControlDispatch(localMirror, { type: 'setShuffle', shuffle: false }),
    {
      target: 'local',
      command: 'setShuffle',
      value: false,
    }
  );
});

test('repeatToMprisLoopStatus and mprisLoopStatusToRepeat round-trip playback modes', () => {
  assert.equal(repeatToMprisLoopStatus('none'), 'None');
  assert.equal(repeatToMprisLoopStatus('off'), 'None');
  assert.equal(repeatToMprisLoopStatus('one'), 'Track');
  assert.equal(repeatToMprisLoopStatus('all'), 'Playlist');

  assert.equal(mprisLoopStatusToRepeat('None'), 'off');
  assert.equal(mprisLoopStatusToRepeat('Track'), 'one');
  assert.equal(mprisLoopStatusToRepeat('Playlist'), 'all');
});

test('deriveMprisQueueCapabilities respects queue bounds and repeat all wrap', () => {
  assert.deepEqual(deriveMprisQueueCapabilities(0, 0, 'none'), {
    canGoNext: false,
    canGoPrevious: false,
  });
  assert.deepEqual(deriveMprisQueueCapabilities(1, 0, 'none'), {
    canGoNext: false,
    canGoPrevious: false,
  });
  assert.deepEqual(deriveMprisQueueCapabilities(1, 0, 'all'), {
    canGoNext: true,
    canGoPrevious: true,
  });
  assert.deepEqual(deriveMprisQueueCapabilities(3, 0, 'none'), {
    canGoNext: true,
    canGoPrevious: false,
  });
  assert.deepEqual(deriveMprisQueueCapabilities(3, 1, 'none'), {
    canGoNext: true,
    canGoPrevious: true,
  });
  assert.deepEqual(deriveMprisQueueCapabilities(3, 2, 'none'), {
    canGoNext: false,
    canGoPrevious: true,
  });
  assert.deepEqual(deriveMprisQueueCapabilities(3, 2, 'one'), {
    canGoNext: false,
    canGoPrevious: true,
  });
  assert.deepEqual(deriveMprisQueueCapabilities(3, 2, 'all'), {
    canGoNext: true,
    canGoPrevious: true,
  });
});
