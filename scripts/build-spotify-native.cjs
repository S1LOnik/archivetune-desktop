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
fs.copyFileSync(path.join(target, 'release', executable), destination);
if (process.platform !== 'win32') fs.chmodSync(destination, 0o755);
