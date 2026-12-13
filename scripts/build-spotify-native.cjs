const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const nativeDir = path.resolve(__dirname, '../native');
const crate = path.join(nativeDir, 'spotify');
const target = path.join(crate, 'target');
const result = spawnSync('cargo', [
  '+stable', 'build', '--locked', '--release', '--manifest-path', path.join(crate, 'Cargo.toml'),
  '--target-dir', target,
], { stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const resources = path.join(nativeDir, '.spotify-resources');
const executable = process.platform === 'win32' ? 'archivetune-spotify.exe' : 'archivetune-spotify';
fs.mkdirSync(resources, { recursive: true });
const destination = path.join(resources, executable);
// A running Linux desktop may still be executing the previous bridge.
const staging = destination + '.' + process.pid + '.tmp';
try {
  fs.copyFileSync(path.join(target, 'release', executable), staging);
  if (process.platform !== 'win32') fs.chmodSync(staging, 0o755);
  fs.renameSync(staging, destination);
} finally {
  fs.rmSync(staging, { force: true });
}
