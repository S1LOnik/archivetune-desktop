import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { AdaptiveQuality, targetTier, allowAutoUpgrade, probeStream } = require('../dist/main/adaptiveQuality');
const { LanMirror } = require('../dist/main/lanMirror');
const { mirrorOrigin, streamDefaults } = require('../dist/shared/streamPolicy');
const { saveResolvedAudio } = require('../dist/main/downloadRouting');
const { nudge, formatLrc } = require('../dist/shared/lrcEditor');
const { editedRecord, LyricsArchive, mirrorRecord } = require('../dist/main/lyricsArchive');

test('throughput and first-byte latency use separate EWMAs, stale measurements expire', () => {
  const meter = new AdaptiveQuality();
  meter.sample(125000, 100, 50, 0);
  assert.equal(meter.mbps, 10);
  meter.sample(125000, 500, 100, 1);
  assert.equal(meter.mbps, 6.8);
  assert.equal(meter.rtt, 70);
  meter.sample(0, 0, 5, 2);
  assert.equal(meter.mbps, 6.8);
  meter.sample(125000, 1000, 50, 100000);
  assert.equal(meter.mbps, 1);
});

test('tier changes require consecutive samples and cooldown in both directions', () => {
  const meter = new AdaptiveQuality();
  const sample = (mbps, time) => meter.sample(mbps * 125000, 1000, 20, time);
  sample(12, 0);
  sample(0, 1);
  sample(20, 2);
  assert.equal(meter.current(2), 'high');
  sample(20, 3);
  assert.equal(meter.current(3), 'hires');
  for (let i = 1; i < 10; i++) sample(.1, i * 1000);
  assert.equal(meter.current(9000), 'hires');
  sample(.1, 31000);
  assert.equal(meter.current(31000), 'saver');
  sample(8, 62000);
  sample(8, 63000);
  assert.equal(meter.current(63000), 'cd');
  assert.equal(meter.current(160000), 'high');
  assert.equal(meter.status(160000).mbps, null);
  sample(12, 160001);
  assert.equal(meter.current(160001), 'high');
});

test('high latency caps quality and slow connections defer automatic Hi-Res only', () => {
  assert.deepEqual([20, 350, 600, 1000].map(rtt => targetTier(30, rtt)), ['hires', 'cd', 'high', 'saver']);
  for (const tier of ['cd', 'high', 'saver']) {
    assert.equal(allowAutoUpgrade(tier), false);
    assert.equal(allowAutoUpgrade(tier, true), true);
  }
  assert.equal(allowAutoUpgrade('hires'), true);
});

test('range probe records actual bytes and response latency', async t => {
  t.mock.method(globalThis, 'fetch', async (_, options) => {
    assert.equal(options.headers.Range, 'bytes=0-98303');
    return new Response(new Uint8Array(98304), { status: 206 });
  });
  const meter = new AdaptiveQuality();
  await probeStream('https://example.test/music', meter);
  assert.ok(meter.mbps > 0 && meter.rtt >= 0);
});

const track = { id: 'youtube:abcdefghijk', title: 'Song', artist: 'Artist', duration: 100 };
const lines = [{ time: .05, text: 'Start', words: [{ text: 'Start', startTime: .05, endTime: .6 }] },
  { time: 61.123, text: 'End' }];

test('global and individual nudges clamp at zero and move words without changing the source', () => {
  const moved = nudge(nudge(lines, -100), 100, 0);
  assert.equal(moved[0].words[0].startTime, .1);
  assert.equal(lines[0].time, .05);
  assert.equal(formatLrc(moved), '[00:00.100]Start\n[01:01.023]End\n');
  assert.throws(() => editedRecord(track, [...lines].reverse()), /line 2/);
});

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'at-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('editor persists overrides after reload and exports canonical JSONL with words', async t => {
  const dir = temporary(t);
  const file = join(dir, 'archive.jsonl');
  const db = new LyricsArchive(file);
  db.saveEdit(editedRecord(track, lines));
  db.saveEdit(editedRecord(track, nudge(lines, 100)));
  const restored = new LyricsArchive(file, () => assert.fail('unexpected WAN lookup'));
  const record = await restored.lookup(track, 'owner/repo');
  assert.equal(restored.lookupLocal({ ...track, id: 'youtube:otherSong11' }), undefined);
  assert.equal(record.syncedLyrics, formatLrc(nudge(lines, 100)));
  const snippet = JSON.stringify(record.pipeline) + '\n';
  assert.deepEqual(record.pipeline.track.keys, ['yt:abcdefghijk']);
  assert.equal(mirrorRecord(track, snippet).pipeline.words[0].start_ms, 150);
  assert.equal(mirrorRecord({ ...track, title: 'Other', id: 'other' }, snippet), undefined);
});

async function serve(t, handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  return { ...streamDefaults, mirrorEnabled: true, mirrorUrl: 'http://127.0.0.1:' + server.address().port };
}

test('mirror confines paths to private origins and hashes opaque track IDs for FLAC and lyrics', async t => {
  for (const url of ['https://example.com', 'http://127.0.0.1/../', 'file:///etc', 'http://10.0.0.1@8.8.8.8', 'http://172.32.0.1'])
    assert.equal(mirrorOrigin(url), undefined);
  const files = new Map();
  const settings = await serve(t, async (req, res) => {
    if (req.method === 'PUT') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      files.set(req.url, Buffer.concat(chunks).toString());
    }
    res.end(files.get(req.url));
  });
  const mirror = new LanMirror(settings);
  const id = '../../music?x=#';
  const file = join(temporary(t), 'song.flac');
  writeFileSync(file, 'fLaC-test');
  assert.ok(await mirror.uploadAudio(id, file));
  assert.ok(await mirror.uploadLyrics('record', id));
  assert.ok(await mirror.uploadLyrics('snapshot'));
  assert.equal(files.get('/lyrics/archive.jsonl'), 'snapshot');
  assert.match(await mirror.audio(id), /\/audio\/[a-f0-9]{64}\.flac$/);
  assert.equal(await mirror.lyrics(id), 'record');
  assert.match([...files.keys()][1], /^\/lyrics\/[a-f0-9]{64}\.jsonl$/);
});

test('disabled, timed out, redirected and malformed mirror responses fall through', async t => {
  const settings = await serve(t, () => {});
  assert.equal(await new LanMirror(streamDefaults).audio('song'), undefined);
  const mirror = new LanMirror(settings, 40);
  assert.equal(await mirror.audio('song'), undefined);
  assert.equal(await mirror.lyrics('song'), undefined);
  const bad = await serve(t, (req, res) => {
    if (req.url.startsWith('/lyrics')) res.writeHead(302, { Location: '/audio/other' });
    res.end('html');
  });
  assert.equal(await new LanMirror(bad).audio('song'), undefined);
  assert.equal(await new LanMirror(bad).lyrics('song'), undefined);
  const result = await saveResolvedAudio(async excluded => excluded.includes('local')
    ? { streamUrl: 'wan', actualSource: 'youtube' } : { streamUrl: 'lan', actualSource: 'local' },
  async url => { if (url === 'lan') throw Error('offline'); return url; });
  assert.equal(result, 'wan');
});
