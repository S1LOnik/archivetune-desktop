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
