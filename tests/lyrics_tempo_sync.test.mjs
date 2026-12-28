import test from 'node:test';
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

// Stub `electron` before importing main modules that call app/ipcMain at import/helper time.
const originalLoad = Module._load;
const fakeElectron = {
  app: {
    getPath: () => tmpdir(),
    getVersion: () => '16.6.14',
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
    getAllWindows: () => [],
  },
};
Module._load = function patchedLoad(request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return originalLoad.call(this, request, parent, isMain);
};

const {
  clampTempoRatio,
  detectTempoVariantMetadata,
  scaleTimestampMs,
  scaleLyricsLines,
  computeLevel1TempoSync,
  extractLyricIntervalsMs,
  alignLyricsToAudioFallback,
} = require('../dist/shared/lyricsTempoSync.js');

const {
  isNativeCoreLoaded,
  alignLyricsToAudioNative,
} = require('../dist/main/archivetuneCore.js');

const {
  DEFAULT_SETTINGS,
  getDb,
  flushDb,
  getLyricsAlignment,
  saveLyricsAlignment,
  deleteLyricsAlignment,
  __resetDbCacheForTests,
} = require('../dist/main/db.js');

const { LyricsArchive } = require('../dist/main/lyricsArchive.js');
const { shouldRunLevel2Alignment, isSafeAudioAlignment, setupLyricsIPC, applyLiveLyricsSync } = require('../dist/main/lyrics.js');
const {
  cleanupWaybar,
  getWaybarDir,
  getWaybarStateSnapshot,
  isWaybarLyricsActive,
  markWaybarLyricsRequested,
  onWaybarLyricsDemand,
  updateWaybarLyricsSnapshot,
  updateWaybarPlayback,
  updateWaybarTrack,
} = require('../dist/main/waybar.js');

function buildSampleLyrics(count = 20, stepSec = 9.0, lineLenSec = 4.2) {
  const lines = [];
  for (let i = 0; i < count; i++) {
    const t = 10 + i * stepSec;
    const mid = t + lineLenSec * 0.5;
    lines.push({
      time: t,
      endTime: t + lineLenSec,
      text: `Line ${i + 1} sample lyric`,
      words: [
        { text: 'Line', startTime: t, endTime: mid },
        { text: `${i + 1}`, startTime: mid, endTime: t + lineLenSec },
      ],
    });
  }
  return lines;
}

function generateVocalPcm({ durationSec, sampleRate, tempoRatio, offsetMs, intervalsMs }) {
  const numSamples = Math.round(durationSec * sampleRate);
  const samples = new Float32Array(numSamples);

  const f1 = 2 * Math.PI * 520;
  const f2 = 2 * Math.PI * 1150;
  const bass = 2 * Math.PI * 95;

  for (let i = 0; i < numSamples; i++) {
    const tSec = i / sampleRate;
    const tMs = tSec * 1000;
    let active = false;
    for (const iv of intervalsMs) {
      const s = iv.startMs / tempoRatio + offsetMs;
      const e = iv.endMs / tempoRatio + offsetMs;
      if (tMs >= s && tMs <= e) {
        active = true;
        break;
      }
    }
    const bg = 0.08 * Math.sin(bass * tSec);
    if (active) {
      samples[i] = bg + 0.55 * Math.sin(f1 * tSec) + 0.35 * Math.sin(f2 * tSec);
    } else {
      samples[i] = bg + 0.015 * Math.sin(2 * Math.PI * 5000 * tSec);
    }
  }
  return samples;
}

test('Level 1 metadata variant detection & clamp bounds', () => {
  assert.deepEqual(detectTempoVariantMetadata('After Dark (Sped Up)', 'Mr.Kitty'), {
    isVariant: true,
    direction: 'sped_up',
  });
  assert.deepEqual(detectTempoVariantMetadata('Someone You Loved - Nightcore Remix', 'DJ'), {
    isVariant: true,
    direction: 'sped_up',
  });
  assert.deepEqual(detectTempoVariantMetadata('Memory Reboot (Slowed + Reverb)', 'VOJ'), {
    isVariant: true,
    direction: 'slowed',
  });
  assert.deepEqual(detectTempoVariantMetadata('Normal Ballad', 'Artist'), {
    isVariant: false,
    direction: 'none',
  });
  assert.equal(clampTempoRatio(0.4), 0.65);
  assert.equal(clampTempoRatio(2.1), 1.6);
  assert.equal(clampTempoRatio(1.1426), 1.143);
  assert.equal(clampTempoRatio(NaN), 1);
  assert.equal(clampTempoRatio(Infinity), 1);
});

test('Level 1 duration mismatch scaling scales line & word timestamps and honors guards', () => {
  const lines = buildSampleLyrics(20, 9.0, 4.0); // span ~185s

  // 200s original vs 160s playing track -> 1.25x sped up (within 5%-40%)
  const sped = computeLevel1TempoSync({
    title: 'After Dark (Sped Up)',
    artist: 'Mr.Kitty',
    lines,
    trackDurationSec: 160,
    providerDurationSec: 200,
  });
  assert.equal(sped.alignmentSource, 'level1');
  assert.equal(sped.tempoRatio, 1.25);
  assert.equal(sped.isTempoVariant, true);

  // Verify line & word timestamp math: t_scaled = max(0, round(t_orig / tempoRatio + offsetMs))
  assert.equal(scaleTimestampMs(10000, 1.25, -400), 7600);
  assert.equal(scaleTimestampMs(500, 1.25, -1000), 0);
  const scaled = scaleLyricsLines(lines, 1.25, 1000);
  assert.equal(scaled[0].time, 9); // 10 / 1.25 + 1.0 = 9.0s
  assert.equal(scaled[0].endTime, 12.2); // 14 / 1.25 + 1.0 = 12.2s
  assert.equal(scaled[0].words[0].startTime, 9);
  assert.equal(scaled[0].words[0].endTime, 10.6); // 12 / 1.25 + 1.0 = 10.6s
  assert.equal(scaled[0].words[1].startTime, 10.6);
  assert.equal(scaled[0].words[1].endTime, 12.2);

  // Guard: < 5% mismatch without variant tag -> stays 1.0x none
  const normal = computeLevel1TempoSync({
    title: 'Normal Song',
    artist: 'Artist',
    lines,
    trackDurationSec: 196,
    providerDurationSec: 200,
  });
  assert.equal(normal.alignmentSource, 'none');
  assert.equal(normal.tempoRatio, 1.0);

  // Guard: > 40% untagged mismatch (wrong track) -> rejected
  const wrongTrack = computeLevel1TempoSync({
    title: 'Normal Song',
    artist: 'Artist',
    lines,
    trackDurationSec: 160,
    providerDurationSec: 320,
  });
  assert.equal(wrongTrack.alignmentSource, 'none');
  assert.equal(wrongTrack.tempoRatio, 1.0);

  // Guard: partial snippet (< 4 lines or < 35s span) -> rejected
  const snippet = computeLevel1TempoSync({
    title: 'Short Snippet',
    artist: 'Artist',
    lines: lines.slice(0, 3),
    trackDurationSec: 160,
    providerDurationSec: 200,
  });
  assert.equal(snippet.alignmentSource, 'none');
  assert.equal(snippet.tempoRatio, 1.0);
});

test('Lyrics Archive skips audio matching even for forced nightcore alignment', () => {
  const input = {
    lyricsSource: 'Lyrics Archive', audioAlignEnabled: true, isTempoVariant: true,
    hasOverlayOpen: true, hasWaybarConsumer: true,
  };
  assert.equal(shouldRunLevel2Alignment(input), false);
  assert.equal(shouldRunLevel2Alignment({ ...input, forceRealign: true }), false);
  assert.equal(shouldRunLevel2Alignment({ ...input, lyricsSource: 'LRCLib' }), true);
});

test('audio matching rejects weak or extreme results before applying them', () => {
  const match = { tempoRatio: 1.12, offsetMs: -1250, confidence: 0.89 };
  assert.equal(isSafeAudioAlignment(match), true);
  assert.equal(isSafeAudioAlignment({ ...match, confidence: 0.1 }), false);
  for (const offsetMs of [-10395, 10395]) {
    assert.equal(isSafeAudioAlignment({ ...match, offsetMs }), false);
  }
});

test('Archive loads original timestamps, drops stale automatic timing and preserves manual nudges', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'at-archive-align-'));
  const previous = process.env.ARCHIVETUNE_DATA_DIR;
  process.env.ARCHIVETUNE_DATA_DIR = dir;
  __resetDbCacheForTests();
  t.after(async () => {
    await flushDb();
    __resetDbCacheForTests();
    if (previous === undefined) delete process.env.ARCHIVETUNE_DATA_DIR;
    else process.env.ARCHIVETUNE_DATA_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  });

  const handlers = new Map();
  t.mock.method(fakeElectron.ipcMain, 'handle', (name, handler) => handlers.set(name, handler));
  t.mock.method(LyricsArchive.prototype, 'lookupLocal', () => ({
    duration: 200, syncedLyrics: '[00:10.00]First\n[00:20.00]Second\n[00:30.00]Third\n[00:40.00]Fourth',
    pipeline: { words: [{ text: 'First', start_ms: 10100, end_ms: 10500 }] },
  }));
  setupLyricsIPC();
  const trackId = 'yt:archive-test';
  const load = () => handlers.get('lyrics:get')(null, 'nightcore-moonlight shadow', 'artist', 160, trackId);
  for (const [alignmentSource, tempoRatio, offsetMs] of [
    ['level2', 0.97, 10395], ['level2', 0.99, -1595], ['level1', 1.25, 0],
  ]) {
    saveLyricsAlignment({ trackId, alignmentSource, tempoRatio, offsetMs, confidence: 0.95 });
    const result = await load();
    assert.equal(result.source, 'Lyrics Archive');
    assert.equal(result.alignmentSource, 'none');
    assert.equal(result.tempoRatio, 1);
    assert.equal(result.offsetMs, 0);
    assert.equal(result.synced[0].time, 10);
    assert.equal(result.synced[0].words[0].startTime, 10.1);
    assert.equal(getLyricsAlignment(trackId), null);
  }

  for (const offsetMs of [-250, 250]) {
    handlers.get('lyrics:updateAlignment')(null, trackId, { offsetMs });
    applyLiveLyricsSync({ trackId, tempoMode: 'level2', tempoRatio: 0.99, offsetMs: -1595 });
    const result = await load();
    assert.equal(result.alignmentSource, 'manual');
    assert.equal(result.tempoRatio, 1);
    assert.equal(result.offsetMs, offsetMs);
    assert.equal(result.synced[0].time, 10 + offsetMs / 1000);
    assert.equal(result.synced[0].words[0].startTime, 10.1 + offsetMs / 1000);
  }
});

test('Level 2 strict-lazy gate never runs when lyrics UI & Waybar are closed', () => {
  // Never when disabled in settings
  assert.equal(
    shouldRunLevel2Alignment({
      audioAlignEnabled: false,
      isTempoVariant: true,
      hasOverlayOpen: true,
      hasWaybarConsumer: true,
    }),
    false
  );

  // STRICT RULE: Never in background when lyrics overlay & Waybar are closed
  assert.equal(
    shouldRunLevel2Alignment({
      audioAlignEnabled: true,
      isTempoVariant: true,
      hasOverlayOpen: false,
      hasWaybarConsumer: false,
    }),
    false
  );

  // Never when track is normal (unless forced)
  assert.equal(
    shouldRunLevel2Alignment({
      audioAlignEnabled: true,
      isTempoVariant: false,
      hasOverlayOpen: true,
      hasWaybarConsumer: false,
    }),
    false
  );

  // Never re-runs if cached as level2 or manual
  assert.equal(
    shouldRunLevel2Alignment({
      audioAlignEnabled: true,
      isTempoVariant: true,
      hasOverlayOpen: true,
      hasWaybarConsumer: false,
      existingAlignmentSource: 'level2',
    }),
    false
  );
  assert.equal(
    shouldRunLevel2Alignment({
      audioAlignEnabled: true,
      isTempoVariant: true,
      hasOverlayOpen: false,
      hasWaybarConsumer: true,
      existingAlignmentSource: 'manual',
    }),
    false
  );

  // Runs only when enabled + variant + (overlay OR waybar) + not cached as level2/manual
  assert.equal(
    shouldRunLevel2Alignment({
      audioAlignEnabled: true,
      isTempoVariant: true,
      hasOverlayOpen: true,
      hasWaybarConsumer: false,
      existingAlignmentSource: 'level1',
    }),
    true
  );
  assert.equal(
    shouldRunLevel2Alignment({
      audioAlignEnabled: true,
      isTempoVariant: true,
      hasOverlayOpen: false,
      hasWaybarConsumer: true,
    }),
    true
  );

  const forced = {
    audioAlignEnabled: false,
    isTempoVariant: false,
    hasOverlayOpen: false,
    hasWaybarConsumer: false,
    existingAlignmentSource: 'level2',
    forceRealign: true,
  };
  assert.equal(shouldRunLevel2Alignment(forced), false);
  assert.equal(shouldRunLevel2Alignment({ ...forced, hasOverlayOpen: true }), true);
});

test('Waybar displays offset-adjusted lyrics only while a consumer is polling', async (t) => {
  const runtimeDir = await mkdtemp(path.join(tmpdir(), 'at-waybar-runtime-'));
  const previousRuntimeDir = process.env.XDG_RUNTIME_DIR;
  process.env.XDG_RUNTIME_DIR = runtimeDir;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });
  const demandChanges = [];
  const unsubscribe = onWaybarLyricsDemand(active => demandChanges.push(active));

  try {
    updateWaybarTrack({ id: 'song', title: 'Title', artist: 'Artist', duration: 10 });
    const lines = [{ time: 1, text: 'First line' }, { time: 3, text: 'Second line' }];
    updateWaybarLyricsSnapshot(lines);
    assert.deepEqual(getWaybarStateSnapshot().syncedLyrics, []);

    markWaybarLyricsRequested(1000);
    assert.equal(isWaybarLyricsActive(), true);
    updateWaybarLyricsSnapshot(lines);
    // Positive offset delays lyrics (matches scaleTimestampMs: +300ms pushes line at 3.0s to 3.3s).
    updateWaybarPlayback(true, 2.8, 10, 300);
    assert.equal(getWaybarStateSnapshot().lyric, 'First line');
    // Negative offset advances lyrics (-300ms pulls line at 3.0s to 2.7s).
    updateWaybarPlayback(true, 2.8, 10, -300);
    assert.equal(getWaybarStateSnapshot().lyric, 'Second line');

    t.mock.timers.tick(500);
    markWaybarLyricsRequested(1000);
    t.mock.timers.tick(500);
    assert.deepEqual(demandChanges, [true]);
    t.mock.timers.tick(500);
    assert.deepEqual(demandChanges, [true, false]);

    updateWaybarLyricsSnapshot(lines);
    updateWaybarPlayback(true, 4, 10);
    assert.equal(getWaybarStateSnapshot().lyric, '');
    assert.deepEqual(getWaybarStateSnapshot().syncedLyrics, []);
    const snapshot = JSON.parse(await readFile(path.join(getWaybarDir(), 'lyrics.json'), 'utf8'));
    assert.deepEqual(snapshot.lines, []);
  } finally {
    unsubscribe();
    cleanupWaybar();
    if (previousRuntimeDir === undefined) delete process.env.XDG_RUNTIME_DIR;
    else process.env.XDG_RUNTIME_DIR = previousRuntimeDir;
    await rm(runtimeDir, { recursive: true, force: true });
  }
});

test('Level 2 native Rust and TS fallback vocal-envelope alignment accuracy & speed', () => {
  const sampleRate = 11025;
  const intervals = [];
  for (let i = 0; i < 24; i++) {
    const startMs = 5000 + i * 7000;
    intervals.push({ startMs, endMs: startMs + 3400 });
  }

  // Case A: Sped-up 1.20x + trimmed/delayed +1500ms intro
  const pcmSped = generateVocalPcm({
    durationSec: 155,
    sampleRate,
    tempoRatio: 1.20,
    offsetMs: 1500,
    intervalsMs: intervals,
  });
  const t0 = performance.now();
  const nativeSped = alignLyricsToAudioNative(pcmSped, sampleRate, intervals, 155_000, 1.18);
  const nativeMs = performance.now() - t0;
  const fbSped = alignLyricsToAudioFallback(pcmSped, sampleRate, intervals, 155_000, 1.18);

  const nativeLoaded = isNativeCoreLoaded();
  if (nativeLoaded) {
    assert.equal(nativeSped.engine, 'rust-native');
    assert.ok(nativeMs < 250, `Expected Rust alignment < 250ms, took ${nativeMs.toFixed(1)}ms`);
  } else {
    assert.equal(nativeSped.engine, 'ts-fallback');
  }
  assert.ok(
    Math.abs(nativeSped.result.tempoRatio - 1.2) <= 0.02,
    `Native sped ratio ${nativeSped.result.tempoRatio} expected ~1.20`
  );
  assert.ok(
    Math.abs(nativeSped.result.offsetMs - 1500) <= 350,
    `Native sped offset ${nativeSped.result.offsetMs} expected ~1500ms`
  );
  assert.ok(nativeSped.result.confidence > 0.5);
  assert.ok(Math.abs(fbSped.tempoRatio - 1.2) <= 0.02);
  assert.ok(Math.abs(fbSped.offsetMs - 1500) <= 350);

  // Case B: Slowed 0.85x + -600ms shift
  const pcmSlow = generateVocalPcm({
    durationSec: 205,
    sampleRate,
    tempoRatio: 0.85,
    offsetMs: -600,
    intervalsMs: intervals.slice(0, 20),
  });
  const nativeSlow = alignLyricsToAudioNative(pcmSlow, sampleRate, intervals.slice(0, 20), 205_000, 0.86);
  assert.ok(
    Math.abs(nativeSlow.result.tempoRatio - 0.85) <= 0.02,
    `Native slow ratio ${nativeSlow.result.tempoRatio} expected ~0.85`
  );
  assert.ok(Math.abs(nativeSlow.result.offsetMs - -600) <= 400);

  // Case C: Normal 1.0x track
  const pcmNorm = generateVocalPcm({
    durationSec: 175,
    sampleRate,
    tempoRatio: 1.0,
    offsetMs: 0,
    intervalsMs: intervals,
  });
  const nativeNorm = alignLyricsToAudioNative(pcmNorm, sampleRate, intervals, 175_000, 1.0);
  assert.ok(Math.abs(nativeNorm.result.tempoRatio - 1.0) <= 0.02);
  assert.ok(Math.abs(nativeNorm.result.offsetMs) <= 300);

  // Extract lyric intervals helper check
  const extracted = extractLyricIntervalsMs(buildSampleLyrics(5, 8, 3), 60_000);
  assert.equal(extracted.length, 5);
  assert.equal(extracted[0].startMs, 10000);
  assert.equal(extracted[0].endMs, 13000);
});

test('SQLite/JSON per-track alignment persistence & safe repo default', async () => {
  assert.equal(DEFAULT_SETTINGS.lyricsAudioAlignEnabled, true);

  const tempDir = await mkdtemp(path.join(tmpdir(), 'at-lyrics-db-'));
  const prevDir = process.env.ARCHIVETUNE_DATA_DIR;
  process.env.ARCHIVETUNE_DATA_DIR = tempDir;
  __resetDbCacheForTests();

  try {
    const db = getDb();
    assert.equal(db.settings.lyricsAudioAlignEnabled, true);

    const saved = saveLyricsAlignment({
      trackId: 'yt:sped-track-1',
      tempoRatio: 1.18,
      offsetMs: -1250,
      alignmentSource: 'level2',
      confidence: 0.89,
    });
    assert.equal(saved.tempoRatio, 1.18);
    assert.equal(saved.offsetMs, -1250);
    assert.equal(saved.alignmentSource, 'level2');

    // Simulate restart by clearing in-memory cache (reloads from SQLite / JSON)
    await flushDb();
    __resetDbCacheForTests();
    const reloaded = getLyricsAlignment('yt:sped-track-1');
    assert.ok(reloaded);
    assert.equal(reloaded.tempoRatio, 1.18);
    assert.equal(reloaded.offsetMs, -1250);
    assert.equal(reloaded.alignmentSource, 'level2');

    assert.equal(deleteLyricsAlignment('yt:sped-track-1'), true);
    await flushDb();
    __resetDbCacheForTests();
    assert.equal(getLyricsAlignment('yt:sped-track-1'), null);
  } finally {
    __resetDbCacheForTests();
    if (prevDir === undefined) delete process.env.ARCHIVETUNE_DATA_DIR;
    else process.env.ARCHIVETUNE_DATA_DIR = prevDir;
    await rm(tempDir, { recursive: true, force: true });
  }
});
