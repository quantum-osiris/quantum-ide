#!/usr/bin/env bash
# Generates a fresh pairing code into a 0600 runtime file before each bridge start.
# The code never goes to stdout/journal. Operators read it from $XDG_RUNTIME_DIR/osiris/capsule-bridge.code.
set -euo pipefail
umask 077
RUN_DIR="${XDG_RUNTIME_DIR:?XDG_RUNTIME_DIR unset}/osiris"
mkdir -p "$RUN_DIR"
chmod 700 "$RUN_DIR"
CODE="$(head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \n')"
printf 'OSIRIS_LOOPBACK_PAIRING_CODE=%s\n' "$CODE" > "$RUN_DIR/capsule-bridge.env.tmp"
printf '%s\n' "$CODE" > "$RUN_DIR/capsule-bridge.code.tmp"
mv -f "$RUN_DIR/capsule-bridge.env.tmp" "$RUN_DIR/capsule-bridge.env"
mv -f "$RUN_DIR/capsule-bridge.code.tmp" "$RUN_DIR/capsule-bridge.code"
mkdir -p "$HOME/OSIRIS/logs"
printf '{"event":"prestart","ts_utc":"%s","pairing_code_rotated":true}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$HOME/OSIRIS/logs/capsule-bridge-readiness.jsonl"
