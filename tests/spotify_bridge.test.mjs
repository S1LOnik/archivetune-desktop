import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const track = {
  source: 'spotify', id: 'spotify:track:1234567890123456789012',
  title: "Nightcore - I'm Good (Blue) | Lyrics", artist: 'Chino', duration: 130,
};
const clean = "Nightcore - I'm Good (Blue)";
const video = { ...track, source: 'youtube', id: 'video000001', title: clean, artist: 'Chino - Topic' };

function setup(t, videos) {
  const load = Module._load;
  t.mock.method(Module, '_load', function (name, ...args) {
    if (name === 'electron') return { app: { on() {}, getPath: () => process.cwd() }, ipcMain: { handle() {} } };
    return load.call(this, name, ...args);
  });
  const db = require('../dist/main/db.js');
  const { resolveUniversalStream } = require('../dist/main/providers.js');
  const yt = require('../dist/main/ytmusic.js');
  const spotify = require('../dist/main/spotify.js');
  const settings = {
    preferredAudioSource: 'auto', audioQualityMode: 'standard', sourceOrder: [],
    nativeSpotifyEnabled: true, enabledSources: { soundcloud: false },
  };
  t.mock.method(db, 'getDb', () => ({ settings, likedSongs: [] }));
  t.mock.method(spotify, 'getSpotifyTrackRecording', async () => null);
  t.mock.method(spotify, 'getSpotifyAudioCredentials', async () => null);
  const songs = t.mock.method(yt, 'ytmusicSearchSongs', async () => []);
  const search = t.mock.method(yt, 'ytmusicSearchVideos', videos);
  const open = t.mock.method(yt, 'ytmusicGetStreamUrl', async id => 'https://example.invalid/' + id);
  return { resolveUniversalStream, search, songs, open, settings };
}

test('SP Chino search keeps Nightcore and (Blue), prefers the 130s video over a 126s upload', async t => {
  const { resolveUniversalStream, search, open } = setup(t, async q => q === clean + ' Chino' ? [
    { ...video, id: 'short000001', title: track.title, duration: 126 },
    { ...video, title: 'Nightcore - I’m Good (Blue) [Lyrics]' },
  ] : []);
  const result = await resolveUniversalStream(track);
  assert.equal(result.actualSource, 'youtube');
  assert.equal(result.streamUrl, 'https://example.invalid/' + video.id);
  assert.equal(result.switched, true);
  assert.equal(search.mock.callCount(), 1);
  assert.equal(open.mock.callCount(), 1);
});

test('SP retries original wording before using the exact-credit four-second backup', async t => {
  const { resolveUniversalStream, search, open } = setup(t, async q =>
    q === track.title + ' Chino' ? [{ ...video, title: track.title, duration: 126 }] : []);
  assert.ok((await resolveUniversalStream(track)).streamUrl);
  assert.deepEqual(search.mock.calls.map(c => c.arguments[0]), [clean + ' Chino', track.title + ' Chino']);
  assert.equal(open.mock.callCount(), 1);
});

test('a stale stream or failed songs search does not hide another matching video', async t => {
  const { resolveUniversalStream, open, songs } = setup(t, async () => [video, video, { ...video, id: 'video000002' }]);
  songs.mock.mockImplementation(async () => { throw Error('unavailable'); });
  open.mock.mockImplementationOnce(async () => { throw Error('expired'); });
  const result = await resolveUniversalStream(track, 'youtube');
  assert.equal(result.streamUrl, 'https://example.invalid/video000002');
  assert.equal(open.mock.callCount(), 2);
});

test('SP fallback rejects other versions, credits, unknown or distant durations and respects exclusions', async t => {
  const { resolveUniversalStream, open, search } = setup(t, async () => [
    { ...video, title: "I'm Good (Blue)" }, { ...video, title: clean + ' (Remix)' },
    { ...video, artist: 'Unrelated' }, { ...video, duration: 0 }, { ...video, duration: 125 },
  ]);
  assert.equal((await resolveUniversalStream(track)).streamUrl, null);
  assert.equal(open.mock.callCount(), 0);
  search.mock.resetCalls();
  assert.equal((await resolveUniversalStream(track, undefined, ['youtube'])).streamUrl, null);
  assert.equal(search.mock.callCount(), 0);
});

test('only Spotify-origin bridges receive extra duration tolerance', async t => {
  const { resolveUniversalStream, open } = setup(t, async () => [{ ...video, duration: 126 }]);
  const other = { ...track, title: clean, source: 'deezer', id: 'deezer:1' };
  assert.equal((await resolveUniversalStream(other, 'youtube')).streamUrl, null);
  assert.equal(open.mock.callCount(), 0);
});

test('SP falls through to enabled SoundCloud after YouTube misses', async t => {
  const { resolveUniversalStream, settings } = setup(t, async () => []);
  settings.enabledSources.soundcloud = true;
  const auth = require('../dist/main/soundcloudAuth.js');
  t.mock.method(auth, 'getSoundCloudClientId', async () => 'test');
  t.mock.method(auth, 'getStoredSoundCloudToken', () => '');
  const { Readable } = require('node:stream');
  const responses = {
    '/search/tracks': { collection: [{ id: 123, title: clean, user: { username: 'Chino' }, duration: 130000 }] },
    '/tracks/123': { media: { transcodings: [{ format: { protocol: 'progressive' }, url: 'https://example.invalid/audio' }] } },
    '/audio': { url: 'https://example.invalid/stream' },
  };
  t.mock.method(require('node:https'), 'request', (url, _options, callback) => ({
    on() {}, setTimeout() {},
    end() { callback(Readable.from([Buffer.from(JSON.stringify(responses[url.pathname]))])); },
  }));
  const result = await resolveUniversalStream(track);
  assert.equal(result.actualSource, 'soundcloud');
  assert.equal(result.streamUrl, 'https://example.invalid/stream');
});

const weezer = {
  source: 'spotify', id: 'spotify:35SRuRfp5BvD1yArmXKNHO',
  artist: 'Weezer', title: 'I Just Threw Out The Love Of My Dreams', duration: 158,
};
const matched = { ...weezer, source: 'youtube', id: 'r2dosVRzLSM' };

test('selecting a Spotify catalog result allows matched audio without native auth', async t => {
  const { resolveUniversalStream, settings } = setup(t, async () => [matched]);
  for (const enabled of [true, false]) {
    settings.nativeSpotifyEnabled = enabled;
    const result = await resolveUniversalStream(weezer, 'spotify');
    assert.equal(result.streamUrl, 'https://example.invalid/r2dosVRzLSM');
    assert.equal(result.spotifyId, '35SRuRfp5BvD1yArmXKNHO');
    assert.equal(result.actualSource, 'youtube');
    assert.equal(result.originalSource, 'spotify');
  }
  assert.equal((await resolveUniversalStream(weezer, 'spotify', ['youtube'])).streamUrl, null);
  settings.enabledSources.youtube = false;
  assert.equal((await resolveUniversalStream(weezer, 'spotify')).streamUrl, null);
});

test('catalog selection uses the native ID first and recovers from bridge failure', async t => {
  const { resolveUniversalStream, open } = setup(t, async () => [matched]);
  require('../dist/main/spotify.js').getSpotifyAudioCredentials.mock.mockImplementation(async () => ({ token: 'test' }));
  const native = t.mock.method(require('../dist/main/spotifyNative.js'), 'resolveNativeSpotify',
    async () => ({ url: 'http://localhost/native' }));
  assert.equal((await resolveUniversalStream(weezer, 'spotify')).actualSource, 'spotify');
  assert.equal(native.mock.calls[0].arguments[0], '35SRuRfp5BvD1yArmXKNHO');
  assert.equal(open.mock.callCount(), 0);
  native.mock.mockImplementation(async () => null);
  assert.equal((await resolveUniversalStream(weezer, 'spotify')).actualSource, 'youtube');
});

test('Spotify audio skips missing bridge and never passes the active WebPlayer token to librespot', async t => {
  setup(t, async () => []);
  const spotify = require('../dist/main/spotify.js');
  spotify.getSpotifyAudioCredentials.mock.restore();
  const native = require('../dist/main/spotifyNative.js');
  const bundled = t.mock.method(native, 'isNativeSpotifyBundled', () => false);
  const fs = require('node:fs');
  const profile = require('node:path').join(process.cwd(), 'spotify.json');
  t.mock.method(fs, 'existsSync', () => true);
  const read = t.mock.method(fs, 'readFileSync', file => JSON.stringify({
    accessToken: file === profile ? 'current' : 'legacy', expiresAt: Date.now() + 120000,
  }));
  assert.equal(await spotify.getSpotifyAudioCredentials(), null);
  assert.equal(read.mock.callCount(), 0);
  bundled.mock.mockImplementation(() => true);
  assert.equal(await spotify.getSpotifyAudioCredentials(), null);
  assert.equal(read.mock.calls[0].arguments[0], profile);
  assert.equal(await spotify.getValidSpotifyTokenOrNull(), 'current');
});

test('Spotify fallback finds the 302s Nirvana album recording sixth in signed-in song results', async t => {
  const { resolveUniversalStream, songs, search, open } = setup(t, async () => []);
  const nirvana = {
    source: 'spotify', id: 'spotify:4CeeEOM32jQcH3eN9Q2dGj', title: 'Smells Like Teen Spirit',
    artist: 'Nirvana', album: 'Nevermind (Remastered)', duration: 302,
  };
  const page = [
    ['ng_vqlKtxLs', 'In Bloom', 'Nirvana', 256],
    ['3KGxbUtqvic', 'Smells Like Teen Spirit (v3)', 'Bardcore North', 289],
    ['3OB4KKHjr8g', nirvana.title, 'The Dreamers', 316],
    ['bZXcc-8-HcY', 'Smells Like Teen Spirit (Nirvana)', 'Josephine Alexandra', 296],
    ['IEsnB4TPu88', nirvana.title, 'Samuel Kim', 243],
    ['ljUtuoFt-8c', nirvana.title, 'Nirvana', 302],
  ].map(([id, title, artist, duration]) => ({ source: 'youtube', id, title, artist, duration }));
  songs.mock.mockImplementation(async (_, limit) => page.slice(0, limit));
  require('../dist/main/spotify.js').getSpotifyAudioCredentials.mock.mockImplementation(async () => ({ token: 'test' }));
  const native = t.mock.method(require('../dist/main/spotifyNative.js'), 'resolveNativeSpotify', async () => null);
  const result = await resolveUniversalStream(nirvana);
  assert.equal(native.mock.callCount(), 1);
  assert.equal(result.actualSource, 'youtube');
  assert.deepEqual(open.mock.calls.map(c => c.arguments[0]), ['ljUtuoFt-8c']);
  assert.equal(search.mock.callCount(), 0);
});

const monster = { source: 'spotify', id: 'spotify:0KQ1LhU7vGiXqn7eAw1nfl', title: 'Monster', artist: 'Meg & Dia', duration: 162 };
const lyrics = { source: 'youtube', id: 'uCi8x4HQDEg', title: 'Meg & Dia- Monster- Lyrics', artist: 'mysi365', duration: 160 };

test('Monster accepts exact in-title credits on a lyric channel after rejecting other recordings', async t => {
  const { resolveUniversalStream, open } = setup(t, async () => [
    { ...lyrics, id: 'wrongArtist', title: 'Other - Monster - Lyrics' },
    { ...lyrics, id: 'wrongLength', duration: 150 },
    { ...lyrics, id: 'wrongRecord', title: 'Meg & Dia - Monster (Remix) - Lyrics' },
    lyrics,
  ]);
  assert.equal((await resolveUniversalStream(monster)).streamUrl, 'https://example.invalid/' + lyrics.id);
  assert.equal(open.mock.callCount(), 1);
});

test('manual Spotify with rejected session reports a single playable fallback and login guidance', async t => {
  const { resolveUniversalStream } = setup(t, async () => [lyrics]);
  const native = require('../dist/main/spotifyNative.js');
  t.mock.method(native, 'nativeSpotifyNeedsLogin', () => true);
  const result = await resolveUniversalStream(monster, 'spotify');
  assert.ok(result.streamUrl);
  assert.equal(result.actualSource, 'youtube');
  assert.ok(!result.error);
  assert.match(result.switchedReason, /sign in again.*playing youtube/i);
  assert.doesNotMatch(result.switchedReason, /switching|manual switch/i);
});

test('manual Deezer playback falls back to matching YouTube audio and respects disabled sources', async t => {
  const song = { ...video, title: 'Bye Bye Bye', artist: '*NSYNC', duration: 200 };
  const selected = { ...song, source: 'deezer', id: 'deezer:123' };
  const { resolveUniversalStream, settings, open } = setup(t, async () => [song]);
  const request = t.mock.method(require('node:https'), 'request', () => { throw Error('offline'); });
  const play = () => resolveUniversalStream(selected, 'deezer', [], { priority: 'playback' });
  const result = await play();
  assert.ok(request.mock.callCount() > 0);
  assert.equal(result.actualSource, 'youtube');
  assert.match(result.switchedReason, /deezer unavailable.*playing youtube/i);
  settings.enabledSources.youtube = false;
  assert.equal((await play()).streamUrl, null);
  assert.equal(open.mock.callCount(), 1);
});

test('manual Spotify with native playback disabled guides the user to enable it', async t => {
  const { resolveUniversalStream, settings } = setup(t, async () => [video]);
  const native = require('../dist/main/spotifyNative.js');
  t.mock.method(native, 'nativeSpotifyNeedsLogin', () => false);
  settings.nativeSpotifyEnabled = false;
  const result = await resolveUniversalStream(track, 'spotify');
  assert.ok(result.streamUrl);
  assert.equal(result.actualSource, 'youtube');
  assert.ok(!result.error);
  assert.match(result.switchedReason, /enable spotify playback.*playing youtube/i);
  assert.doesNotMatch(result.switchedReason, /switching|manual switch/i);
});
