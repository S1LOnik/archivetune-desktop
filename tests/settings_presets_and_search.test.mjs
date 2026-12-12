import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SETTINGS_PRESETS,
  detectActiveSettingsPreset,
  getSettingsPresetById,
} from '../dist/shared/settingsPresets.js';
import {
  ADVANCED_GROUP_COUNT,
  ADVANCED_ITEM_COUNT,
  searchSettings,
} from '../dist/shared/settingsSearch.js';

function snapshotFromPreset(id) {
  const v = getSettingsPresetById(id).values;
  return {
    playerStyle: v.playerStyle,
    interfaceMotionPreset: v.interfaceMotionPreset,
    reduceInterfaceMotion: v.reduceInterfaceMotion,
    glassEffect: v.glassEffect,
    ambientBackgroundBlur: v.ambientBackgroundBlur,
    compactTrackRows: v.compactTrackRows,
    visualizerEnabled: v.visualizerEnabled,
    smartDjAutomix: v.smartDjAutomix,
    crossfade: v.crossfade,
    automixMode: v.automixMode,
    gaplessAlbum: v.gaplessAlbum,
    normalization: v.normalization,
    prebufferNextTrack: v.prebufferNextTrack,
    autoRadioOnQueueEnd: v.autoRadioOnQueueEnd,
    eqEnabled: v.eqEnabled,
    canvasEnabled: v.canvasEnabled,
    homeDensity: v.homeDensity,
    homeHidden: [...v.homeHidden],
  };
}

test('SETTINGS_PRESETS defines Minimal, Balanced, and Max Features', () => {
  assert.deepEqual(
    SETTINGS_PRESETS.map((p) => p.label),
    ['Minimal', 'Balanced', 'Max Features']
  );
  assert.equal(getSettingsPresetById('minimal').values.homeDensity, 'compact');
  assert.equal(getSettingsPresetById('balanced').values.playerStyle, 'flamingo');
  assert.equal(getSettingsPresetById('max').values.eqEnabled, true);
});

test('detectActiveSettingsPreset matches each preset and ignores homeHidden order', () => {
  for (const id of ['minimal', 'balanced', 'max']) {
    const snap = snapshotFromPreset(id);
    snap.homeHidden = [...snap.homeHidden].reverse();
    assert.equal(detectActiveSettingsPreset(snap), id);
  }
});

test('detectActiveSettingsPreset returns custom when user tweaks any setting (non-destructive)', () => {
  const tweakedCrossfade = snapshotFromPreset('balanced');
  tweakedCrossfade.crossfade = 9;
  assert.equal(detectActiveSettingsPreset(tweakedCrossfade), 'custom');

  const tweakedHome = snapshotFromPreset('balanced');
  tweakedHome.homeHidden = ['speedDial'];
  assert.equal(detectActiveSettingsPreset(tweakedHome), 'custom');

  const tweakedEq = snapshotFromPreset('minimal');
  tweakedEq.eqEnabled = true;
  assert.equal(detectActiveSettingsPreset(tweakedEq), 'custom');
});

test('searchSettings keeps Advanced collapsed when query is empty', () => {
  const res = searchSettings('');
  assert.equal(res.isSearching, false);
  assert.equal(res.matchedAdvancedGroups.size, 0);
  assert.ok(ADVANCED_GROUP_COUNT >= 10);
  assert.ok(ADVANCED_ITEM_COUNT >= 11);
});

test('searchSettings finds hidden Advanced options with English keywords', () => {
  const eq = searchSettings('equalizer');
  assert.equal(eq.isSearching, true);
  assert.ok(eq.matchedAdvancedGroups.has('adv_eq'));

  const eqShort = searchSettings('eq');
  assert.ok(eqShort.matchedAdvancedGroups.has('adv_eq'));

  const dsp = searchSettings('dsp');
  assert.ok(dsp.matchedAdvancedGroups.has('adv_dsp'));

  const cache = searchSettings('cache');
  assert.ok(cache.matchedAdvancedGroups.has('adv_cache'));

  const tray = searchSettings('tray');
  assert.ok(tray.matchedAdvancedGroups.has('adv_system'));

  const home = searchSettings('home');
  assert.ok(home.matchedGroups.has('daily_appearance'));
  assert.ok(home.matchedAdvancedGroups.has('adv_home'));

  const none = searchSettings('nonexistent_setting_xyz');
  assert.equal(none.totalMatches, 0);
});
