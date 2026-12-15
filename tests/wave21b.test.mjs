import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { SETTINGS_SEARCH_REGISTRY, searchSettings } from '../dist/shared/settingsSearch.js';
import { PLAYBACK_PRESETS, playbackPresetPatch, detectPlaybackPreset } from '../dist/shared/settingsPresets.js';
import { qualityStatus, initialQuality } from '../dist/shared/smartAutoQuality.js';
import { libraryHealth } from '../dist/shared/libraryHealth.js';
import { SmartDjPreAnalyzer } from '../dist/main/backgroundAudioAnalysis.js';

test('every settings result has a unique jump target and matches its own title', () => {
  const page = readFileSync(new URL('../src/renderer/pages/SettingsPage.tsx', import.meta.url), 'utf8');
  assert.equal(new Set(SETTINGS_SEARCH_REGISTRY.map(item => item.id)).size, SETTINGS_SEARCH_REGISTRY.length);
  for (const { id, title, group, surface } of SETTINGS_SEARCH_REGISTRY) {
    const result = searchSettings(title);
    assert.ok(result.matchedIds.has(id), id);
    assert.ok(result.matchedGroups.has(group));
    if (surface === 'advanced') assert.ok(result.matchedAdvancedGroups.has(group));
    assert.ok(page.includes('data-setting="' + id + '"') || page.includes("label: '" + id + "'"), id);
  }
});

test('search normalizes punctuation and ranks direct controls above incidental text', () => {
  for (const [query, id] of Object.entries({
    '  AUTO-quality ': 'quality', bitrate: 'quality', 'Smart DJ': 'crossfade_smart_dj',
    nightcore: 'speed', connect: 'connect_hub', discord: 'Discord Rich Presence',
    cache: 'adv_cache', crossfade: 'crossfade_smart_dj', 'lyrics offset': 'timing',
    'pitch nightcore': 'pitch', 'ＤＪ mix': 'playback', 'quick picks': 'adv_home_sections',
  })) assert.equal([...searchSettings(query).matchedIds][0], id, query);
  assert.equal(searchSettings('---').isSearching, false);
  assert.equal(searchSettings('lyrics nonexistent').totalMatches, 0);
});

test('presets only patch playback, round trip and detect individual custom edits', () => {
  assert.deepEqual(PLAYBACK_PRESETS.map(p => p.label), ['Smart Auto', 'Audiophile', 'Data Saver', 'DJ Mix']);
  const unrelated = { theme: 'dark', lyricsTranslate: true, smartDjBackgroundAnalysis: false, eqEnabled: true };
  for (const { label } of PLAYBACK_PRESETS) {
    const patch = playbackPresetPatch(label);
    assert.deepEqual(Object.keys(patch).sort(), [
      'audioQualityMode', 'autoUpgradeLossless', 'automixMode', 'crossfade', 'gaplessAlbum', 'prebufferNextTrack', 'smartDjAutomix',
    ]);
    assert.equal(detectPlaybackPreset({ ...unrelated, ...patch }), label);
    for (const [key, value] of Object.entries(patch)) {
      const changed = typeof value === 'boolean' ? !value : typeof value === 'number' ? 13 : 'manual';
      assert.equal(detectPlaybackPreset({ ...patch, [key]: changed }), 'Custom');
    }
    patch.crossfade = 99;
    assert.notEqual(playbackPresetPatch(label).crossfade, 99);
  }
  assert.equal(qualityStatus(initialQuality, playbackPresetPatch('Data Saver').audioQualityMode).tier, 'low');
  assert.equal(playbackPresetPatch('Data Saver').prebufferNextTrack, false);
  assert.equal(playbackPresetPatch('Audiophile').autoUpgradeLossless, true);
  assert.equal(playbackPresetPatch('DJ Mix').automixMode, 'dj_blend');
});

const track = (source, overrides = {}) => ({
  source, id: source + ':1', title: 'Neon — Sky', artist: 'Café', duration: 180,
  analyzed: false, available: false, lyricsCached: false, ...overrides,
});

test('library health counts unique loaded tracks, cached lyrics and actionable pending audio', () => {
  const saved = track('local', { available: true, lyricsCached: true });
  const result = libraryHealth([
    saved, saved, track('spotify', { analyzed: true, available: true }),
    track('youtube', { artist: 'Cafe\u0301 - Topic', title: 'NEON SKY (Official Audio)', duration: 182 }),
    track('soundcloud', { title: 'Neon Sky [Lyrics]', duration: 181, lyricsCached: true }),
  ]);
  assert.equal(result.duplicates.length, 1);
  assert.equal(result.duplicates[0].length, 4);
  assert.deepEqual(result.eligible, [saved.id]);
  assert.deepEqual([result.total, result.analyzed, result.pending, result.cached, result.missing], [4, 1, 3, 2, 2]);
  assert.deepEqual(libraryHealth([]), { total: 0, analyzed: 0, pending: 0, eligible: [], cached: 0, missing: 0, duplicates: [] });
});

test('duplicates require different sources, known durations and the same recording version', () => {
  const original = track('spotify');
  for (const changes of [{ duration: 183 }, { duration: 0 }, { duration: NaN }, { artist: 'Cafe' },
    ...['Nightcore', 'Slowed + Reverb', 'Sped Up', 'Remix', 'Live', 'Radio Edit'].map(tag => ({ title: original.title + ' (' + tag + ')' }))]) {
    assert.equal(libraryHealth([original, track('youtube', changes)]).duplicates.length, 0);
  }
  const remix = track('local', { title: 'Sky (Juno Remix)' });
  assert.equal(libraryHealth([remix, track('youtube', { title: 'Sky (Atlas Remix)' })]).duplicates.length, 0);
  assert.equal(libraryHealth([original, { ...original, id: 'other' }]).duplicates.length, 0);
  const chain = [original, track('local', { duration: 182 }), track('youtube', { duration: 184 })];
  assert.equal(libraryHealth(chain.reverse()).duplicates[0].length, 2);
});

test('one-shot analysis honors pauses, skips cached and repeated IDs, and returns to off', async () => {
  const calls = [];
  const worker = new SmartDjPreAnalyzer({
    list: () => { throw Error('Unexpected recurring scan'); }, delay: () => 1,
    isAnalyzed: source => source.trackId === 'cached',
    analyze: async source => { calls.push(source.trackId); return true; },
  });
  const resume = worker.pause();
  worker.runOnce(['cached', 'first', 'first', 'last'].map(trackId => ({ trackId, identity: trackId, filePath: trackId })));
  assert.equal(worker.getStatus().phase, 'paused');
  resume();
  for (let i = 0; i < 100 && worker.getStatus().phase !== 'off'; i++) await sleep(5);
  assert.equal(worker.getStatus().phase, 'off');
  assert.deepEqual(calls, ['first', 'last']);
});
