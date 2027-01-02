#!/usr/bin/env bash
set -euo pipefail
umask 077

# Emit a JSON result matching VpnAutoRotateResult: {"rotated":bool,"reason":"..."}.
emit_json() {
  local rotated="$1"
  local reason="$2"
  printf '{"rotated":%s,"reason":"%s"}\n' "$rotated" "$reason"
}

for cmd in jq flock timeout; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    emit_json false "missing_dependency_${cmd}"
    exit 1
  fi
done

resolve_ctl_bin() {
  if [[ -n "${VPN_AUTO_ROTATE_CTL_BIN:-}" && -x "${VPN_AUTO_ROTATE_CTL_BIN}" ]]; then
    printf '%s\n' "${VPN_AUTO_ROTATE_CTL_BIN}"
    return 0
  fi
  if command -v caelestia-vpnctl >/dev/null 2>&1; then
    command -v caelestia-vpnctl
    return 0
  fi
  local fallback="${HOME:-}/.local/bin/caelestia-vpnctl"
  if [[ -n "${HOME:-}" && -x "$fallback" ]]; then
    printf '%s\n' "$fallback"
    return 0
  fi
  return 1
}

if ! CTL_BIN="$(resolve_ctl_bin)"; then
  emit_json false "ctl_missing"
  exit 1
fi

RUNTIME_DIR="${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}"
STATE_FILE="${VPN_AUTO_ROTATE_STATE_FILE:-${RUNTIME_DIR}/archivetune-vpn-rotate.state}"
LOCK_FILE="${STATE_FILE}.lock"

if [[ -L "$STATE_FILE" || -L "$LOCK_FILE" ]]; then
  emit_json false "unsafe_state_path"
  exit 1
fi

mkdir -p "$(dirname "$STATE_FILE")"

exec 9>"$LOCK_FILE"
if ! flock -w 5 9; then
  emit_json false "busy"
  exit 1
fi

COOLDOWN_SEC="${VPN_AUTO_ROTATE_COOLDOWN_SEC:-60}"
NOW="$(date +%s)"
if [[ -f "$STATE_FILE" && ! -L "$STATE_FILE" ]]; then
  LAST="$(cat "$STATE_FILE" 2>/dev/null || echo 0)"
  if [[ "$LAST" =~ ^[0-9]+$ ]] && (( NOW - LAST < COOLDOWN_SEC )); then
    emit_json false "cooldown"
    exit 0
  fi
fi

CTL_ARGS=()
if [[ -n "${CAELESTIA_VPN_SOCKET:-}" ]]; then
  CTL_ARGS+=(--socket "$CAELESTIA_VPN_SOCKET")
fi

STATUS_JSON="$(timeout 5 "$CTL_BIN" "${CTL_ARGS[@]}" status 2>/dev/null || true)"
if [[ -z "$STATUS_JSON" ]]; then
  emit_json false "status_unavailable"
  exit 1
fi

PHASE="$(printf '%s' "$STATUS_JSON" | jq -r '.phase // ""' 2>/dev/null || echo "")"
if [[ "$PHASE" != "Connected" ]]; then
  emit_json false "not_connected"
  exit 1
fi

CAN_ROTATE="$(printf '%s' "$STATUS_JSON" | jq -r '.capabilities.can_rotate_ip // false' 2>/dev/null || echo false)"
if [[ "$CAN_ROTATE" != "true" ]]; then
  emit_json false "cannot_rotate"
  exit 1
fi

if timeout 10 "$CTL_BIN" "${CTL_ARGS[@]}" ip rotate >/dev/null 2>&1; then
  printf '%s\n' "$NOW" > "$STATE_FILE"
  emit_json true "rotated"
  exit 0
fi

emit_json false "rotate_failed"
exit 1
