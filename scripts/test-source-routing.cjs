// Run after npm run build:main. No network or real account is used.
const assert = require('assert/strict');
const Module = require('module');
const path = require('path');
const os = require('os');
const https = require('https');
const { EventEmitter } = require('events');
const { Readable } = require('stream');
const load = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') return {
    app: { getPath: () => os.tmpdir(), on: () => {} },
    ipcMain: { handle: () => {} }, BrowserWindow: class {}, session: {},
  };
  return load.call(this, name, ...args);
};
const base = path.resolve(__dirname, '../dist/main');
const youtube = require(path.join(base, 'ytmusic'));
let candidates = [];
const requested = [];
youtube.ytmusicSearchSongs = async () => candidates;
youtube.ytmusicSearchVideos = async () => [];
youtube.ytmusicGetStreamUrl = async (id) => { requested.push(id); return 'https://example.invalid/audio'; };
const { getDb } = require(path.join(base, 'db'));
const spotify = require(path.join(base, 'spotify'));
const native = require(path.join(base, 'spotifyNative'));
const { resolveUniversalStream, invalidateUniversalResolutionCache } = require(path.join(base, 'providers'));
const youtubeAuth = require(path.join(base, 'youtubeAuth'));
const { TitleMatch } = require(path.join(base, 'automix'));
let spotifyRecording = null;
spotify.getSpotifyTrackRecording = async () => spotifyRecording;
const track = { id: 'spotify:5WETPr3XdOG4DPEq1mIzsg', title: 'Ветер меняет направление', artist: 'Moya Mishel', duration: 167, source: 'spotify' };
const candidate = (duration, title = track.title) => ({ id: 'candidate01', title, artist: track.artist, duration });
let completed = false;
process.on('beforeExit', () => {
  if (!completed) {
    console.error('Source routing test exited before completion');
    process.exitCode = 1;
  }
});
(async () => {
  for (const wrong of [candidate(122), candidate(0), candidate(167, track.title + ' remix'), candidate(167, track.title + ' (Radio Edit)')]) {
    candidates = [wrong];
    const result = await resolveUniversalStream(track, 'youtube');
    assert.equal(result.streamUrl, null, 'Wrong or unverifiable recordings must be rejected');
  }
  assert.equal(requested.length, 0, 'Rejected recordings must not be opened');
  candidates = [candidate(167)];
  const exact = await resolveUniversalStream(track, 'youtube');
  assert.equal(exact.actualSource, 'youtube');
  assert.equal(requested[0], 'candidate01');
  const vera = { id: 'spotify:03PBhCMyaun6MYvpwVE0PQ', title: 'Реальная жизнь', artist: 'Vera Brezhneva', duration: 233, source: 'spotify' };
  candidates = [{ id: '9O4M7BWbXZQ', title: 'Реальная жизнь', artist: 'Вера Брежнева', duration: 233 }];
  const cyrillic = await resolveUniversalStream(vera, 'youtube');
  assert.equal(cyrillic.actualSource, 'youtube');
  assert.ok(cyrillic.streamUrl, 'Equivalent Cyrillic artist should match Latin Spotify name');

  // Test full URL / URI shapes
  const veraWebUrl = { id: 'https://open.spotify.com/track/03PBhCMyaun6MYvpwVE0PQ', title: 'Реальная жизнь', artist: 'Vera Brezhneva', duration: 233, source: 'spotify' };
  const webResolved = await resolveUniversalStream(veraWebUrl, 'youtube');
  assert.equal(webResolved.actualSource, 'youtube');
  assert.ok(webResolved.streamUrl, 'Spotify web URL identifier shape must resolve');

  // Test Ukrainian Cyrillic characters (є, і, ї)
  const elzy = { id: 'spotify:50nLp5q3kX7F5n6u8W1g4F', title: 'Обійми', artist: 'Okean Elzy', duration: 224, source: 'spotify' };
  candidates = [{ id: 'elzy-yt', title: 'Обійми', artist: 'Океан Ельзи', duration: 224 }];
  const ukrainian = await resolveUniversalStream(elzy, 'youtube');
  assert.equal(ukrainian.actualSource, 'youtube');
  assert.ok(ukrainian.streamUrl, 'Ukrainian Cyrillic artist must match Latin spelling');

  candidates = [{ id: 'wrong-artist', title: 'Реальная жизнь', artist: 'Другой исполнитель', duration: 233 }];
  const otherArtist = await resolveUniversalStream(vera, 'youtube');
  assert.equal(otherArtist.streamUrl, null, 'Different artists must still be rejected');
  candidates = [candidate(40)];
  const truncated = await resolveUniversalStream({ ...track, duration: 55 }, 'youtube');
  assert.equal(truncated.streamUrl, null, 'A 15-second difference is too large for a 55-second track');
  candidates = [];
  const wrongProviderId = await resolveUniversalStream({ ...track, id: 'abcdefghijk' }, 'youtube');
  assert.equal(wrongProviderId.streamUrl, null, 'An 11-character ID from Spotify is not a YouTube video ID');
  const directYoutube = await resolveUniversalStream({ ...track, id: 'abcdefghijk', source: 'youtube' }, 'youtube');
  assert.ok(directYoutube.streamUrl, 'The same ID is valid when it comes from YouTube');
  const settings = getDb().settings;
  settings.nativeSpotifyEnabled = true;
  settings.preferredAudioSource = 'auto';
  settings.autoUpgradeLossless = false;
  spotify.getSpotifyAudioCredentials = async () => ({ token: 'test' });
  const nativeIds = [];
  const nativeAudio = { url: 'http://127.0.0.1/native', qualityLabel: 'Spotify Vorbis 320 kbps', codec: 'vorbis', lossless: false, actualSource: 'spotify' };
  native.resolveNativeSpotify = async (id) => {
    nativeIds.push(id);
    return nativeAudio;
  };
  let catalog = [];
  spotify.spotifySearchCandidates = async () => catalog;
  const linked = { ...track, id: 'abcdefghijk', source: 'youtube', spotifyUri: track.id };
  assert.equal((await resolveUniversalStream(linked)).actualSource, 'youtube', 'A stored Spotify URI alone must not replace a recording');
  assert.equal(nativeIds.length, 0);
  assert.equal((await resolveUniversalStream({...track, source: 'youtube'})).actualSource, 'spotify');
  assert.equal(nativeIds.at(-1), '5WETPr3XdOG4DPEq1mIzsg');

  const unlinked = { ...linked, spotifyUri: undefined };
  assert.equal((await resolveUniversalStream(unlinked)).actualSource, 'youtube',
    'A YouTube recording without a Spotify match keeps its original stream');

  const acceptedSpotify = { ...track, album: linked.album };
  for (const wrong of [
    { ...acceptedSpotify, title: track.title + ' (Radio Edit)' },
    { ...acceptedSpotify, duration: 152 },
    { ...acceptedSpotify, artist: 'Другой исполнитель' },
    { ...acceptedSpotify, artist: '' },
  ]) {
    catalog = [wrong];
    const previousCalls = nativeIds.length;
    assert.equal((await resolveUniversalStream(unlinked)).actualSource, 'youtube');
    assert.equal(nativeIds.length, previousCalls, 'Auto mode must not open a different recording');
  }
  catalog = [acceptedSpotify];
  const autoSpotify = await resolveUniversalStream(unlinked);
  assert.equal(autoSpotify.actualSource, 'spotify',
    'Auto mode must prefer a verified Spotify match even after a previous YouTube fallback');
  assert.equal(autoSpotify.spotifyId, '5WETPr3XdOG4DPEq1mIzsg');

  const takeOnMe = { id: 'HzdD8kbDzZA', title: 'Take on Me', artist: 'Композиция • a-ha', duration: 0, source: 'youtube' };
  let nextCalls = 0;
  youtubeAuth.innerTubePost = async (endpoint, payload) => {
    assert.equal(endpoint, 'next');
    assert.equal(payload.videoId, takeOnMe.id);
    ++nextCalls;
    return { contents: { playlistPanelRenderer: { contents: [
      { playlistPanelVideoRenderer: { videoId: 'other-track', lengthText: { simpleText: '1:00' } } },
      { playlistPanelVideoRenderer: { videoId: takeOnMe.id, lengthText: { runs: [{ text: '3:45' }] } } },
    ] } } };
  };
  catalog = [{ ...takeOnMe, id: track.id, artist: 'a-ha', duration: 225, source: 'spotify' }];
  let searchedQuery;
  spotify.spotifySearchCandidates = async (query) => {
    searchedQuery = query;
    return catalog;
  };
  assert.equal((await resolveUniversalStream(takeOnMe)).actualSource, 'spotify',
    'A legacy YouTube card can use the exact video duration and cleaned artist for Spotify matching');
  assert.equal(searchedQuery, 'Take on Me a-ha');
  assert.equal(await youtube.ytmusicGetTrackDuration(takeOnMe.id), 225);
  assert.equal(nextCalls, 1, 'The duration is read from the exact ID and reused');
  for (const title of ['Take on Me (DJ One Remix)', 'Take on Me (2017 Acoustic)', 'Take on Me (Live)', 'Take on Me (Speed Up)']) {
    assert.equal((await resolveUniversalStream({ ...takeOnMe, title })).actualSource, 'youtube',
      'The original recording must not replace a distinct version');
  }
  assert.equal(TitleMatch.hasVersionMismatch('Take on Me (DJ One Remix)', 'Take on Me - DJ Two Remix'), true);
  assert.equal(TitleMatch.hasVersionMismatch('Take on Me (DJ One Remix) [Official Audio]', 'Take on Me - DJ One Remix'), false);
  assert.equal(TitleMatch.hasVersionMismatch('Take on Me (Sped Up)', 'Take on Me - Speed Up'), false);
  assert.equal(TitleMatch.hasVersionMismatch('Take on Me (Ремикс)', 'Take on Me'), true);
  assert.equal(TitleMatch.hasVersionMismatch('Take on Me (Radio Edit)', 'Take on Me (Extended Mix)'), true);
  assert.equal(TitleMatch.evaluate({
    wantedTitle: 'Take on Me (Remix)', candidateTitle: 'Take on Me (Remix)',
    wantedArtists: ['a-ha, DJ One'], candidateArtist: 'a-ha, DJ Two',
    wantedDurationMs: 225000, candidateDurationMs: 225000,
  }).accepted, false, 'Generic remix labels with different remixer credits must not match');

  const ships = { id: 'GKI76SCJI2I', title: 'Корабли', artist: "Глюк'oZa", duration: 227, source: 'youtube' };
  catalog = [{
    ...ships, id: 'spotify:3wa1dhDOa16EoHb9xJbQZ2', source: 'spotify', duration: 226, album: 'Москва',
  }];
  const autoShips = await resolveUniversalStream(ships);
  assert.equal(autoShips.actualSource, 'spotify');
  assert.equal(autoShips.spotifyId, '3wa1dhDOa16EoHb9xJbQZ2');
  catalog = [acceptedSpotify];
  settings.preferredAudioSource = 'youtube';
  assert.equal((await resolveUniversalStream(unlinked)).actualSource, 'youtube',
    'Explicit YouTube preference must override the automatic Spotify match');
  settings.preferredAudioSource = 'auto';
  settings.enabledSources = { ...settings.enabledSources, spotify: false };
  assert.equal((await resolveUniversalStream(unlinked)).actualSource, 'youtube',
    'Auto mode must respect disabled Spotify');
  settings.enabledSources.spotify = true;
  catalog = [];
  getDb().likedSongs.push(track);
  assert.equal((await resolveUniversalStream(unlinked)).actualSource, 'spotify',
    'An exact recording already in the Spotify library is preferred without another catalog search');
  getDb().likedSongs.pop();
  settings.preferredAudioSource = 'spotify';
  catalog = [acceptedSpotify];
  const matchedSpotify = await resolveUniversalStream(unlinked);
  assert.equal(matchedSpotify.actualSource, 'spotify',
    'Changing the preferred provider must supersede a cached YouTube result');
  assert.equal(matchedSpotify.spotifyId, '5WETPr3XdOG4DPEq1mIzsg',
    'Lyrics must receive the resolved Spotify ID for an unlinked YouTube queue item');
  const forcedYoutube = await resolveUniversalStream(linked, 'youtube');
  assert.equal(forcedYoutube.actualSource, 'youtube',
    'An explicit per-track provider must override Spotify preference');
  assert.equal(forcedYoutube.spotifyId, undefined);

  const download = { priority: 'download' };
  const spedUp = { ...takeOnMe, title: 'Take on Me (Sped Up)', artist: 'a-ha', duration: 180, spotifyUri: track.id };
  const versionId = 'spotify:3wa1dhDOa16EoHb9xJbQZ2';
  const speedUp = { ...spedUp, id: versionId, title: 'Take on Me - Speed Up', duration: 182, source: 'spotify' };
  for (const rejected of [
    { ...speedUp, title: 'Take on Me', duration: 180 },
    { ...speedUp, duration: 182.01 },
    { ...speedUp, title: 'Take on Me - Speed Up and Reverb' },
  ]) {
    catalog = [rejected];
    const previousCalls = nativeIds.length;
    const result = await resolveUniversalStream(spedUp, undefined, [], download);
    assert.equal(result.actualSource, 'youtube');
    assert.equal(requested.at(-1), spedUp.id);
    assert.equal(nativeIds.length, previousCalls, 'The legacy linked original must never open for a tempo variant');
  }
  catalog = [speedUp];
  const verified = await resolveUniversalStream(spedUp, undefined, [], download);
  assert.equal(verified.actualSource, 'spotify');
  assert.equal(verified.spotifyId, '3wa1dhDOa16EoHb9xJbQZ2');
  assert.equal(nativeIds.at(-1), versionId);
  const lastNativeCall = nativeIds.length;
  assert.equal((await resolveUniversalStream(spedUp, undefined, ['spotify'], download)).actualSource, 'youtube');
  settings.nativeSpotifyEnabled = false;
  assert.equal((await resolveUniversalStream(spedUp, undefined, [], download)).actualSource, 'youtube');
  assert.equal(nativeIds.length, lastNativeCall);
  settings.nativeSpotifyEnabled = true;

  settings.preferredAudioSource = 'auto';
  settings.autoUpgradeLossless = true;
  settings.sourceOrder = ['qobuz', 'spotify', 'youtube'];
  settings.enabledSources.qobuz = true;
  settings.qobuzQuality = 'LOSSLESS';
  const originalRequest = https.request;
  const flacUrl = 'https://example.invalid/audio.flac';
  const qobuzCalls = [];
  https.request = (url, options, callback) => {
    if (url.hostname !== 'dab.yeet.su') return originalRequest(url, options, callback);
    qobuzCalls.push(url.pathname);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => {
      const data = url.pathname.endsWith('/get-music')
        ? { tracks: { items: [{ id: 123, title: track.title, duration: track.duration, performer: { name: track.artist } }] } }
        : { url: flacUrl, format_id: 6 };
      const response = Readable.from([Buffer.from(JSON.stringify(data))]);
      response.statusCode = 200;
      callback(response);
    };
    return req;
  };
  try {
    const flac = await resolveUniversalStream(linked, undefined, [], download);
    assert.equal(flac.actualSource, 'qobuz');
    assert.equal(flac.streamUrl, flacUrl);
    assert.equal(flac.lossless, true);
    assert.equal(nativeIds.length, lastNativeCall, 'An exact lossless match wins before native Spotify');
    assert.equal(qobuzCalls.length, 2);
    settings.qobuzQuality = 'MP3_320';
    catalog = [acceptedSpotify];
    const lossy = await resolveUniversalStream(linked, undefined, [], download);
    assert.equal(lossy.actualSource, 'spotify');
    assert.equal(qobuzCalls.length, 2, 'An MP3 provider is not a lossless upgrade');
  } finally {
    https.request = originalRequest;
    settings.autoUpgradeLossless = false;
    settings.preferredAudioSource = 'spotify';
  }

  const isrc = 'GBABC2200001';
  const recording = { ...track, isrc: 'gb-abc-22-00001' };
  const qobuz = { id: 123, title: track.title, duration: 167, isrc, performer: { name: track.artist } };
  const tidal = { id: 234, title: track.title, duration: 169, isrc, artist: { name: track.artist } };
  const deezer = { id: 345, title: track.title, duration: 165, isrc, artist: { name: track.artist } };
  const manifest = Buffer.from(JSON.stringify({ urls: [flacUrl], codecs: 'flac' })).toString('base64');
  let qobuzTrack = qobuz;
  let tidalTrack = tidal;
  let deezerTrack = deezer;
  let qobuzFormat = 6;
  const lookups = [];
  const opens = [];
  https.request = (url, _options, callback) => {
    let data;
    if (['dab.yeet.su', 'qobuz.squid.wtf'].includes(url.hostname)) {
      if (url.pathname.endsWith('/get-music')) {
        lookups.push(['qobuz', url.searchParams.get('q')]);
        data = { tracks: { items: [qobuzTrack] } };
      } else {
        opens.push(['qobuz', url.searchParams.get('quality')]);
        data = { url: flacUrl, format_id: qobuzFormat };
      }
    } else if (['triton.squid.wtf', 'wolf.qqdl.site', 'hifi.pw'].includes(url.hostname)) {
      if (url.pathname === '/search/') {
        lookups.push(['tidal', url.searchParams.get('s')]);
        data = { data: { items: [tidalTrack] } };
      } else {
        opens.push(['tidal', url.searchParams.get('quality')]);
        data = { data: { audioQuality: 'LOSSLESS', manifest } };
      }
    } else if (url.hostname === 'api.deezer.com') {
      lookups.push(['deezer', url.pathname]);
      data = deezerTrack;
    } else if (url.pathname === '/get_url') {
      opens.push(['deezer', url.searchParams.get('format')]);
      data = { url: flacUrl, format: 'FLAC' };
    } else {
      throw new Error(`Unexpected fixture request: ${url}`);
    }
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.destroy = () => {};
    req.end = () => {
      const response = Readable.from([Buffer.from(JSON.stringify(data))]);
      response.statusCode = 200;
      callback(response);
    };
    return req;
  };
  const originalNative = native.resolveNativeSpotify;
  const prevEnabledSources = { ...settings.enabledSources };
  const prevSourceOrder = [...settings.sourceOrder];
  const prevTidalQuality = settings.tidalQuality;
  const prevDeezerQuality = settings.deezerQuality;
  try {
    settings.enabledSources = { ...settings.enabledSources, qobuz: true, tidal: true, deezer: true };
    settings.tidalQuality = 'HIGH';
    settings.deezerQuality = 'MP3_320';
    settings.sourceOrder = ['qobuz', 'tidal', 'deezer', 'spotify', 'youtube'];
    const previousCalls = nativeIds.length;
    const playback = { priority: 'playback' };
    for (const options of [playback, download]) {
      const found = await resolveUniversalStream(recording, undefined, [], options);
      assert.equal(found.actualSource, 'qobuz');
      assert.equal(found.codec, 'flac');
      assert.equal(found.lossless, true);
    }
    assert.equal(nativeIds.length, previousCalls);
    for (const [source, query, format] of [
      ['qobuz', isrc, '6'], ['tidal', isrc, 'LOSSLESS'], ['deezer', `/track/isrc:${isrc}`, 'FLAC'],
    ]) {
      assert.ok(lookups.some(call => call[0] === source && call[1] === query));
      assert.ok(opens.some(call => call[0] === source && call[1] === format));
    }
    settings.sourceOrder = ['tidal', 'qobuz', 'deezer'];
    assert.equal((await resolveUniversalStream(recording, undefined, [], download)).actualSource, 'tidal');
    settings.enabledSources.tidal = false;
    qobuzFormat = 5;
    assert.equal((await resolveUniversalStream(recording, undefined, [], download)).actualSource, 'deezer',
      'A provider returning MP3 for a FLAC request must be skipped');
    qobuzFormat = 6;
    qobuzTrack = { ...qobuz, isrc: 'GBABC2200002' };
    tidalTrack = { ...tidal, title: `${track.title} (Nightcore)` };
    deezerTrack = { ...deezer, duration: 164.99 };
    settings.enabledSources.tidal = true;
    opens.length = 0;
    const uncached = { ...recording, album: 'Different release of the same recording' };
    for (const options of [playback, download]) {
      const found = await resolveUniversalStream(uncached, undefined, [], options);
      assert.equal(found.actualSource, 'spotify');
      assert.equal(found.codec, 'vorbis');
      assert.equal(found.lossless, false);
    }
    assert.deepEqual(opens, [], 'Reject a different ISRC, version, or duration before opening audio');
    native.resolveNativeSpotify = async () => null;
    invalidateUniversalResolutionCache();
    candidates = [candidate(167, `${track.title} (Slowed)`), candidate(167)];
    for (const options of [playback, download]) {
      assert.equal((await resolveUniversalStream(uncached, undefined, [], options)).actualSource, 'youtube');
    }
    candidates = [candidate(167, `${track.title} (Slowed)`)];
    assert.equal((await resolveUniversalStream(recording, undefined, [], download)).streamUrl, null);
    const nightcore = { ...recording, id: 'abcdefghijk', source: 'youtube', title: `${track.title} (Nightcore)` };
    assert.equal((await resolveUniversalStream(nightcore, undefined, [], download)).actualSource, 'tidal');
    tidalTrack = { ...tidal, title: `${track.title} (Slowed)` };
    const uniqueNightcore = { ...nightcore, album: 'YouTube upload' };
    for (const options of [playback, download]) {
      assert.equal((await resolveUniversalStream(uniqueNightcore, undefined, [], options)).actualSource, 'youtube');
    }
    spotifyRecording = { ...track, isrc };
    qobuzTrack = qobuz;
    assert.equal((await resolveUniversalStream(track, undefined, [], download)).actualSource, 'qobuz',
      'Spotify metadata can hydrate an ISRC missing from a library track');
  } finally {
    https.request = originalRequest;
    native.resolveNativeSpotify = originalNative;
    spotifyRecording = null;
    settings.enabledSources = prevEnabledSources;
    settings.sourceOrder = prevSourceOrder;
    settings.tidalQuality = prevTidalQuality;
    settings.deezerQuality = prevDeezerQuality;
  }

  candidates = [candidate(167)];
  const fallbackReady = new Promise(resolve => { youtube.ytmusicSearchSongs = async () => {
    resolve();
    return candidates;
  }; });
  let finishNative;
  native.resolveNativeSpotify = () => new Promise(resolve => { finishNative = resolve; });
  let decided = false;
  const primed = resolveUniversalStream(track).then(result => { decided = true; return result; });
  await fallbackReady;
  assert.equal(decided, false, 'A faster YouTube fallback must wait for Spotify');
  finishNative(nativeAudio);
  assert.equal((await primed).actualSource, 'spotify');
  const failed = resolveUniversalStream(track);
  await new Promise(resolve => setImmediate(resolve));
  finishNative(null);
  assert.equal((await failed).actualSource, 'youtube');

  // Regression: SoundCloud URN (`soundcloud:tracks:<id>`) must strip `tracks:` and route even if source is 'youtube'
  const soundcloudAuth = require('../dist/main/soundcloudAuth.js');
  const origGetScClientId = soundcloudAuth.getSoundCloudClientId;
  const origScRequest = https.request;
  const origYtSongs = youtube.ytmusicSearchSongs;
  const origYtVideos = youtube.ytmusicSearchVideos;
  const origNativeScTest = native.resolveNativeSpotify;
  const scPaths = [];
  soundcloudAuth.getSoundCloudClientId = async () => 'test-sc-cid';
  youtube.ytmusicSearchSongs = async () => [];
  youtube.ytmusicSearchVideos = async () => [];
  native.resolveNativeSpotify = async () => null;
  settings.preferredAudioSource = 'auto';
  settings.autoUpgradeLossless = false;
  https.request = (url, options, callback) => {
    const parsedUrl = typeof url === 'string' ? new URL(url) : url;
    if (parsedUrl.hostname !== 'api-v2.soundcloud.com') return origScRequest(url, options, callback);
    scPaths.push(parsedUrl.pathname);
    const req = new EventEmitter();
    req.setTimeout = () => req;
    req.end = () => {
      let data = null;
      let status = 200;
      if (parsedUrl.pathname === '/tracks/2419552194' || parsedUrl.pathname === '/tracks/999888') {
        data = { media: { transcodings: [{ format: { protocol: 'progressive' }, url: 'https://api-v2.soundcloud.com/media/sc-ok/stream/progressive' }] } };
      } else if (parsedUrl.pathname === '/tracks/404040') {
        status = 404;
        data = {};
      } else if (parsedUrl.pathname === '/search/tracks') {
        data = { collection: [{ id: 555666, title: 'Fallback SC Track', user: { username: 'Fallback Artist' }, duration: 120000 }] };
      } else if (parsedUrl.pathname === '/tracks/555666') {
        data = { media: { transcodings: [{ format: { protocol: 'hls' }, url: 'https://api-v2.soundcloud.com/media/sc-search/stream/hls' }] } };
      } else if (parsedUrl.pathname.startsWith('/media/')) {
        data = { url: `https://cf-media.sndcdn.com${parsedUrl.pathname}.mp3` };
      } else {
        status = 404;
      }
      const response = Readable.from([Buffer.from(JSON.stringify(data))]);
      response.statusCode = status;
      callback(response);
    };
    return req;
  };
  try {
    const scUrnTrack = {
      id: 'soundcloud:tracks:2419552194',
      title: 'DJ ZUP RAIi - губам',
      artist: 'dyrexx',
      duration: 79,
      source: 'youtube',
    };
    const scResolved = await resolveUniversalStream(scUrnTrack);
    assert.equal(scResolved.actualSource, 'soundcloud');
    assert.equal(scResolved.streamUrl, 'https://cf-media.sndcdn.com/media/sc-ok/stream/progressive.mp3');
    assert.ok(scPaths.includes('/tracks/2419552194'), 'Must call /tracks/2419552194 without tracks: prefix');
    assert.ok(!scPaths.some(p => p.includes('tracks:2419552194')), 'Must never send tracks: URN prefix');

    const versionedScUrn = {
      id: 'soundcloud:tracks:999888',
      title: 'Test Edit (Slowed)',
      artist: 'Some Artist',
      duration: 110,
      source: 'youtube',
    };
    const versionedScResolved = await resolveUniversalStream(versionedScUrn);
    assert.equal(versionedScResolved.actualSource, 'soundcloud', 'Versioned SoundCloud URN must not be blocked by guardedYouTube');

    const missingScUrn = {
      id: 'soundcloud:tracks:404040',
      title: 'Fallback SC Track',
      artist: 'Fallback Artist',
      duration: 120,
      source: 'soundcloud',
    };
    const fallbackResolved = await resolveUniversalStream(missingScUrn);
    assert.equal(fallbackResolved.actualSource, 'soundcloud');
    assert.equal(fallbackResolved.streamUrl, 'https://cf-media.sndcdn.com/media/sc-search/stream/hls.mp3');
  } finally {
    https.request = origScRequest;
    soundcloudAuth.getSoundCloudClientId = origGetScClientId;
    youtube.ytmusicSearchSongs = origYtSongs;
    youtube.ytmusicSearchVideos = origYtVideos;
    native.resolveNativeSpotify = origNativeScTest;
    settings.preferredAudioSource = 'spotify';
  }

  // Round 3 regressions: native Spotify priority, no canonical lossless duplicates, hanging lossless timeout, prebuffer cache reuse
  {
    const { invalidateUniversalResolutionCache } = require('../dist/main/providers.js');
    const origNativeR3 = native.resolveNativeSpotify;
    const origYtSongsR3 = youtube.ytmusicSearchSongs;
    const origYtVideosR3 = youtube.ytmusicSearchVideos;
    const origYtStreamR3 = youtube.ytmusicGetStreamUrl;
    const origRequestR3 = https.request;
    const origSpotifyCandidatesR3 = spotify.spotifySearchCandidates;
    const prevSettings = { ...settings, enabledSources: { ...settings.enabledSources }, sourceOrder: [...settings.sourceOrder] };

    try {
      invalidateUniversalResolutionCache();

      // 1. Spotify-origin with nativeSpotifyEnabled=true & auto mode (no autoUpgradeLossless) hits native Spotify FIRST without hitting lossless
      settings.nativeSpotifyEnabled = true;
      settings.preferredAudioSource = 'auto';
      settings.autoUpgradeLossless = false;
      settings.enabledSources = { ...settings.enabledSources, spotify: true, qobuz: true, tidal: true, deezer: true, youtube: true };
      settings.sourceOrder = ['tidal', 'qobuz', 'deezer', 'jiosaavn', 'youtube', 'soundcloud', 'apple', 'spotify'];

      const spTrackR3 = {
        id: 'spotify:track:7ouMYWpwJ422jRcDASZB7P',
        title: 'Knights of Cydonia',
        artist: 'Muse',
        duration: 366,
        source: 'spotify',
      };
      const orderR3 = [];
      https.request = (url, _options, callback) => {
        orderR3.push(`http:${url.hostname}`);
        const req = new EventEmitter();
        req.setTimeout = () => req;
        req.destroy = () => {};
        req.end = () => {
          const response = Readable.from([Buffer.from('{}')]);
          response.statusCode = 404;
          callback(response);
        };
        return req;
      };
      native.resolveNativeSpotify = async (id) => {
        orderR3.push(`native:${id}`);
        return { url: 'http://127.0.0.1:4567/11111111-1111-1111-1111-111111111111', qualityLabel: 'Spotify Vorbis 320 kbps', codec: 'vorbis', lossless: false, actualSource: 'spotify' };
      };
      youtube.ytmusicSearchSongs = async () => { orderR3.push('yt:search'); return []; };
      youtube.ytmusicSearchVideos = async () => [];
      spotify.spotifySearchCandidates = async () => [];

      const spResR3 = await resolveUniversalStream(spTrackR3, undefined, [], { priority: 'playback' });
      assert.equal(spResR3.actualSource, 'spotify', 'Spotify-origin with native enabled must resolve via native Spotify');
      assert.equal(orderR3[0], 'native:7ouMYWpwJ422jRcDASZB7P', 'Native Spotify must be called first');
      assert.ok(!orderR3.some(x => x.startsWith('http:')), 'Lossless HTTP endpoints must not be hit when autoUpgradeLossless is off');

      // 2. YouTube track with autoUpgradeLossless=true calls each lossless provider AT MOST once (no canonical retries)
      invalidateUniversalResolutionCache();
      settings.autoUpgradeLossless = true;
      settings.tidalQuality = 'LOSSLESS';
      settings.qobuzQuality = 'LOSSLESS';
      settings.deezerQuality = 'FLAC';
      const losslessHits = new Map();
      const ytTrackR3 = { id: 'dQw4w9WgXcQ', title: 'Fast Track', artist: 'Test Artist', duration: 200, source: 'youtube' };
      https.request = (url, _options, callback) => {
        const host = url.hostname;
        losslessHits.set(host, (losslessHits.get(host) || 0) + 1);
        const req = new EventEmitter();
        req.setTimeout = () => req;
        req.destroy = () => {};
        req.end = () => {
          const response = Readable.from([Buffer.from('{}')]);
          response.statusCode = 200;
          callback(response);
        };
        return req;
      };
      youtube.ytmusicGetStreamUrl = async (id) => `https://example.invalid/yt/${id}.m4a`;
      native.resolveNativeSpotify = async () => null;
    invalidateUniversalResolutionCache();

      const ytResR3 = await resolveUniversalStream(ytTrackR3, undefined, [], { priority: 'playback' });
      assert.equal(ytResR3.actualSource, 'youtube');
      for (const [host, count] of losslessHits.entries()) {
        assert.ok(count <= 1, `Lossless host ${host} must be called at most once during playback (got ${count})`);
      }

      // 3. Hanging lossless endpoints do not block YouTube longer than ~2.2s
      invalidateUniversalResolutionCache();
      const ytHangTrack = { id: 'abcdefghijK', title: 'Hang Test', artist: 'Test Artist', duration: 180, source: 'youtube' };
      const prevRequestR3 = https.request;
      https.request = (_url, options) => {
        const req = new EventEmitter();
        req.setTimeout = () => req;
        req.destroy = () => {};
        req.end = () => {};
        if (options?.signal) {
          options.signal.addEventListener('abort', () => req.emit('error', new Error('aborted')), { once: true });
        }
        return req;
      };
      const t0 = Date.now();
      // AbortSignal.timeout() is unref'd in Node, and this mock https.request has no socket handle.
      // Round 3 puts jiosaavn ahead of youtube in sourceOrder; disable it here so only lossless hangs.
      const prevJiosaavn = settings.enabledSources.jiosaavn;
      settings.enabledSources.jiosaavn = false;
      const keepAlive = setTimeout(() => {}, 5000);
      let hangRes;
      try {
        hangRes = await resolveUniversalStream(ytHangTrack, undefined, [], { priority: 'playback' });
      } finally {
        clearTimeout(keepAlive);
        settings.enabledSources.jiosaavn = prevJiosaavn;
        https.request = prevRequestR3;
      }
      const elapsed = Date.now() - t0;
      assert.equal(hangRes.actualSource, 'youtube');
      assert.ok(elapsed < 2200, `Hanging lossless endpoints blocked YouTube for ${elapsed}ms (expected < 2200ms)`);

      // 4. Prebuffer caches result (including native Spotify) and next playback reuses it without re-opening
      invalidateUniversalResolutionCache();
      settings.autoUpgradeLossless = false;
      let nativeOpenCount = 0;
      const prebufTrack = {
        id: 'spotify:track:35SRuRfp5BvD1yArmXKNHO',
        title: 'Prebuffer Test',
        artist: 'Test Artist',
        duration: 210,
        source: 'spotify',
      };
      native.resolveNativeSpotify = async () => {
        ++nativeOpenCount;
        return { url: 'http://127.0.0.1:4567/22222222-2222-2222-2222-222222222222', qualityLabel: 'Spotify Vorbis 320 kbps', codec: 'vorbis', lossless: false, actualSource: 'spotify' };
      };
      const prebufRes = await resolveUniversalStream(prebufTrack, undefined, [], { priority: 'prebuffer' });
      assert.equal(prebufRes.actualSource, 'spotify');
      assert.equal(nativeOpenCount, 1);
      const playbackFromCache = await resolveUniversalStream(prebufTrack, undefined, [], { priority: 'playback' });
      assert.equal(playbackFromCache.streamUrl, prebufRes.streamUrl);
      assert.equal(nativeOpenCount, 1, 'Playback after prebuffer must reuse cached native Spotify result');

      // Round 4 regressions: Spotify version matching edge cases, fallback query, playback cache reuse & invalidation, non-blocking metadata
      invalidateUniversalResolutionCache();
      let replayNativeCalls = 0;
      let metadataCalls = 0;
      const origRecordingR4 = spotify.getSpotifyTrackRecording;
      spotify.getSpotifyTrackRecording = async () => {
        ++metadataCalls;
        await new Promise(resolve => setTimeout(resolve, 250));
        return null;
      };
      native.resolveNativeSpotify = async (id) => {
        ++replayNativeCalls;
        return { url: `http://127.0.0.1:4567/r4-${id}`, qualityLabel: 'Spotify Vorbis 320 kbps', codec: 'vorbis', lossless: false, actualSource: 'spotify' };
      };
      const replayTrack = {
        id: 'spotify:track:4cOdK2wGLETKBW3PvgPWqT',
        title: 'Never Gonna Give You Up',
        artist: 'Rick Astley',
        duration: 213,
        source: 'spotify',
      };
      const tMeta0 = Date.now();
      const firstPlay = await resolveUniversalStream(replayTrack, undefined, [], { priority: 'playback' });
      const firstPlayMs = Date.now() - tMeta0;
      assert.equal(firstPlay.actualSource, 'spotify');
      assert.equal(metadataCalls, 0, 'Must not block native Spotify playback on getSpotifyTrackRecording when duration is known and lossless upgrade is off');
      assert.ok(firstPlayMs < 150, `Expected non-blocking native playback start, got ${firstPlayMs}ms`);
      assert.equal(replayNativeCalls, 1);
      const secondPlay = await resolveUniversalStream(replayTrack, undefined, [], { priority: 'playback' });
      assert.equal(secondPlay.streamUrl, firstPlay.streamUrl);
      assert.equal(replayNativeCalls, 1, 'Second playback of the same track must hit WarmedStreamCache');
      invalidateUniversalResolutionCache({ id: replayTrack.id });
      const thirdPlay = await resolveUniversalStream(replayTrack, undefined, [], { priority: 'playback' });
      assert.equal(thirdPlay.actualSource, 'spotify');
      assert.equal(replayNativeCalls, 2, 'invalidateUniversalResolutionCache must also clear WarmedStreamCache');
      spotify.getSpotifyTrackRecording = origRecordingR4;

      // 2.1s-4s duration drift on non-versioned YouTube -> Spotify match succeeds
      const driftYt = { id: 'driftVid001', title: 'Drift Song (Official HD Video) [4K]', artist: 'Drift Artist', duration: 200, source: 'youtube' };
      const driftSpotifyId = 'driftMatch001234567890'; // 22-char Spotify track ID
      spotify.spotifySearchCandidates = async () => [{
        id: `spotify:${driftSpotifyId}`,
        title: 'Drift Song',
        artist: 'Drift Artist',
        duration: 203,
        source: 'spotify',
      }];
      const driftRes = await resolveUniversalStream(driftYt, undefined, [], { priority: 'playback' });
      assert.equal(driftRes.actualSource, 'spotify', '3s duration drift on non-versioned YouTube track must match Spotify');
      assert.equal(driftRes.spotifyId, driftSpotifyId);

      // Covers, karaoke, sped-up, slowed, remix, live must still be rejected
      for (const badTitle of [
        'Drift Song (Cover)',
        'Drift Song (Karaoke)',
        'Drift Song (Sped Up)',
        'Drift Song (Slowed)',
        'Drift Song (Remix)',
        'Drift Song (Live)',
      ]) {
        invalidateUniversalResolutionCache();
        spotify.spotifySearchCandidates = async () => [{
          id: 'spotify:badVer001',
          title: badTitle,
          artist: 'Drift Artist',
          duration: 200,
          source: 'spotify',
        }];
        const badRes = await resolveUniversalStream({ ...driftYt, id: `bad_${badTitle.length}`, title: 'Drift Song' }, undefined, [], { priority: 'playback' });
        assert.equal(badRes.actualSource, 'youtube', `Must reject Spotify false positive: ${badTitle}`);
      }

      // Fallback search query strips feat. and secondary artists when primary query misses
      invalidateUniversalResolutionCache();
      const queriesSeen = [];
      spotify.spotifySearchCandidates = async (q) => {
        queriesSeen.push(q);
        if (queriesSeen.length === 1) return [];
        return [{
          id: 'spotify:featMatch001',
          title: 'Collab Song',
          artist: 'Primary Artist',
          duration: 185,
          source: 'spotify',
        }];
      };
      const featYt = { id: 'featVid0001', title: 'Collab Song (feat. Guest) (Music Video)', artist: 'Primary Artist, Guest', duration: 185, source: 'youtube' };
      const featRes = await resolveUniversalStream(featYt, undefined, [], { priority: 'playback' });
      assert.equal(featRes.actualSource, 'spotify', 'Fallback query must match Spotify when primary query misses');
      assert.equal(queriesSeen.length, 2, 'Expected primary and fallback Spotify search queries');

      // TitleMatch.cleanTitle strips junk tags without stripping version tags
      assert.equal(TitleMatch.cleanTitle('Song (Official HD Video)'), 'Song');
      assert.equal(TitleMatch.cleanTitle('Song [4K]'), 'Song');
      assert.equal(TitleMatch.cleanTitle('Song (Music Video)'), 'Song');
      assert.equal(TitleMatch.cleanTitle('Song (Клип)'), 'Song');
      assert.equal(TitleMatch.cleanTitle('Song (Live)'), 'Song (Live)');
      assert.equal(TitleMatch.cleanTitle('Song (Remix)'), 'Song (Remix)');
      assert.equal(TitleMatch.cleanTitle('Song (Slowed)'), 'Song (Slowed)');
    } finally {
      Object.assign(settings, prevSettings);
      native.resolveNativeSpotify = origNativeR3;
      youtube.ytmusicSearchSongs = origYtSongsR3;
      youtube.ytmusicSearchVideos = origYtVideosR3;
      youtube.ytmusicGetStreamUrl = origYtStreamR3;
      https.request = origRequestR3;
      spotify.spotifySearchCandidates = origSpotifyCandidatesR3;
    }
  }

  completed = true;
  console.log('Source routing: recording checks, FLAC/native/YouTube/SoundCloud URN priority, and native download fallback passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
