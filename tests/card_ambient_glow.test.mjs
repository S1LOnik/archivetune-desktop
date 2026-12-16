import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  extractAmbientGlowFromRgba,
  buildCardGlowStyle,
  CardGlowCache,
} = require('../dist/shared/cardAmbientGlow.js');

function makeRgbaGrid(pixels) {
  const buf = new Uint8ClampedArray(pixels.length * 4);
  pixels.forEach(([r, g, b, a = 255], idx) => {
    const off = idx * 4;
    buf[off] = r;
    buf[off + 1] = g;
    buf[off + 2] = b;
    buf[off + 3] = a;
  });
  return buf;
}

test('extractAmbientGlowFromRgba returns null for empty or transparent pixels', () => {
  assert.equal(extractAmbientGlowFromRgba(new Uint8ClampedArray(0)), null);
  const transparent = makeRgbaGrid([
    [255, 220, 40, 0],
    [255, 220, 40, 20],
  ]);
  assert.equal(extractAmbientGlowFromRgba(transparent), null);
});

test('extractAmbientGlowFromRgba gives vivid bright yellow covers a warm high-intensity glow', () => {
  const yellowCover = makeRgbaGrid(
    Array.from({ length: 64 }, () => [252, 214, 38, 255])
  );
  const glow = extractAmbientGlowFromRgba(yellowCover);
  assert.ok(glow);
  assert.ok(glow.r > 210 && glow.g > 180 && glow.b < 70);
  assert.ok(glow.intensity > 0.65, `expected high intensity, got ${glow.intensity}`);

  const style = buildCardGlowStyle(glow);
  assert.ok(style);
  assert.equal(style['--card-glow-rgb'], glow.rgb);
  assert.ok(Number(style['--card-glow-alpha']) > 0.16);
  assert.ok(Number(style['--card-glow-alpha-hover']) > Number(style['--card-glow-alpha']));
});

test('extractAmbientGlowFromRgba extracts vivid center color even with dark border framing', () => {
  const pixels = [
    ...Array.from({ length: 24 }, () => [12, 12, 16, 255]),
    ...Array.from({ length: 16 }, () => [20, 232, 204, 255]),
  ];
  const glow = extractAmbientGlowFromRgba(makeRgbaGrid(pixels));
  assert.ok(glow);
  assert.ok(glow.g > 160 && glow.b > 150 && glow.r < 70, `expected teal accent, got ${glow.rgb}`);
  assert.ok(glow.intensity > 0.35);
});

test('extractAmbientGlowFromRgba disables glow CSS on dark monochrome artwork', () => {
  const darkCover = makeRgbaGrid(
    Array.from({ length: 36 }, () => [28, 30, 34, 255])
  );
  const glow = extractAmbientGlowFromRgba(darkCover);
  assert.ok(glow);
  assert.equal(glow.intensity, 0);
  assert.equal(buildCardGlowStyle(glow), undefined);
  assert.equal(buildCardGlowStyle(null), undefined);
});

test('CardGlowCache maintains LRU eviction order and tracks null fallbacks', () => {
  const cache = new CardGlowCache(16);
  for (let i = 0; i < 16; i++) {
    cache.set(`https://example.com/art-${i}.jpg`, {
      rgb: `${200 + i}, 100, 40`,
      intensity: 0.5,
      r: 200 + i,
      g: 100,
      b: 40,
    });
  }
  assert.equal(cache.size, 16);

  // Promote art-0 before inserting art-16 so art-1 is evicted instead
  assert.ok(cache.get('https://example.com/art-0.jpg'));
  cache.set('https://example.com/art-16.jpg', null);

  assert.equal(cache.size, 16);
  assert.equal(cache.has('https://example.com/art-0.jpg'), true);
  assert.equal(cache.has('https://example.com/art-1.jpg'), false);
  assert.equal(cache.get('https://example.com/art-16.jpg'), null);

  const rgbSnapshot = cache.toRgbMap();
  assert.equal(rgbSnapshot.has('https://example.com/art-0.jpg'), true);
  assert.equal(rgbSnapshot.has('https://example.com/art-16.jpg'), false);
});
