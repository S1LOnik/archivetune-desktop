const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');
const { once } = require('node:events');
const { spawnSync } = require('node:child_process');

const [executable, resources] = process.argv.slice(2);
async function verifyPackagedCore() {
  const addonPath = path.join(resources, 'native', 'at_napi.node');
  const app = path.join(resources, 'app.asar');
  const main = path.join(app, 'dist', 'main');
  const core = require(path.join(main, 'archivetuneCore.js'));
  assert.ok(core.isNativeCoreLoaded());
  const addon = core.loadAtNapi();
  assert.equal(addon, require(addonPath));
  const manifest = require('../src/shared/core-manifest.json');
  assert.equal(core.getCoreVersion(), manifest.crateVersion);
  assert.equal(addon.coreContractVersion(), manifest.contractVersion);
  assert.equal(addon.normalizeTrackTitle(manifest.matching.title), manifest.matching.normalized);
  for (const name of ['auditAudioFile', 'generateSpectrogram', 'generateSpectrogramFromPcm']) {
    assert.equal(typeof addon[name], 'function', name);
  }
  const args = [
    new Float32Array(24_000), 8000, [{ startMs: 200, endMs: 700 }, { startMs: 1200, endMs: 2000 }], 3000,
  ];
  const worker = new Worker(path.join(main, 'lyricsAlignmentWorker.js'), { workerData: args });
  const [alignment] = await once(worker, 'message');
  assert.equal(alignment.engine, 'rust-native');
  assert.ok(Number.isFinite(alignment.result.tempoRatio));
  const queue = core.createQueueCrdt('package-smoke');
  queue.localInsert('track-1', undefined, JSON.stringify({
    id: 'local:track-1', source: 'local', title: 'Smoke track', artist: 'Test', durationMs: 1000,
  }));
  assert.equal(JSON.parse(queue.materializeJson())[0].itemId, 'track-1');
  assert.ok(core.openCacheStore());
  if (process.platform === 'linux') require(path.join(app, 'node_modules', 'mpris-service'));
  const { runAudioDsp } = require(path.join(main, 'audioDspClient.js'));
  const sampleRate = 22050;
  const samples = Float32Array.from({ length: sampleRate }, (_, i) => Math.sin(2 * Math.PI * 440 * i / sampleRate) * 0.25);
  const expected = addon.generateSpectrogramFromPcm(samples, sampleRate, 160, 96, 'Full');
  const report = await runAudioDsp({ kind: 'audit', samples, sampleRate, startSec: 5 });
  assert.deepEqual(report.spectrogram.intensity, Uint8Array.from(expected.pixels));
  assert.equal(report.spectrogram.maxFreqHz, expected.maxFreqHz);
  assert.equal(report.spectrogram.endSec, 6);
  console.log(`Packaged ArchiveTune Core ${core.getCoreVersion()} loaded from ${addonPath}`);
}

if (executable === '--inside') {
  const timeout = setTimeout(() => { throw new Error('Packaged native smoke test timed out'); }, 20_000);
  verifyPackagedCore().then(() => clearTimeout(timeout)).catch((error) => {
    console.error(error);
    process.exit(1);
  });
} else {
  assert.ok(executable, 'Pass the staged Electron executable');
  const binary = path.resolve(executable);
  const resourceDir = path.resolve(path.dirname(binary), process.platform === 'darwin' ? '../Resources' : 'resources');
  for (const file of ['at_napi.node', 'COPYING', 'SOURCE.txt', 'archivetune-core-source.tar.gz']) {
    assert.ok(fs.statSync(path.join(resourceDir, 'native', file)).size > 0, file);
  }
  const { revision } = require('../src/shared/core-manifest.json');
  assert.ok(fs.readFileSync(path.join(resourceDir, 'native', 'SOURCE.txt'), 'utf8').includes(revision));
  const spotifyBinary = process.platform === 'win32' ? 'archivetune-spotify.exe' : 'archivetune-spotify';
  const spotify = spawnSync(path.join(resourceDir, 'spotify-native', spotifyBinary), [], {
    input: '{"requestId":1,"warmup":true,"token":""}\n', encoding: 'utf8', timeout: 5000,
  });
  if (spotify.error) throw spotify.error;
  assert.equal(spotify.status, 0, 'Packaged Spotify engine did not exit cleanly');
  assert.deepEqual(JSON.parse(spotify.stdout), { requestId: 1, protocol: 1, ok: false, code: 'SignIn' });
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ARCHIVETUNE_DISABLE_NATIVE_CORE;
  const result = spawnSync(binary, [__filename, '--inside', resourceDir], { env, stdio: 'inherit', timeout: 30_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Packaged native smoke test failed');
}
