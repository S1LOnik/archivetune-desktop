import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheLiveCategories } from '../src/main/live-category-cache';

test('category refreshes coalesce and stale results remain available offline', async () => {
  let fetches = 0;
  let online = true;
  const get = cacheLiveCategories(async (category) => {
    fetches++;
    return online ? [category] : [];
  });
  const first = get('trending');
  assert.strictEqual(get('trending', true), first);
  assert.deepEqual(await first, ['trending']);
  assert.deepEqual(await get('trending'), ['trending']);
  assert.equal(fetches, 1);
  online = false;
  assert.deepEqual(await get('trending', true), ['trending']);
  assert.equal(fetches, 2);
});

test('least-recently-used entries are evicted at capacity', async () => {
  const calls: string[] = [];
  const get = cacheLiveCategories(async (category) => { calls.push(category); return [category]; }, 60000, 2);
  await get('a');
  await get('b');
  await get('a');
  await get('c');
  await get('b');
  assert.deepEqual(calls, ['a', 'b', 'c', 'b']);
});

test('failed refreshes keep expired data available and allow another refresh', async () => {
  let calls = 0;
  const get = cacheLiveCategories(async () => {
    calls++;
    if (calls === 2) throw new Error('offline');
    return [calls];
  }, 0);
  assert.deepEqual(await get('trending'), [1]);
  assert.deepEqual(await get('trending'), [1]);
  assert.deepEqual(await get('trending'), [3]);
});

test('a category without cached data surfaces an outage and can recover', async () => {
  let online = false;
  const get = cacheLiveCategories(async (category) => {
    if (!online) throw new Error('offline');
    return [category];
  });
  await assert.rejects(get('trending'), /offline/);
  online = true;
  assert.deepEqual(await get('trending'), ['trending']);
});
