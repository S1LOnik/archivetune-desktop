#!/usr/bin/env bash
set -euo pipefail

executable=${1:?Pass the packaged Electron executable}
shift
profile=$(mktemp -d "$PWD/.s.XXXXXX")
cleanup() {
  if [[ -n ${pid:-} ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$profile"
}
trap cleanup EXIT
export TMPDIR="$profile"
export MPV_HOME="$profile/mpv"
export XDG_CONFIG_HOME="$profile/config"
export XDG_DATA_HOME="$profile/data"
export XDG_CACHE_HOME="$profile/cache"
if [[ -n ${WAYLAND_DISPLAY:-} && $WAYLAND_DISPLAY != /* && -n ${XDG_RUNTIME_DIR:-} ]]; then
  export WAYLAND_DISPLAY="$XDG_RUNTIME_DIR/$WAYLAND_DISPLAY"
fi
export XDG_RUNTIME_DIR="$profile/runtime"
mkdir -m 700 "$XDG_RUNTIME_DIR"
mkdir -p "$MPV_HOME" "$profile/profile"
printf 'ao=null\n' > "$MPV_HOME/mpv.conf"

connect_port=$(node --input-type=module - "$profile/profile/connect_config.json" <<'JS'
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:net';

const server = createServer().listen(0, '0.0.0.0');
await once(server, 'listening');
const { port } = server.address();
server.close();
writeFileSync(process.argv[2], JSON.stringify({
  deviceId: 'wave2-smoke', deviceName: 'Wave 2 Smoke',
  enabled: true, port, autoTrustLocalNetwork: false,
}));
console.log(port);
JS
)
export AT_SMOKE_CONNECT_PORT="$connect_port"

"$executable" "$@" --user-data-dir="$profile/profile" --remote-debugging-port=0 > "$profile/app.log" 2>&1 &
pid=$!

cdp_file="$profile/profile/DevToolsActivePort"
for attempt in {1..45}; do
  kill -0 "$pid" 2>/dev/null || break
  if [[ -s "$cdp_file" ]] && read -r port < "$cdp_file" &&
    curl -fsS "http://127.0.0.1:$port/json/list" 2>/dev/null | grep -q 'renderer/index.html'; then
    if ! AT_SMOKE_CDP_PORT="$port" npm run test:engine -- --offline --fresh-profile; then
      tail -80 "$profile/app.log"
      exit 1
    fi
    exit 0
  fi
  sleep 1
done
tail -80 "$profile/app.log"
exit 1
