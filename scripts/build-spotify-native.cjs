'use strict';

const { spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const path = require('node:path');

const HTTP_CLIENTS = {
  'http:': http,
  'https:': https,
};

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Resolve build paths from explicit options, environment overrides, or repo defaults.
 */
function resolveBuildConfig(options = {}) {
  const rootDir = options.rootDir
    ? path.resolve(options.rootDir)
    : process.env.ARCHIVETUNE_SPOTIFY_ROOT
      ? path.resolve(process.env.ARCHIVETUNE_SPOTIFY_ROOT)
      : path.resolve(__dirname, '..');

  const libsDir = options.libsDir
    ? path.resolve(options.libsDir)
    : process.env.ARCHIVETUNE_SPOTIFY_LIBS_DIR
      ? path.resolve(process.env.ARCHIVETUNE_SPOTIFY_LIBS_DIR)
      : path.join(rootDir, 'assets', 'spotify-native');

  const dependenciesFile = options.dependenciesFile
    ? path.resolve(options.dependenciesFile)
    : process.env.ARCHIVETUNE_SPOTIFY_DEPS_FILE
      ? path.resolve(process.env.ARCHIVETUNE_SPOTIFY_DEPS_FILE)
      : path.join(rootDir, 'native', 'spotify', 'dependencies.json');

  const srcDir = options.srcDir
    ? path.resolve(options.srcDir)
    : process.env.ARCHIVETUNE_SPOTIFY_SRC_DIR
      ? path.resolve(process.env.ARCHIVETUNE_SPOTIFY_SRC_DIR)
      : path.join(rootDir, 'native', 'spotify', 'src');

  const classesDir = options.classesDir
    ? path.resolve(options.classesDir)
    : process.env.ARCHIVETUNE_SPOTIFY_CLASSES_DIR
      ? path.resolve(process.env.ARCHIVETUNE_SPOTIFY_CLASSES_DIR)
      : path.join(rootDir, 'native', 'spotify', 'build');

  const outputJar = options.outputJar
    ? path.resolve(options.outputJar)
    : process.env.ARCHIVETUNE_SPOTIFY_OUTPUT_JAR
      ? path.resolve(process.env.ARCHIVETUNE_SPOTIFY_OUTPUT_JAR)
      : path.join(libsDir, 'archivetune-spotify.jar');

  return {
    rootDir,
    libsDir,
    dependenciesFile,
    srcDir,
    classesDir,
    outputJar,
    stdio: options.stdio ?? 'inherit',
    quiet: Boolean(options.quiet),
  };
}

/**
 * Compute lowercase hex SHA-256 digest of a file via streaming read.
 */
function sha256File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Build the temporary `.download` sibling path matching Path.with_suffix('.download').
 */
function tempDownloadPath(targetPath) {
  const parsed = path.parse(targetPath);
  return path.join(parsed.dir, `${parsed.name}.download`);
}

/**
 * Resolve dependency target path while preventing directory traversal outside libsDir.
 */
function resolveTargetPath(libsDir, libsRoot, fileName) {
  if (typeof fileName !== 'string' || fileName.length === 0) {
    throw new Error('Invalid dependency file entry');
  }
  const resolved = path.resolve(libsDir, fileName);
  const relative = path.relative(libsDir, resolved);
  if (relative === '' || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Unsafe dependency file path: ${fileName}`);
  }
  return path.join(libsRoot, relative);
}

/**
 * Check every component below the configured root, including dangling links.
 */
function assertNoSymlinks(libsRoot, target) {
  let current = libsRoot;
  for (const component of path.relative(libsRoot, target).split(path.sep)) {
    current = path.join(current, component);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (stat.isSymbolicLink()) {
      throw new Error(`Symbolic link in dependency path: ${path.relative(libsRoot, current)}`);
    }
  }
}

/**
 * Download a URL to destinationPath over http/https with bounded redirects.
 */
function downloadToFile(urlString, destinationPath, redirectsRemaining = MAX_REDIRECTS) {
  return new Promise((resolve, reject) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(urlString);
    } catch (error) {
      reject(new Error(`Invalid dependency URL: ${urlString}`));
      return;
    }

    const client = HTTP_CLIENTS[parsedUrl.protocol];
    if (!client) {
      reject(new Error(`Unsupported URL protocol: ${parsedUrl.protocol}`));
      return;
    }

    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      fs.rmSync(destinationPath, { force: true });
      reject(error);
    };

    const req = client.get(parsedUrl, { timeout: REQUEST_TIMEOUT_MS }, (res) => {
      const status = res.statusCode ?? 0;

      if (REDIRECT_STATUSES.has(status)) {
        res.resume();
        const location = res.headers.location;
        if (!location) {
          fail(new Error(`Redirect ${status} missing Location header for ${urlString}`));
          return;
        }
        if (redirectsRemaining <= 0) {
          fail(new Error(`Too many redirects while downloading ${urlString}`));
          return;
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, parsedUrl).toString();
        } catch {
          fail(new Error(`Invalid redirect location: ${location}`));
          return;
        }
        settled = true;
        downloadToFile(nextUrl, destinationPath, redirectsRemaining - 1).then(resolve, reject);
        return;
      }

      if (status < 200 || status >= 300) {
        res.resume();
        fail(new Error(`HTTP ${status} while downloading ${urlString}`));
        return;
      }

      const fileStream = fs.createWriteStream(destinationPath, { flags: 'w' });
      res.on('error', (error) => {
        fileStream.destroy();
        fail(error);
      });
      fileStream.on('error', (error) => {
        res.destroy();
        fail(error);
      });
      fileStream.on('finish', () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      });
      res.pipe(fileStream);
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Download timed out for ${urlString}`));
    });
    req.on('error', fail);
  });
}

/**
 * Ensure all declared dependencies exist locally and match their pinned SHA-256 digests.
 */
async function ensureDependencies(dependenciesFile, libsDir) {
  const raw = fs.readFileSync(dependenciesFile, 'utf8');
  const dependencies = JSON.parse(raw);
  if (!Array.isArray(dependencies)) {
    throw new Error('dependencies.json must contain an array');
  }

  const libsRoot = fs.lstatSync(libsDir, { throwIfNoEntry: false })
    ? fs.realpathSync(libsDir)
    : path.resolve(libsDir);
  const entries = dependencies.map((dependency) => {
    if (!dependency || typeof dependency !== 'object') {
      throw new Error('Invalid dependency entry in dependencies.json');
    }
    const target = resolveTargetPath(libsDir, libsRoot, dependency.file);
    assertNoSymlinks(libsRoot, target);
    const expectedSha = typeof dependency.sha256 === 'string' ? dependency.sha256.toLowerCase() : '';
    if (!/^[0-9a-f]{64}$/.test(expectedSha)) {
      throw new Error(`Invalid sha256 for dependency: ${path.basename(target)}`);
    }

    if (!fs.existsSync(target)) {
      assertNoSymlinks(libsRoot, tempDownloadPath(target));
    }
    return { target, expectedSha, url: dependency.url };
  });

  fs.mkdirSync(libsRoot, { recursive: true });
  for (const { target, expectedSha, url } of entries) {
    if (!fs.existsSync(target)) {
      if (typeof url !== 'string' || url.length === 0) {
        throw new Error(`Missing download URL for dependency: ${path.basename(target)}`);
      }
      const temporary = tempDownloadPath(target);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.rmSync(temporary, { force: true });
      try {
        await downloadToFile(url, temporary);
        const downloadedSha = await sha256File(temporary);
        if (downloadedSha !== expectedSha) {
          throw new Error(`Dependency checksum mismatch: ${path.basename(target)}`);
        }
        fs.renameSync(temporary, target);
      } catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
      }
    }

    const actualSha = await sha256File(target);
    if (actualSha !== expectedSha) {
      throw new Error(`Dependency checksum mismatch: ${path.basename(target)}`);
    }
  }
}

/**
 * Recursively collect all `.java` source file paths under srcDir in sorted order.
 */
function collectJavaSources(srcDir) {
  const sources = [];
  const stack = [srcDir];
  while (stack.length > 0) {
    const current = stack.pop();
    const entries = fs.readdirSync(current, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile() && entry.name.endsWith('.java')) {
        sources.push(fullPath);
      }
    }
  }
  sources.sort();
  return sources;
}

/**
 * Execute a toolchain command directly without a shell and fail closed on non-zero exit.
 */
function runTool(command, args, stdio) {
  const result = spawnSync(command, args, { stdio, shell: false });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`${command} exited with code ${result.status}`);
  }
}

/**
 * Verify/fetch dependencies, compile Java sources, and package archivetune-spotify.jar.
 */
async function buildSpotifyNative(options = {}) {
  const config = resolveBuildConfig(options);

  await ensureDependencies(config.dependenciesFile, config.libsDir);

  fs.mkdirSync(config.classesDir, { recursive: true });
  const sources = collectJavaSources(config.srcDir);
  if (sources.length === 0) {
    throw new Error(`No Java source files found in ${config.srcDir}`);
  }

  runTool(
    'javac',
    [
      '--release',
      '17',
      '-encoding',
      'UTF-8',
      '-cp',
      path.join(config.libsDir, '*'),
      '-d',
      config.classesDir,
      ...sources,
    ],
    config.stdio
  );

  fs.mkdirSync(path.dirname(config.outputJar), { recursive: true });
  runTool(
    'jar',
    ['--create', '--file', config.outputJar, '-C', config.classesDir, '.'],
    config.stdio
  );

  if (!config.quiet) {
    console.log('Native Spotify bridge built; dependency checksums verified');
  }

  return config;
}

module.exports = {
  buildSpotifyNative,
  collectJavaSources,
  ensureDependencies,
  resolveBuildConfig,
  sha256File,
  tempDownloadPath,
};

if (require.main === module) {
  buildSpotifyNative().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
