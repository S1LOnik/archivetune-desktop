import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { access, chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { DESKTOP_REPOSITORY_URL } from '../shared/desktopUpdater';
import { compareVersions, type DesktopRelease, type ReleaseAsset } from './desktopReleases';

type ReportProgress = (message: string, progress?: number) => void;

const run = promisify(execFile);

export async function buildCheckoutUpdate(root: string, release: DesktopRelease, report: ReportProgress) {
  const git = async (...args: string[]) => (await run('git', args, {
    cwd: root,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 120_000,
    windowsHide: true,
  })).stdout.trim();

  const requireCleanCheckout = async () => {
    if (await git('status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none')) {
      throw new Error('The Git working tree has uncommitted local changes. Please commit or stash them before updating.');
    }
  };

  report('Checking Git working tree…');
  await requireCleanCheckout();
  const head = await git('rev-parse', 'HEAD');
  const ref = `refs/archivetune-updater/${randomUUID()}`;
  try {
    report(`Fetching tag ${release.tag} from GitHub…`);
    await git('fetch', '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head',
      `${DESKTOP_REPOSITORY_URL}.git`, `refs/tags/${release.tag}:${ref}`);
    const target = await git('rev-parse', `${ref}^{commit}`);
    const pkg = JSON.parse(await git('show', `${target}:package.json`));
    if (pkg.name !== 'archivetune-desktop' || pkg.version !== release.version) {
      throw new Error('App version in Git tag does not match the release version.');
    }
    if (await git('merge-base', head, target) !== head) {
      throw new Error('Current branch has diverged from the Git release. Switch to a clean fast-forwardable branch.');
    }
    await requireCleanCheckout();
    if (await git('rev-parse', 'HEAD') !== head) throw new Error('The Git working tree changed during fetch.');
    report('Updating Git working tree…');
    await git('merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', target);

    const npm = async (...args: string[]) => {
      // Windows npm is a batch file. These arguments are fixed by the updater.
      const windows = process.platform === 'win32';
      await run(windows ? 'npm.cmd' : 'npm', args, {
        cwd: root,
        shell: windows,
        windowsHide: true,
        timeout: 20 * 60_000,
        maxBuffer: 8 * 1024 * 1024,
      });
    };
    report('Installing dependencies…');
    await npm('ci', '--include=dev');
    report('Building ArchiveTune Desktop…');
    await npm('run', 'build');
  } finally {
    await git('update-ref', '-d', ref).catch(error => console.warn('Could not remove temporary updater ref:', error));
  }
}

async function downloadAsset(asset: ReleaseAsset, destination: string, userAgent: string, report: ReportProgress) {
  const response = await fetch(asset.url, {
    headers: { 'User-Agent': userAgent },
    signal: AbortSignal.timeout(10 * 60_000),
  });
  const responseUrl = new URL(response.url);
  const githubHosts = ['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'];
  if (!response.ok || !response.body || responseUrl.protocol !== 'https:' || !githubHosts.includes(responseUrl.hostname)) {
    await response.body?.cancel();
    throw new Error(`Failed to download release asset (HTTP ${response.status}).`);
  }

  const hash = createHash('sha256');
  let received = 0;
  let lastPercent = -1;
  const monitor = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > asset.size) {
        callback(new Error('Downloaded file size exceeds the size reported by the release.'));
        return;
      }
      hash.update(chunk);
      const percent = Math.floor(received * 100 / asset.size);
      if (percent !== lastPercent) {
        lastPercent = percent;
        report(`Downloading ${asset.name}…`, percent);
      }
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body as ReadableStream<Uint8Array>), monitor, createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
  if (received !== asset.size) throw new Error('Downloaded release file is incomplete.');
  if (asset.digest && `sha256:${hash.digest('hex')}` !== asset.digest.toLowerCase()) {
    throw new Error('Downloaded file checksum does not match GitHub metadata.');
  }
}

export async function installAppImage(image: string, asset: ReleaseAsset, userAgent: string, report: ReportProgress) {
  const original = await lstat(image);
  if (!original.isFile()) throw new Error('Running AppImage file cannot be replaced.');
  const staging = await mkdtemp(path.join(path.dirname(image), '.archivetune-update-'));
  const downloaded = path.join(staging, asset.name);
  try {
    await downloadAsset(asset, downloaded, userAgent, report);
    report('Replacing AppImage…');
    await chmod(downloaded, original.mode & 0o777);
    await rename(downloaded, image);
    return image;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(console.warn);
  }
}

export async function findInstalledTarball(userData: string, currentVersion: string) {
  const updatesDir = path.join(userData, 'updates');
  try {
    const { version, executable } = JSON.parse(await readFile(path.join(updatesDir, 'tarball.json'), 'utf8'));
    if (typeof version !== 'string' || typeof executable !== 'string' || compareVersions(version, currentVersion) <= 0) return;
    const target = await realpath(path.resolve(updatesDir, executable));
    const relative = path.relative(await realpath(updatesDir), target);
    if (!/^release-[^/]+\/app\/(?:[^/]+\/)?archivetune(?:-desktop)?$/.test(relative)) return;
    if (!(await lstat(target)).isFile()) return;
    await access(target, constants.X_OK);
    return target;
  } catch {
    // Removed or incomplete updates leave the original installation usable.
    return undefined;
  }
}

export async function installTarball(
  userData: string, version: string, asset: ReleaseAsset, userAgent: string, report: ReportProgress,
) {
  const updatesDir = path.join(userData, 'updates');
  await mkdir(updatesDir, { recursive: true });
  const staging = await mkdtemp(path.join(updatesDir, 'release-'));
  const archive = path.join(staging, asset.name);
  const extracted = path.join(staging, 'app');
  try {
    await downloadAsset(asset, archive, userAgent, report);
    report('Extracting release…');
    await mkdir(extracted);
    await run('tar', ['-xzf', archive, '-C', extracted, '--no-same-owner'], {
      timeout: 120_000,
    });
    const children = await readdir(extracted, { withFileTypes: true });
    const roots = [extracted, ...children.filter(entry => entry.isDirectory()).map(entry => path.join(extracted, entry.name))];
    for (const root of roots) {
      for (const name of ['archivetune-desktop', 'archivetune']) {
        const executable = path.join(root, name);
        const info = await lstat(executable).catch(() => null);
        if (!info?.isFile()) continue;
        await access(executable, constants.X_OK);
        await rm(archive);
        const receipt = path.join(staging, 'tarball.json');
        await writeFile(receipt, JSON.stringify({ version, executable: path.relative(updatesDir, executable) }));
        await rename(receipt, path.join(updatesDir, 'tarball.json'));
        return executable;
      }
    }
    throw new Error('ArchiveTune executable is missing from the release archive.');
  } catch (error) {
    await rm(staging, { recursive: true, force: true }).catch(console.warn);
    throw error;
  }
}
