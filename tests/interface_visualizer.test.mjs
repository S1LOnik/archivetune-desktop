import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { INTERFACE_LOCALE, formatCount, trackCount } from '../src/renderer/lib/interfaceText.ts';
import { initWasmVisualizer, stepWasmVisualizer } from '../src/renderer/lib/wasmVisualizer.ts';

test('English is the default document and formatting locale', async () => {
  const document = await readFile(new URL('../src/renderer/index.html', import.meta.url), 'utf8');
  assert.match(document, /<html lang="en">/);
  assert.equal(INTERFACE_LOCALE, 'en');
  assert.equal(trackCount(1), '1 track');
  assert.equal(trackCount(1234), '1,234 tracks');
  assert.equal(formatCount(0, 'playlist'), '0 playlists');
});

test('WASM visualizer stays finite through invalid telemetry, a long pause and band resizing', async (t) => {
  const wasm = await readFile(new URL('../src/renderer/public/archivetune_viz.wasm', import.meta.url));
  t.mock.method(globalThis, 'fetch', async () => new Response(wasm));
  assert.ok(await initWasmVisualizer(NaN));

  const checkFrame = (frame, bands) => {
    assert.equal(frame.bands.length, bands);
    assert.equal(frame.peaks.length, bands);
    assert.equal(frame.waveform.length, 128);
    assert.ok([...frame.bands, ...frame.peaks, ...frame.waveform,
      frame.bass, frame.mid, frame.treble, frame.beat].every(Number.isFinite));
  };
  checkFrame(stepWasmVisualizer(NaN, true, Infinity, NaN, -1, 0, NaN), 48);
  checkFrame(stepWasmVisualizer(600, false, -1, 10, Infinity, 42, 500), 64);
  checkFrame(stepWasmVisualizer(0.016, true, 12, 0.85, 1, 42, 16), 16);
});
