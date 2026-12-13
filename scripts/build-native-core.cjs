const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const sourceUrl = 'https://github.com/S1LOnik/archivetune-core.git';
const root = path.resolve(__dirname, '..');
const { revision } = require('../src/shared/core-manifest.json');
if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error("Invalid core revision");
const checkout = path.join(root, 'native', '.core-build');
const resources = path.join(root, 'native', '.core-resources');
const platforms = {
  'linux-x64': ['x86_64-unknown-linux-gnu', 'libat_napi.so'],
  'linux-arm64': ['aarch64-unknown-linux-gnu', 'libat_napi.so'],
  'darwin-x64': ['x86_64-apple-darwin', 'libat_napi.dylib'],
  'darwin-arm64': ['aarch64-apple-darwin', 'libat_napi.dylib'],
  'win32-x64': ['x86_64-pc-windows-msvc', 'at_napi.dll'],
  'win32-arm64': ['aarch64-pc-windows-msvc', 'at_napi.dll'],
};
const platform = platforms[`${process.platform}-${process.arch}`];
if (!platform) throw new Error(`Unsupported native core platform: ${process.platform} ${process.arch}`);
const [target, library] = platform;
const cargoTarget = path.join(checkout, 'target');
const env = { ...process.env, CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS || '2' };

function run(command, args) {
  execFileSync(command, args, { cwd: checkout, env, stdio: 'inherit' });
}

fs.mkdirSync(checkout, { recursive: true });
run('git', ['init', '--quiet']);
const hasRevision = (() => {
  try {
    execFileSync('git', ['cat-file', '-e', `${revision}^{commit}`], { cwd: checkout, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();
if (!hasRevision) run('git', ['fetch', '--depth=1', sourceUrl, revision]);
run('git', ['checkout', '--quiet', '--detach', revision]);

const linkerOptions = process.platform === 'darwin' ? ['--', '-C', 'link-arg=-Wl,-undefined,dynamic_lookup'] : [];
run('cargo', [
  '+stable', 'rustc', '--locked', '--release', '--lib', '-p', 'at-napi',
  '--target', target, '--target-dir', cargoTarget, ...linkerOptions,
]);

fs.mkdirSync(resources, { recursive: true });
fs.copyFileSync(path.join(cargoTarget, target, 'release', library), path.join(resources, 'at_napi.node'));
fs.copyFileSync(path.join(root, 'native', 'core-license', 'COPYING'), path.join(resources, 'COPYING'));
fs.writeFileSync(path.join(resources, 'SOURCE.txt'), `ArchiveTune Core (GPL-3.0-only)\n${sourceUrl}\nRevision: ${revision}\nTarget: ${target}\n`);
run('git', ['archive', '--format=tar.gz', `--output=${path.join(resources, 'archivetune-core-source.tar.gz')}`, revision]);
fs.writeFileSync(path.join(resources, 'target.json'), JSON.stringify({ platform: process.platform, arch: process.arch, revision }));
