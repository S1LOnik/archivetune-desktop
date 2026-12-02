import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSearchRequests } from '../src/main/search-requests';

test('superseding a search aborts its work and discards results from a backend that ignores abort', async () => {
  const pending = new Map<string, { signal: AbortSignal; finish: (results: string[]) => void }>();
  const search = createSearchRequests<string>((query, signal) =>
    new Promise((finish) => pending.set(query, { signal, finish })));
  const old = search.run('old', 1);
  const newer = search.run('new', 2);
  assert.equal(pending.get('old')!.signal.aborted, true);
  search.cancel(1);
  assert.equal(pending.get('new')!.signal.aborted, false);
  pending.get('new')!.finish(['New result']);
  assert.deepEqual(await newer, { ok: true, data: ['New result'] });
  pending.get('old')!.finish(['Stale result']);
  assert.deepEqual(await old, { ok: true, data: [] });
});

test('window cleanup aborts active searches and failures remain distinct from empty results', async () => {
  const search = createSearchRequests<string>((query, signal) => {
    if (query === 'offline') return Promise.reject(new Error('offline'));
    if (query === 'empty') return Promise.resolve([]);
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  const running = search.run('running', 1);
  search.cancel();
  assert.deepEqual(await running, { ok: true, data: [] });
  assert.deepEqual(await search.run('offline', 2), { ok: false });
  assert.deepEqual(await search.run('empty', 3), { ok: true, data: [] });
});
