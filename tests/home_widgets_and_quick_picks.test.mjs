import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getHomeWidgetGridSize } from '../dist/shared/homeWidgetGrid.js';
import {
  mergeYouTubeQuickPicks,
  createBalancedRecommendations,
  buildQuickPicksFeed,
  buildMixesForYouPagesTS,
  buildSpeedDialPagesTS,
} from '../dist/shared/recommendationEngine.js';

const makeYtTrack = (i) => ({
  id: `yt-${i}`,
  title: `YT Track ${i}`,
  artist: `YT Artist ${i % 7}`,
  duration: 180 + i,
  source: 'youtube',
});

const makeSpTrack = (i) => ({
  id: `spotify:${i}`,
  title: `SP Track ${i}`,
  artist: `SP Artist ${i % 7}`,
  duration: 190 + i,
  source: 'spotify',
});

test('buildQuickPicksFeed includes YouTube Music quickPicks even when recentYoutube is empty', () => {
  const ytQuickPicks = Array.from({ length: 24 }, (_, i) => makeYtTrack(i + 1));
  const spotifyHomeTracks = Array.from({ length: 45 }, (_, i) => makeSpTrack(i + 1));

  const result = buildQuickPicksFeed({
    ytQuickPicks,
    recentYoutube: [],
    spotifyHomeTracks,
    spotifyConnected: true,
    targetMax: 36,
  });

  const ytCount = result.filter((t) => t.source === 'youtube').length;
  const spCount = result.filter((t) => t.source === 'spotify').length;

  assert.ok(ytCount > 0, 'Quick Picks must include YouTube Music tracks when recentYoutube is empty');
  assert.ok(spCount > 0, 'Quick Picks must include Spotify tracks when Spotify is connected');
  assert.ok(ytCount > spCount, `Expected YouTube majority (~65%), got ${ytCount} YT vs ${spCount} SP`);
});

test('buildQuickPicksFeed deduplicates overlapping ytQuickPicks and recentYoutube', () => {
  const shared = makeYtTrack(1);
  const ytQuickPicks = [shared, makeYtTrack(2), makeYtTrack(3)];
  const recentYoutube = [shared, makeYtTrack(4)];

  const merged = mergeYouTubeQuickPicks(ytQuickPicks, recentYoutube);
  assert.deepEqual(
    merged.map((t) => t.id),
    ['yt-1', 'yt-2', 'yt-3', 'yt-4']
  );

  const ytOnly = buildQuickPicksFeed({
    ytQuickPicks,
    recentYoutube,
    spotifyHomeTracks: [makeSpTrack(1), makeSpTrack(2), makeSpTrack(3)],
    spotifyConnected: false,
    targetMax: 36,
  });
  assert.equal(ytOnly.length, 4);
  assert.ok(ytOnly.every((t) => t.source === 'youtube'));
});

test('createBalancedRecommendations preserves ~35% Spotify ratio and handles single-source fallback', () => {
  const yt = Array.from({ length: 30 }, (_, i) => makeYtTrack(i + 1));
  const sp = Array.from({ length: 20 }, (_, i) => makeSpTrack(i + 1));

  const mixed = createBalancedRecommendations(yt, sp, 36);
  assert.equal(mixed.length, 36);
  const spCount = mixed.filter((t) => t.source === 'spotify').length;
  assert.equal(spCount, 13);

  const spOnly = createBalancedRecommendations([], sp, 10);
  assert.equal(spOnly.length, 10);
  assert.ok(spOnly.every((t) => t.source === 'spotify'));
});

test('Home widget grids change size at the viewport breakpoints', () => {
  for (const [width, height, columns, rows, tileCount] of [
    [850, 700, 3, 3, 9], [1049, 1200, 3, 3, 9],
    [1050, 1199, 4, 3, 12], [1050, 1200, 4, 4, 16],
    [1280, 1360, 4, 4, 16], [1699, 1199, 4, 3, 12], [1699, 1200, 4, 4, 16],
    [1700, 1199, 6, 3, 18], [1700, 1200, 6, 3, 18], [2199, 1400, 6, 3, 18],
    [2200, 1199, 8, 3, 24], [2200, 1200, 8, 3, 24], [2560, 1400, 8, 3, 24],
  ]) {
    assert.deepEqual(getHomeWidgetGridSize(width, height), { columns, rows, tileCount }, `${width}×${height}px`);
  }
});

const widgetTileCounts = [9, 12, 16, 18, 24];

test('Mixes for you fills up to 24 tiles per page within each history window', () => {
  const historyPool = Array.from({ length: 45 }, (_, i) => [makeYtTrack(i), makeSpTrack(i)]).flat();

  for (const tileCount of [...widgetTileCounts, undefined]) {
    const expectedCount = tileCount ?? 24;
    const pages = buildMixesForYouPagesTS({ historyPool, spotifyRatio: 40, seed: 1, tileCount });
    assert.deepEqual(pages.map((page) => page.length), Array(3).fill(expectedCount));
    const ids = pages.flat().map((track) => track.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const [index, page] of pages.entries()) {
      const eligible = new Set(historyPool.slice(0, (index + 1) * 30).map((track) => track.id));
      assert.ok(page.every((track) => eligible.has(track.id)));
      assert.equal(page.filter((track) => track.source === 'spotify').length, Math.round(expectedCount * 0.4));
    }
  }
});

test('Speed dial fills up to 24 tiles per page with balanced and unique discovery tracks', () => {
  const youtubeDiscoveryPool = Array.from({ length: 47 }, (_, i) => ({ track: makeYtTrack(i % 45), weight: 1.1 }));
  const spotifyDiscoveryPool = Array.from({ length: 47 }, (_, i) => ({ track: makeSpTrack(i % 45), weight: 1.1 }));

  for (const tileCount of [...widgetTileCounts, undefined]) {
    const expectedCount = tileCount ?? 24;
    const pages = buildSpeedDialPagesTS({ youtubeDiscoveryPool, spotifyDiscoveryPool, spotifyRatio: 40, seed: 7, tileCount });
    assert.deepEqual(pages.map((page) => page.length), Array(3).fill(expectedCount));
    const ids = pages.flat().map((track) => track.id);
    assert.equal(new Set(ids).size, ids.length);
    for (const page of pages) {
      assert.equal(page.filter((track) => track.source === 'spotify').length, Math.round(expectedCount * 0.4));
    }
  }
});

test('Desktop HomePage uses two independently configurable responsive widgets and the shared Quick Picks builder', () => {
  const root = process.cwd();
  const homeSource = fs.readFileSync(path.join(root, 'src/renderer/pages/HomePage.tsx'), 'utf8');
  const settingsSource = fs.readFileSync(path.join(root, 'src/renderer/pages/SettingsPage.tsx'), 'utf8');

  assert.equal(homeSource.match(/<DesktopWidgetGrid\b/g)?.length, 2);
  assert.ok(homeSource.includes('home-mixes-for-you'), 'HomePage should render Mixes for you widget');
  assert.ok(homeSource.includes('home-speed-dial'), 'HomePage should render Speed dial widget');
  assert.ok(homeSource.includes('buildQuickPicksFeed'), 'HomePage should use buildQuickPicksFeed');
  assert.ok(settingsSource.includes('setShowMixesForYou') && settingsSource.includes('setShowSpeedDial'));
  assert.ok(!settingsSource.includes('3×3'), 'SettingsPage should not advertise a 3x3 grid on desktop');
});
