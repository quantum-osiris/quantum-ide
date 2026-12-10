#!/usr/bin/env python3
"""Authenticated readiness probe for the OSIRIS loopback capsule bridge.

Checks, in order (all against 127.0.0.1:8788 only):
  1. GET  /v1/health                         -> 200
  2. POST /v1/pair with wrong code           -> 401 PAIRING_CODE_INVALID
  3. GET  protected route without token      -> 401 PAIRING_TOKEN_REQUIRED
  4. GET  /v1/health with foreign Host header -> 403 INVALID_HOST_HEADER
  5. POST /v1/pair with the provisioned code -> 200 + token (token never logged)
  6. GET  protected events route with token  -> 200

Writes one JSON line per probe run; exits non-zero if any check fails (systemd marks start failed).
"""
from __future__ import annotations

import argparse
import http.client
import json
import os
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

HOST, PORT = "127.0.0.1", 8788
ZERO_SHA = "0" * 64


def _req(method: str, path: str, *, headers: dict[str, str] | None = None, body: bytes | None = None):
    conn = http.client.HTTPConnection(HOST, PORT, timeout=5)
    hdrs = {"Host": f"{HOST}:{PORT}"}
    hdrs.update(headers or {})
    conn.request(method, path, body=body, headers=hdrs)
    resp = conn.getresponse()
    raw = resp.read()
    conn.close()
    try:
        payload = json.loads(raw.decode("utf-8")) if raw else {}
    except ValueError:
        payload = {}
    return resp.status, payload


def probe(code: str) -> dict:
    checks: list[dict] = []

    def record(name: str, ok: bool, status: int, detail: str = "") -> None:
        checks.append({"check": name, "ok": ok, "status": status, "detail": detail})

    st, p = _req("GET", "/v1/health")
    record("health", st == 200 and p.get("ok") is True, st)

    st, p = _req("POST", "/v1/pair", headers={"X-OSIRIS-Pairing-Code": "not-the-code"})
    record("pair_wrong_code_denied", st == 401 and p.get("error_code") == "PAIRING_CODE_INVALID", st)

    st, p = _req("GET", f"/v1/capsules/{ZERO_SHA}/events")
    record("protected_without_token_denied", st == 401 and p.get("error_code") == "PAIRING_TOKEN_REQUIRED", st)

    st, p = _req("GET", "/v1/health", headers={"Host": "attacker.example:8788"})
    record("foreign_host_denied", st == 403 and p.get("error_code") == "INVALID_HOST_HEADER", st)

    st, p = _req("POST", "/v1/pair", headers={"X-OSIRIS-Pairing-Code": code})
    token = p.get("token") if st == 200 else None
    record("pair_valid_code", bool(token) and p.get("scope") == "local:sim-only", st)

    if token:
        st, p = _req("GET", f"/v1/capsules/{ZERO_SHA}/events", headers={"Authorization": f"Bearer {token}"})
        record("protected_with_token", st == 200 and p.get("ok") is True, st)
    else:
        record("protected_with_token", False, 0, "no token")

    return {"ready": all(c["ok"] for c in checks), "checks": checks}


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--wait", type=float, default=0.0, help="seconds to wait for the listener")
    ap.add_argument("--log", default=str(Path.home() / "OSIRIS/logs/capsule-bridge-readiness.jsonl"))
    ap.add_argument("--code-file", default=os.path.join(os.environ.get("XDG_RUNTIME_DIR", "/run/user/%d" % os.getuid()), "osiris/capsule-bridge.code"))
    args = ap.parse_args()

    code = Path(args.code_file).read_text(encoding="utf-8").strip()
    deadline = time.monotonic() + args.wait
    result: dict
    while True:
        try:
            result = probe(code)
            break
        except OSError as exc:
            if time.monotonic() >= deadline:
                result = {"ready": False, "checks": [], "error": f"{type(exc).__name__}: {exc}"}
                break
            time.sleep(0.5)

    result.update({"event": "readiness", "ts_utc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                   "endpoint": f"http://{HOST}:{PORT}"})
    line = json.dumps(result, sort_keys=True)
    Path(args.log).parent.mkdir(parents=True, exist_ok=True)
    with open(args.log, "a", encoding="utf-8") as fh:
        fh.write(line + "\n")
    print(line)
    return 0 if result["ready"] else 1


if __name__ == "__main__":
    sys.exit(main())
