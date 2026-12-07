#!/usr/bin/env bash
# Install/refresh the supervised capsule bridge user unit and capture evidence.
set -u
OPS="$HOME/src/quantum-osiris/quantum-ide/worker/ops"
EV="$HOME/src/quantum-osiris/dev-logs/evidence"
OUT="$EV/osiris-wp05-capsule-bridge-$(date -u +%Y%m%dT%H%M%SZ).txt"
{
  echo "timestamp_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "wsl_boot=$(uptime -s)"
  install -m 644 "$OPS/osiris-capsule-bridge.service" "$HOME/.config/systemd/user/osiris-capsule-bridge.service"
  systemctl --user daemon-reload
  systemctl --user enable osiris-capsule-bridge.service 2>&1
  systemctl --user restart osiris-capsule-bridge.service 2>&1; echo "restart_exit=$?"
  sleep 3
  echo "=== status ==="; systemctl --user --no-pager status osiris-capsule-bridge.service 2>&1 | head -n 12
  echo "=== listener ==="; ss -ltnH | grep ':8788 ' || echo "(no listener)"
  echo "=== runtime secret files (perm only) ==="; stat -c '%a %n' "$XDG_RUNTIME_DIR/osiris" "$XDG_RUNTIME_DIR"/osiris/* 2>&1
  echo "=== readiness (last 2) ==="; tail -n 2 "$HOME/OSIRIS/logs/capsule-bridge-readiness.jsonl"
  echo "=== journal pairing-code leak count ==="; journalctl --user -u osiris-capsule-bridge --no-pager 2>/dev/null | grep -cE 'Pairing Code: [0-9a-f]{8}'
  echo "=== journal tail ==="; journalctl --user -u osiris-capsule-bridge --no-pager -n 8 2>/dev/null | cut -c1-200
} > "$OUT" 2>&1
cat "$OUT"; sha256sum "$OUT"
