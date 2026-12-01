'use strict';

const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const { ensureDependencies } = require('./build-spotify-native.cjs');

const REPO_ROOT = path.resolve(__dirname, '..');
const BUILD_SCRIPT = path.join(REPO_ROOT, 'scripts', 'build-spotify-native.cjs');

function dependencyFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'at-spotify-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const libsDir = path.join(root, 'libs');
  fs.mkdirSync(libsDir);
  const manifest = path.join(root, 'dependencies.json');
  const bytes = Buffer.from('synthetic dependency bytes');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return {
    root, libsDir, bytes,
    ensure(files, configuredRoot = libsDir) {
      fs.writeFileSync(manifest, JSON.stringify(files.map((file) => ({
        file, sha256, url: 'http://fixture.invalid/dependency.jar',
      }))));
      return ensureDependencies(manifest, configuredRoot);
    },
  };
}

test('resolves ordinary nested dependencies below the configured libraries root', async (t) => {
  const { root, libsDir, bytes, ensure } = dependencyFixture(t);
  const configuredRoot = path.join(root, 'configured-libs');
  fs.symlinkSync(libsDir, configuredRoot, 'junction');
  const request = t.mock.method(http, 'get', (_url, _options, onResponse) => {
    const response = Readable.from([bytes]);
    response.statusCode = 200;
    onResponse(response);
    return new EventEmitter();
  });

  const file = 'nested/deeper/dependency.jar';
  await ensure([file], configuredRoot);
  assert.deepEqual(fs.readFileSync(path.join(libsDir, file)), bytes);
  assert.deepEqual(fs.readdirSync(path.join(libsDir, 'nested', 'deeper')), ['dependency.jar']);
  await ensure([file], configuredRoot);
  assert.equal(request.mock.callCount(), 1);
});

test('rejects unsafe dependency paths before downloading or writing', async (t) => {
  const cases = [
    { name: 'outside libraries root', file: '../dependency.jar', error: /Unsafe dependency file path/ },
    { name: 'directory link', file: 'nested/link/dependency.jar', link: 'nested/link', to: 'fixture', type: 'junction' },
    { name: 'file link', file: 'linked.jar', link: 'linked.jar', to: 'fixture/sentinel.jar' },
    { name: 'dangling file link', file: 'dangling.jar', link: 'dangling.jar', to: 'fixture/missing.jar' },
    { name: 'temporary file link', file: 'dependency.jar', link: 'dependency.download', to: 'fixture/sentinel.jar' },
  ];
  for (const { name, file, error = /Symbolic link in dependency path/, link, to, type = 'file' } of cases) {
    await t.test(name, async (t) => {
      const { root, libsDir, bytes, ensure } = dependencyFixture(t);
      const fixtureDir = path.join(root, 'fixture');
      fs.mkdirSync(fixtureDir);
      const sentinel = path.join(fixtureDir, 'sentinel.jar');
      fs.writeFileSync(sentinel, bytes);
      if (link) {
        fs.mkdirSync(path.dirname(path.join(libsDir, link)), { recursive: true });
        fs.symlinkSync(path.join(root, to), path.join(libsDir, link), type);
      }
      const request = t.mock.method(http, 'get', () => {
        throw new Error('Unexpected dependency download');
      });

      await assert.rejects(ensure(['unwritten/first.jar', file]), error);
      assert.equal(request.mock.callCount(), 0);
      assert.deepEqual(fs.readdirSync(fixtureDir), ['sentinel.jar']);
      assert.deepEqual(fs.readFileSync(sentinel), bytes);
      assert.equal(fs.existsSync(path.join(libsDir, 'unwritten')), false);
      if (link) assert.equal(fs.readlinkSync(path.join(libsDir, link)), path.join(root, to));
    });
  }
});

/**
 * Resolve an executable from the current PATH without relying on a shell.
 */
function findExecutable(name) {
  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Keep scanning PATH entries.
    }
  }
  throw new Error(`Required executable not found in PATH: ${name}`);
}

/**
 * Create a restricted PATH directory containing only node, javac, and jar (no python/python3).
 */
function createPythonFreePath(tempDir) {
  const binDir = path.join(tempDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const tools = {
    node: process.execPath,
    javac: findExecutable('javac'),
    jar: findExecutable('jar'),
  };
  for (const [name, target] of Object.entries(tools)) {
    fs.symlinkSync(target, path.join(binDir, name));
  }
  return binDir;
}

/**
 * Run build-spotify-native.cjs asynchronously so in-process mock servers stay responsive.
 */
function runBuildCli(rootDir, binDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BUILD_SCRIPT], {
      cwd: REPO_ROOT,
      env: {
        PATH: binDir,
        HOME: os.tmpdir(),
        ARCHIVETUNE_SPOTIFY_ROOT: rootDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (status, signal) => {
      resolve({ status, signal, stdout, stderr });
    });
  });
}

/**
 * Start a loopback HTTP server on 127.0.0.1 with an ephemeral port.
 */
async function startMockServer(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/**
 * Create a minimal valid Java dependency jar in a scratch folder and return its bytes + sha256.
 */
function createSampleDepJar(scratchDir, binDir) {
  const depSrc = path.join(scratchDir, 'dep-src');
  const depClasses = path.join(scratchDir, 'dep-classes');
  const depJarPath = path.join(scratchDir, 'sample-dep.jar');
  fs.mkdirSync(path.join(depSrc, 'example', 'dep'), { recursive: true });
  fs.mkdirSync(depClasses, { recursive: true });

  fs.writeFileSync(
    path.join(depSrc, 'example', 'dep', 'Greeting.java'),
    [
      'package example.dep;',
      'public final class Greeting {',
      '  public static String message() { return "ok"; }',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );

  const javacRes = spawnSync(
    'javac',
    ['--release', '17', '-encoding', 'UTF-8', '-d', depClasses, path.join(depSrc, 'example', 'dep', 'Greeting.java')],
    { env: { PATH: binDir }, encoding: 'utf8', shell: false }
  );
  assert.equal(javacRes.status, 0, javacRes.stderr);

  const jarRes = spawnSync(
    'jar',
    ['--create', '--file', depJarPath, '-C', depClasses, '.'],
    { env: { PATH: binDir }, encoding: 'utf8', shell: false }
  );
  assert.equal(jarRes.status, 0, jarRes.stderr);

  const bytes = fs.readFileSync(depJarPath);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  return { bytes, sha256 };
}

test('offline build succeeds from cached jars with no python in PATH', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-spotify-offline-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const binDir = createPythonFreePath(tempDir);
  const isolatedRoot = path.join(tempDir, 'repo');
  const libsDir = path.join(isolatedRoot, 'assets', 'spotify-native');
  const nativeDir = path.join(isolatedRoot, 'native', 'spotify');

  fs.mkdirSync(libsDir, { recursive: true });
  fs.mkdirSync(nativeDir, { recursive: true });
  fs.copyFileSync(
    path.join(REPO_ROOT, 'native', 'spotify', 'dependencies.json'),
    path.join(nativeDir, 'dependencies.json')
  );
  fs.cpSync(
    path.join(REPO_ROOT, 'native', 'spotify', 'src'),
    path.join(nativeDir, 'src'),
    { recursive: true }
  );

  const deps = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, 'native', 'spotify', 'dependencies.json'), 'utf8')
  );
  for (const dep of deps) {
    fs.copyFileSync(
      path.join(REPO_ROOT, 'assets', 'spotify-native', dep.file),
      path.join(libsDir, dep.file)
    );
  }

  // Confirm python/python3 are absent from the restricted PATH.
  assert.throws(() => {
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = binDir;
      findExecutable('python3');
    } finally {
      process.env.PATH = oldPath;
    }
  });

  const result = await runBuildCli(isolatedRoot, binDir);
  assert.equal(result.status, 0, `stderr: ${result.stderr}\nstdout: ${result.stdout}`);
  assert.match(result.stdout, /Native Spotify bridge built; dependency checksums verified/);

  const builtJar = path.join(libsDir, 'archivetune-spotify.jar');
  assert.ok(fs.existsSync(builtJar), 'archivetune-spotify.jar should be created');
  assert.ok(fs.statSync(builtJar).size > 0, 'archivetune-spotify.jar should be non-empty');

  const listing = spawnSync('jar', ['--list', '--file', builtJar], {
    env: { PATH: binDir },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /ArchiveTuneSpotify\.class/);
});

test('fails closed on existing jar SHA-256 mismatch without modifying files', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-spotify-bad-existing-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const binDir = createPythonFreePath(tempDir);
  const isolatedRoot = path.join(tempDir, 'repo');
  const libsDir = path.join(isolatedRoot, 'assets', 'spotify-native');
  const srcDir = path.join(isolatedRoot, 'native', 'spotify', 'src');
  fs.mkdirSync(libsDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });

  fs.writeFileSync(path.join(srcDir, 'Main.java'), 'public class Main {}\n', 'utf8');
  const expectedSha = crypto.createHash('sha256').update('expected-content').digest('hex');
  fs.writeFileSync(
    path.join(isolatedRoot, 'native', 'spotify', 'dependencies.json'),
    JSON.stringify([{
      file: 'sample-dep.jar',
      url: 'http://127.0.0.1:1/unreachable.jar',
      sha256: expectedSha,
    }]),
    'utf8'
  );
  fs.writeFileSync(path.join(libsDir, 'sample-dep.jar'), 'corrupted-existing-jar', 'utf8');

  const result = await runBuildCli(isolatedRoot, binDir);
  assert.notEqual(result.status, 0, 'build must fail on existing jar checksum mismatch');
  assert.match(result.stderr, /Dependency checksum mismatch: sample-dep\.jar/);
  assert.equal(fs.readFileSync(path.join(libsDir, 'sample-dep.jar'), 'utf8'), 'corrupted-existing-jar');
  assert.equal(fs.existsSync(path.join(libsDir, 'sample-dep.download')), false);
  assert.equal(fs.existsSync(path.join(libsDir, 'archivetune-spotify.jar')), false);
});

test('fails closed on HTTP 404 from loopback mock server without leaving .download', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-spotify-http404-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const binDir = createPythonFreePath(tempDir);
  const mock = await startMockServer((_req, res) => {
    res.writeHead(404);
    res.end('missing');
  });
  t.after(() => mock.close());

  const isolatedRoot = path.join(tempDir, 'repo');
  const libsDir = path.join(isolatedRoot, 'assets', 'spotify-native');
  const srcDir = path.join(isolatedRoot, 'native', 'spotify', 'src');
  fs.mkdirSync(libsDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });

  fs.writeFileSync(path.join(srcDir, 'Main.java'), 'public class Main {}\n', 'utf8');
  const expectedSha = crypto.createHash('sha256').update('valid-jar-bytes').digest('hex');
  fs.writeFileSync(
    path.join(isolatedRoot, 'native', 'spotify', 'dependencies.json'),
    JSON.stringify([{
      file: 'missing-dep.jar',
      url: `${mock.baseUrl}/missing-dep.jar`,
      sha256: expectedSha,
    }]),
    'utf8'
  );

  const result = await runBuildCli(isolatedRoot, binDir);
  assert.notEqual(result.status, 0, 'build must fail on HTTP 404');
  assert.match(result.stderr, /HTTP 404/);
  assert.equal(fs.existsSync(path.join(libsDir, 'missing-dep.jar')), false);
  assert.equal(fs.existsSync(path.join(libsDir, 'missing-dep.download')), false);
  assert.equal(fs.existsSync(path.join(libsDir, 'archivetune-spotify.jar')), false);
});

test('fails closed on downloaded jar SHA-256 mismatch from loopback server without leaving .download', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-spotify-bad-download-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const binDir = createPythonFreePath(tempDir);
  const mock = await startMockServer((req, res) => {
    if (req.url === '/bad-dep.jar') {
      res.writeHead(200, { 'Content-Type': 'application/java-archive' });
      res.end('tampered-jar-bytes');
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  t.after(() => mock.close());

  const isolatedRoot = path.join(tempDir, 'repo');
  const libsDir = path.join(isolatedRoot, 'assets', 'spotify-native');
  const srcDir = path.join(isolatedRoot, 'native', 'spotify', 'src');
  fs.mkdirSync(libsDir, { recursive: true });
  fs.mkdirSync(srcDir, { recursive: true });

  fs.writeFileSync(path.join(srcDir, 'Main.java'), 'public class Main {}\n', 'utf8');
  const expectedSha = crypto.createHash('sha256').update('valid-jar-bytes').digest('hex');
  fs.writeFileSync(
    path.join(isolatedRoot, 'native', 'spotify', 'dependencies.json'),
    JSON.stringify([{
      file: 'bad-dep.jar',
      url: `${mock.baseUrl}/bad-dep.jar`,
      sha256: expectedSha,
    }]),
    'utf8'
  );

  const result = await runBuildCli(isolatedRoot, binDir);
  assert.notEqual(result.status, 0, 'build must fail on downloaded jar checksum mismatch');
  assert.match(result.stderr, /Dependency checksum mismatch: bad-dep\.jar/);
  assert.equal(fs.existsSync(path.join(libsDir, 'bad-dep.jar')), false);
  assert.equal(fs.existsSync(path.join(libsDir, 'bad-dep.download')), false);
  assert.equal(fs.existsSync(path.join(libsDir, 'archivetune-spotify.jar')), false);
});

test('downloads missing jar from loopback mock server, verifies SHA-256, and compiles bridge', async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'at-spotify-download-ok-'));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));

  const binDir = createPythonFreePath(tempDir);
  const dep = createSampleDepJar(path.join(tempDir, 'scratch'), binDir);

  const mock = await startMockServer((req, res) => {
    if (req.url === '/redirect-dep.jar') {
      res.writeHead(302, { Location: '/actual-dep.jar' });
      res.end();
      return;
    }
    if (req.url === '/actual-dep.jar') {
      res.writeHead(200, { 'Content-Type': 'application/java-archive' });
      res.end(dep.bytes);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  t.after(() => mock.close());

  const isolatedRoot = path.join(tempDir, 'repo');
  const libsDir = path.join(isolatedRoot, 'assets', 'spotify-native');
  const srcDir = path.join(isolatedRoot, 'native', 'spotify', 'src');
  fs.mkdirSync(libsDir, { recursive: true });
  fs.mkdirSync(path.join(srcDir, 'app'), { recursive: true });

  fs.writeFileSync(
    path.join(srcDir, 'app', 'Main.java'),
    [
      'package app;',
      'import example.dep.Greeting;',
      'public class Main {',
      '  public static String run() { return Greeting.message(); }',
      '}',
      '',
    ].join('\n'),
    'utf8'
  );
  fs.writeFileSync(
    path.join(isolatedRoot, 'native', 'spotify', 'dependencies.json'),
    JSON.stringify([{
      file: 'sample-dep.jar',
      url: `${mock.baseUrl}/redirect-dep.jar`,
      sha256: dep.sha256,
    }]),
    'utf8'
  );

  const result = await runBuildCli(isolatedRoot, binDir);
  assert.equal(result.status, 0, `stderr: ${result.stderr}\nstdout: ${result.stdout}`);
  assert.match(result.stdout, /Native Spotify bridge built; dependency checksums verified/);

  const downloadedJar = path.join(libsDir, 'sample-dep.jar');
  assert.ok(fs.existsSync(downloadedJar), 'downloaded dependency jar should exist');
  assert.equal(fs.existsSync(path.join(libsDir, 'sample-dep.download')), false);
  const actualSha = crypto.createHash('sha256').update(fs.readFileSync(downloadedJar)).digest('hex');
  assert.equal(actualSha, dep.sha256);

  const builtJar = path.join(libsDir, 'archivetune-spotify.jar');
  assert.ok(fs.existsSync(builtJar), 'archivetune-spotify.jar should be created');
  const listing = spawnSync('jar', ['--list', '--file', builtJar], {
    env: { PATH: binDir },
    encoding: 'utf8',
    shell: false,
  });
  assert.equal(listing.status, 0, listing.stderr);
  assert.match(listing.stdout, /app\/Main\.class/);
});
