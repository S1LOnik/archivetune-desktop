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
const { resolveUniversalStream } = require(path.join(base, 'providers'));
const youtubeAuth = require(path.join(base, 'youtubeAuth'));
const { TitleMatch } = require(path.join(base, 'automix'));
let spotifyRecording = null;
spotify.getSpotifyTrackRecording = async () => spotifyRecording;
const track = { id: 'spotify:5WETPr3XdOG4DPEq1mIzsg', title: 'Ветер меняет направление', artist: 'Moya Mishel', duration: 167, source: 'spotify' };
const candidate = (duration, title = track.title) => ({ id: 'candidate01', title, artist: track.artist, duration });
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

  console.log('Source routing: recording checks, FLAC/native/YouTube/SoundCloud URN priority, and native download fallback passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
