import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import Module, { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const root = await mkdtemp(path.join(process.cwd(), '.wave5-test-'));
const handlers = new Map();
const windows = [];
const originalLoad = Module._load;
Module._load = function (name, ...args) {
  if (name === 'electron') return {
    app: { getPath: () => root, isPackaged: false },
    ipcMain: { handle: (name, handler) => handlers.set(name, handler), on: () => {} },
    BrowserWindow: { getAllWindows: () => windows },
  };
  return originalLoad.call(this, name, ...args);
};

const { sortLikedByAddedAt } = require('../dist/shared/libraryHelpers.js');
const { cleanLyricsTitle, lyricsSearchQueries } = require('../dist/shared/lyricsSearch.js');
const { computeLevel1TempoSync } = require('../dist/shared/lyricsTempoSync.js');
const { canSwapRecording, recordingVersionTokens } = require('../dist/shared/recordingVersion.js');
const { getDb, getLyricsAlignment, upsertLikedSongsBatch, __resetDbCacheForTests } = require('../dist/main/db.js');
const {
  applyLiveLyricsSync, fetchLRCLib, readLiveLyricsSync, setupLyricsIPC, shouldRunLevel2Alignment,
} = require('../dist/main/lyrics.js');
const { LyricsArchive, lyricsArchiveKeys, lyricsArchiveShard, parseLyricsArchive } = require('../dist/main/lyricsArchive.js');
const { pipelineMetadataKeys } = require('../dist/main/pipelineLyrics.js');
const { OfflineLibrary, setupOfflineIPC } = require('../dist/main/offline.js');
const { setupLocalAudioAnalysisIPC, stopLocalAudioAnalysis } = require('../dist/main/localAudioAnalysis.js');
const { analyzeAudioForAutomix, hasLocalAutomixAnalysis, localAudioIdentity } = require('../dist/main/automix.js');
const { matchesAcousticAuditFilter } = require('../dist/shared/acousticAudit.js');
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

test('Liked refresh preserves known dates and reconciles undated YouTube tracks monotonically', () => {
  getDb().likedSongs = [
    { ...track, addedAt: 300, likedAt: 300 },
    { ...track, source: 'spotify', id: 'spotify:older', likedAt: 250 },
  ];
  upsertLikedSongsBatch([track, { ...track, id: 'another' }]);
  upsertLikedSongsBatch([{ ...track, source: 'spotify', id: 'spotify:older' }]);
  const sorted = sortLikedByAddedAt(getDb().likedSongs);
  assert.deepEqual(
    sorted.map(({ id, source, timestampEstimated }) => ({
      id,
      source,
      timestampEstimated: Boolean(timestampEstimated),
    })),
    [
      { id: track.id, source: 'youtube', timestampEstimated: false },
      { id: 'spotify:older', source: 'spotify', timestampEstimated: false },
      { id: 'another', source: 'youtube', timestampEstimated: true },
    ],
  );
  assert.equal(sorted[0].addedAt, 300);
  assert.equal(sorted[1].likedAt, 250);
  assert.ok(sorted[2].addedAt > 0 && sorted[2].addedAt < sorted[0].addedAt);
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
const pipelineRecord = {
  schema_version: 1,
  track: {
    title: 'Ｍｏｏｎｌｉｇｈｔ Shadow',
    artist: 'Mike Oldfield',
    duration_ms: 180_675,
    keys: ['isrc:GBABC8412345', `sp:${spotifyId}`, 'yt:Alternate01', `yt:${track.id}`],
  },
  lrc: '[00:20.125]First line\n[00:22.72]Second line\n',
  words: [{ start_ms: 20_125, end_ms: 20_500, text: 'First' }, { start_ms: 20_500, end_ms: 21_200, text: 'line' }],
};

test('remote lyrics timing updates stored and rendered alignment without republishing', async (t) => {
  const settings = getDb().settings;
  const originalSettings = { ...settings };
  settings.lyricsOffset = 200;
  settings.lyricsAudioAlignEnabled = false;
  settings.lyricsGithubEnabled = false;
  settings.lyricsTranslate = false;
  settings.lyricsRomanize = false;
  const send = t.mock.fn();
  windows.push({ isDestroyed: () => false, webContents: { send } });
  t.after(() => {
    Object.assign(settings, originalSettings);
    windows.pop();
  });
  const publish = t.mock.fn();
  setupLyricsIPC(publish);
  const file = path.join(root, 'live-lyrics.jsonl');
  await writeFile(file, JSON.stringify(pipelineRecord) + '\n');
  new LyricsArchive(path.join(root, 'lyrics-archive.jsonl')).importFile(file, 'jsonl');
  const lyrics = await handlers.get('lyrics:get')(null, track.title, track.artist, track.duration, track.id);
  assert.equal(lyrics.synced[0].words[0].text, 'First');
  const remote = { trackId: track.id, offsetMs: 480, tempoRatio: 1.25, tempoMode: 'manual' };
  applyLiveLyricsSync(remote);
  assert.deepEqual(readLiveLyricsSync(track.id), remote);
  assert.equal(getLyricsAlignment(track.id).offsetMs, 280);
  const [event, aligned] = send.mock.calls.at(-1).arguments;
  assert.equal(event, 'lyrics:alignmentUpdated');
  assert.equal(aligned.alignmentSource, 'manual');
  assert.equal(aligned.synced[0].time, 16.38);
  assert.equal(publish.mock.calls.length, 0);
  handlers.get('lyrics:updateAlignment')(null, track.id, { offsetMs: 400 });
  assert.equal(readLiveLyricsSync(track.id).offsetMs, 600);
  assert.equal(publish.mock.calls.length, 1);
});

const sha256 = input => createHash('sha256').update(input).digest('hex');
const trackPath = bytes => {
  const hash = sha256(bytes);
  return `tracks/${hash.slice(0, 2)}/${hash}.json`;
};

test('GitHub canonical index resolves content-addressed tracks, exact aliases, and both metadata keys', async () => {
  const bytes = Buffer.from(JSON.stringify(pipelineRecord));
  const file = trackPath(bytes);
  const base = `https://raw.githubusercontent.com/${repo}/lyrics-db`;
  const signature = `norm:${sha256(['moonlight shadow', 'mike oldfield', '90'].join('\0'))}`;
  const metadata = 'meta:moonlight shadow|mike oldfield|90';
  const exactQueries = [
    { id: `yt:${track.id}` }, { id: 'yt:Alternate01' }, { id: `sp:${spotifyId}` }, { isrc: 'isrc:GBABC8412345' },
  ].map(alias => ({ title: '', artist: '', duration: 0, ...alias }));
  const metadataQuery = { title: '  Moonlight  Shadow ', artist: 'MIKE OLDFIELD', duration: 181.999 };

  for (const [label, keys, queries] of [
    ['exact', pipelineRecord.track.keys, exactQueries],
    ['signature', [signature], [metadataQuery]],
    ['metadata', [metadata], [metadataQuery]],
  ]) {
    const calls = [];
    const archive = new LyricsArchive(path.join(root, `canonical-${label}.jsonl`), async url => {
      calls.push(url);
      if (url === `${base}/index.json`) {
        return Buffer.from(JSON.stringify({ schema_version: 1, keys: Object.fromEntries(keys.map(key => [key, file])) }));
      }
      if (url === `${base}/${file}`) return bytes;
      return null;
    });
    const results = await Promise.all(queries.map(query => archive.lookup(query, repo)));
    for (const result of results) assert.deepEqual(result.pipeline, pipelineRecord);
    assert.equal(calls.filter(url => url === `${base}/index.json`).length, 1);
    assert.equal(calls.filter(url => url === `${base}/${file}`).length, 1);
    assert.ok(calls.every(url => !url.includes('/index/')));
    const restarted = new LyricsArchive(path.join(root, `canonical-${label}.jsonl`));
    assert.deepEqual(restarted.lookupLocal(exactQueries[1]).pipeline.words, pipelineRecord.words);
    if (label === 'metadata') assert.equal(restarted.lookupLocal({ ...metadataQuery, duration: 183 }), undefined);
  }
});

test('GitHub rejects a corrupt canonical payload and unsafe index paths, then tries legacy shards', async () => {
  const file = trackPath(Buffer.from(JSON.stringify(pipelineRecord)));
  const key = `yt:${track.id}`;
  const calls = [];
  const archive = new LyricsArchive(path.join(root, 'corrupt-canonical.jsonl'), async url => {
    calls.push(url);
    if (url.endsWith('/lyrics-db/index.json')) return { schema_version: 1, keys: { [key]: '../secret.json' } };
    if (url.endsWith('/HEAD/index.json')) return { schema_version: 1, keys: { [key]: file } };
    if (url.endsWith(file)) return Buffer.from(JSON.stringify({ ...pipelineRecord, lrc: '[00:20.000]Corrupted' }));
    if (url.endsWith(`/index/${lyricsArchiveShard(key)}.json`)) return { [key]: record };
    return null;
  });
  assert.equal((await archive.lookup(track, repo)).syncedLyrics, record.syncedLyrics);
  assert.ok(calls.some(url => url.endsWith(file)));
  assert.ok(calls.every(url => !url.includes('secret.json')));
});

test('pipeline v1 JSONL preserves timing and every alias across import, restart, and export', async () => {
  const input = path.join(root, 'pipeline-input.jsonl');
  const output = path.join(root, 'pipeline-output.jsonl');
  const file = path.join(root, 'pipeline-store.jsonl');
  const metadataOnly = {
    schema_version: 1,
    track: { title: 'Another song', artist: 'An artist', duration_ms: 123_123, keys: [] },
    lrc: '[00:00.01]An opening line',
  };
  await writeFile(input, [pipelineRecord, metadataOnly].map(item => JSON.stringify(item)).join('\r\n') + '\r\n');
  assert.equal(new LyricsArchive(file).importFile(input, 'jsonl'), 2);
  const restored = new LyricsArchive(file);
  assert.equal(restored.exportFile(output, 'jsonl'), 2);
  const content = await readFile(output, 'utf8');
  assert.deepEqual(content.trimEnd().split('\n').map(line => JSON.parse(line)), [pipelineRecord, metadataOnly]);
  assert.ok(content.endsWith('\n'));
  const importedAgain = new LyricsArchive(path.join(root, 'pipeline-reimport.jsonl'));
  assert.equal(importedAgain.importFile(output, 'jsonl'), 2);
  assert.deepEqual(importedAgain.lookupLocal({ id: 'Alternate01', title: '', artist: '', duration: 0 }).pipeline, pipelineRecord);
  await writeFile(input, JSON.stringify({ ...pipelineRecord, words: [{ start_ms: 500, end_ms: 10, text: 'Bad word' }] }));
  assert.throws(() => restored.importFile(input, 'jsonl'), /Invalid lyrics record 1/);
  assert.equal(restored.exportFile(output, 'jsonl'), 2);
  assert.equal(await readFile(output, 'utf8'), content);
});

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
  assert.equal(misses.length, 4, 'negative cache avoids repeating either canonical index or legacy shard request');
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

test('batch audit saves verdicts for downloads and restores the filter category on restart', async (t) => {
  setupLocalAudioAnalysisIPC(() => false);
  t.after(stopLocalAudioAnalysis);
  assert.equal(handlers.get('smartDjBackground:status')().phase, 'off');
  const initial = handlers.get('offline:startAudit')();
  assert.equal(initial.phase, 'running');
  assert.equal(initial.total, 2);
  const status = handlers.get('offline:auditStatus');
  for (let attempt = 0; attempt < 160 && status().phase === 'running'; attempt++) await delay(50);
  assert.deepEqual(status(), { phase: 'completed', total: 2, scanned: 2, failed: 0 });
  const persisted = new OfflineLibrary(path.join(root, 'offline-audio')).list();
  assert.equal(persisted.length, initial.total);
  assert.ok(persisted.every(entry => entry.acousticVerdict === 'HIGH_QUALITY_LOSSY'));
  assert.deepEqual(persisted.filter(entry => matchesAcousticAuditFilter('Verified', entry.acousticVerdict)), []);
  assert.equal(persisted.filter(entry => matchesAcousticAuditFilter('Lossy', entry.acousticVerdict)).length, 2);
});

test('offline batch IPC reports empty and corrupt saved files without losing previous verdicts', async () => {
  const library = new OfflineLibrary(path.join(root, 'offline-audio'));
  const paths = library.list().map(entry => entry.filePath).reverse();
  await writeFile(paths[0], '');
  await writeFile(paths[1], 'Corrupt offline audio');
  const batch = handlers.get('offline:auditDownloadsBatch');
  const result = await batch(null, paths, 2);
  assert.deepEqual(result.results.map(file => file.path), paths);
  assert.deepEqual(result.results.map(file => file.verdict), ['ERROR', 'ERROR']);
  assert.equal(result.summary.errors, 2);
  const persisted = new OfflineLibrary(path.join(root, 'offline-audio')).list();
  assert.ok(persisted.every(entry => entry.acousticVerdict === 'HIGH_QUALITY_LOSSY'));
});

test('Smart DJ analyzes a local file with unknown duration and stores BPM, Camelot key, and cues', async () => {
  const file = path.join(root, 'smart-dj.wav');
  const chord = '0.25*(sin(2*PI*261.626*t)+0.7*sin(2*PI*329.628*t)+0.65*sin(2*PI*391.995*t))';
  const envelope = 'if(between(t,0.3,12),0.4+0.6*lt(mod(t-0.3,0.5),0.075),0)';
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', `aevalsrc='${chord}*${envelope}':s=22050:d=13`, file]);
  const analysis = await analyzeAudioForAutomix('test-local-c-major', file, 0, new AbortController().signal, true);
  assert.ok(analysis);
  assert.ok(Math.abs(analysis.bpm - 120) < 4, `BPM was ${analysis.bpm}`);
  assert.equal(analysis.camelotKey, '8B');
  assert.equal(analysis.phraseDurationMs, Math.round(analysis.beatIntervalMs * 16));
  const stored = JSON.parse(await readFile(path.join(root, 'automix_analysis', 'v3-' + createHash('md5').update(analysis.trackId).digest('hex') + '.json'), 'utf8'));
  assert.deepEqual(stored, analysis);
  assert.ok(analysis.introCueMs >= 230 && analysis.introCueMs <= 400, `intro cue was ${analysis.introCueMs}`);
  assert.ok(analysis.outroCueMs >= 11_900 && analysis.outroCueMs <= 12_050, `outro cue was ${analysis.outroCueMs}`);
  assert.equal(analysis.durationMs, 13_000);
  assert.equal(hasLocalAutomixAnalysis('test-local-c-major', localAudioIdentity(file)), true);
  assert.equal(hasLocalAutomixAnalysis('test-local-c-major', 'file-replaced'), false);
});

test('health IPC checks saved local paths and invalidates analysis for changed files', async t => {
  setupLocalAudioAnalysisIPC(() => false);
  const db = getDb();
  const previous = db.localTracks;
  t.after(() => { db.localTracks = previous; stopLocalAudioAnalysis(); });
  const file = path.join(root, 'health.wav');
  const local = { ...track, id: file, path: file, source: 'local' };
  db.localTracks = [local];
  const scan = () => handlers.get('library:health')(null, [local]);
  const baseline = await scan();
  assert.ok(!baseline.eligible.includes(file));
  await writeFile(file, 'audio fixture');
  assert.ok((await scan()).eligible.includes(file));
  const cached = { trackId: file, localFileIdentity: localAudioIdentity(file), energyCurve: [],
    bpm: 120, firstDownbeatMs: 200, outroCueMs: 12000, camelotKey: '8B' };
  const dir = path.join(root, 'automix_analysis');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'v3-' + createHash('md5').update(file).digest('hex') + '.json'), JSON.stringify(cached));
  const ready = await scan();
  assert.equal(ready.analyzed, baseline.analyzed + 1);
  assert.ok(!ready.eligible.includes(file));
  await writeFile(file, 'replacement audio fixture');
  assert.ok((await scan()).eligible.includes(file));
});

test('GitHub canonical fallback strips edge tags and checks duration across bucket boundaries', async () => {
  const title = 'Посреди ночи';
  const artist = 'DJ Ёлка';
  const payload = { ...pipelineRecord, track: { ...pipelineRecord.track, title, artist, duration_ms: 181000 } };
  const bytes = Buffer.from(JSON.stringify(payload));
  const file = trackPath(bytes);
  const key = 'meta:посреди ночи|dj ёлка|90';
  const archive = new LyricsArchive(path.join(root, 'wave18-canonical.jsonl'), async url => {
    if (url.endsWith('/index.json')) return { schema_version: 1, keys: { [key]: file } };
    if (url.endsWith(file)) return bytes;
    return null;
  });
  const query = { title: 'Посреди ночи (Nightcore)', artist: 'DJ ЁЛКА - Topic', duration: 179 };
  assert.equal(await archive.lookup({ ...query, duration: 178.99 }, repo), undefined);
  assert.equal((await archive.lookup(query, repo)).title, title);
  for (const variant of ['[Nightcore] Посреди ночи', 'Посреди ночи (Slowed + Reverb)',
    'Посреди ночи - Sped‑Up', 'Посреди ночи [ускоренная версия]', 'DJ Ёлка — Посреди ночи (Remix)']) {
    assert.equal(archive.lookupLocal({ ...query, title: variant })?.title, title, variant);
  }
  for (const changes of [{ duration: 0 }, { duration: 140 }, { artist: 'Other' }, { artist: '' },
    { artist: 'DJ Ёлка & Other' }, { title: 'Посреди ночи (Part II)' }, { title: 'Посреди ночи (Live Remix)' },
    { title: 'Пoсреди ночи (Nightcore)' }]) {
    assert.equal(archive.lookupLocal({ ...query, ...changes }), undefined, JSON.stringify(changes));
  }
});

test('legacy GitHub shards accept a Nightcore prefix and reject mismatched artists and tempos', async () => {
  const original = { title: "I can't stop", artist: 'Mixed Мир', duration: 180, plainLyrics: 'Original' };
  const [key] = lyricsArchiveKeys(original);
  const archive = new LyricsArchive(path.join(root, 'wave18-legacy.jsonl'), async url =>
    url.endsWith('/index/' + lyricsArchiveShard(key) + '.json')
      ? { [key]: [{ ...original, artist: 'Different' }, original] } : null);
  const query = { title: 'nightcore - I can’t stop', artist: 'Mixed Мир (Sped Up)', duration: 180 };
  assert.equal(await archive.lookup({ ...query, duration: 135 }, repo), undefined);
  assert.equal(await archive.lookup({ ...query, artist: 'Different' }, repo), undefined);
  assert.equal((await archive.lookup(query, repo)).plainLyrics, 'Original');
});

test('legacy folding cannot merge distinct Cyrillic spellings or short clips at different speeds', async () => {
  const source = { title: 'Мой мир', artist: 'DJ One', duration: 12, plainLyrics: 'Short song' };
  const [key] = lyricsArchiveKeys(source);
  const archive = new LyricsArchive(path.join(root, 'wave18-short.jsonl'), async url =>
    url.endsWith('/index/' + lyricsArchiveShard(key) + '.json') ? { [key]: source } : null);
  const query = { ...source, title: 'Мой мир (Nightcore)' };
  assert.equal(await archive.lookup({ ...query, title: 'Мои мир (Nightcore)' }, repo), undefined);
  assert.equal(await archive.lookup({ ...query, duration: 10 }, repo), undefined);
  assert.equal((await archive.lookup(query, repo)).title, source.title);
});

test('exact local lyrics upgrade to the newest HQ version and survive restart without downgrading', async () => {
  for (const version of [undefined, null, 2]) {
    const filename = path.join(root, 'hq-' + version + '.jsonl');
    await writeFile(filename, JSON.stringify({ ...record, pipeline: { ...pipelineRecord, hq_version: version } }));
    const remote = hq_version => Buffer.from(JSON.stringify({
      ...pipelineRecord, hq_version, alignment_mode: 'forced', whisper_model: 'large', ref_similarity: 0.96,
    }));
    const lookup = latest => new LyricsArchive(filename, async url => {
      const bytes = remote(url.includes('/HEAD/') ? latest : 2);
      const file = trackPath(bytes);
      if (url.endsWith('/index.json')) return { schema_version: 1, keys: { ['yt:' + track.id]: file } };
      return url.endsWith(file) ? bytes : null;
    });
    const upgraded = await lookup(3).lookup(track, repo);
    assert.equal(upgraded.pipeline.hq_version, 3);
    assert.equal(upgraded.syncedLyrics, pipelineRecord.lrc);
    assert.equal(new LyricsArchive(filename).lookupLocal(track).pipeline.hq_version, 3);
    assert.equal((await lookup(2).lookup(track, repo)).pipeline.hq_version, 3);
  }
});

test('stale local lyrics-archive.jsonl entries refresh on equal or missing hq_version with TTL and ETag revalidation', async () => {
  const filename = path.join(root, 'stale-refresh.jsonl');
  const stalePipeline = { ...pipelineRecord, hq_version: 3, lrc: '[00:05.00]Stale cached line\n' };
  await writeFile(filename, JSON.stringify({
    ...record,
    syncedLyrics: stalePipeline.lrc,
    pipeline: stalePipeline,
  }) + '\n');

  let clock = 1_000_000;
  let remoteEtag = '"idx-v1"';
  let activePipeline = { ...pipelineRecord, hq_version: 3, lrc: '[00:05.00]Fresh remote line\n' };
  const requests = [];

  const archive = new LyricsArchive(filename, async (url, options = {}) => {
    requests.push({ url, ifNoneMatch: options.ifNoneMatch });
    const bytes = Buffer.from(JSON.stringify(activePipeline));
    const file = trackPath(bytes);
    if (url.endsWith('/HEAD/index.json')) {
      if (options.ifNoneMatch && options.ifNoneMatch === remoteEtag) {
        return new Response(null, { status: 304, headers: { etag: remoteEtag } });
      }
      return new Response(JSON.stringify({ schema_version: 1, keys: { [`yt:${track.id}`]: file } }), {
        status: 200,
        headers: { etag: remoteEtag },
      });
    }
    if (url.endsWith(`/HEAD/${file}`)) {
      return new Response(bytes, { status: 200, headers: { etag: '"track-v1"' } });
    }
    return null;
  }, () => clock);

  const first = await archive.lookup(track, repo);
  assert.equal(first.syncedLyrics, '[00:05.00]Fresh remote line\n');
  assert.equal(first.pipeline.hq_version, 3);
  assert.equal(first.fetchedAt, clock);
  assert.ok(first.version);
  assert.equal(first.etag, '"track-v1"');

  const persisted = await readFile(filename, 'utf8');
  assert.ok(!persisted.includes('Stale cached line'));
  assert.ok(persisted.includes('Fresh remote line'));

  const countBeforeFresh = requests.length;
  clock += 30_000;
  const cachedFresh = await archive.lookup(track, repo);
  assert.equal(cachedFresh.syncedLyrics, '[00:05.00]Fresh remote line\n');
  assert.equal(requests.length, countBeforeFresh);

  clock += 5 * 60_000;
  const revalidated304 = await archive.lookup(track, repo);
  assert.equal(revalidated304.syncedLyrics, '[00:05.00]Fresh remote line\n');
  assert.ok(requests.some(req => req.url.endsWith('/HEAD/index.json') && req.ifNoneMatch === '"idx-v1"'));

  remoteEtag = '"idx-v2"';
  activePipeline = { ...pipelineRecord, hq_version: 3, lrc: '[00:05.00]Updated remote line\n' };
  clock += 6 * 60_000;
  const refreshed = await archive.lookup(track, repo);
  assert.equal(refreshed.syncedLyrics, '[00:05.00]Updated remote line\n');
  assert.equal(refreshed.fetchedAt, clock);

  remoteEtag = '"idx-v3"';
  activePipeline = { ...pipelineRecord, hq_version: 2, lrc: '[00:05.00]Older HQ downgrade attempt\n' };
  clock += 6 * 60_000;
  const preserved = await archive.lookup(track, repo);
  assert.equal(preserved.pipeline.hq_version, 3);
  assert.equal(preserved.syncedLyrics, '[00:05.00]Updated remote line\n');
});

test('stale metadata-matched local entry refreshes from legacy GitHub shards without requiring hq_version bump', async () => {
  const filename = path.join(root, 'stale-legacy.jsonl');
  const legacyTrack = { title: 'Song Title', artist: 'Artist Name', duration: 200 };
  const [key] = lyricsArchiveKeys(legacyTrack);
  const shard = lyricsArchiveShard(key);
  await writeFile(filename, JSON.stringify({
    title: legacyTrack.title,
    artist: legacyTrack.artist,
    duration: legacyTrack.duration,
    syncedLyrics: '[00:01.00]Old shard lyrics',
    hq_version: 3,
  }) + '\n');

  const archive = new LyricsArchive(filename, async url => {
    if (url.endsWith(`/HEAD/index/${shard}.json`)) {
      return {
        [key]: {
          title: legacyTrack.title,
          artist: legacyTrack.artist,
          duration: legacyTrack.duration,
          syncedLyrics: '[00:01.00]Fresh shard lyrics',
          hq_version: 3,
        },
      };
    }
    return null;
  }, () => 2_000_000);

  const refreshed = await archive.lookup(legacyTrack, repo);
  assert.equal(refreshed.syncedLyrics, '[00:01.00]Fresh shard lyrics');
  assert.equal(refreshed.fetchedAt, 2_000_000);
  const reloaded = new LyricsArchive(filename);
  assert.equal(reloaded.lookupLocal(legacyTrack).syncedLyrics, '[00:01.00]Fresh shard lyrics');
});

test('forward-compatible hq_version upgrades overwrite stale local cache (0 -> 4 -> 5) without downgrading', async () => {
  const filename = path.join(root, 'hq-forward.jsonl');
  await writeFile(filename, JSON.stringify({
    ...record,
    syncedLyrics: '[00:01.00]Unverified Whisper line',
  }) + '\n');

  let clock = 3_000_000;
  let remoteHq = 4;
  let remoteLrc = '[00:01.00]HQ v4 synced line';
  let etag = '"hq-v4"';

  const archive = new LyricsArchive(filename, async (url, options = {}) => {
    const payload = Buffer.from(JSON.stringify({
      ...pipelineRecord,
      hq_version: remoteHq,
      lrc: remoteLrc,
    }));
    const file = trackPath(payload);
    if (url.endsWith('/HEAD/index.json')) {
      if (options.ifNoneMatch === etag) return new Response(null, { status: 304, headers: { etag } });
      return new Response(JSON.stringify({ schema_version: 1, keys: { [`yt:${track.id}`]: file } }), {
        status: 200,
        headers: { etag },
      });
    }
    if (url.endsWith(`/HEAD/${file}`)) return new Response(payload, { status: 200 });
    return null;
  }, () => clock);

  const v4 = await archive.lookup(track, repo);
  assert.equal(v4.hq_version, 4);
  assert.equal(v4.syncedLyrics, '[00:01.00]HQ v4 synced line');

  clock += 6 * 60_000;
  remoteHq = 5;
  remoteLrc = '[00:01.00]HQ v5 synced line';
  etag = '"hq-v5"';
  const v5 = await archive.lookup(track, repo);
  assert.equal(v5.hq_version, 5);
  assert.equal(v5.syncedLyrics, '[00:01.00]HQ v5 synced line');

  // Restarted archive sees v5 on disk and refuses downgrade to v4.
  clock += 6 * 60_000;
  remoteHq = 4;
  remoteLrc = '[00:01.00]Stale v4 line';
  etag = '"hq-v4-downgrade"';
  const reloaded = new LyricsArchive(filename, async (url) => {
    const payload = Buffer.from(JSON.stringify({ ...pipelineRecord, hq_version: remoteHq, lrc: remoteLrc }));
    const file = trackPath(payload);
    if (url.endsWith('/HEAD/index.json')) return { schema_version: 1, keys: { [`yt:${track.id}`]: file } };
    if (url.endsWith(`/HEAD/${file}`)) return payload;
    return null;
  }, () => clock);
  const kept = await reloaded.lookup(track, repo);
  assert.equal(kept.hq_version, 5);
  assert.equal(kept.syncedLyrics, '[00:01.00]HQ v5 synced line');
});

test('HQ v4 canonical record with reference_source and unknown fields overwrites stale non-HQ cache and index.json stays resilient', async () => {
  const filename = path.join(root, 'hq-v4-reference-source.jsonl');
  const nightcoreTrack = { id: 'N-F_V0-hXOI', title: '[NIGHTCORE] 21 – Millionaires', artist: 'scary vamp', duration: 168, source: 'youtube' };
  const oldWhisperV1 = {
    schema_version: 1,
    track: {
      title: nightcoreTrack.title,
      artist: nightcoreTrack.artist,
      duration_ms: 168_000,
      keys: ['yt:N-F_V0-hXOI'],
    },
    lrc: "[00:01.00]A potter like I'm 21\n[00:03.00]vodka spray\n",
  };
  await writeFile(filename, JSON.stringify({
    yt: nightcoreTrack.id,
    title: nightcoreTrack.title,
    artist: nightcoreTrack.artist,
    duration: 168,
    syncedLyrics: oldWhisperV1.lrc,
    pipeline: oldWhisperV1,
    fetchedAt: 1_000_000,
    version: 'tracks/1e/' + '1'.repeat(64) + '.json',
  }) + '\n');

  const hqV4Payload = Buffer.from(JSON.stringify({
    schema_version: 1,
    hq_version: 4,
    alignment_mode: 'llm_critic',
    reference_source: 'lrclib',
    future_top_level: { nested: true },
    track: {
      title: nightcoreTrack.title,
      artist: nightcoreTrack.artist,
      duration_ms: 168_000,
      keys: ['yt:N-F_V0-hXOI'],
      extra_track_meta: 'preserved-compat',
    },
    lrc: "[00:01.00]I party like I'm twenty-one\n[00:03.00]vodka straight\n",
    words: [
      { start_ms: 1000, end_ms: 1400, text: 'I', confidence: 0.99 },
      { start_ms: 1400, end_ms: 1900, text: 'party', confidence: 0.98 },
    ],
  }));
  const hqFile = trackPath(hqV4Payload);

  let clock = 2_000_000;
  let failRefresh = false;
  const archive = new LyricsArchive(filename, async url => {
    if (failRefresh) throw new Error('Simulated timeout on revalidation');
    if (url.endsWith('/HEAD/index.json')) {
      return { schema_version: 1, keys: { 'yt:N-F_V0-hXOI': hqFile } };
    }
    if (url.endsWith(`/HEAD/${hqFile}`)) return hqV4Payload;
    return null;
  }, () => clock);

  const upgraded = await archive.lookup(nightcoreTrack, repo);
  assert.equal(upgraded.hq_version, 4);
  assert.match(upgraded.syncedLyrics, /I party like I'm twenty-one/);
  assert.match(upgraded.syncedLyrics, /vodka straight/);
  assert.equal(upgraded.version, hqFile);

  const diskReloaded = new LyricsArchive(filename);
  assert.equal(diskReloaded.lookupLocal(nightcoreTrack).hq_version, 4);
  assert.match(diskReloaded.lookupLocal(nightcoreTrack).syncedLyrics, /vodka straight/);

  // Index precedence selects higher hq_version across keys (yt v0 vs norm v4),
  // and keeps cached index.json alive if a revalidation attempt fails.
  const normKey = pipelineMetadataKeys(nightcoreTrack.title, nightcoreTrack.artist, 168_000)[0];
  const staleV0Payload = Buffer.from(JSON.stringify(oldWhisperV1));
  const staleV0File = trackPath(staleV0Payload);
  const precedenceArchive = new LyricsArchive(path.join(root, 'precedence.jsonl'), async url => {
    if (failRefresh) throw new Error('Simulated index refresh timeout');
    if (url.endsWith('/HEAD/index.json')) {
      return {
        schema_version: 1,
        keys: {
          'yt:N-F_V0-hXOI': staleV0File,
          [normKey]: hqFile,
        },
      };
    }
    if (url.endsWith(`/HEAD/${staleV0File}`)) return staleV0Payload;
    if (url.endsWith(`/HEAD/${hqFile}`)) return hqV4Payload;
    return null;
  }, () => clock);

  const best = await precedenceArchive.lookup(nightcoreTrack, repo);
  assert.equal(best.hq_version, 4);
  assert.match(best.syncedLyrics, /I party like I'm twenty-one/);

  clock += 6 * 60_000;
  failRefresh = true;
  const survivedTimeout = await precedenceArchive.lookup(nightcoreTrack, repo);
  assert.equal(survivedTimeout.hq_version, 4);
  assert.match(survivedTimeout.syncedLyrics, /vodka straight/);
});
