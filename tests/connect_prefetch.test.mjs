import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WarmedStreamCache,
  canonicalTrackKey,
} from '../dist/main/warmedStreamCache.js';
import {
  ConnectPrefetcher,
  connectTrackToStreamTrack,
} from '../dist/main/connectPrefetch.js';

function makeTrack(id, source = 'youtube', overrides = {}) {
  return {
    id,
    title: `Track ${id}`,
    artist: 'Test Artist',
    album: 'Test Album',
    durationMs: 210_000,
    source,
    ...overrides,
  };
}

function makeRemoteState(overrides = {}) {
  return {
    deviceId: 'phone-1',
    deviceName: 'Pixel Phone',
    platform: 'android',
    isActive: true,
    isPlaying: true,
    positionMs: 1000,
    durationMs: 210_000,
    volume: 1,
    repeatMode: 'off',
    shuffle: false,
    currentTrack: makeTrack('yt-1', 'youtube'),
    queue: [],
    currentIndex: -1,
    updatedAtMs: Date.now(),
    ...overrides,
  };
}

function makeDesktopState(isPlaying = false) {
  return {
    deviceId: 'desktop-1',
    deviceName: 'Arch Desktop',
    platform: 'linux',
    isActive: !isPlaying,
    isPlaying,
    positionMs: 0,
    durationMs: 0,
    volume: 1,
    repeatMode: 'off',
    shuffle: false,
    currentTrack: null,
    queue: [],
    currentIndex: -1,
    updatedAtMs: Date.now(),
  };
}

function makeStreamResult(url, actualSource = 'youtube') {
  return {
    streamUrl: url,
    actualSource,
    originalSource: actualSource,
    qualityLabel: 'Opus 160kbps',
    lossless: false,
    switched: false,
  };
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('Connect prefetch preserves ISRC, Spotify URI and fractional recording duration', () => {
  const uri = 'spotify:track:4uLU6hMCjMI75M1A2tKUQC';
  const track = makeTrack(uri, 'spotify', { isrc: 'USABC2400001', spotifyUri: uri, durationMs: 210001 });
  assert.deepEqual(connectTrackToStreamTrack(track), {
    id: uri, title: track.title, artist: track.artist, album: track.album,
    duration: 210.001, source: 'spotify', isrc: track.isrc, spotifyUri: uri,
  });
});

test('canonicalTrackKey normalizes spotify URIs and source prefixes', () => {
  assert.equal(
    canonicalTrackKey({ id: 'spotify:track:4uLU6hMCjMI75M1A2tKUQC', source: 'spotify' }),
    'spotify:4uLU6hMCjMI75M1A2tKUQC'
  );
  assert.equal(
    canonicalTrackKey({ id: '4uLU6hMCjMI75M1A2tKUQC', source: 'Spotify' }),
    'spotify:4uLU6hMCjMI75M1A2tKUQC'
  );
  assert.equal(
    canonicalTrackKey({ id: 'youtube:dQw4w9WgXcQ', source: 'youtube' }),
    'youtube:dQw4w9WgXcQ'
  );
});

test('debounces rapid track skips and does not reset debounce on same-track progress updates', async () => {
  const cache = new WarmedStreamCache();
  const resolved = [];
  const prefetcher = new ConnectPrefetcher({
    cache,
    debounceMs: 40,
    nextTrackDelayMs: 500,
    resolveStream: async (track) => {
      resolved.push(track.id);
      return makeStreamResult(`https://cdn.example/${track.id}.webm`, track.source);
    },
  });

  const desktopIdle = makeDesktopState(false);

  // Rapidly skip through track 1 -> track 2 -> track 3 within debounce window.
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('t1') })]]),
    desktopIdle
  );
  await wait(15);
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('t2') })]]),
    desktopIdle
  );
  await wait(15);
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('t3') })]]),
    desktopIdle
  );

  // Progress update on t3 should NOT reset its 40ms debounce timer.
  await wait(20);
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('t3'), positionMs: 5000 })]]),
    desktopIdle
  );

  await wait(35);
  assert.deepEqual(resolved, ['t3']);
  assert.equal(cache.get({ id: 't3', source: 'youtube' })?.result.streamUrl, 'https://cdn.example/t3.webm');
  prefetcher.dispose();
});

test('skips resolution on fresh cache hit and respects TTL expiration', async () => {
  let fakeNow = 10_000;
  const cache = new WarmedStreamCache({ ttlMs: 1000, now: () => fakeNow });
  let resolveCount = 0;

  const prefetcher = new ConnectPrefetcher({
    cache,
    debounceMs: 20,
    nextTrackDelayMs: 500,
    now: () => fakeNow,
    resolveStream: async (track) => {
      resolveCount += 1;
      return makeStreamResult(`https://cdn.example/${track.id}.webm`, track.source);
    },
  });

  const desktopIdle = makeDesktopState(false);
  const spTrack = makeTrack('spotify:track:abc123', 'spotify');

  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: spTrack })]]),
    desktopIdle
  );
  await wait(40);
  assert.equal(resolveCount, 1);

  // Switch away, then back while cache entry is still fresh (using bare id form).
  prefetcher.onPlaybackSnapshot(new Map(), desktopIdle);
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('abc123', 'spotify') })]]),
    desktopIdle
  );
  await wait(40);
  assert.equal(resolveCount, 1, 'fresh cache hit should skip re-resolving');

  // Advance clock past TTL; next snapshot must re-resolve.
  fakeNow += 1500;
  prefetcher.onPlaybackSnapshot(new Map(), desktopIdle);
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: spTrack })]]),
    desktopIdle
  );
  await wait(40);
  assert.equal(resolveCount, 2, 'expired cache entry should re-resolve');
  prefetcher.dispose();
});

test('skips prefetch when Desktop is playing locally and aborts in-flight prefetch on local play', async () => {
  const cache = new WarmedStreamCache();
  let resolveCount = 0;
  let abortedCount = 0;

  const prefetcher = new ConnectPrefetcher({
    cache,
    debounceMs: 15,
    nextTrackDelayMs: 500,
    resolveStream: (_track, signal) =>
      new Promise((resolve, reject) => {
        resolveCount += 1;
        signal.addEventListener('abort', () => {
          abortedCount += 1;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
        setTimeout(() => {
          resolve(makeStreamResult('https://cdn.example/slow.webm'));
        }, 120);
      }),
  });

  // 1. Desktop already playing -> never starts.
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('t1') })]]),
    makeDesktopState(true)
  );
  await wait(40);
  assert.equal(resolveCount, 0);

  // 2. Desktop idle -> starts resolving, then Desktop starts playing -> aborts and does not cache.
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('t2') })]]),
    makeDesktopState(false)
  );
  await wait(35);
  assert.equal(resolveCount, 1);

  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('t2') })]]),
    makeDesktopState(true)
  );
  await wait(110);
  assert.equal(abortedCount, 1);
  assert.equal(cache.hasFresh({ id: 't2', source: 'youtube' }), false);
  prefetcher.dispose();
});

test('cancels stale in-flight prefetch when phone switches to another track', async () => {
  const cache = new WarmedStreamCache();
  const abortedTracks = [];

  const prefetcher = new ConnectPrefetcher({
    cache,
    debounceMs: 15,
    nextTrackDelayMs: 500,
    resolveStream: (track, signal) =>
      new Promise((resolve, reject) => {
        if (track.id === 'slow-1') {
          signal.addEventListener('abort', () => {
            abortedTracks.push(track.id);
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
          setTimeout(() => resolve(makeStreamResult('https://cdn.example/slow-1.webm')), 150);
          return;
        }
        resolve(makeStreamResult(`https://cdn.example/${track.id}.webm`));
      }),
  });

  const desktopIdle = makeDesktopState(false);
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('slow-1') })]]),
    desktopIdle
  );
  await wait(30);

  // Switch to fast-2 while slow-1 is in flight.
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('fast-2') })]]),
    desktopIdle
  );
  await wait(40);

  assert.deepEqual(abortedTracks, ['slow-1']);
  assert.equal(cache.hasFresh({ id: 'slow-1', source: 'youtube' }), false);
  assert.equal(cache.get({ id: 'fast-2', source: 'youtube' })?.result.streamUrl, 'https://cdn.example/fast-2.webm');
  prefetcher.dispose();
});

test('backs off cleanly on HTTP 429 / transient error without tight retry loop', async () => {
  let fakeNow = 1_000;
  const cache = new WarmedStreamCache({ now: () => fakeNow });
  const events = [];
  let attempts = 0;

  const prefetcher = new ConnectPrefetcher({
    cache,
    debounceMs: 15,
    baseBackoffMs: 120,
    maxBackoffMs: 1000,
    nextTrackDelayMs: 500,
    now: () => fakeNow,
    onEvent: (ev) => events.push(ev),
    resolveStream: async (track) => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error('HTTP 429 Too Many Requests');
        err.status = 429;
        throw err;
      }
      return makeStreamResult(`https://cdn.example/${track.id}.webm`);
    },
  });

  const desktopIdle = makeDesktopState(false);
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('rl-1') })]]),
    desktopIdle
  );
  await wait(35);
  assert.equal(attempts, 1);
  assert.ok(events.some((e) => e.type === 'backoff' && e.rateLimited === true && e.delayMs === 120));

  // Immediate subsequent track update while inside 120ms backoff window is delayed, not hammered.
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', makeRemoteState({ currentTrack: makeTrack('rl-2') })]]),
    desktopIdle
  );
  await wait(40);
  assert.equal(attempts, 1, 'should not retry before backoff expires');

  fakeNow += 150;
  await wait(100);
  assert.equal(attempts, 2);
  assert.equal(cache.get({ id: 'rl-2', source: 'youtube' })?.result.streamUrl, 'https://cdn.example/rl-2.webm');
  prefetcher.dispose();
});

test('warms next queue track after delay and handoff reuses warmed stream URL directly', async () => {
  const cache = new WarmedStreamCache();
  const resolved = [];

  const prefetcher = new ConnectPrefetcher({
    cache,
    debounceMs: 15,
    nextTrackDelayMs: 40,
    resolveStream: async (track) => {
      resolved.push(track.id);
      return makeStreamResult(`https://cdn.example/${track.id}.opus`, track.source);
    },
  });

  const current = makeTrack('q-0', 'spotify');
  const next = makeTrack('q-1', 'spotify');
  const remoteState = makeRemoteState({
    currentTrack: current,
    queue: [current, next],
    currentIndex: 0,
  });

  prefetcher.onPlaybackSnapshot(new Map([['phone-1', remoteState]]), makeDesktopState(false));

  // Wait for current + delayed next-track warm-up (bounded poll to avoid load flakes).
  const deadline = Date.now() + 1000;
  while (resolved.length < 2 && Date.now() < deadline) {
    await wait(15);
  }
  assert.deepEqual(resolved, ['q-0', 'q-1']);

  // Simulate handoff ("Play on PC" / assumePlayback):
  // Desktop converts ConnectTrack via connectTrackToStreamTrack and checks cache before resolving.
  const handoffTrack = connectTrackToStreamTrack(remoteState.currentTrack);
  const warmedHit = cache.get(handoffTrack);
  assert.ok(warmedHit, 'handoff should hit pre-warmed stream cache');
  assert.equal(warmedHit.result.streamUrl, 'https://cdn.example/q-0.opus');
  assert.equal(resolved.length, 2, 'handoff must reuse warmed URL without extra resolution');
  prefetcher.dispose();
});
