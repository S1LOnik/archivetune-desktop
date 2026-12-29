import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { chooseLyrics } = createRequire(import.meta.url)('../dist/shared/lyricsPriority.js');

const lines = { synced: [{ time: 1, text: 'Line' }], plain: 'Line', hasWordSync: false };
const words = { ...lines, hasWordSync: true };
const kugou = ['Kugou', async () => words];

test('pin tries the selected source first and stops even for plain lyrics', async () => {
  let queried = false;
  const other = ['Kugou', async () => { queried = true; return words; }];
  for (const name of ['Lyrics Archive', 'BetterLyrics', 'LRCLIB']) {
    for (const match of [lines, { ...lines, synced: [] }]) {
      assert.equal(await chooseLyrics([other, [name, async () => match]], name, false, 180), match);
    }
  }
  assert.equal(queried, false);
});

test('missing and failed preferred matches fall through in order', async () => {
  const sources = [['BetterLyrics', async () => null], ['LRCLIB', async () => { throw Error(); }], kugou];
  assert.equal(await chooseLyrics(sources, 'LRCLIB', false, 180), words);
});

test('karaoke upgrades archive lines but breaks word ties by preference, independent of arrival', async () => {
  const archive = ['Lyrics Archive', async () => lines];
  const better = { ...words };
  assert.equal(await chooseLyrics([archive, kugou], 'Lyrics Archive', true, 180), words);
  for (const slow of ['BetterLyrics', 'Kugou']) {
    const run = (name, result) => [name, async () => {
      if (name === slow) await new Promise(resolve => setImmediate(resolve));
      return result;
    }];
    assert.equal(await chooseLyrics([archive, run('Kugou', words), run('BetterLyrics', better)], 'BetterLyrics', true, 180), better);
  }
});

test('timeout preserves readable lyrics and ignores late or mismatched recordings', async () => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const result = await chooseLyrics([
    ['Lyrics Archive', async () => lines],
    ['BetterLyrics', () => pending],
    ['Kugou', async () => ({ ...words, providerDurationSec: 240 })],
  ], 'Lyrics Archive', true, 180, 10);
  release(words);
  assert.equal(result, lines);
});

test('non-karaoke mode enforces overall deadline and skips remaining providers', async () => {
  let secondCalled = false;
  let releaseFirst;
  const firstPending = new Promise(resolve => { releaseFirst = resolve; });
  const start = Date.now();
  const result = await chooseLyrics([
    ['BetterLyrics', () => firstPending],
    ['Kugou', async () => { secondCalled = true; return words; }],
  ], 'BetterLyrics', false, 180, 30);
  const elapsed = Date.now() - start;
  releaseFirst(lines);
  assert.equal(result, null);
  assert.equal(secondCalled, false);
  assert.ok(elapsed < 250, `Expected non-karaoke deadline near 30ms, got ${elapsed}ms`);
});
