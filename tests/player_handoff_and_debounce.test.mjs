import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  shouldEmitPlayerEnded,
  resolvePlaybackDuration,
  computeHandoffStartPositionSec,
  createTrailingDebounce,
  extractValidYouTubeVideoId,
  buildConnectTrackPayload,
} = require('../dist/shared/playerHelpers.js');

test('shouldEmitPlayerEnded ignores loadfile replace (reason: stop) and only emits on eof', () => {
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'stop' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'redirect' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'quit' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'error' }), false);
  assert.equal(shouldEmitPlayerEnded({ event: 'file-loaded' }), false);
  assert.equal(shouldEmitPlayerEnded(null), false);

  assert.equal(shouldEmitPlayerEnded({ event: 'end-file', reason: 'eof' }), true);
});

test('computeHandoffStartPositionSec compensates yt-dlp resolution lag', () => {
  const baseSnap = {
    deviceId: 'android-1',
    deviceName: 'Phone',
    platform: 'android',
    isActive: true,
    currentTrack: {
      id: 't1',
      title: 'Track',
      artist: 'Artist',
      durationMs: 180_000,
      source: 'youtube',
    },
    positionMs: 40_000,
    updatedAtMs: 1_000_000,
    isPlaying: true,
    queue: [],
    currentIndex: 0,
    volume: 0.8,
    repeatMode: 'off',
    shuffle: false,
  };

  // Suppose yt-dlp stream resolution took 2400ms after snapshot.updatedAtMs
  const startSec = computeHandoffStartPositionSec(baseSnap, 1_002_400, 0);
  assert.equal(startSec, 42.4);

  // Clamps to track duration
  const clampedSec = computeHandoffStartPositionSec(baseSnap, 1_300_000, 0);
  assert.equal(clampedSec, 180);

  // When paused, does not advance position with wall clock
  const pausedSnap = { ...baseSnap, isPlaying: false };
  assert.equal(computeHandoffStartPositionSec(pausedSnap, 1_005_000, 0), 40);

  // Respects clock offset between devices
  assert.equal(computeHandoffStartPositionSec(baseSnap, 1_002_000, 500), 42.5);
});

test('createTrailingDebounce coalesces rapid volume/seek slider drags', async () => {
  const calls = [];
  const debounced = createTrailingDebounce(40, (val) => {
    calls.push(val);
  });

  debounced.call(0.1);
  debounced.call(0.3);
  debounced.call(0.65);
  assert.equal(calls.length, 0);

  await new Promise((r) => setTimeout(r, 70));
  assert.deepEqual(calls, [0.65]);

  // Flush dispatches immediately
  debounced.call(0.8);
  debounced.flush();
  assert.deepEqual(calls, [0.65, 0.8]);

  // Cancel drops pending call
  debounced.call(0.2);
  debounced.cancel();
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(calls, [0.65, 0.8]);
});

test('duration uses track metadata while the player is loading and prefers valid playback data', () => {
  const track = { id: 'song', duration: 183 };
  assert.equal(resolvePlaybackDuration(0, track), 183);
  assert.equal(resolvePlaybackDuration(NaN, track), 183);
  assert.equal(resolvePlaybackDuration(182.5, track), 182.5);
  assert.equal(resolvePlaybackDuration(0, null), 0);
});

test('remote duration converts milliseconds and never borrows a different song’s length', () => {
  const track = { id: 'song', duration: 183 };
  const remote = { id: 'remote', durationMs: 196750 };
  assert.equal(resolvePlaybackDuration(120, track, remote), 196.75);
  assert.equal(resolvePlaybackDuration(0, null, remote), 196.75);
  assert.equal(resolvePlaybackDuration(120, track, { ...remote, durationMs: 0 }), 0);
  assert.equal(resolvePlaybackDuration(0, track, { id: 'song', durationMs: 0 }), 183);
});

test('extractValidYouTubeVideoId normalizes yt:/youtube: single prefix and rejects invalid ids', () => {
  assert.equal(extractValidYouTubeVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractValidYouTubeVideoId('yt:dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractValidYouTubeVideoId('youtube:dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractValidYouTubeVideoId('  YOUTUBE:dQw4w9WgXcQ '), 'dQw4w9WgXcQ');
  assert.equal(extractValidYouTubeVideoId('yt:yt:dQw4w9WgXcQ'), undefined);
  assert.equal(extractValidYouTubeVideoId('spotify:track:6rqhFgbbKwnb9MLmUQDhG6'), undefined);
  assert.equal(extractValidYouTubeVideoId('too_short'), undefined);
});

test('buildConnectTrackPayload normalizes youtube prefix and preserves exact resolved YouTube videoId', () => {
  const ytPrefixed = buildConnectTrackPayload(
    {
      id: 'youtube:abc123def45',
      title: 'Song (Nightcore)',
      artist: 'Artist',
      duration: 150,
      source: 'youtube',
    },
    { resolvedSourceId: 'youtube', resolvedVideoId: 'abc123def45' }
  );
  assert.equal(ytPrefixed.id, 'abc123def45');
  assert.equal(ytPrefixed.videoId, 'abc123def45');
  assert.equal(ytPrefixed.resolvedSource, 'youtube');
  assert.equal(ytPrefixed.source, 'youtube');

  const spotifyFellBackToYouTube = buildConnectTrackPayload(
    {
      id: 'spotify:track:6rqhFgbbKwnb9MLmUQDhG6',
      title: 'Track (Nightcore Remix)',
      artist: 'Artist',
      duration: 165,
      source: 'spotify',
      spotifyUri: 'spotify:track:6rqhFgbbKwnb9MLmUQDhG6',
    },
    { resolvedSourceId: 'youtube', resolvedVideoId: 'xyz987uvw65' }
  );
  assert.equal(spotifyFellBackToYouTube.id, 'spotify:track:6rqhFgbbKwnb9MLmUQDhG6');
  assert.equal(spotifyFellBackToYouTube.videoId, 'xyz987uvw65');
  assert.equal(spotifyFellBackToYouTube.spotifyId, '6rqhFgbbKwnb9MLmUQDhG6');
  assert.equal(spotifyFellBackToYouTube.resolvedSource, 'youtube');

  // If Spotify was actually resolved instead of YouTube, never leak a stale track.videoId.
  const spotifyResolved = buildConnectTrackPayload(
    {
      id: 'yt:abc123def45',
      title: 'Track',
      artist: 'Artist',
      duration: 180,
      source: 'youtube',
      videoId: 'abc123def45',
    },
    { resolvedSourceId: 'spotify', resolvedSpotifyId: '6rqhFgbbKwnb9MLmUQDhG6' }
  );
  assert.equal(spotifyResolved.id, 'abc123def45');
  assert.equal(spotifyResolved.videoId, 'abc123def45');
  assert.equal(spotifyResolved.resolvedSource, 'spotify');
  assert.equal(spotifyResolved.spotifyId, '6rqhFgbbKwnb9MLmUQDhG6');

  const staleNonYtFallback = buildConnectTrackPayload(
    {
      id: 'sc:123456',
      title: 'Track',
      artist: 'Artist',
      duration: 180,
      source: 'soundcloud',
      videoId: 'staleVideo1',
    },
    { resolvedSourceId: 'spotify', resolvedSpotifyId: '6rqhFgbbKwnb9MLmUQDhG6' }
  );
  assert.equal(staleNonYtFallback.videoId, undefined);
  assert.equal(staleNonYtFallback.resolvedSource, 'spotify');
});
