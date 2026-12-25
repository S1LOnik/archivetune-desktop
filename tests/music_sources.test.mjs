import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import https from 'node:https';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';

const require = createRequire(import.meta.url);
const load = Module._load;
let secure = true;
const electron = {
  app: { getPath: () => process.cwd(), on() {} }, ipcMain: { handle() {} }, BrowserWindow: class {},
  safeStorage: {
    isEncryptionAvailable: () => secure, getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: value => Buffer.from(value), decryptString: buffer => buffer.toString(),
  },
};
Module._load = function (name, ...args) {
  return name === 'electron' ? electron : load.call(this, name, ...args);
};
const db = require('../dist/main/db');
const settings = structuredClone(db.DEFAULT_SETTINGS);
db.getDb = () => ({ settings, likedSongs: [] });
db.updateSettings = patch => Object.assign(settings, patch);
const { configureMusic, musicStatus } = require('../dist/main/music/accounts');
const { apple, appleEntities, appleCollection } = require('../dist/main/music/apple');
const { yandex } = require('../dist/main/music/yandex');
const { searchProviders, resolveUniversalStream, findAlternativeSources } = require('../dist/main/providers');
Module._load = load;

const track = { id: 'apple:42', source: 'apple', title: 'Ocean', artist: 'Clouds', duration: 180 };
const isrc = 'GBABC2200001';
const preview = 'https://cdn.example/preview.m4a';
const item = { trackId: 42, trackName: track.title, trackTimeMillis: 180000, artistName: track.artist,
  artworkUrl100: 'https://cdn.example/100x100bb.jpg', previewUrl: preview };
const vkItem = { owner_id: -1, id: 2, artist: track.artist, title: track.title, duration: 180, url: 'https://cdn.example/song.mp3' };
const zvukItem = { id: '7', title: track.title, artists: [{ title: track.artist }], duration: 180 };
const calls = [];
const originalFetch = global.fetch;
const originalRequest = https.request;
const developerToken = process.env.APPLE_MUSIC_DEVELOPER_TOKEN;
function respond(handler) {
  global.fetch = async (input, options) => {
    const url = new URL(input);
    calls.push({ url, options });
    const data = handler(url, options);
    return Response.json(data ?? {}, { status: data ? 200 : 401 });
  };
}
function enable(...sources) {
  for (const id of Object.keys(settings.enabledSources)) settings.enabledSources[id] = sources.includes(id);
}
const resolve = (song, priority = 'playback') => resolveUniversalStream(song, undefined, [], { priority });
beforeEach(() => {
  secure = true;
  delete process.env.APPLE_MUSIC_DEVELOPER_TOKEN;
  Object.assign(settings, structuredClone(db.DEFAULT_SETTINGS), {
    nativeSpotifyEnabled: false, autoUpgradeLossless: false, preferredAudioSource: 'auto',
  });
  for (const source of ['apple', 'yandex', 'vk', 'zvuk']) configureMusic(source, '');
  configureMusic('apple', undefined, 'US');
  calls.length = 0;
  enable('apple');
  respond(() => null);
});
afterEach(() => {
  global.fetch = originalFetch;
  https.request = originalRequest;
  if (developerToken === undefined) delete process.env.APPLE_MUSIC_DEVELOPER_TOKEN;
  else process.env.APPLE_MUSIC_DEVELOPER_TOKEN = developerToken;
});

test('Apple public catalog uses the selected country, large artwork and distinct entity lookups', async () => {
  configureMusic('apple', undefined, 'DE');
  respond(url => ({ results: url.searchParams.get('entity') === 'song'
    ? [{ ...item, isrc: 'gb-abc-22-00001' }] : [{ artistName: track.artist, artistId: 8, collectionId: 4, collectionName: 'Sea' }] }));
  const [song] = await searchProviders('Ocean & sky', 'all');
  assert.equal(song.thumbnail, 'https://cdn.example/1200x1200bb.jpg');
  assert.equal(song.isrc, isrc);
  assert.equal(song.id, track.id);
  assert.equal(calls[0].url.searchParams.get('term'), 'Ocean & sky');
  const { albums, artists } = await appleEntities('Ocean');
  assert.equal(albums[0].id, 'apple:4');
  assert.equal(artists[0].id, 'apple:8');
  assert.equal((await appleCollection('apple:4', false)).tracks[0].id, song.id);
  assert.ok(calls.every(({ url, options }) => url.searchParams.get('country') === 'de' && !options.headers));
});

test('Apple catalog fills a missing code only for the requested song and isolates credentials', async () => {
  process.env.APPLE_MUSIC_DEVELOPER_TOKEN = 'developer';
  configureMusic('apple', 'user');
  let id = '41';
  respond(url => url.hostname === 'itunes.apple.com' ? { results: [item] } : { data: [{ id, attributes: { isrc } }] });
  assert.equal((await apple.lookup('42')).isrc, undefined);
  id = '42';
  assert.equal((await apple.lookup('42')).isrc, isrc);
  assert.equal(calls[0].options.headers, undefined);
  assert.deepEqual(calls[1].options.headers, { Authorization: 'Bearer developer', 'Music-User-Token': 'user' });
});

test('Apple preview is playback-only, even for an explicit source request', async () => {
  respond(() => ({ results: [item] }));
  assert.equal((await resolve(track)).streamUrl, preview);
  assert.equal((await resolve(track, 'download')).streamUrl, null);
  assert.equal((await resolveUniversalStream(track, 'apple', [], { priority: 'download' })).streamUrl, null);
});

test('Apple exact lossless handoff checks ISRC, version and duration for downloads and playback', async () => {
  enable('apple', 'deezer');
  respond(() => ({ results: [{ ...item, isrc }] }));
  const paths = [];
  let match = { id: 8, title: track.title, duration: 180, artist: { name: track.artist }, isrc };
  https.request = (url, options, callback) => {
    paths.push(url.pathname);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = () => {};
    req.end = () => {
      const data = url.hostname === 'api.deezer.com' ? match : { url: 'https://cdn.example/song.flac', format: 'FLAC' };
      const response = Readable.from([Buffer.from(JSON.stringify(data))]);
      response.statusCode = 200;
      callback(response);
    };
    return req;
  };
  assert.equal((await resolve(track, 'download')).actualSource, 'deezer');
  assert.equal(paths[0], '/track/isrc:' + isrc);
  assert.equal((await resolve(track)).lossless, true);
  for (const patch of [{ title: 'Ocean (Remix)' }, { duration: 183 }, { isrc: 'GBABC2200002' }]) {
    const original = match;
    match = { ...original, ...patch };
    assert.equal((await resolve(track, 'download')).streamUrl, null);
    match = original;
  }
});

test('Unconfigured accounts skip search and audio without network access', async () => {
  enable('yandex', 'vk', 'zvuk');
  assert.deepEqual(await searchProviders('Ocean', 'all'), []);
  for (const source of ['yandex', 'vk', 'zvuk']) {
    assert.equal((await resolve({ ...track, id: source + ':1', source })).streamUrl, null);
  }
  assert.equal(calls.length, 0);
});

test('Session-only storage never persists or reports tokens and removal disables routing', async () => {
  secure = false;
  enable('vk');
  const status = configureMusic('vk', 'private-value');
  assert.equal(status.persistent, false);
  assert.equal(status.configured.vk, true);
  assert.ok(!JSON.stringify([settings, status]).includes('private-value'));
  assert.equal(settings.musicCredentials.vk, undefined);
  assert.deepEqual(await searchProviders('Ocean', 'vk'), []);
  configureMusic('vk', '');
  assert.equal(musicStatus().configured.vk, false);
  assert.deepEqual(await searchProviders('Ocean', 'vk'), []);
  assert.equal(calls.length, 1);
});

test('Yandex public metadata, OAuth audio, version preservation and isolated CDN request', async t => {
  const salt = process.env.YANDEX_MUSIC_SIGNING_SALT;
  t.after(() => {
    if (salt === undefined) delete process.env.YANDEX_MUSIC_SIGNING_SALT;
    else process.env.YANDEX_MUSIC_SIGNING_SALT = salt;
  });
  delete process.env.YANDEX_MUSIC_SIGNING_SALT;
  enable('yandex');
  const song = { id: 1, title: track.title, artists: [{ name: track.artist }], version: 'Nightcore', durationMs: 180000, isrc };
  respond(url => {
    if (url.pathname === '/search') return { result: { tracks: { results: [song] } } };
    if (url.pathname === '/tracks/1') return { result: [song] };
    if (url.pathname.endsWith('download-info')) return { result: [128, 320].map(bitrateInKbps =>
      ({ codec: 'mp3', bitrateInKbps, downloadInfoUrl: 'https://cdn.example/' + bitrateInKbps })) };
    return { host: 'cdn.example', path: '/audio', ts: '10', s: 'value' };
  });
  const [publicSong] = await yandex.search('Ocean', 1);
  assert.equal(publicSong.title, 'Ocean (Nightcore)');
  assert.equal(publicSong.isrc, isrc);
  assert.equal(await yandex.stream(publicSong), null);
  assert.deepEqual(calls[0].options.headers, {});
  configureMusic('yandex', 'secret');
  const [result] = await searchProviders('Ocean', 'yandex');
  assert.equal(await yandex.stream(result), null);
  process.env.YANDEX_MUSIC_SIGNING_SALT = 'test';
  const audio = await resolve(result);
  assert.match(audio.streamUrl, /^https:\/\/cdn\.example\/get-mp3\/[a-f0-9]{32}\/10\/audio$/);
  assert.ok(calls.slice(1, -1).every(c => c.options.headers.Authorization === 'OAuth secret'));
  assert.equal(calls.at(-1).url.pathname, '/320');
  assert.equal(calls.at(-1).options.headers, undefined);
});

function musicFixture(flac = true) {
  respond((url, options) => {
    if (url.hostname === 'api.vk.com') return { response: url.pathname.endsWith('search') ? { items: [vkItem] } : [vkItem] };
    const { query } = JSON.parse(options.body);
    if (query.includes('getTracks')) return { data: { getTracks: [zvukItem] } };
    if (query.includes('getStream')) return { data: { mediaContents: [{ stream: {
      flac: flac && 'https://cdn.example/music.flac', high: 'https://cdn.example/high.mp3',
    } }] } };
    return { data: { search: { tracks: { items: [zvukItem] } } } };
  });
}

test('VK uses POST, preserves owner IDs and validates the recording again on lookup', async () => {
  enable('vk');
  configureMusic('vk', 'secret');
  musicFixture();
  const [song] = await searchProviders('Ocean', 'vk');
  assert.equal(song.id, 'vk:-1_2');
  assert.equal((await resolve(song, 'download')).streamUrl, vkItem.url);
  assert.ok(calls.every(c => c.options.body.get('access_token') === 'secret' && !c.url.href.includes('secret')));
  for (const version of ['Nightcore', 'Sped Up', 'Blue Remix']) {
    const remix = { ...song, title: 'Ocean (' + version + ')' };
    assert.equal((await resolve(remix)).streamUrl, null);
    assert.deepEqual(await findAlternativeSources(remix), []);
  }
});

test('Zvuk prefers FLAC, falls back to HQ and sends x-auth-token only to its API', async () => {
  enable('zvuk');
  configureMusic('zvuk', 'secret');
  musicFixture();
  const [song] = await searchProviders('Ocean', 'zvuk');
  assert.equal((await resolve(song)).lossless, true);
  musicFixture(false);
  assert.equal((await resolve(song, 'download')).streamUrl, 'https://cdn.example/high.mp3');
  assert.ok(calls.every(c => c.url.hostname === 'zvuk.com' && c.options.headers['x-auth-token'] === 'secret'));
});

test('Configured fallback order, exclusions and disabled providers apply to playback and download', async () => {
  enable('vk', 'zvuk');
  configureMusic('vk', 'secret');
  configureMusic('zvuk', 'secret');
  musicFixture();
  settings.sourceOrder = ['zvuk', 'vk'];
  assert.equal((await resolve(track)).actualSource, 'zvuk');
  assert.equal((await resolveUniversalStream(track, undefined, ['zvuk'])).actualSource, 'vk');
  settings.sourceOrder.reverse();
  assert.equal((await resolve(track, 'download')).actualSource, 'vk');
  enable('zvuk');
  assert.deepEqual(await searchProviders('Ocean', 'vk'), []);
  assert.equal((await resolve(track, 'download')).actualSource, 'zvuk');
});

test('Spotify alternatives include unique YouTube video matches alongside songs', async t => {
  enable('youtube');
  const yt = require('../dist/main/ytmusic');
  const song = { ...track, id: 'ABCDEFGHIJK', source: 'youtube' };
  t.mock.method(yt, 'ytmusicSearchSongs', async () => [song]);
  t.mock.method(yt, 'ytmusicSearchVideos', async () => [song, { ...song, id: '12345678901' }]);
  const results = await findAlternativeSources({ ...track, id: 'spotify:track:1', source: 'spotify' });
  assert.deepEqual(results.map(r => r.id).sort(), ['12345678901', 'ABCDEFGHIJK']);
});

test('exact YouTube handoff skips catalog requests even for an Apple origin', async t => {
  enable('youtube', 'apple');
  const yt = require('../dist/main/ytmusic');
  const videoId = 'abcdefghijk';
  const stream = t.mock.method(yt, 'ytmusicGetStreamUrl', async () => 'https://cdn.example/audio');
  const result = await resolve({ ...track, resolvedSource: 'youtube', videoId });
  assert.equal(result.resolvedVideoId, videoId);
  assert.equal(stream.mock.calls[0].arguments[0], videoId);
  assert.equal(calls.length, 0);
});

test('Apple preview is deferred behind full-stream fallback on playback and forceSource=apple', async () => {
  enable('apple', 'vk');
  configureMusic('vk', 'secret');
  respond((url) => {
    if (url.hostname === 'itunes.apple.com') return { results: [item] };
    if (url.hostname === 'api.vk.com') return { response: url.pathname.endsWith('search') ? { items: [vkItem] } : [vkItem] };
    return null;
  });

  const autoRes = await resolve(track, 'playback');
  assert.equal(autoRes.actualSource, 'vk');
  assert.equal(autoRes.streamUrl, vkItem.url);
  assert.ok(!autoRes.preview);

  const forcedRes = await resolveUniversalStream(track, 'apple', [], { priority: 'playback' });
  assert.equal(forcedRes.actualSource, 'vk');
  assert.equal(forcedRes.streamUrl, vkItem.url);
  assert.ok(!forcedRes.preview);
});

test('saveResolvedAudio rejects preview-only streams', async () => {
  const { saveResolvedAudio } = require('../dist/main/downloadRouting');
  let saveCalled = false;
  const saved = await saveResolvedAudio(
    async () => ({ streamUrl: preview, actualSource: 'apple', preview: true }),
    async () => { saveCalled = true; return 'saved'; }
  );
  assert.equal(saved, undefined);
  assert.equal(saveCalled, false);
});

test('ConnectPrefetcher does not cache preview-only stream resolutions', async () => {
  const { WarmedStreamCache } = require('../dist/main/warmedStreamCache');
  const { ConnectPrefetcher } = require('../dist/main/connectPrefetch');
  const cache = new WarmedStreamCache();
  const prefetcher = new ConnectPrefetcher({
    cache,
    debounceMs: 10,
    nextTrackDelayMs: 500,
    resolveStream: async () => ({
      streamUrl: preview,
      actualSource: 'apple',
      originalSource: 'apple',
      qualityLabel: 'Apple Music · 30s preview',
      lossless: false,
      preview: true,
      switched: false,
    }),
  });
  const remoteTrack = { id: 'apple:42', title: track.title, artist: track.artist, durationMs: 180000, source: 'apple' };
  prefetcher.onPlaybackSnapshot(
    new Map([['phone-1', {
      deviceId: 'phone-1', deviceName: 'Phone', platform: 'android', isActive: true, isPlaying: true,
      positionMs: 1000, durationMs: 180000, volume: 1, repeatMode: 'off', shuffle: false,
      currentTrack: remoteTrack, queue: [], currentIndex: -1, updatedAtMs: Date.now(),
    }]]),
    {
      deviceId: 'desktop-1', deviceName: 'Desktop', platform: 'linux', isActive: true, isPlaying: false,
      positionMs: 0, durationMs: 0, volume: 1, repeatMode: 'off', shuffle: false,
      currentTrack: null, queue: [], currentIndex: -1, updatedAtMs: Date.now(),
    }
  );
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(cache.get({ id: 'apple:42', source: 'apple' }), null);
  prefetcher.dispose?.();
});

test('YouTube multi-candidate retry moves past the first failing candidate', async t => {
  enable('youtube');
  const yt = require('../dist/main/ytmusic');
  const triedIds = [];
  t.mock.method(yt, 'ytmusicSearchSongs', async () => [
    { ...track, id: 'failCand001', source: 'youtube' },
    { ...track, id: 'goodCand002', source: 'youtube' },
  ]);
  t.mock.method(yt, 'ytmusicSearchVideos', async () => []);
  t.mock.method(yt, 'ytmusicGetStreamUrl', async (id) => {
    triedIds.push(id);
    return id === 'goodCand002' ? 'https://cdn.example/good.opus' : null;
  });

  const res = await resolve({ ...track, id: 'apple:999', source: 'apple' }, 'playback');
  assert.equal(res.actualSource, 'youtube');
  assert.equal(res.resolvedVideoId, 'goodCand002');
  assert.deepEqual(triedIds, ['failCand001', 'goodCand002']);
});

test('YouTube uploader-style title resolves canonical fallback match while still rejecting remixes', async () => {
  enable('vk');
  configureMusic('vk', 'secret');
  const ytTrack = {
    id: '6Ejga4kJUts',
    source: 'youtube',
    title: 'The Cranberries - Zombie (Lyrics)',
    artist: 'cold boy.',
    duration: 306,
  };
  let vkItems = [
    { owner_id: -1, id: 10, artist: 'The Cranberries', title: 'Zombie (Remix)', duration: 306, url: 'https://cdn.example/remix.mp3' },
    { owner_id: -1, id: 11, artist: 'The Cranberries', title: 'Zombie', duration: 306, url: 'https://cdn.example/zombie.mp3' },
  ];
  respond((url) => {
    if (url.hostname === 'api.vk.com') return { response: url.pathname.endsWith('search') ? { items: vkItems } : vkItems };
    return null;
  });

  const ok = await resolve(ytTrack, 'playback');
  assert.equal(ok.actualSource, 'vk');
  assert.equal(ok.streamUrl, 'https://cdn.example/zombie.mp3');

  vkItems = [
    { owner_id: -1, id: 10, artist: 'The Cranberries', title: 'Zombie (Remix)', duration: 306, url: 'https://cdn.example/remix.mp3' },
  ];
  const remixOnly = await resolve({ ...ytTrack, id: '6Ejga4kJUtt' }, 'playback');
  assert.equal(remixOnly.streamUrl, null);
});

test('Apple-origin catalog track prefers full YouTube match over 30s preview', async t => {
  enable('apple', 'youtube');
  respond(() => ({ results: [{ ...item, trackId: 1781977149, trackName: 'Make Us Go', artistName: 'M.I.T.', trackTimeMillis: 292000 }] }));
  const yt = require('../dist/main/ytmusic');
  t.mock.method(yt, 'ytmusicSearchSongs', async () => [
    { id: 'ukJfoaxuIMY', source: 'youtube', title: 'Make Us Go', artist: 'M.I.T.', duration: 292 },
  ]);
  t.mock.method(yt, 'ytmusicSearchVideos', async () => []);
  t.mock.method(yt, 'ytmusicGetStreamUrl', async (id) =>
    id === 'ukJfoaxuIMY' ? 'https://cdn.example/full-make-us-go.opus' : null
  );

  const res = await resolve(
    { id: 'apple:1781977149', source: 'apple', title: 'Make Us Go', artist: 'M.I.T.', duration: 292 },
    'playback'
  );
  assert.equal(res.actualSource, 'youtube');
  assert.equal(res.streamUrl, 'https://cdn.example/full-make-us-go.opus');
  assert.ok(!res.preview);
});
