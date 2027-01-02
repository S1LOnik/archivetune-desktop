import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
const require = createRequire(import.meta.url);
const { readLevels, normalizationFilter, AutoMixPlanner, sampleRamps } = require('../dist/main/automix.js');
const { previewTripPack } = require('../dist/main/tripPack.js');
const { PlaybackCache } = require('../dist/main/playbackCache.js');
const { RoomClock, driftCorrection } = require('../dist/main/roomClock.js');

test('R128 album gain preserves track differences, observes true peak and bypass', () => {
  const levels = readLevels({ native: { vorbis: [{ id: 'R128_ALBUM_GAIN', value: '-512' },
    { id: 'R128_ALBUM_TRUE_PEAK', value: '-2.5 dBTP' }] }, common: { replaygain_track_gain: { dB: -7 } } });
  assert.equal(levels.album.lufs, -21);
  assert.equal(normalizationFilter(levels), 'lavfi=[volume=1.5dB]');
  assert.equal(normalizationFilter({ ...levels, track: { lufs: -13 } }), normalizationFilter(levels));
  assert.equal(normalizationFilter(levels, true), '');
  assert.equal(normalizationFilter({ track: { lufs: -16, truePeakDb: -2 } }), 'lavfi=[volume=-2dB]');
});

test('ReplayGain uses a static gain and guards sample-only peaks', () => {
  const af = normalizationFilter({ track: { replayGainDb: 5, samplePeak: 1 } });
  assert.match(af, /volume=-1dB.*alimiter/);
  assert.doesNotMatch(af, /dynaudnorm/);
  assert.equal(normalizationFilter(), '');
  assert.match(normalizationFilter(undefined, { dynamicNormalization: true }), /dynaudnorm/);
  assert.equal(normalizationFilter({ album: { lufs: -21 }, track: { lufs: -14, truePeakDb: -10 } }, { mode: 'track', targetLoudnessLufs: -16 }), 'lavfi=[volume=-2dB]');
  assert.equal(normalizationFilter({ album: { lufs: -21, truePeakDb: -10 }, track: { lufs: -14 } }, { mode: 'album', targetLoudnessLufs: -16, preampDb: 1.5 }), 'lavfi=[volume=6.5dB]');
  assert.match(normalizationFilter({ track: { lufs: -14 } }, { mode: 'track', targetLoudnessLufs: -16 }), /volume=-2dB.*alimiter/);
  assert.equal(normalizationFilter({ track: { lufs: -14 } }, { mode: 'off' }), '');
  assert.match(normalizationFilter(undefined, { fallbackGainDb: -3 }), /volume=-3dB/);
});

test('gapless preserves the complete outgoing tail and the incoming lead-in', () => {
  const plan = AutoMixPlanner.plan({ gaplessAlbum: true, outDurationMs: 4567.25, fallbackFadeMs: 3000, next: { onsetMs: 240 } });
  assert.equal(plan.transitionStartMs, 4567.25);
  assert.equal(plan.incomingCueMs, 0);
  assert.equal(plan.fadeMs, 0);
});

test('paired ramps use the same sample clock, accounting for incoming tempo', () => {
  const ramps = sampleRamps(1, 0.125, 500, 1.1);
  assert.match(ramps.outgoing, /ss=48000:ns=24000/);
  assert.match(ramps.incoming, /ss=6000:ns=26400/);
  assert.equal(ramps.endSec, 1.5);
});

test('rendered PCM envelopes have equal power across the overlap', t => {
  const { incoming, outgoing } = sampleRamps(0, 0, 100);
  const render = filter => {
    const result = spawnSync('ffmpeg', ['-loglevel','error','-f','lavfi','-i','aevalsrc=1:s=48000:d=0.1',
      '-af',filter.slice(7, -1),'-f','f32le','-']);
    if (result.error?.code === 'ENOENT') return null;
    assert.equal(result.status, 0, String(result.stderr));
    return result.stdout;
  };
  const a = render(incoming), b = render(outgoing);
  if (!a) return t.skip('ffmpeg unavailable');
  assert.equal(a.length, 4800 * 4);
  for (let i = 0; i < a.length; i += 4) assert.ok(Math.abs(a.readFloatLE(i)**2 + b.readFloatLE(i)**2 - 1) < 0.00001);
});

test('45 minute / 500 MiB preview is deterministic, respects ownership and reuses finished copies', () => {
  const mib = 1024 ** 2;
  const tracks = ['c','b','a','d','e'].map(id => ({ id, duration: 900, bytes: 250*mib }));
  tracks[1].bytes *= 3;
  const request = { tracks, targetMinutes: 45, byteCap: 500*mib };
  const copies = new Map([['a',{ kind:'manual', bytes:900*mib }],['c',{ kind:'temporary', bytes:250*mib }]]);
  const first = previewTripPack(request, copies);
  assert.equal(first.minutes,45);
  assert.equal(first.readyMinutes,30);
  assert.equal(first.bytes,500*mib);
  assert.deepEqual(first.rows.map(row => row.reason), ['manual','byte-cap','temporary','download','target-reached']);
  assert.deepEqual(previewTripPack({ ...request, tracks: tracks.reverse() }, copies), first);
  copies.set('d', { kind:'temporary', bytes:250*mib });
  assert.deepEqual(previewTripPack(request,copies).downloads, []);
});

test('trip preview explains exclusions, missing sizes and quality mismatches', () => {
  const tracks = [{id:'a',excluded:true},{id:'b',duration:1},{id:'c',duration:1,quality:'FLAC'}];
  const copies = new Map([['c',{kind:'temporary',bytes:5,quality:'MP3'}]]);
  assert.deepEqual(previewTripPack({tracks,targetMinutes:1,byteCap:10},copies).rows.map(r=>r.reason),
    ['excluded','unknown-size','quality-mismatch']);
});

test('LRU keeps the oldest pinned mix through a quota drop and clear', async () => {
  const entries = ['a','b','c'].map((id,savedAt)=>({ track:{id}, bytes:10, savedAt }));
  const library = { list:()=>[...entries], remove:id=>entries.splice(entries.findIndex(e=>e.track.id===id),1) };
  let limit = 20;
  const cache = new PlaybackCache(library,()=>limit,()=>new Set(['a']));
  cache.enforceLimit();
  assert.deepEqual(cache.list().map(e=>e.track.id),['a','c']);
  limit = 0;
  await cache.clear();
  assert.deepEqual(entries.map(e=>e.track.id),['a']);
});

test('room play-at uses host time, absorbs jitter and projects late joins', () => {
  const clock = new RoomClock();
  clock.observe(100,1155,110);
  assert.equal(clock.observe(100,1500,500),false);
  assert.equal(clock.offset,1050);
  const state = { updatedAtMs:1150,positionSec:5,isPlaying:true,playAtMs:1750 };
  assert.deepEqual(clock.schedule(120,state),{at:700,position:5.6});
  assert.equal(clock.schedule(1000,state).position,6.38);
  assert.equal(clock.schedule(1000,{...state,isPlaying:false}).position,5);
});

test('30 simulated LAN minutes with loss, skew and reconnect stay within 20ms p95', () => {
  let clock = new RoomClock(), drift = 0.015;
  const errors = [];
  for (let i=0;i<1800;i++) {
    if (i===900) clock = new RoomClock();
    drift += 0.00018;
    errors.push(Math.abs(drift));
    if (i%9===0) continue;
    const time = i*1000, offset = 1234 + i*0.18;
    if (!clock.observe(time,time+offset+3,time+6+i%7)) continue;
    const correction = driftCorrection(drift + (clock.offset-offset)/1000);
    assert.ok(Math.abs(correction.rate-1) <= 0.02001);
    drift -= correction.rate-1;
  }
  assert.ok(errors.sort((a,b)=>a-b)[1710] < 0.02);
  assert.equal(driftCorrection(-0.5).seek,true);
});

test('mpv gapless output preserves every stereo frame across split WAV and FLAC', async t => {
  const { mkdtempSync, rmSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  for (const tool of ['mpv', 'ffmpeg']) {
    if (spawnSync(tool, ['-version']).error?.code === 'ENOENT') return t.skip(tool + ' unavailable');
  }
  const cwd = mkdtempSync(join(tmpdir(), 'wave23-gapless-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const pcm = Buffer.alloc(48000 * 4);
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(Math.round(18000 * Math.sin(i / 37)), i);
  const split = 23107 * 4;
  for (const ext of ['wav', 'flac']) {
    const files = ['first.' + ext, 'second.' + ext];
    for (const [i, input] of [pcm.subarray(0, split), pcm.subarray(split)].entries()) {
      const result = spawnSync('ffmpeg', ['-v', 'error', '-f', 's16le', '-ar', '48000', '-ac', '2',
        '-i', 'pipe:0', files[i]], { cwd, input });
      assert.equal(result.status, 0, String(result.stderr));
    }
    const result = spawnSync('mpv', ['--no-config', '--ao=pcm', '--ao-pcm-file=' + join(cwd, ext + '.raw'),
      '--ao-pcm-waveheader=no', '--no-video', '--gapless-audio=yes', '--prefetch-playlist=yes',
      '--audio-format=s16', ...files.map(file => join(cwd, file))], { cwd, timeout: 10000 });
    assert.equal(result.status, 0, String(result.stdout));
    const actual = readFileSync(join(cwd, ext + '.raw'));
    assert.equal(actual.length, pcm.length, ext);
    assert.ok(actual.equals(pcm), ext + ' seam differs from original PCM');
  }
});
