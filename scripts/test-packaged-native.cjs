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
  assert.equal(core.loadAtNapi(), require(addonPath));
  assert.match(core.getCoreVersion(), /^\d+\.\d+\.\d+/);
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
  const report = await runAudioDsp({ kind: 'audit', samples: new Float32Array(22050), sampleRate: 22050, startSec: 0 });
  assert.ok(report.spectrogram.intensity.length > 0);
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
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  delete env.ARCHIVETUNE_DISABLE_NATIVE_CORE;
  const result = spawnSync(binary, [__filename, '--inside', resourceDir], { env, stdio: 'inherit', timeout: 30_000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Packaged native smoke test failed');
}
