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
  // Use installed fonts without host rules that Electron's bundled Fontconfig may not understand.
  const fontRoot = path.join(root, 'font-root');
  fs.mkdirSync(path.join(fontRoot, 'usr/share/fontconfig/conf.avail'), { recursive: true });
  fs.mkdirSync(path.join(fontRoot, 'etc/fonts'), { recursive: true });
  fs.mkdirSync(path.join(fontRoot, 'cache/fontconfig'), { recursive: true });
  fs.symlinkSync('/usr/share/fonts', path.join(fontRoot, 'usr/share/fonts'), 'dir');
  const fontConfig = path.join(fontRoot, 'etc/fonts/fonts.conf');
  fs.writeFileSync(fontConfig, [
    '<?xml version="1.0"?>',
    '<fontconfig>',
    '  <dir>/usr/share/fonts</dir>',
    '  <cachedir>/cache/fontconfig</cachedir>',
    '</fontconfig>',
  ].join('\n'));
  // Keep the headless session independent of host desktop services.
  const busConfig = path.join(root, 'config/dbus.conf');
  fs.writeFileSync(busConfig, [
    '<busconfig>',
    '  <type>session</type>',
    `  <listen>unix:abstract=archivetune-${path.basename(root)}-${process.pid}</listen>`,
    '  <auth>EXTERNAL</auth>',
    '  <policy context="default">',
    '    <allow send_destination="*"/>',
    '    <allow receive_sender="*"/>',
    '    <allow own="*"/>',
    '  </policy>',
    '</busconfig>',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'bin/yt-dlp'), [
    '#!/bin/sh',
    'for arg in "$@"; do',
    '  case "$arg" in',
    '    ytsearch30:*) printf "%s\\n" "${arg#ytsearch30:}" >> "$E2E_TMP/searches" ;;',
    '  esac',
    'done',
    'case "$*" in',
    '  *ytsearch30:*lofi*)',
    '    if [ ! -e "$E2E_TMP/charts-online" ]; then exit 1; fi',
    '    printf "%s\\n" \'{"id":"chart","title":"Recovered chart fixture","uploader":"Fixture artist","duration":10}\'',
    '    ;;',
    '  *ytsearch30:slow)',
    '    printf "%s\\n" "$$" > "$E2E_TMP/slow-search.pid"',
    '    exec sleep 30',
    '    ;;',
    '  *ytsearch30:network)',
    '    printf "%s\\n" \'{"id":"fixture-network","title":"Network fixture","uploader":"Fixture artist","duration":10}\'',
    '    ;;',
    '  *ytsearch30:recover)',
    '    if [ ! -e "$E2E_TMP/search-online" ]; then exit 1; fi',
    '    printf "%s\\n" \'{"id":"recovered","title":"Recovered search fixture","uploader":"Fixture artist","duration":10}\'',
    '    ;;',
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
  const result = spawnSync('dbus-run-session', [
    `--config-file=${busConfig}`, '--', 'xvfb-run', '-a', electron, path.join(__dirname, 'app.cjs'),
  ], {
    stdio: 'inherit',
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PATH: [path.join(root, 'bin'), process.env.PATH].join(path.delimiter),
      E2E_TMP: root,
      E2E_PROFILE: path.join(root, 'profile'),
      TMPDIR: directory,
      FONTCONFIG_SYSROOT: fontRoot,
      FONTCONFIG_FILE: 'fonts.conf',
      FONTCONFIG_PATH: '/etc/fonts',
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
