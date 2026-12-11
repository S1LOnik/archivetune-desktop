#!/usr/bin/env bash
set -euo pipefail

executable=${1:?Pass the packaged Electron executable}
shift
profile=$(mktemp -d "$PWD/.s.XXXXXX")
export TMPDIR="$profile"
export MPV_HOME="$profile/mpv"
export XDG_CONFIG_HOME="$profile/config"
export XDG_DATA_HOME="$profile/data"
export XDG_CACHE_HOME="$profile/cache"
export AT_SMOKE_CONNECT_PORT=47481
mkdir -p "$MPV_HOME" "$profile/profile"
printf 'ao=null\n' > "$MPV_HOME/mpv.conf"

node --input-type=module - "$profile/profile/connect_config.json" <<'JS'
import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[2], JSON.stringify({
  deviceId: 'wave2-smoke', deviceName: 'Wave 2 Smoke',
  enabled: true, port: Number(process.env.AT_SMOKE_CONNECT_PORT), autoTrustLocalNetwork: false,
}));
JS

"$executable" "$@" --user-data-dir="$profile/profile" --remote-debugging-port=9224 > "$profile/app.log" 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  rm -rf "$profile"
}
trap cleanup EXIT

for attempt in {1..45}; do
  if curl -fsS http://127.0.0.1:9224/json/list 2>/dev/null | grep -q 'renderer/index.html'; then
    if ! npm run test:engine -- --offline --fresh-profile; then
      tail -80 "$profile/app.log"
      exit 1
    fi
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
tail -80 "$profile/app.log"
exit 1
