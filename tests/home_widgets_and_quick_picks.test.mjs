import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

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

test('Mixes for you and Speed dial widgets generate independent non-overlapping pages', () => {
  const historyPool = [
    ...Array.from({ length: 45 }, (_, i) => makeYtTrack(i + 1)),
    ...Array.from({ length: 45 }, (_, i) => makeSpTrack(i + 1)),
  ];

  const mixesPages = buildMixesForYouPagesTS({
    historyPool,
    spotifyRatio: 50,
    seed: 1,
  });
  assert.equal(mixesPages.length, 3);
  const mixesIds = mixesPages.flat().map((t) => t.id);
  assert.equal(new Set(mixesIds).size, mixesIds.length, 'Mixes pages should not duplicate tracks across pages');

  const speedDialPages = buildSpeedDialPagesTS({
    youtubeDiscoveryPool: Array.from({ length: 30 }, (_, i) => ({ track: makeYtTrack(i + 100), weight: 1.1 })),
    spotifyDiscoveryPool: Array.from({ length: 30 }, (_, i) => ({ track: makeSpTrack(i + 100), weight: 1.1 })),
    spotifyRatio: 40,
    seed: 7,
  });
  assert.equal(speedDialPages.length, 3);
  const sdIds = speedDialPages.flat().map((t) => t.id);
  assert.equal(new Set(sdIds).size, sdIds.length, 'Speed dial pages should not duplicate tracks across pages');
});

test('Desktop HomePage & SettingsPage use 2 independent non-3x3 widgets and shared Quick Picks builder', () => {
  const root = process.cwd();
  const homeSource = fs.readFileSync(path.join(root, 'src/renderer/pages/HomePage.tsx'), 'utf8');
  const settingsSource = fs.readFileSync(path.join(root, 'src/renderer/pages/SettingsPage.tsx'), 'utf8');

  assert.ok(!homeSource.includes('SquareTileGrid'), 'HomePage should not use forced 3x3 SquareTileGrid');
  assert.ok(homeSource.includes('DesktopWidgetStrip'), 'HomePage should render DesktopWidgetStrip horizontal shelves');
  assert.ok(homeSource.includes('home-mixes-for-you'), 'HomePage should render Mixes for you widget');
  assert.ok(homeSource.includes('home-speed-dial'), 'HomePage should render Speed dial widget');
  assert.ok(homeSource.includes('buildQuickPicksFeed'), 'HomePage should use buildQuickPicksFeed');
  assert.ok(settingsSource.includes('setShowMixesForYou') && settingsSource.includes('setShowSpeedDial'));
  assert.ok(!settingsSource.includes('3×3'), 'SettingsPage should not advertise a 3x3 grid on desktop');
});
