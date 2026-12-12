import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, stat, writeFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { buildCheckoutUpdate, findInstalledTarball, installAppImage, installTarball } =
  require('../dist/main/desktopUpdateInstall.js');
const { compareVersions, parseDesktopRelease, selectLinuxAsset } = require('../dist/main/desktopReleases.js');
const {
  DESKTOP_REPOSITORY_URL, DESKTOP_RELEASES_URL, DESKTOP_ISSUES_URL, DESKTOP_LATEST_RELEASE_API,
} = require('../dist/shared/desktopUpdater.js');

test('compares SemVer numerically and ignores build metadata', () => {
  assert.equal(compareVersions('v16.6.10', '16.6.9'), 1);
  assert.equal(compareVersions('16.6.10', '16.6.11'), -1);
  assert.equal(compareVersions('16.6.11+linux.1', 'v16.6.11+linux.2'), 0);
  assert.equal(compareVersions('9007199254740993.0.0', '9007199254740992.0.0'), 1);
});

test('applies SemVer prerelease precedence and rejects invalid versions', () => {
  const versions = ['alpha', 'alpha.1', 'alpha.beta', 'beta', 'beta.2', 'beta.11', 'rc.1']
    .map(suffix => '1.0.0-' + suffix).concat('1.0.0');
  for (let index = 1; index < versions.length; index++) {
    assert.equal(compareVersions(versions[index - 1], versions[index]), -1);
    assert.equal(compareVersions(versions[index], versions[index - 1]), 1);
  }
  for (const invalid of ['latest', '01.0.0', '1.0.0-01', '1.0', '1.0.0\n']) {
    assert.throws(() => compareVersions(invalid, '1.0.0'), /Invalid SemVer/);
  }
});

const release = { tag_name: 'v16.6.12', draft: false, prerelease: false };
const appImage = 'ArchiveTune-16.6.12-linux-x64.AppImage';
const tarball = 'ArchiveTune-16.6.12-linux-x64.tar.gz';
const asset = name => ({
  name,
  browser_download_url: `${DESKTOP_RELEASES_URL}/download/v16.6.12/${name}`,
  size: 12_345,
  state: 'uploaded',
  digest: 'sha256:' + 'b'.repeat(64),
});

test('parses release notes and picks trusted assets for the requested Linux format and architecture', () => {
  const notes = '## Changes\n\n- Updated playback';
  const parsed = parseDesktopRelease({
    ...release, name: 'Desktop 16.6.12', body: notes, html_url: 'https://example.com/',
    assets: [
      { ...asset(appImage), browser_download_url: `https://example.com/${appImage}` },
      asset(appImage),
      asset(tarball),
      { ...asset('ArchiveTune-16.6.12-linux-arm64.AppImage'), state: 'open' },
    ],
  });
  assert.equal(parsed.version, '16.6.12');
  assert.equal(parsed.title, 'Desktop 16.6.12');
  assert.equal(parsed.notes, notes);
  assert.equal(parsed.url, DESKTOP_RELEASES_URL + '/tag/v16.6.12');
  assert.equal(parsed.assets.length, 2);
  assert.equal(selectLinuxAsset(parsed, 'x64', 'AppImage').url, asset(appImage).browser_download_url);
  assert.equal(selectLinuxAsset(parsed, 'x64', 'tar.gz').digest, asset(tarball).digest);
  assert.equal(selectLinuxAsset(parsed, 'arm64', 'AppImage'), undefined);
});

test('handles releases with no assets and rejects drafts and prereleases', () => {
  assert.deepEqual(parseDesktopRelease(release), {
    version: '16.6.12', tag: 'v16.6.12', title: 'v16.6.12', notes: '',
    url: DESKTOP_RELEASES_URL + '/tag/v16.6.12', assets: [],
  });
  assert.throws(() => parseDesktopRelease({ ...release, draft: true }), /published stable/);
  assert.throws(() => parseDesktopRelease({ ...release, prerelease: true }), /published stable/);
  assert.throws(() => parseDesktopRelease({ ...release, tag_name: 'v16.6.12-rc.1' }), /prerelease/);
});

test('release API, issue tracker and package metadata point to ArchiveTune Desktop', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const github = 'https://github.com/S1LOnik/archivetune-desktop';
  assert.equal(DESKTOP_REPOSITORY_URL, github);
  assert.equal(DESKTOP_RELEASES_URL, github + '/releases');
  assert.equal(DESKTOP_ISSUES_URL, github + '/issues');
  assert.equal(DESKTOP_LATEST_RELEASE_API, 'https://api.github.com/repos/S1LOnik/archivetune-desktop/releases/latest');
  assert.equal(manifest.repository.url, 'git+' + github + '.git');
  assert.equal(manifest.bugs.url, DESKTOP_ISSUES_URL);
  assert.equal(manifest.homepage, DESKTOP_REPOSITORY_URL);
});

test('refuses a dirty checkout before fetching the release', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'archivetune-checkout-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  execFileSync('git', ['init', '--quiet', root]);
  const localFile = path.join(root, 'untracked.txt');
  await writeFile(localFile, 'local work');
  await assert.rejects(buildCheckoutUpdate(root, parseDesktopRelease(release), () => {}),
    /uncommitted local changes/);
  assert.equal(await readFile(localFile, 'utf8'), 'local work');
});

function mockDownload(t, name, bytes) {
  const details = {
    ...asset(name), url: asset(name).browser_download_url, size: bytes.length,
    digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
  };
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.headers['User-Agent'], 'ArchiveTune test');
    const response = new Response(bytes);
    Object.defineProperty(response, 'url', { value: 'https://release-assets.githubusercontent.com/asset' });
    return response;
  });
  return details;
}

test('replaces an AppImage only after verifying the download', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'archivetune-image-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const image = path.join(root, 'ArchiveTune.AppImage');
  await writeFile(image, 'original', { mode: 0o755 });
  const originalMode = (await stat(image)).mode & 0o777;
  const details = mockDownload(t, appImage, Buffer.from('new AppImage'));
  await assert.rejects(
    installAppImage(image, { ...details, digest: 'sha256:' + '0'.repeat(64) }, 'ArchiveTune test', () => {}),
    /checksum does not match/,
  );
  assert.equal(await readFile(image, 'utf8'), 'original');
  const progress = [];
  assert.equal(await installAppImage(image, details, 'ArchiveTune test', (_message, value) => progress.push(value)), image);
  assert.equal(await readFile(image, 'utf8'), 'new AppImage');
  assert.equal((await stat(image)).mode & 0o777, originalMode);
  assert.ok(progress.includes(100));
});

test('stages a Linux tarball and finds it on subsequent starts from the old version', { skip: process.platform !== 'linux' }, async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'archivetune-tar-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const bundle = path.join(root, 'bundle');
  await mkdir(bundle);
  await writeFile(path.join(bundle, 'archivetune-desktop'), 'new executable', { mode: 0o755 });
  const archive = path.join(root, 'test.tar.gz');
  execFileSync('tar', ['-czf', archive, '-C', root, 'bundle']);
  const details = mockDownload(t, tarball, await readFile(archive));
  const executable = await installTarball(root, '16.6.12', details, 'ArchiveTune test', () => {});
  assert.equal(await readFile(executable, 'utf8'), 'new executable');
  assert.equal(await findInstalledTarball(root, '16.6.11'), executable);
  assert.equal(await findInstalledTarball(root, '16.6.12'), undefined);
  await rm(executable);
  assert.equal(await findInstalledTarball(root, '16.6.11'), undefined);
});
