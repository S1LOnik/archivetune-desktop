import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import Module, { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = await mkdtemp(path.join(process.cwd(), '.wave5-test-'));
const handlers = new Map();
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') return {
    app: { getPath: () => root, isPackaged: false },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    BrowserWindow: { getAllWindows: () => [] },
  };
  return originalLoad.call(this, name, ...args);
};

const { sortLikedByAddedAt } = require('../dist/shared/libraryHelpers.js');
const { cleanLyricsTitle, lyricsSearchQueries } = require('../dist/shared/lyricsSearch.js');
const { computeLevel1TempoSync } = require('../dist/shared/lyricsTempoSync.js');
const { canSwapRecording, recordingVersionTokens } = require('../dist/shared/recordingVersion.js');
const { getDb, upsertLikedSongsBatch, __resetDbCacheForTests } = require('../dist/main/db.js');
const { fetchLRCLib, shouldRunLevel2Alignment } = require('../dist/main/lyrics.js');
const { LyricsArchive, lyricsArchiveKeys, lyricsArchiveShard, parseLyricsArchive } = require('../dist/main/lyricsArchive.js');
const { setupOfflineIPC } = require('../dist/main/offline.js');
test.after(() => {
  __resetDbCacheForTests();
  return rm(root, { recursive: true, force: true });
});

const track = { id: 'bCDeFg123-_', title: 'Moonlight Shadow', artist: 'Mike Oldfield', duration: 180, source: 'youtube' };
const spotifyId = '5WETPr3XdOG4DPEq1mIzsg';

test('Liked merges real dates newest first and interleaves undated tracks in service order', () => {
  const songs = [
    { id: 's1', source: 'spotify', addedAt: 340 },
    { id: 's2', source: 'spotify', likedAt: 180 },
    { id: 's3', source: 'spotify' },
    { id: 's4', source: 'spotify', addedAt: -1 },
    { id: 'y1', source: 'youtube', addedAt: 380 },
    { id: 'y2', source: 'youtube', addedAt: 200 },
    { id: 'y3', source: 'youtube', likedAt: 1000 },
    { id: 'y4', source: 'youtube', addedAt: NaN },
    { id: 'y5', source: 'youtube', addedAt: 200 },
  ];
  assert.deepEqual(sortLikedByAddedAt(songs).map(song => song.id),
    ['y1', 's1', 'y2', 'y5', 's2', 's3', 'y3', 's4', 'y4']);
  assert.deepEqual(songs.filter(song => song.source === 'spotify').map(song => song.id), ['s1', 's2', 's3', 's4']);
});

test('Liked refresh preserves known dates and leaves undated YouTube tracks undated', () => {
  getDb().likedSongs = [
    { ...track, addedAt: 300, likedAt: 300 },
    { ...track, source: 'spotify', id: 'spotify:older', likedAt: 250 },
  ];
  upsertLikedSongsBatch([track, { ...track, id: 'another' }]);
  upsertLikedSongsBatch([{ ...track, source: 'spotify', id: 'spotify:older' }]);
  assert.deepEqual(sortLikedByAddedAt(getDb().likedSongs).map(({ id, addedAt, likedAt }) => ({ id, addedAt, likedAt })), [
    { id: track.id, addedAt: 300, likedAt: undefined },
    { id: 'spotify:older', addedAt: undefined, likedAt: 250 },
    { id: 'another', addedAt: undefined, likedAt: undefined },
  ]);
});

test('Lyrics cleans stacked tags, dashes and uploader suffixes', () => {
  for (const raw of [
    'nightcore-moonlight shadow',
    '[Nightcore] Moonlight Shadow - Sped Up [Lyrics]',
    'Sped-Up: Moonlight Shadow (Slowed + Reverb) [Official Audio]',
    'Moonlight Shadow – DJ Name Remix',
    'Moonlight Shadow [Radio Edit] | Speed Up',
    'Moonlight Shadow-Audio',
  ]) {
    assert.equal(cleanLyricsTitle(raw).toLowerCase(), 'moonlight shadow', raw);
  }
  assert.equal(cleanLyricsTitle('Moonlight Shadow (Part II)'), 'Moonlight Shadow (Part II)');
  assert.deepEqual(lyricsSearchQueries('nightcore-moonlight shadow', 'Magoři CZ - Topic'), {
    title: 'moonlight shadow',
    artist: 'Magoři CZ',
    queries: ['Magoři CZ moonlight shadow', 'moonlight shadow'],
  });
});

test('Lyrics title-only fallback supplies canonical timestamps and duration to tempo alignment', async () => {
  const title = 'nightcore-moonlight shadow';
  const artist = 'Magoři CZ';
  const calls = [];
  const result = await fetchLRCLib(title, artist, 150, async rawUrl => {
    const url = new URL(rawUrl);
    calls.push([url.pathname, Object.fromEntries(url.searchParams)]);
    if (url.pathname === '/api/get') throw new Error('404');
    if (url.searchParams.get('q').startsWith(artist)) return '[]';
    return JSON.stringify([
      { trackName: 'Another Song', artistName: 'Someone', duration: 150, syncedLyrics: '[00:05.00]Wrong' },
      { trackName: 'Moonlight Shadow', artistName: 'Mike Oldfield', duration: 180, syncedLyrics: '[00:20.00]First line\n[00:45.00]Second line\n[01:10.00]Third line\n[01:40.00]Fourth line' },
    ]);
  });
  assert.deepEqual(calls, [
    ['/api/get', { track_name: 'moonlight shadow', artist_name: artist, duration: '150' }],
    ['/api/search', { q: 'Magoři CZ moonlight shadow' }],
    ['/api/search', { q: 'moonlight shadow' }],
  ]);
  assert.equal(result.source, 'LRCLib Synced');
  assert.equal(result.synced[0].time, 20);
  assert.equal(result.providerDurationSec, 180);
  const alignment = computeLevel1TempoSync({ title, artist, lines: result.synced, trackDurationSec: 150, providerDurationSec: result.providerDurationSec });
  assert.equal(alignment.tempoRatio, 1.2);
  assert.equal(alignment.needsLevel2Refinement, true);
  assert.equal(shouldRunLevel2Alignment({
    audioAlignEnabled: true,
    isTempoVariant: alignment.needsLevel2Refinement,
    hasOverlayOpen: true,
    hasWaybarConsumer: false,
    existingAlignmentSource: 'level1',
  }), true);
});

test('Every marked version rejects a plain original in either direction', () => {
  const plain = { title: 'Moonlight Shadow', artist: 'Mike Oldfield', duration: 180 };
  for (const marker of ['nightcore', 'sped up', 'speed up', 'slowed', 'reverb', 'remix', 'edit', 'mashup', 'bootleg', 'flip',
    '8d', 'live', 'acoustic', 'cover', 'instrumental', 'karaoke', 'hardstyle', 'phonk', 'bass boosted']) {
    const marked = { ...plain, title: `[${marker}] ${plain.title}` };
    assert.equal(recordingVersionTokens(marked).length, 1, marker);
    assert.equal(canSwapRecording(marked, plain), false, marker);
    assert.equal(canSwapRecording(plain, marked), false, marker);
  }
  const sped = { ...plain, artist: 'Mike Oldfield [Speed-Up + Reverb]' };
  const equivalent = { ...plain, title: 'Moonlight Shadow (Sped Up, Reverb)' };
  for (const duration of [178, 180, 182]) assert.equal(canSwapRecording(sped, { ...equivalent, duration }), true);
  for (const duration of [undefined, 0, NaN, 177.99, 182.01]) assert.equal(canSwapRecording(sped, { ...equivalent, duration }), false);
  assert.equal(canSwapRecording(sped, { ...equivalent, title: equivalent.title + ' [Remix]' }), false);
  assert.equal(canSwapRecording({ ...plain, title: 'Nightcore Moonlight Shadow' }, { ...plain, title: 'Anti-Nightcore Moonlight Shadow' }), false);
});

const repo = 'S1LOnik/archivetune-lyrics-db';
const record = {
  yt: track.id,
  sp: spotifyId,
  isrc: 'GBABC8412345',
  title: track.title,
  artist: track.artist,
  duration: track.duration,
  syncedLyrics: '[00:20.00]First line',
};

test('GitHub lookup fetches hashed raw and release shards, deduplicates reads and persists all exact keys', async () => {
  const requests = [];
  const wantedKey = `yt:${track.id}`;
  const shard = lyricsArchiveShard(wantedKey);
  const filename = path.join(root, 'remote.jsonl');
  const db = new LyricsArchive(filename, async url => {
    requests.push(url);
    return url.endsWith(`index-${shard}.json`) ? { [wantedKey]: record } : null;
  });
  const results = await Promise.all([db.lookup(track, repo), db.lookup(track, repo)]);
  for (const result of results) assert.equal(result.syncedLyrics, record.syncedLyrics);
  const rawUrl = `https://raw.githubusercontent.com/${repo}/HEAD/index/${shard}.json`;
  assert.equal(requests.filter(url => url === rawUrl).length, 1);
  assert.ok(requests.includes(`https://github.com/${repo}/releases/latest/download/index-${shard}.json`));
  const offline = new LyricsArchive(filename, () => { throw new Error('No network needed'); });
  const query = { title: 'Different metadata', artist: '', duration: 0 };
  for (const exact of [
    { id: `youtube:${track.id}` },
    { spotifyUri: `https://open.spotify.com/intl-de/track/${spotifyId}?si=value` },
    { isrc: 'gb-abc-84-12345' },
  ]) assert.equal((await offline.lookup({ ...query, ...exact }, repo)).syncedLyrics, record.syncedLyrics);
});

test('Archive metadata lookup folds title/artist, uses ±2 seconds, and handles empty or offline repos silently', async () => {
  const alternate = { title: ' Déjà—Vu ', artist: 'Ártist', duration: 182, plainLyrics: 'Close match' };
  const query = { title: 'deja vu', artist: 'artist', duration: 180 };
  const [key] = lyricsArchiveKeys(query);
  const rawUrl = `https://raw.githubusercontent.com/${repo}/HEAD/index/${lyricsArchiveShard(key)}.json`;
  const misses = [];
  const db = new LyricsArchive(path.join(root, 'meta.jsonl'), async url => {
    if (url === rawUrl) return { [key]: [{ ...alternate, duration: 176 }, alternate, { ...alternate, artist: 'Wrong' }] };
    misses.push(url);
    throw new Error('offline');
  });
  assert.equal((await db.lookup(query, repo)).duration, 182);
  assert.equal(await db.lookup({ ...query, duration: 179 }, repo), undefined);
  assert.equal(await db.lookup({ ...query, duration: 0 }, repo), undefined);
  const missing = { ...query, artist: 'No artist match' };
  assert.equal(await db.lookup(missing, repo), undefined);
  assert.equal(await db.lookup(missing, repo), undefined);
  assert.equal(misses.length, 2, 'negative cache avoids repeating the raw and release requests');
});

test('Local JSON and JSONL exports round trip and a malformed import leaves existing data intact', async () => {
  const destination = path.join(root, 'imported.jsonl');
  const input = path.join(root, 'source.json');
  await writeFile(input, JSON.stringify([{ ...record, yt: undefined, sp: undefined, isrc: undefined }]));
  const db = new LyricsArchive(destination, async url => {
    const key = `yt:${record.yt}`;
    return url.endsWith(`/${lyricsArchiveShard(key)}.json`) ? { [key]: { ...record, plainLyrics: 'Exact match' } } : null;
  });
  assert.equal(db.importFile(input, 'json'), 1);
  assert.equal(db.lookupLocal(track).plainLyrics, undefined);
  assert.equal((await db.lookup(track, repo)).plainLyrics, 'Exact match');
  for (const format of ['jsonl', 'json']) {
    const output = path.join(root, `exported.${format}`);
    assert.equal(db.exportFile(output, format), 2);
    assert.equal(parseLyricsArchive(await readFile(output, 'utf8'), format).length, 2);
  }
  await writeFile(input, JSON.stringify([record, { title: 'Invalid' }]));
  assert.throws(() => db.importFile(input, 'json'), /Invalid lyrics record 2/);
  assert.equal(new LyricsArchive(destination).lookupLocal(track).plainLyrics, 'Exact match');
});

test('Save Offline keeps native Vorbis and retries a failed bridge with the original stream', async (t) => {
  const ogg = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libvorbis', '-f', 'ogg', 'pipe:1']);
  const hits = [];
  const server = createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    hits.push(pathname);
    if (pathname === '/expired') return res.writeHead(401).end();
    res.writeHead(200, { 'Content-Type': 'audio/ogg', 'Content-Length': ogg.length }).end(ogg);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const routing = [];
  setupOfflineIPC(async (item, excluded) => {
    routing.push([item.id, excluded]);
    const actualSource = excluded.includes('spotify') ? 'youtube' : 'spotify';
    const pathname = actualSource === 'youtube' ? '/original' : item.id === track.id ? '/native' : '/expired';
    return { actualSource, streamUrl: base + pathname };
  });
  const save = handlers.get('offline:save');
  const native = await save(null, track);
  assert.equal(native.ok, true, native.error);
  const codec = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', native.entry.filePath], { encoding: 'utf8' });
  assert.equal(codec.trim(), 'vorbis');
  const alternateTrack = { ...track, id: 'aBcdEfGhI42' };
  const fallback = await save(null, alternateTrack);
  assert.equal(fallback.ok, true, fallback.error);
  assert.deepEqual(hits, ['/native', '/expired', '/original']);
  assert.deepEqual(routing, [[track.id, []], [alternateTrack.id, []], [alternateTrack.id, ['spotify']]]);
});
