import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  normalizeRealIndex,
  createRafSelectionTracker,
  normalizeWheelDelta,
  resolveWheelGlideSpeed,
  stepWheelGlide,
} = require('../dist/shared/featuredCarouselScroll.js');

function createMockScheduler() {
  let nextId = 1;
  const callbacks = new Map();
  return {
    scheduler: {
      requestFrame(cb) {
        const id = nextId++;
        callbacks.set(id, cb);
        return id;
      },
      cancelFrame(id) {
        callbacks.delete(id);
      },
    },
    pendingCount() {
      return callbacks.size;
    },
    flushNext() {
      const first = callbacks.entries().next();
      if (first.done) return false;
      const [id, cb] = first.value;
      callbacks.delete(id);
      cb();
      return true;
    },
  };
}

test('normalizeRealIndex wraps positive and negative virtual indices modulo count', () => {
  assert.equal(normalizeRealIndex(0, 22), 0);
  assert.equal(normalizeRealIndex(22, 22), 0);
  assert.equal(normalizeRealIndex(25, 22), 3);
  assert.equal(normalizeRealIndex(-1, 22), 21);
  assert.equal(normalizeRealIndex(5, 0), 0);
});

test('createRafSelectionTracker batches rapid scroll updates per frame and skips unchanged indices', () => {
  const mock = createMockScheduler();
  const updates = [];
  const tracker = createRafSelectionTracker((realIndex, virtualIndex) => {
    updates.push([realIndex, virtualIndex]);
  }, mock.scheduler);

  // Rapid wheel/scroll calls inside the same animation frame coalesce into one commit
  tracker.schedule(24, 22);
  tracker.schedule(25, 22);
  tracker.schedule(26, 22);
  assert.equal(mock.pendingCount(), 1);
  assert.equal(updates.length, 0);

  mock.flushNext();
  assert.deepEqual(updates, [[4, 26]]);

  // Scheduling the exact same virtual index triggers no redundant React state update
  tracker.schedule(26, 22);
  mock.flushNext();
  assert.deepEqual(updates, [[4, 26]]);

  // syncNow cancels pending frame and flushes immediately only when index changed
  tracker.schedule(27, 22);
  assert.equal(mock.pendingCount(), 1);
  tracker.syncNow(28, 22);
  assert.equal(mock.pendingCount(), 0);
  assert.deepEqual(updates, [
    [4, 26],
    [6, 28],
  ]);

  // dispose cancels any pending update safely
  tracker.schedule(29, 22);
  assert.equal(mock.pendingCount(), 1);
  tracker.dispose();
  assert.equal(mock.pendingCount(), 0);
  assert.deepEqual(updates, [
    [4, 26],
    [6, 28],
  ]);
});

test('normalizeWheelDelta scales pixel, line, and page wheel modes along dominant axis', () => {
  assert.equal(normalizeWheelDelta(0, 120, 0, 800), 120);
  assert.equal(normalizeWheelDelta(-45, 10, 0, 800), -45);
  assert.equal(normalizeWheelDelta(0, 3, 1, 800), 48);
  assert.equal(normalizeWheelDelta(0, 1, 2, 720), 720);
});

test('resolveWheelGlideSpeed adapts between coarse mouse notches and fine trackpad streams', () => {
  const coarseMouse = resolveWheelGlideSpeed(0, 0, 120, 110);
  const fineTrackpad = resolveWheelGlideSpeed(12, 0, 12, 16);
  assert.ok(coarseMouse < fineTrackpad, `expected mouse speed (${coarseMouse}) < trackpad (${fineTrackpad})`);
});

test('stepWheelGlide converges monotonically without overshooting', () => {
  let pos = 1000;
  const target = 1120;
  let steps = 0;
  while (steps < 60) {
    const result = stepWheelGlide(pos, target, 16.667, 20);
    assert.ok(result.position >= pos, 'must advance monotonically toward target');
    assert.ok(result.position <= target, 'must not overshoot target');
    pos = result.position;
    steps++;
    if (result.settled) break;
  }
  assert.equal(pos, target);
  assert.ok(steps > 1 && steps < 40, `settled cleanly in ${steps} frames`);
});
