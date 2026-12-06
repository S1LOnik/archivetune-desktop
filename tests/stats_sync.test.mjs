import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { StatsStore } = require('../dist/main/statsStore.js');

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'archivetune-stats-test-'));
}

test('StatsStore deduplicates by eventUuid, prevents echo loops, and handles clock skew', () => {
  const tmpDir = makeTempDir();
  try {
    const store = new StatsStore(tmpDir, 'desktop-1');

    // < 10s local events are ignored
    const tooShort = store.recordLocalEvent({
      eventUuid: 'ev-short',
      songId: 's0',
      timestampMs: 1000,
      playTimeMs: 5000,
      songMeta: { title: 'Short', artist: 'A', durationMs: 100_000, source: 'youtube' },
    });
    assert.equal(tooShort.accepted, false);

    // >= 10s local event is accepted
    const okLocal = store.recordLocalEvent({
      eventUuid: 'ev-desk-1',
      songId: 's1',
      timestampMs: 100_000,
      playTimeMs: 120_000,
      songMeta: { title: 'Song 1', artist: 'Artist A, Artist B', durationMs: 200_000, source: 'youtube' },
    });
    assert.equal(okLocal.accepted, true);

    // Android pushes a new event + an older/smaller playTimeMs for ev-desk-1
    const sync1 = store.sync({
      deviceId: 'android-1',
      sinceServerCursorMs: 0,
      limit: 100,
      events: [
        {
          eventUuid: 'ev-and-1',
          sourceDeviceId: 'android-1',
          songId: 's2',
          // Simulate 2-hour clock skew in the past on Android
          timestampMs: Date.now() - 7_200_000,
          playTimeMs: 90_000,
          updatedAtMs: Date.now() - 7_200_000,
          songMeta: { title: 'Song 2', artist: 'Artist B', durationMs: 180_000, source: 'youtube' },
        },
        {
          eventUuid: 'ev-desk-1',
          sourceDeviceId: 'desktop-1',
          songId: 's1',
          timestampMs: 100_000,
          playTimeMs: 60_000, // strictly smaller than Desktop's 120_000
          updatedAtMs: 100_000,
          songMeta: { title: 'Song 1', artist: 'Artist A, Artist B', durationMs: 200_000, source: 'youtube' },
        },
      ],
    });

    assert.equal(sync1.acceptedCount, 1);
    assert.equal(sync1.skippedCount, 1);
    assert.equal(sync1.totalUnifiedEvents, 2);

    // Echo loop check: ev-and-1 must NOT be echoed back, while ev-desk-1 (with higher playTimeMs) MUST be returned!
    const returnedIds = sync1.events.map((e) => e.eventUuid);
    assert.equal(returnedIds.includes('ev-and-1'), false);
    assert.equal(returnedIds.includes('ev-desk-1'), true);
    const returnedDesk = sync1.events.find((e) => e.eventUuid === 'ev-desk-1');
    assert.equal(returnedDesk.playTimeMs, 120_000);

    // Re-syncing from serverCursorMs with duplicate ev-and-1 returns 0 events (idempotent)
    const sync2 = store.sync({
      deviceId: 'android-1',
      sinceServerCursorMs: sync1.serverCursorMs,
      limit: 100,
      events: [
        {
          eventUuid: 'ev-and-1',
          sourceDeviceId: 'android-1',
          songId: 's2',
          timestampMs: Date.now() - 7_200_000,
          playTimeMs: 90_000,
          updatedAtMs: Date.now() - 7_200_000,
          songMeta: { title: 'Song 2', artist: 'Artist B', durationMs: 180_000, source: 'youtube' },
        },
      ],
    });
    assert.equal(sync2.acceptedCount, 0);
    assert.equal(sync2.events.length, 0);

    // Summary aggregation
    const summary = store.getSummary();
    assert.equal(summary.totalEvents, 2);
    assert.equal(summary.totalPlayTimeMs, 210_000);
    assert.equal(summary.desktopEvents, 1);
    assert.equal(summary.androidEvents, 1);
    assert.equal(summary.topTracks[0].songId, 's1');
    assert.equal(summary.topArtists[0].artist, 'Artist B');
    assert.equal(summary.topArtists[0].totalPlayTimeMs, 210_000);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
