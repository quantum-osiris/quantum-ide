#!/usr/bin/env bash
# Crash-restart drill: SIGKILL the bridge, confirm systemd restarts it with a rotated pairing code
# and that a token minted before the crash is rejected afterwards (session invalidation).
set -u
EV="$HOME/src/quantum-osiris/dev-logs/evidence"
OUT="$EV/osiris-wp05-capsule-restart-drill-$(date -u +%Y%m%dT%H%M%SZ).txt"
CODE_FILE="$XDG_RUNTIME_DIR/osiris/capsule-bridge.code"
H="Host: 127.0.0.1:8788"
{
  echo "timestamp_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  C1_SHA="$(sha256sum "$CODE_FILE" | cut -c1-16)"
  TOK="$(curl -s -H "$H" -H "X-OSIRIS-Pairing-Code: $(cat "$CODE_FILE")" -X POST http://127.0.0.1:8788/v1/pair | python3 -c 'import sys,json;print(json.load(sys.stdin).get("token",""))')"
  echo "pre_crash_token_minted=$([ -n "$TOK" ] && echo yes || echo no)"
  PID1="$(systemctl --user show -p MainPID --value osiris-capsule-bridge.service)"
  echo "main_pid_before=$PID1"; kill -9 "$PID1"
  sleep 9
  PID2="$(systemctl --user show -p MainPID --value osiris-capsule-bridge.service)"
  echo "main_pid_after=$PID2 active=$(systemctl --user is-active osiris-capsule-bridge.service) restarts=$(systemctl --user show -p NRestarts --value osiris-capsule-bridge.service)"
  C2_SHA="$(sha256sum "$CODE_FILE" | cut -c1-16)"
  echo "pairing_code_rotated=$([ "$C1_SHA" != "$C2_SHA" ] && echo yes || echo no)"
  ST="$(curl -s -o /dev/null -w '%{http_code}' -H "$H" -H "Authorization: Bearer $TOK" http://127.0.0.1:8788/v1/capsules/$(printf '0%.0s' {1..64})/events)"
  echo "pre_crash_token_after_restart_status=$ST (expect 401)"
  echo "last_readiness=$(tail -n 1 "$HOME/OSIRIS/logs/capsule-bridge-readiness.jsonl" | python3 -c 'import sys,json;d=json.loads(sys.stdin.read());print(d.get("ready"), [c["check"] for c in d.get("checks",[]) if not c["ok"]])')"
} > "$OUT" 2>&1
cat "$OUT"; sha256sum "$OUT"
