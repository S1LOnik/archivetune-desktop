import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HOME_LAYOUT_STORAGE_KEY,
  HOME_SECTIONS,
  LEGACY_SHOW_MIXES_FOR_YOU_KEY,
  LEGACY_SHOW_SPEED_DIAL_KEY,
  getDefaultHomeLayout,
  loadHomeLayout,
  moveHomeSectionLayout,
  reorderHomeLayout,
  sanitizeHomeLayout,
  saveHomeLayout,
  setHomeDensityLayout,
  setHomeSectionVisibility,
  toggleHomeSectionLayout,
} from '../dist/shared/homeSections.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

test('HOME_SECTIONS registry contains all 11 sections in default order', () => {
  assert.equal(HOME_SECTIONS.length, 11);
  assert.deepEqual(
    HOME_SECTIONS.map((s) => s.id),
    [
      'mixesForYou',
      'speedDial',
      'stations',
      'moodChips',
      'quickPicks',
      'ytmShelves',
      'mixes',
      'spotifyPlaylists',
      'spotifyTracks',
      'recent',
      'collection',
    ]
  );
  const defaults = getDefaultHomeLayout();
  assert.equal(defaults.density, 'standard');
  assert.deepEqual(defaults.hidden, []);
  assert.equal(defaults.order.length, 11);
});

test('loadHomeLayout migrates legacy showMixesForYou and showSpeedDial toggles on first load', () => {
  const storage = createMemoryStorage({
    [LEGACY_SHOW_MIXES_FOR_YOU_KEY]: 'false',
    [LEGACY_SHOW_SPEED_DIAL_KEY]: 'true',
  });

  const migrated = loadHomeLayout(storage);
  assert.deepEqual(migrated.hidden, ['mixesForYou']);
  assert.equal(migrated.density, 'standard');
  assert.equal(migrated.order.length, 11);

  const bothHiddenStorage = createMemoryStorage({
    [LEGACY_SHOW_MIXES_FOR_YOU_KEY]: 'false',
    [LEGACY_SHOW_SPEED_DIAL_KEY]: 'false',
  });
  assert.deepEqual(loadHomeLayout(bothHiddenStorage).hidden, ['mixesForYou', 'speedDial']);
});

test('sanitizeHomeLayout drops unknown ids, deduplicates, appends missing ids, and handles corrupt input', () => {
  const sanitized = sanitizeHomeLayout({
    order: ['recent', 'unknown_section', 'recent', 'mixesForYou'],
    hidden: ['speedDial', 'bogus', 'speedDial'],
    density: 'invalid_density',
  });

  assert.equal(sanitized.order[0], 'recent');
  assert.equal(sanitized.order[1], 'mixesForYou');
  assert.equal(sanitized.order.length, 11);
  assert.ok(!sanitized.order.includes('unknown_section'));
  assert.equal(sanitized.order[sanitized.order.length - 1], 'collection');
  assert.deepEqual(sanitized.hidden, ['speedDial']);
  assert.equal(sanitized.density, 'standard');

  assert.deepEqual(sanitizeHomeLayout(null), getDefaultHomeLayout());
  assert.deepEqual(sanitizeHomeLayout('corrupt'), getDefaultHomeLayout());

  const corruptStorage = createMemoryStorage({
    [HOME_LAYOUT_STORAGE_KEY]: '{not valid json',
  });
  assert.deepEqual(loadHomeLayout(corruptStorage), getDefaultHomeLayout());
});

test('moveHomeSectionLayout and reorderHomeLayout reorder safely and respect bounds', () => {
  const initial = getDefaultHomeLayout();
  // Cannot move first item up
  assert.deepEqual(moveHomeSectionLayout(initial, 'mixesForYou', -1).order, initial.order);
  // Cannot move last item down
  assert.deepEqual(moveHomeSectionLayout(initial, 'collection', 1).order, initial.order);

  // Move mixesForYou down by 1
  const movedDown = moveHomeSectionLayout(initial, 'mixesForYou', 1);
  assert.equal(movedDown.order[0], 'speedDial');
  assert.equal(movedDown.order[1], 'mixesForYou');

  // Move it back up by 1
  const movedUp = moveHomeSectionLayout(movedDown, 'mixesForYou', -1);
  assert.deepEqual(movedUp.order, initial.order);

  // Explicit reorder with partial list appends remaining items
  const reordered = reorderHomeLayout(initial, ['collection', 'quickPicks']);
  assert.equal(reordered.order[0], 'collection');
  assert.equal(reordered.order[1], 'quickPicks');
  assert.equal(reordered.order.length, 11);
});

test('toggleHomeSectionLayout, setHomeSectionVisibility, and saveHomeLayout persist across reloads', () => {
  const storage = createMemoryStorage();
  let layout = loadHomeLayout(storage);

  layout = toggleHomeSectionLayout(layout, 'quickPicks');
  layout = setHomeSectionVisibility(layout, 'mixesForYou', false);
  layout = setHomeDensityLayout(layout, 'compact');
  saveHomeLayout(layout, storage);

  const reloaded = loadHomeLayout(storage);
  assert.deepEqual(reloaded.hidden, ['quickPicks', 'mixesForYou']);
  assert.equal(reloaded.density, 'compact');
  assert.equal(storage.getItem(LEGACY_SHOW_MIXES_FOR_YOU_KEY), 'false');
  assert.equal(storage.getItem(LEGACY_SHOW_SPEED_DIAL_KEY), 'true');

  // Toggle back on
  const restored = toggleHomeSectionLayout(reloaded, 'quickPicks');
  saveHomeLayout(restored, storage);
  assert.deepEqual(loadHomeLayout(storage).hidden, ['mixesForYou']);
});
