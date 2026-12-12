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
    getVersion: () => require('../package.json').version,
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
  getLyricsAlignment,
  saveLyricsAlignment,
  deleteLyricsAlignment,
  __resetDbCacheForTests,
} = require('../dist/main/db.js');

const { shouldRunLevel2Alignment, buildAlignedLyricsResult } = require('../dist/main/lyrics.js');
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
    updateWaybarPlayback(true, 2.8, 10, 300);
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

test('SQLite/JSON per-track alignment persistence & safe repo default', async (t) => {
  assert.equal(DEFAULT_SETTINGS.lyricsAudioAlignEnabled, true);

  const childProcess = require('node:child_process');
  const spawn = childProcess.spawn;
  const sqliteWrites = [];
  t.mock.method(childProcess, 'spawn', (...args) => {
    const child = spawn(...args);
    if (args[0] === 'sqlite3') {
      sqliteWrites.push(new Promise((resolve) => child.once('close', resolve)));
    }
    return child;
  });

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
    __resetDbCacheForTests();
    const reloaded = getLyricsAlignment('yt:sped-track-1');
    assert.ok(reloaded);
    assert.equal(reloaded.tempoRatio, 1.18);
    assert.equal(reloaded.offsetMs, -1250);
    assert.equal(reloaded.alignmentSource, 'level2');

    assert.equal(deleteLyricsAlignment('yt:sped-track-1'), true);
    __resetDbCacheForTests();
    assert.equal(getLyricsAlignment('yt:sped-track-1'), null);
  } finally {
    __resetDbCacheForTests();
    if (prevDir === undefined) delete process.env.ARCHIVETUNE_DATA_DIR;
    else process.env.ARCHIVETUNE_DATA_DIR = prevDir;
    await Promise.all(sqliteWrites);
    await rm(tempDir, { recursive: true, force: true });
  }
});

test('Wave 7 P0 Fix: Lyrics Archive exemption from automatic tempo scaling', () => {
  // Simulate "nightcore-moonlight shadow" track with Whisper-synced lyrics from Lyrics Archive
  const archiveLyrics = [
    { time: 11.78, endTime: 17.23, text: 'The lab she saw him, carried away by a moonlight shadow' },
    { time: 17.23, endTime: 22.57, text: 'He passed on worried and warming, carried away by a moonlight shadow' },
    { time: 88.69, endTime: 94.55, text: 'Carried away by a moonlight shadow, singing song of sorrow and grieving' },
    { time: 104.76, endTime: 106.88, text: 'And she couldn\'t find how to push through' },
  ];

  const lyricsArchiveResult = {
    synced: archiveLyrics,
    plain: archiveLyrics.map(l => l.text).join('\n'),
    source: 'Lyrics Archive',
    hasWordSync: true,
    providerDurationSec: 160.044,
  };

  // Test case: nightcore track metadata would trigger 1.15x scaling without the fix
  const result = buildAlignedLyricsResult(lyricsArchiveResult, {
    trackId: 'yt:DJ2amY652G8',
    title: 'nightcore-moonlight shadow',
    artist: 'Magoři CZ',
    trackDurationSec: 161.0,
  });

  // Assert: Lyrics Archive stays at 1.0x / 0ms (no automatic Level 1 scaling)
  assert.equal(result.tempoRatio, 1.0, 'Lyrics Archive should not be auto-scaled');
  assert.equal(result.offsetMs, 0, 'Lyrics Archive should not have automatic offset');
  assert.equal(result.alignmentSource, 'none', 'Lyrics Archive should not trigger Level 1 alignment');
  assert.equal(result.isTempoVariant, false, 'Lyrics Archive should not be marked as tempo variant');

  // Assert: timestamps remain unchanged (not scaled)
  assert.equal(result.synced[0].time, 11.78);
  assert.equal(result.synced[3].time, 104.76);
});

test('Wave 7 P0 Fix: alignmentSource "none" does not apply scaling', () => {
  // Simulate a third-party lyrics provider with "nightcore" in title
  // but duration mismatch rejected by matchesDirection (sped_up expects ratio >= 1.0)
  const thirdPartyLyrics = [
    { time: 11.78, text: 'First line' },
    { time: 30.36, text: 'Second line' },
    { time: 88.69, text: 'Third line' },
    { time: 104.76, text: 'Last line' },
  ];

  const regularLyricsResult = {
    synced: thirdPartyLyrics,
    plain: thirdPartyLyrics.map(l => l.text).join('\n'),
    source: 'Third Party Provider',
    hasWordSync: false,
  };

  // With nightcore tag but wrong direction (rawRatio 0.651 < 1.0 rejected for sped_up),
  // computeLevel1TempoSync returns alignmentSource: 'none' with fallback tempoRatio: 1.15
  // Before fix: line 951 would still apply scaleLyricsLines(..., 1.15, 0)
  // After fix: alignmentSource === 'none' should NOT scale
  const result = buildAlignedLyricsResult(regularLyricsResult, {
    trackId: 'yt:test-track',
    title: 'nightcore-moonlight shadow',
    artist: 'Artist',
    trackDurationSec: 161.0,
  });

  // Because this has nightcore tag, computeLevel1TempoSync will return tempoRatio: 1.15
  // but alignmentSource: 'none' (direction mismatch: rawRatio 0.651 < 1.0 for sped_up)
  // The fix should prevent scaling when alignmentSource is 'none'
  assert.equal(result.synced[0].time, 11.78, 'Timestamps should not be scaled when alignmentSource is "none"');
  assert.equal(result.synced[1].time, 30.36);
  assert.equal(result.synced[3].time, 104.76);
});

test('Wave 7 P0 Fix: Lyrics Archive exemption from Level 2 audio alignment', () => {
  // Test that shouldRunLevel2Alignment returns false for Lyrics Archive
  const shouldRunArchive = shouldRunLevel2Alignment({
    audioAlignEnabled: true,
    isTempoVariant: true,
    hasOverlayOpen: true,
    hasWaybarConsumer: false,
    existingAlignmentSource: 'none',
    lyricsSource: 'Lyrics Archive',
  });

  assert.equal(shouldRunArchive, false, 'Level 2 should not run for Lyrics Archive');

  // Test that forceRealign overrides the exemption (manual user action)
  const shouldRunForced = shouldRunLevel2Alignment({
    audioAlignEnabled: true,
    isTempoVariant: true,
    hasOverlayOpen: true,
    hasWaybarConsumer: false,
    existingAlignmentSource: 'none',
    lyricsSource: 'Lyrics Archive',
    forceRealign: true,
  });

  assert.equal(shouldRunForced, true, 'forceRealign should override Lyrics Archive exemption');

  // Test that other sources still work normally
  const shouldRunOther = shouldRunLevel2Alignment({
    audioAlignEnabled: true,
    isTempoVariant: true,
    hasOverlayOpen: true,
    hasWaybarConsumer: false,
    existingAlignmentSource: 'none',
    lyricsSource: 'Third Party Provider',
  });

  assert.equal(shouldRunOther, true, 'Level 2 should run for non-Archive sources');
});

test('Wave 7 P0 Fix: Manual user override still works for Lyrics Archive', async () => {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'at-manual-override-'));
  const prevDir = process.env.ARCHIVETUNE_DATA_DIR;
  process.env.ARCHIVETUNE_DATA_DIR = tempDir;
  __resetDbCacheForTests();

  try {
    const archiveLyrics = [
      { time: 11.78, text: 'First line' },
      { time: 30.36, text: 'Second line' },
    ];

    const lyricsArchiveResult = {
      synced: archiveLyrics,
      plain: archiveLyrics.map(l => l.text).join('\n'),
      source: 'Lyrics Archive',
      hasWordSync: true,
    };

    // Simulate user manually setting tempo override
    saveLyricsAlignment({
      trackId: 'yt:manual-test',
      tempoRatio: 1.25,
      offsetMs: 500,
      alignmentSource: 'manual',
      confidence: 1.0,
    });

    const result = buildAlignedLyricsResult(lyricsArchiveResult, {
      trackId: 'yt:manual-test',
      title: 'Test Track',
      artist: 'Artist',
      trackDurationSec: 180.0,
    });

    // Assert: Manual override should apply even for Lyrics Archive
    assert.equal(result.tempoRatio, 1.25, 'Manual tempo override should apply');
    assert.equal(result.offsetMs, 500, 'Manual offset override should apply');
    assert.equal(result.alignmentSource, 'manual');

    // Timestamps should be scaled per manual override
    assert.equal(result.synced[0].time, 9.924, 'Manual scaling should apply: (11.78 / 1.25) + 0.5 ≈ 9.924');
  } finally {
    __resetDbCacheForTests();
    if (prevDir === undefined) delete process.env.ARCHIVETUNE_DATA_DIR;
    else process.env.ARCHIVETUNE_DATA_DIR = prevDir;
    await rm(tempDir, { recursive: true, force: true });
  }
});
