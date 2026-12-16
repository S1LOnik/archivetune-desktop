import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import Module, { createRequire } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

// Stub `electron` before requiring main modules.
let currentUserDataDir = tmpdir();
const broadcastMessages = [];
const fakeWebContents = {
  isDestroyed: () => false,
  send: (channel, payload) => {
    broadcastMessages.push({ channel, payload });
  },
};
const originalLoad = Module._load;
const fakeElectron = {
  app: {
    getPath: () => currentUserDataDir,
    getVersion: () => '16.8.0',
    isPackaged: false,
  },
  dialog: {
    showSaveDialog: async () => ({ canceled: true }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
  },
  ipcMain: {
    handle: () => {},
    on: () => {},
    removeHandler: () => {},
  },
  BrowserWindow: {
    getAllWindows: () => [{ isDestroyed: () => false, webContents: fakeWebContents }],
  },
};
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};

const {
  DEFAULT_SETTINGS,
  getDb,
  flushDb,
  getLyricsAlignment,
  saveLyricsAlignment,
  __resetDbCacheForTests,
} = require('../dist/main/db.js');

const {
  LyricsArchive,
  isExactArchiveKey,
  isExactArchiveRecordMatch,
} = require('../dist/main/lyricsArchive.js');

const { parsePipelineLyrics } = require('../dist/main/pipelineLyrics.js');
const {
  setupLyricsIPC,
  buildLyricsVersionKey,
  __resetLyricsStateForTests,
} = require('../dist/main/lyrics.js');

const {
  ARCHIVE_STORE_TTL_MS,
  STANDARD_STORE_TTL_MS,
  EMPTY_STORE_TTL_MS,
  computeLyricsCacheTtlMs,
  isLyricsCacheEntryFresh,
  shouldInvalidateLyricsCacheEntry,
} = require('../dist/shared/lyricsCachePolicy.js');

const {
  MAX_EXTRAPOLATION_SEC,
  createPlaybackClockAnchor,
  samplePlaybackClockPosition,
  syncPlaybackClockAnchor,
} = require('../dist/shared/lyricsPlaybackClock.js');

const sha256Hex = (value) => crypto.createHash('sha256').update(value, 'utf8').digest('hex');

async function withTempUserData(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'archivetune-c123-'));
  const prevDir = currentUserDataDir;
  currentUserDataDir = dir;
  __resetDbCacheForTests();
  __resetLyricsStateForTests();
  broadcastMessages.length = 0;
  try {
    return await fn(dir);
  } finally {
    await flushDb().catch(() => {});
    __resetDbCacheForTests();
    __resetLyricsStateForTests();
    currentUserDataDir = prevDir;
    await rm(dir, { recursive: true, force: true });
  }
}

function registerLyricsHandlers() {
  const handlers = new Map();
  const prevHandle = fakeElectron.ipcMain.handle;
  const prevOn = fakeElectron.ipcMain.on;
  fakeElectron.ipcMain.handle = (channel, fn) => handlers.set(channel, fn);
  fakeElectron.ipcMain.on = () => {};
  try {
    setupLyricsIPC();
  } finally {
    fakeElectron.ipcMain.handle = prevHandle;
    fakeElectron.ipcMain.on = prevOn;
  }
  return handlers;
}

// ============================================================================
// C1 — Exact yt:<video_id> / sp:<id> Short-Circuit & Instrumental Handling
// ============================================================================

test('C1: isExactArchiveKey and isExactArchiveRecordMatch classify exact vs metadata keys', () => {
  assert.equal(isExactArchiveKey('yt:abc123XYZ01'), true);
  assert.equal(isExactArchiveKey('sp:3n3Ppam7vgaVa1iaRUc9Lp'), true);
  assert.equal(isExactArchiveKey('isrc:USRC17607839'), true);
  assert.equal(isExactArchiveKey('meta:cascada|everytime we touch'), false);

  const ytTrack = {
    id: 'nightcore01',
    title: 'Everytime We Touch',
    artist: 'Cascada',
    duration: 158,
  };
  assert.equal(
    isExactArchiveRecordMatch(ytTrack, {
      yt: 'nightcore01',
      title: 'Everytime We Touch',
      artist: 'Cascada',
      duration: 158,
      syncedLyrics: '[00:08.50] Line 1',
    }),
    true,
  );
  assert.equal(
    isExactArchiveRecordMatch(
      {
        id: 'local-1',
        spotifyUri: 'spotify:track:3n3Ppam7vgaVa1iaRUc9Lp',
        title: 'Mr. Brightside',
        artist: 'The Killers',
        duration: 222,
      },
      {
        sp: '3n3Ppam7vgaVa1iaRUc9Lp',
        title: 'Mr. Brightside',
        artist: 'The Killers',
        duration: 222,
        syncedLyrics: '[00:14.00] Coming out of my cage',
      },
    ),
    true,
  );
  // Metadata-only match (no yt/sp/isrc on record) is NOT an exact match
  assert.equal(
    isExactArchiveRecordMatch(ytTrack, {
      title: 'Everytime We Touch',
      artist: 'Cascada',
      duration: 158,
      syncedLyrics: '[00:08.50] Line 1',
    }),
    false,
  );
  // Different yt id is NOT an exact match
  assert.equal(
    isExactArchiveRecordMatch(ytTrack, {
      yt: 'different01',
      title: 'Everytime We Touch',
      artist: 'Cascada',
      duration: 158,
      syncedLyrics: '[00:08.50] Line 1',
    }),
    false,
  );
});

test('C1: exact yt:<video_id> archive hit short-circuits even with preferred=LRCLIB and word-sync enabled', async () => {
  await withTempUserData(async () => {
    const db = getDb();
    db.settings = {
      ...DEFAULT_SETTINGS,
      lyricsPreferredProvider: 'LRCLIB',
      lyricsPrioritizeWords: true,
      lyricsGithubEnabled: true,
      lyricsAudioAlignEnabled: false,
    };

    const externalCalls = [];
    const origHttpsGet = https.get;
    const origHttpGet = http.get;
    const origLookupLocal = LyricsArchive.prototype.lookupLocal;
    const origLookup = LyricsArchive.prototype.lookup;

    const record = {
      yt: 'nightcore99',
      title: 'Everytime We Touch (Nightcore)',
      artist: 'Cascada',
      duration: 158,
      hq_version: 7,
      syncedLyrics:
        '[00:08.50] I still hear your voice when you sleep next to me\n' +
        '[00:13.20] I still feel your touch in my dreams',
      plainLyrics: 'I still hear your voice when you sleep next to me\nI still feel your touch in my dreams',
    };

    https.get = (...args) => {
      externalCalls.push(String(args[0]));
      throw new Error(`Unexpected external HTTPS call: ${args[0]}`);
    };
    http.get = (...args) => {
      externalCalls.push(String(args[0]));
      throw new Error(`Unexpected external HTTP call: ${args[0]}`);
    };
    LyricsArchive.prototype.lookupLocal = () => record;
    LyricsArchive.prototype.lookup = async () => record;

    try {
      const handlers = registerLyricsHandlers();
      const res = await handlers.get('lyrics:get')(
        { sender: { send: () => {} } },
        'Everytime We Touch (Nightcore)',
        'Cascada',
        158,
        'nightcore99',
        undefined,
        undefined,
      );

      assert.equal(res.source, 'Lyrics Archive');
      assert.equal(res.exactArchiveMatch, true);
      assert.equal(res.hqVersion, 7);
      assert.equal(res.synced.length, 2);
      assert.equal(res.synced[0].time, 8.5);
      assert.equal(externalCalls.length, 0, 'Must NOT call LRCLIB or any external provider after exact yt: archive hit');
    } finally {
      https.get = origHttpsGet;
      http.get = origHttpGet;
      LyricsArchive.prototype.lookupLocal = origLookupLocal;
      LyricsArchive.prototype.lookup = origLookup;
    }
  });
});

test('C1: exact sp:<spotify_id> archive hit short-circuits even when preferred=Musixmatch', async () => {
  await withTempUserData(async () => {
    const db = getDb();
    db.settings = {
      ...DEFAULT_SETTINGS,
      lyricsPreferredProvider: 'Musixmatch',
      lyricsPrioritizeWords: true,
      lyricsGithubEnabled: true,
      lyricsAudioAlignEnabled: false,
    };

    const externalCalls = [];
    const origHttpsGet = https.get;
    const origLookupLocal = LyricsArchive.prototype.lookupLocal;
    const origLookup = LyricsArchive.prototype.lookup;

    const record = {
      sp: '3n3Ppam7vgaVa1iaRUc9Lp',
      title: 'Mr. Brightside',
      artist: 'The Killers',
      duration: 222,
      hq_version: 7,
      syncedLyrics: '[00:14.00] Coming out of my cage',
      plainLyrics: 'Coming out of my cage',
    };

    https.get = (...args) => {
      externalCalls.push(String(args[0]));
      throw new Error(`Unexpected external HTTPS call: ${args[0]}`);
    };
    LyricsArchive.prototype.lookupLocal = () => record;
    LyricsArchive.prototype.lookup = async () => record;

    try {
      const handlers = registerLyricsHandlers();
      const res = await handlers.get('lyrics:get')(
        { sender: { send: () => {} } },
        'Mr. Brightside',
        'The Killers',
        222,
        'local-track-1',
        '3n3Ppam7vgaVa1iaRUc9Lp',
        undefined,
      );

      assert.equal(res.source, 'Lyrics Archive');
      assert.equal(res.exactArchiveMatch, true);
      assert.equal(res.synced[0].text, 'Coming out of my cage');
      assert.equal(externalCalls.length, 0);
    } finally {
      https.get = origHttpsGet;
      LyricsArchive.prototype.lookupLocal = origLookupLocal;
      LyricsArchive.prototype.lookup = origLookup;
    }
  });
});

test('C1: instrumental archive record is accepted by parser and terminal in lyrics:get', async () => {
  const parsedInst = parsePipelineLyrics({
    schema_version: 1,
    track: {
      title: 'Clair de Lune',
      artist: 'Debussy',
      duration_ms: 300_000,
      keys: ['yt:instTrack01'],
    },
    lrc: '',
    instrumental: true,
    hq_version: 7,
  });
  assert.ok(parsedInst);
  assert.equal(parsedInst.instrumental, true);
  assert.equal(parsedInst.lrc, '');

  const rejectedEmpty = parsePipelineLyrics({
    schema_version: 1,
    track: {
      title: 'Clair de Lune',
      artist: 'Debussy',
      duration_ms: 300_000,
      keys: ['yt:instTrack01'],
    },
    lrc: '',
    instrumental: false,
  });
  assert.equal(rejectedEmpty, undefined);

  await withTempUserData(async () => {
    const db = getDb();
    db.settings = {
      ...DEFAULT_SETTINGS,
      lyricsPreferredProvider: 'LRCLIB',
      lyricsPrioritizeWords: true,
      lyricsGithubEnabled: true,
    };

    const origHttpsGet = https.get;
    const origLookupLocal = LyricsArchive.prototype.lookupLocal;
    const origLookup = LyricsArchive.prototype.lookup;
    let networkCalls = 0;

    https.get = () => {
      networkCalls++;
      throw new Error('Should not query external providers for instrumental archive record');
    };
    const instRecord = {
      yt: 'instTrack01',
      title: 'Clair de Lune',
      artist: 'Debussy',
      duration: 300,
      hq_version: 7,
      instrumental: true,
      syncedLyrics: '',
      plainLyrics: '',
    };
    LyricsArchive.prototype.lookupLocal = () => instRecord;
    LyricsArchive.prototype.lookup = async () => instRecord;

    try {
      const handlers = registerLyricsHandlers();
      const res = await handlers.get('lyrics:get')(
        { sender: { send: () => {} } },
        'Clair de Lune',
        'Debussy',
        300,
        'instTrack01',
      );
      assert.equal(res.source, 'Lyrics Archive');
      assert.equal(res.instrumental, true);
      assert.equal(res.synced.length, 0);
      assert.equal(res.plain, '');
      assert.equal(networkCalls, 0);
    } finally {
      https.get = origHttpsGet;
      LyricsArchive.prototype.lookupLocal = origLookupLocal;
      LyricsArchive.prototype.lookup = origLookup;
    }
  });
});

// ============================================================================
// C2 — Cache Busting on v6 -> v7 Updates, Store TTL & Version-Keyed Offsets
// ============================================================================

test('C2: LyricsArchive revalidates after 5m with ETag, busts cache on v6->v7 upgrade, and fires upgrade listener', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'archivetune-archive-v7-'));
  const videoId = 'upgradeVid7';
  const key = `yt:${videoId}`;
  const keyHash = sha256Hex(key);
  const shard = keyHash.slice(0, 2);
  const trackRelPath = `tracks/${shard}/${keyHash}.json`;

  let currentVersion = 6;
  const requests = [];

  const v6Payload = JSON.stringify({
    schema_version: 1,
    hq_version: 6,
    track: {
      title: 'Upgrade Track',
      artist: 'Archive Artist',
      duration_ms: 180_000,
      keys: [key],
    },
    lrc: '[00:05.00] Old v6 lyric line\n',
  });
  const v7Payload = JSON.stringify({
    schema_version: 1,
    hq_version: 7,
    track: {
      title: 'Upgrade Track',
      artist: 'Archive Artist',
      duration_ms: 180_000,
      keys: [key],
    },
    lrc: '[00:05.50] Fresh v7 aligned lyric line\n',
  });

  const server = http.createServer((req, res) => {
    const reqUrl = req.url || '/';
    requests.push({ url: reqUrl, ifNoneMatch: req.headers['if-none-match'] || null });

    if (reqUrl.startsWith('/index.json')) {
      const etag = currentVersion === 6 ? '"idx-v6"' : '"idx-v7"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag });
        res.end();
        return;
      }
      const body = JSON.stringify({
        schema_version: 1,
        keys: {
          [key]: {
            path: trackRelPath,
            hq_version: currentVersion,
            content_sha8: currentVersion === 6 ? '66666666' : '77777777',
          },
        },
      });
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
      res.end(body);
      return;
    }

    if (reqUrl.startsWith(`/${trackRelPath}`)) {
      const etag = currentVersion === 6 ? '"trk-v6"' : '"trk-v7"';
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag });
        res.end();
        return;
      }
      const body = currentVersion === 6 ? v6Payload : v7Payload;
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
      res.end(body);
      return;
    }

    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  // Route GitHub raw HEAD URLs to our local HTTP test server while preserving path + query + If-None-Match.
  const localRequest = async (url, options) => {
    const parsed = new URL(url);
    if (!parsed.pathname.startsWith('/owner/repo/HEAD/')) {
      return new Response('not found', { status: 404 });
    }
    const tail = parsed.pathname.slice('/owner/repo/HEAD'.length) + parsed.search;
    const headers = {};
    if (options?.ifNoneMatch) headers['If-None-Match'] = options.ifNoneMatch;
    return await fetch(`${baseUrl}${tail}`, { headers });
  };

  try {
    let clockMs = 1_700_000_000_000;
    const upgrades = [];
    const archive = new LyricsArchive(
      path.join(dir, 'lyrics-archive.jsonl'),
      localRequest,
      () => clockMs,
      (next, previous) => upgrades.push({ next, previous }),
    );
    const query = { id: videoId, title: 'Upgrade Track', artist: 'Archive Artist', duration: 180 };

    // Initial lookup loads v6.
    const r1 = await archive.lookup(query, 'owner/repo');
    assert.ok(r1);
    assert.equal(r1.hq_version, 6);
    assert.match(r1.syncedLyrics, /Old v6 lyric line/);
    const reqCountAfterR1 = requests.length;

    // 4 minutes later: still within 5m TTL -> 0 new network requests.
    clockMs += 4 * 60_000;
    const r2 = await archive.lookup(query, 'owner/repo');
    assert.equal(r2.hq_version, 6);
    assert.equal(requests.length, reqCountAfterR1);

    // 6 minutes later (total 10m > 5m TRACK_REMOTE_TTL_MS, < old 30m): still v6 -> 304 Not Modified keeps v6.
    clockMs += 6 * 60_000;
    const r3 = await archive.lookup(query, 'owner/repo');
    assert.equal(r3.hq_version, 6);
    assert.ok(
      requests.some((r) => r.url === '/index.json' && r.ifNoneMatch === '"idx-v6"'),
      'Expected conditional GET with If-None-Match on canonical index',
    );

    // Server upgrades the exact same key-addressed path from v6 -> v7!
    currentVersion = 7;
    clockMs += 6 * 60_000;
    const r4 = await archive.lookup(query, 'owner/repo');
    assert.ok(r4);
    assert.equal(r4.hq_version, 7);
    assert.match(r4.syncedLyrics, /Fresh v7 aligned lyric line/);
    assert.ok(
      requests.some((r) => r.url.includes(`/${trackRelPath}?v=hq7-77777777`)),
      'Expected cache-busting query string ?v=hq7-77777777 on upgraded track fetch',
    );
    assert.equal(upgrades.length, 1);
    assert.equal(upgrades[0].previous.hq_version, 6);
    assert.equal(upgrades[0].next.hq_version, 7);
    assert.equal(upgrades[0].next.yt, videoId);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('C2: renderer store cache policy enforces TTLs and version/import invalidation', () => {
  assert.equal(computeLyricsCacheTtlMs({ source: 'Lyrics Archive', synced: [{ time: 1, text: 'a' }] }), ARCHIVE_STORE_TTL_MS);
  assert.equal(computeLyricsCacheTtlMs({ source: 'LRCLIB', synced: [{ time: 1, text: 'a' }] }), STANDARD_STORE_TTL_MS);
  assert.equal(computeLyricsCacheTtlMs({ source: 'none', synced: [], plain: '' }), EMPTY_STORE_TTL_MS);
  assert.equal(computeLyricsCacheTtlMs({ source: 'LRCLIB', synced: [], plain: '', instrumental: true }), STANDARD_STORE_TTL_MS);

  const entry = {
    trackId: 'vidA',
    source: 'Lyrics Archive',
    fetchedAt: 1000,
    expiresAt: 1000 + ARCHIVE_STORE_TTL_MS,
    lyricsVersionKey: 'archive:hq6:aaaa1111',
  };

  assert.equal(isLyricsCacheEntryFresh(entry, 1000 + ARCHIVE_STORE_TTL_MS - 1), true);
  assert.equal(isLyricsCacheEntryFresh(entry, 1000 + ARCHIVE_STORE_TTL_MS), false);
  assert.equal(isLyricsCacheEntryFresh(entry, 2000, 'archive:hq7:bbbb2222'), false);
  assert.equal(isLyricsCacheEntryFresh(entry, 2000, 'archive:hq6:aaaa1111'), true);

  // Targeted upgrade invalidates stale version, skips already-upgraded or unrelated tracks
  assert.equal(
    shouldInvalidateLyricsCacheEntry(entry, {
      reason: 'archive-upgrade',
      trackIds: ['vidA'],
      lyricsVersionKey: 'archive:hq7:bbbb2222',
    }),
    true,
  );
  assert.equal(
    shouldInvalidateLyricsCacheEntry(entry, {
      reason: 'archive-upgrade',
      trackIds: ['vidA'],
      lyricsVersionKey: 'archive:hq6:aaaa1111',
    }),
    false,
  );
  assert.equal(
    shouldInvalidateLyricsCacheEntry(entry, {
      reason: 'archive-upgrade',
      trackIds: ['otherTrack'],
      lyricsVersionKey: 'archive:hq7:bbbb2222',
    }),
    false,
  );
  assert.equal(
    shouldInvalidateLyricsCacheEntry(entry, { reason: 'archive-import' }),
    true,
  );
});

test('C2: manual sync offsets are keyed by (trackId, lyricsVersionKey) and purged on v6 -> v7 upgrade', async () => {
  await withTempUserData(async () => {
    const db = getDb();
    db.settings = {
      ...DEFAULT_SETTINGS,
      lyricsPreferredProvider: 'Lyrics Archive',
      lyricsGithubEnabled: true,
      lyricsAudioAlignEnabled: false,
    };

    const origLookupLocal = LyricsArchive.prototype.lookupLocal;
    const origLookup = LyricsArchive.prototype.lookup;

    let activeRecord = {
      yt: 'offsetVid01',
      title: 'Offset Song',
      artist: 'Sync Artist',
      duration: 180,
      hq_version: 6,
      syncedLyrics: '[00:10.00] First line v6\n[00:20.00] Second line v6',
      plainLyrics: 'First line v6\nSecond line v6',
    };

    LyricsArchive.prototype.lookupLocal = () => activeRecord;
    LyricsArchive.prototype.lookup = async () => activeRecord;

    try {
      const handlers = registerLyricsHandlers();
      const fakeEvent = { sender: { send: () => {} } };

      // 1. Load v6 record
      const v6Res = await handlers.get('lyrics:get')(fakeEvent, 'Offset Song', 'Sync Artist', 180, 'offsetVid01');
      assert.equal(v6Res.hqVersion, 6);
      assert.ok(v6Res.lyricsVersionKey);
      assert.equal(v6Res.offsetMs, 0);

      // 2. Save manual offset -450ms against v6
      const updatedV6 = await handlers.get('lyrics:updateAlignment')(fakeEvent, 'offsetVid01', { offsetMs: -450 });
      assert.equal(updatedV6.alignmentSource, 'manual');
      assert.equal(updatedV6.offsetMs, -450);
      assert.equal(updatedV6.lyricsVersionKey, v6Res.lyricsVersionKey);
      assert.ok(Math.abs(updatedV6.synced[0].time - 9.55) < 0.01);

      // 3. Flush to SQLite, reload DB cache, verify lyrics_version_key persisted across restart
      await flushDb();
      __resetDbCacheForTests();
      const reloaded = getLyricsAlignment('offsetVid01');
      assert.ok(reloaded);
      assert.equal(reloaded.offsetMs, -450);
      assert.equal(reloaded.lyricsVersionKey, v6Res.lyricsVersionKey);

      // Re-fetching v6 still applies the v6 manual offset
      __resetLyricsStateForTests();
      const handlers2 = registerLyricsHandlers();
      const v6Reloaded = await handlers2.get('lyrics:get')(fakeEvent, 'Offset Song', 'Sync Artist', 180, 'offsetVid01');
      assert.equal(v6Reloaded.alignmentSource, 'manual');
      assert.equal(v6Reloaded.offsetMs, -450);

      // 4. Upgrade archive record to v7 -> old v6 manual offset MUST NOT corrupt v7!
      activeRecord = {
        ...activeRecord,
        hq_version: 7,
        syncedLyrics: '[00:09.60] First line v7\n[00:19.60] Second line v7',
        plainLyrics: 'First line v7\nSecond line v7',
      };
      __resetLyricsStateForTests();
      const handlers3 = registerLyricsHandlers();
      const v7Res = await handlers3.get('lyrics:get')(fakeEvent, 'Offset Song', 'Sync Artist', 180, 'offsetVid01');
      assert.equal(v7Res.hqVersion, 7);
      assert.notEqual(v7Res.lyricsVersionKey, v6Res.lyricsVersionKey);
      assert.equal(v7Res.offsetMs, 0);
      assert.equal(v7Res.alignmentSource, 'none');
      assert.ok(Math.abs(v7Res.synced[0].time - 9.6) < 0.01);
      assert.equal(getLyricsAlignment('offsetVid01'), null, 'Stale v6 alignment should be deleted from DB');

      // 5. Legacy unversioned manual offset (from before C2) is also purged for Archive records
      saveLyricsAlignment({
        trackId: 'offsetVid01',
        tempoRatio: 1,
        offsetMs: -800,
        source: 'manual',
        updatedAt: Date.now(),
      });
      __resetLyricsStateForTests();
      const handlers4 = registerLyricsHandlers();
      const v7AfterLegacy = await handlers4.get('lyrics:get')(fakeEvent, 'Offset Song', 'Sync Artist', 180, 'offsetVid01');
      assert.equal(v7AfterLegacy.offsetMs, 0);
      assert.equal(v7AfterLegacy.alignmentSource, 'none');

      // 6. New manual offset saved on v7 applies cleanly to v7
      const updatedV7 = await handlers4.get('lyrics:updateAlignment')(fakeEvent, 'offsetVid01', { offsetMs: 120 });
      assert.equal(updatedV7.alignmentSource, 'manual');
      assert.equal(updatedV7.offsetMs, 120);
      assert.equal(updatedV7.lyricsVersionKey, v7AfterLegacy.lyricsVersionKey);
      assert.ok(Math.abs(updatedV7.synced[0].time - 9.72) < 0.01);
    } finally {
      LyricsArchive.prototype.lookupLocal = origLookupLocal;
      LyricsArchive.prototype.lookup = origLookup;
    }
  });
});

test('C2: buildLyricsVersionKey changes when hqVersion or contentHash changes', () => {
  const k6 = buildLyricsVersionKey({ source: 'Lyrics Archive', hqVersion: 6, contentHash: '1111aaaa' });
  const k7 = buildLyricsVersionKey({ source: 'Lyrics Archive', hqVersion: 7, contentHash: '1111aaaa' });
  const k7b = buildLyricsVersionKey({ source: 'Lyrics Archive', hqVersion: 7, contentHash: '2222bbbb' });
  assert.notEqual(k6, k7);
  assert.notEqual(k7, k7b);
});

// ============================================================================
// C3 — Smooth Playback Position Interpolation (Eliminate 250ms Staircase)
// ============================================================================

test('C3: playback clock smoothly interpolates between 250ms ticks and respects playback speed & caps', () => {
  const anchor = createPlaybackClockAnchor(
    {
      trackId: 'track-1',
      positionSec: 10.0,
      durationSec: 180.0,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    1000,
  );

  // Smooth frame-by-frame interpolation between two 250ms backend ticks
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 1016) - 10.016) < 1e-6);
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 1080) - 10.08) < 1e-6);
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 1150) - 10.15) < 1e-6);
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 1240) - 10.24) < 1e-6);

  // Extrapolation is clamped at MAX_EXTRAPOLATION_SEC if polling stalls
  assert.ok(
    Math.abs(samplePlaybackClockPosition(anchor, 5000) - (10.0 + MAX_EXTRAPOLATION_SEC)) < 1e-6,
  );

  // Playback speed scaling (1.25x)
  const fastAnchor = syncPlaybackClockAnchor(
    anchor,
    {
      trackId: 'track-1',
      positionSec: 10.0,
      durationSec: 180.0,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: 1.25,
    },
    1100,
  );
  // Froze seamlessly at 10.10 then advances at 1.25x (+0.25s over 200ms -> 10.35s)
  assert.ok(Math.abs(samplePlaybackClockPosition(fastAnchor, 1100) - 10.1) < 1e-6);
  assert.ok(Math.abs(samplePlaybackClockPosition(fastAnchor, 1300) - 10.35) < 1e-6);

  // Clamping to track duration
  const nearEnd = createPlaybackClockAnchor(
    {
      trackId: 'track-1',
      positionSec: 179.9,
      durationSec: 180.0,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    2000,
  );
  assert.equal(samplePlaybackClockPosition(nearEnd, 2500), 180.0);
});

test('C3: playback clock freezes without backward jump on pause/buffering and snaps cleanly on seek or track switch', () => {
  let anchor = createPlaybackClockAnchor(
    {
      trackId: 'track-1',
      positionSec: 20.0,
      durationSec: 200.0,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    1000,
  );

  // Pause 150ms after last tick (store still reports 20.0s)
  anchor = syncPlaybackClockAnchor(
    anchor,
    {
      trackId: 'track-1',
      positionSec: 20.0,
      durationSec: 200.0,
      isPlaying: false,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    1150,
  );
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 1150) - 20.15) < 1e-6);
  // Must stay frozen while paused (no drift)
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 4000) - 20.15) < 1e-6);

  // Unrelated re-render with stale positionSec=20.0 must NOT jump backward
  anchor = syncPlaybackClockAnchor(
    anchor,
    {
      trackId: 'track-1',
      positionSec: 20.0,
      durationSec: 200.0,
      isPlaying: false,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    4100,
  );
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 4200) - 20.15) < 1e-6);

  // Resume from pause starts cleanly from held position (20.15s)
  anchor = syncPlaybackClockAnchor(
    anchor,
    {
      trackId: 'track-1',
      positionSec: 20.0,
      durationSec: 200.0,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    5000,
  );
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 5100) - 20.25) < 1e-6);

  // Buffering freezes immediately
  anchor = syncPlaybackClockAnchor(
    anchor,
    {
      trackId: 'track-1',
      positionSec: 20.0,
      durationSec: 200.0,
      isPlaying: true,
      isBuffering: true,
      playbackSpeed: 1.0,
    },
    5120,
  );
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 5120) - 20.27) < 1e-6);
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 6500) - 20.27) < 1e-6);

  // Seek snaps immediately even while buffering/paused
  anchor = syncPlaybackClockAnchor(
    anchor,
    {
      trackId: 'track-1',
      positionSec: 75.5,
      durationSec: 200.0,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    6600,
  );
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 6600) - 75.5) < 1e-6);
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 6700) - 75.6) < 1e-6);

  // Track switch resets anchor immediately
  anchor = syncPlaybackClockAnchor(
    anchor,
    {
      trackId: 'track-2',
      positionSec: 0.0,
      durationSec: 150.0,
      isPlaying: true,
      isBuffering: false,
      playbackSpeed: 1.0,
    },
    7000,
  );
  assert.equal(anchor.trackId, 'track-2');
  assert.ok(Math.abs(samplePlaybackClockPosition(anchor, 7050) - 0.05) < 1e-6);
});
