#!/usr/bin/env bash
# Exec wrapper: load the freshly rotated pairing code (written by capsule_bridge_prestart.sh) and exec the bridge.
set -euo pipefail
ENV_FILE="${XDG_RUNTIME_DIR:?}/osiris/capsule-bridge.env"
[ -f "$ENV_FILE" ] || { echo "missing $ENV_FILE (prestart did not run)" >&2; exit 78; }
set -a; . "$ENV_FILE"; set +a
cd "$HOME/src/quantum-osiris/quantum-ide"
exec "$HOME/.venvs/osiris/bin/python" -u worker/osiris_capsule_handler.py serve --host 127.0.0.1 --port 8788
