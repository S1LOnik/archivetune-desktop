#!/usr/bin/env bash
# Helper invoked by 99-archivetune-adb-reverse.rules when an Android device is plugged in.
# Establishes `adb reverse tcp:27481 tcp:27481` so ArchiveTune Mobile on USB can reach Desktop Connect at 127.0.0.1:27481.

set -euo pipefail

PORT="${ARCHIVETUNE_CONNECT_PORT:-27481}"
ADB_BIN="$(command -v adb || true)"
if [[ -z "$ADB_BIN" ]]; then
  exit 0
fi

# Give adbd a brief moment to register the newly attached USB interface.
for _ in 1 2 3 4 5; do
  if "$ADB_BIN" get-state >/dev/null 2>&1; then
    break
  fi
  sleep 1
done

while IFS=$'\t' read -r serial state; do
  [[ -z "${serial:-}" ]] && continue
  if [[ "$state" == "device" ]]; then
    "$ADB_BIN" -s "$serial" reverse "tcp:${PORT}" "tcp:${PORT}" >/dev/null 2>&1 || true
  fi
done < <("$ADB_BIN" devices 2>/dev/null | awk 'NR>1 && NF>=2 {print $1 "\t" $2}')
