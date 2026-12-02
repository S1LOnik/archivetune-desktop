const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const electron = require('electron');

const directory = fs.mkdtempSync(path.join('dist', 'e2e-'));
try {
  const root = path.resolve(directory);
  for (const subdirectory of ['config/mpv', 'cache', 'data', 'runtime', 'profile', 'bin']) {
    fs.mkdirSync(path.join(root, subdirectory), { recursive: true, mode: 0o700 });
  }
  fs.writeFileSync(path.join(root, 'config/mpv/mpv.conf'), 'ao=null\n');
  fs.writeFileSync(path.join(root, 'bin/yt-dlp'), [
    '#!/bin/sh',
    'case "$*" in',
    '  *--get-url*fixture-network*)',
    '    if [ -e "$E2E_PROFILE/extracted" ]; then',
    '      printf "%s/full\\n" "$E2E_STREAM_BASE"',
    '    else',
    '      touch "$E2E_PROFILE/extracted"',
    '      printf "%s/drop\\n" "$E2E_STREAM_BASE"',
    '    fi',
    '    ;;',
    'esac',
    '',
  ].join('\n'), { mode: 0o700 });
  const result = spawnSync('xvfb-run', ['-a', electron, path.join(__dirname, 'app.cjs')], {
    stdio: 'inherit',
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PATH: [path.join(root, 'bin'), process.env.PATH].join(path.delimiter),
      E2E_TMP: root,
      E2E_PROFILE: path.join(root, 'profile'),
      TMPDIR: directory,
      XDG_CONFIG_HOME: path.join(root, 'config'),
      XDG_CACHE_HOME: path.join(root, 'cache'),
      XDG_DATA_HOME: path.join(root, 'data'),
      XDG_RUNTIME_DIR: path.join(root, 'runtime'),
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, 'Electron E2E process exited successfully');
  assert.equal(fs.readdirSync(directory).filter((name) => name.endsWith('.sock')).length, 0, 'mpv sockets removed on exit');
} finally {
  fs.rmSync(directory, { recursive: true, force: true });
}
