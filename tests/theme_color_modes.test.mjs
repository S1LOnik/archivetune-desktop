import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

import {
  DEFAULT_THEME_ACCENT_COLOR,
  DEFAULT_THEME_COLOR_SOURCE,
  normalizeHexColor,
  parseCaelestiaScheme,
  parsePywalColors,
  resolveEffectiveThemeColor,
  resolveThemeColorSource,
} from '../dist/shared/themeColorSource.js';
import { readWallpaperPalette, WallpaperThemeWatcher } from '../dist/main/wallpaperTheme.js';
import { searchSettings } from '../dist/shared/settingsSearch.js';

test('resolveThemeColorSource preserves backward compatibility with dynamicColorFromArt', () => {
  assert.equal(resolveThemeColorSource(undefined), DEFAULT_THEME_COLOR_SOURCE);
  assert.equal(resolveThemeColorSource({}), 'wallpaper');
  assert.equal(resolveThemeColorSource({ dynamicColorFromArt: true }), 'song');
  assert.equal(resolveThemeColorSource({ dynamicColorFromArt: false }), 'manual');

  assert.equal(
    resolveThemeColorSource({ themeColorSource: 'wallpaper', dynamicColorFromArt: true }),
    'wallpaper',
  );
  assert.equal(
    resolveThemeColorSource({ themeColorSource: 'song', dynamicColorFromArt: false }),
    'song',
  );
  assert.equal(
    resolveThemeColorSource({ themeColorSource: 'manual', dynamicColorFromArt: true }),
    'manual',
  );
  assert.equal(
    resolveThemeColorSource({ themeColorSource: 'invalid', dynamicColorFromArt: false }),
    'manual',
  );
});

test('parseCaelestiaScheme handles hex values with and without # prefix and rejects invalid inputs', () => {
  assert.equal(normalizeHexColor('A1B2C3'), '#a1b2c3');
  assert.equal(normalizeHexColor('#d4e5f6'), '#d4e5f6');
  assert.equal(normalizeHexColor('xyz'), null);

  const withoutHash = parseCaelestiaScheme(JSON.stringify({
    name: 'dynamic',
    colours: {
      primary: 'c4c0ff',
      primary_paletteKeyColor: '7672b0',
      secondary: 'c7c4dc',
      tertiary: 'ebb8d0',
    },
  }));
  assert.deepEqual(withoutHash, {
    seedColor: '#c4c0ff',
    gradientColors: ['#c4c0ff', '#c7c4dc', '#ebb8d0'],
    source: 'caelestia',
  });

  const withHashAndKeyFallback = parseCaelestiaScheme(JSON.stringify({
    colours: {
      primary_paletteKeyColor: '#AABBCC',
      secondary: '#112233',
    },
  }));
  assert.deepEqual(withHashAndKeyFallback, {
    seedColor: '#aabbcc',
    gradientColors: ['#aabbcc', '#112233'],
    source: 'caelestia',
  });

  assert.equal(parseCaelestiaScheme('{invalid json'), null);
  assert.equal(parseCaelestiaScheme(JSON.stringify({ colours: {} })), null);
});

test('readWallpaperPalette reads caelestia first, falls back to pywal, then default accent', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'archivetune-wallpaper-test-'));
  try {
    const caelestiaPath = path.join(tmpRoot, 'scheme.json');
    const pywalPath = path.join(tmpRoot, 'colors.json');

    // Both missing -> default accent
    assert.deepEqual(readWallpaperPalette({ caelestiaPath, pywalPath }), {
      seedColor: DEFAULT_THEME_ACCENT_COLOR,
      gradientColors: [],
      source: 'default',
    });

    // Pywal fallback when Caelestia is missing
    fs.writeFileSync(
      pywalPath,
      JSON.stringify({
        colors: {
          color1: '#cc6666',
          color4: '#81a2be',
          color5: '#b294bb',
        },
      }),
      'utf-8',
    );
    assert.deepEqual(parsePywalColors(fs.readFileSync(pywalPath, 'utf-8')), {
      seedColor: '#81a2be',
      gradientColors: ['#81a2be', '#b294bb', '#cc6666'],
      source: 'pywal',
    });
    assert.deepEqual(readWallpaperPalette({ caelestiaPath, pywalPath }), {
      seedColor: '#81a2be',
      gradientColors: ['#81a2be', '#b294bb', '#cc6666'],
      source: 'pywal',
    });

    // Caelestia takes priority over pywal
    fs.writeFileSync(
      caelestiaPath,
      JSON.stringify({
        colours: {
          primary: '99d1db',
          secondary: 'babbf1',
        },
      }),
      'utf-8',
    );
    assert.deepEqual(readWallpaperPalette({ caelestiaPath, pywalPath }), {
      seedColor: '#99d1db',
      gradientColors: ['#99d1db', '#babbf1'],
      source: 'caelestia',
    });
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('resolveEffectiveThemeColor switches cleanly across wallpaper, song, and manual modes', () => {
  const baseInput = {
    seedColor: '#cbb9f5',
    activeArtColor: '#ff7b72',
    activeArtGradientColors: ['#f78166'],
    wallpaperColor: '#7ee787',
    wallpaperGradientColors: ['#56d364'],
  };

  assert.deepEqual(
    resolveEffectiveThemeColor({ ...baseInput, themeColorSource: 'wallpaper' }),
    { color: '#7ee787', gradients: ['#56d364'], animate: true },
  );

  assert.deepEqual(
    resolveEffectiveThemeColor({ ...baseInput, wallpaperColor: null, themeColorSource: 'wallpaper' }),
    { color: DEFAULT_THEME_ACCENT_COLOR, gradients: [], animate: false },
  );

  assert.deepEqual(
    resolveEffectiveThemeColor({ ...baseInput, themeColorSource: 'song' }),
    { color: '#ff7b72', gradients: ['#f78166'], animate: true },
  );

  assert.deepEqual(
    resolveEffectiveThemeColor({ ...baseInput, activeArtColor: null, themeColorSource: 'song' }),
    { color: '#cbb9f5', gradients: [], animate: false },
  );

  assert.deepEqual(
    resolveEffectiveThemeColor({ ...baseInput, themeColorSource: 'manual' }),
    { color: '#cbb9f5', gradients: [], animate: false },
  );
});

test('settings search indexes wallpaper theme color source', () => {
  const result = searchSettings('wallpaper');
  assert.equal(result.matchedGroups.has('daily_appearance'), true);
});

test('Caelestia reloads surface-only replacements and clears roles on removal', { timeout: 5000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archivetune-glass-'));
  const caelestiaPath = path.join(dir, 'scheme.json');
  const replace = (surface) => {
    const staging = path.join(dir, 'staging');
    fs.writeFileSync(staging, JSON.stringify({
      mode: 'dark',
      colours: { primary: 'D8BAFA', surface, onSurface: 'invalid', unknown: 'eee' },
    }));
    fs.renameSync(staging, caelestiaPath);
  };
  replace('151218');
  let notify;
  const nextChange = () => new Promise((resolve) => { notify = resolve; });
  const watcher = new WallpaperThemeWatcher({
    caelestiaPath, pywalPath: path.join(dir, 'missing.json'),
    debounceMs: 10, pollIntervalMs: 50, onChange: (palette) => notify(palette),
  });
  t.after(() => {
    watcher.destroy();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  assert.deepEqual(watcher.start().material, {
    mode: 'dark', colors: { primary: '#d8bafa', surface: '#151218' },
  });
  const changed = nextChange();
  replace('211e24');
  assert.equal((await changed).material.colors.surface, '#211e24');
  const removed = nextChange();
  fs.unlinkSync(caelestiaPath);
  assert.deepEqual(await removed, {
    source: 'default', seedColor: DEFAULT_THEME_ACCENT_COLOR, gradientColors: [],
  });
});
