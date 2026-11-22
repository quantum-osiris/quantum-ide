#!/usr/bin/env python3
"""Minimal reference worker for the IDE's OSIRIS_CLI_WORKER_URL contract (lib/osiris/cli-worker-client.ts).

Scope, on purpose narrow:
  * GET  /v1/health   token-checked liveness + provenance; executes nothing.
  * POST /v1/cli/run  supports exactly one command, `sim <file> --shots N [--seed S] --noise ideal`,
                      which it runs as the real dnalang-core CLI: `python -m dnalang.cli run <file> ...`.
                      Every other command, and any non-ideal noise model, is refused with exit code 2.
It never substitutes output: stdout/stderr and the exit code are the subprocess's own.

Security:
  * Refuses to start without OSIRIS_CLI_WORKER_TOKEN; constant-time token comparison.
  * Binds 127.0.0.1 unless OSIRIS_WORKER_BIND says otherwise.
  * The tenant directory is derived from orgId/workspaceId (UUIDs) under OSIRIS_WORKSPACE_ROOT; the
    client-supplied workspaceDir must equal it. The input file must resolve inside that directory.
  * No shell: argv list only, fixed interpreter, timeout, minimal environment.

Stdlib only. Run:  OSIRIS_CLI_WORKER_TOKEN=... OSIRIS_WORKSPACE_ROOT=... python3 worker/osiris_cli_worker.py
"""
from __future__ import annotations

import hmac
import json
import os
import re
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WORKER_VERSION = "0.1.0"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)
MAX_BODY = 64 * 1024
MAX_SHOTS = 100_000
MAX_TIMEOUT_S = 120


class Refusal(Exception):
    """A request the worker will not execute; reported as exit code 2 with this message."""


def tenant_dir(root: Path, org_id: str, workspace_id: str) -> Path:
    if not (UUID_RE.match(org_id or "") and UUID_RE.match(workspace_id or "")):
        raise Refusal("orgId and workspaceId must be UUIDs")
    d = (root / org_id / workspace_id).resolve()
    if not d.is_relative_to(root.resolve()):
        raise Refusal("workspace escapes the worker root")
    return d


def parse_sim(argv: list[str], workdir: Path) -> dict:
    """Translate the IDE's `sim` argv into a dnalang run. Raises Refusal on anything unsupported."""
    if not argv or argv[0] != "sim":
        raise Refusal(f"command {argv[0] if argv else '(empty)'!r} is not supported by this worker (only 'sim')")
    if len(argv) < 2 or argv[1].startswith("-"):
        raise Refusal("sim needs a file")
    opts = {"--shots": "1024", "--noise": "ideal", "--seed": None}
    rest = argv[2:]
    if len(rest) % 2:
        raise Refusal("malformed sim options")
    for flag, val in zip(rest[::2], rest[1::2]):
        if flag not in opts:
            raise Refusal(f"unsupported sim option {flag}")
        opts[flag] = val
    if opts["--noise"] != "ideal":
        raise Refusal(f"noise model {opts['--noise']!r} is not supported: dnalang run is an ideal Aer simulation")
    if not opts["--shots"].isdigit() or not 1 <= int(opts["--shots"]) <= MAX_SHOTS:
        raise Refusal("--shots must be an integer from 1 to 100000")
    if opts["--seed"] is not None and not opts["--seed"].isdigit():
        raise Refusal("--seed must be a non-negative integer")
    src = (workdir / argv[1]).resolve()
    if not src.is_relative_to(workdir):
        raise Refusal("file escapes the tenant workspace")
    if not src.is_file():
        raise Refusal(f"file {argv[1]!r} is not in this workspace on the worker")
    cmd = [sys.executable, "-m", "dnalang.cli", "run", str(src), "--shots", opts["--shots"]]
    if opts["--seed"] is not None:
        cmd += ["--seed", opts["--seed"]]
    return {"cmd": cmd, "file": src, "shots": int(opts["--shots"]), "seed": opts["--seed"]}


def provenance() -> dict:
    try:
        import dnalang  # noqa: PLC0415

        dl = {"version": getattr(dnalang, "__version__", None), "path": str(Path(dnalang.__file__).parent)}
    except Exception as e:  # report, never invent
        dl = {"error": f"dnalang not importable: {e}"}
    return {"worker": WORKER_VERSION, "python": sys.version.split()[0], "dnalang": dl,
            "source_commit": os.environ.get("OSIRIS_WORKER_SOURCE_COMMIT") or None}


class Handler(BaseHTTPRequestHandler):
    server_version = f"osiris-cli-worker/{WORKER_VERSION}"

    def log_message(self, fmt, *args):  # keep request bodies and tokens out of logs
        sys.stderr.write(f"{self.address_string()} {self.command} {self.path} -> {args[1] if len(args) > 1 else ''}\n")

    def _authorized(self) -> bool:
        want = self.server.token.encode()
        got = self.headers.get("Authorization", "")
        got = got[7:] if got.startswith("Bearer ") else self.headers.get("X-OSIRIS-Worker-Token", "")
        return hmac.compare_digest(got.encode(), want)

    def _json(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/v1/health":
            return self._json(404, {"error": "not found"})
        if not self._authorized():
            return self._json(401, {"error": "unauthorized"})
        return self._json(200, {"ok": True, "commands": ["sim"], "provenance": provenance()})

    def do_POST(self):
        if self.path != "/v1/cli/run":
            return self._json(404, {"error": "not found"})
        if not self._authorized():
            return self._json(401, {"error": "unauthorized"})
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > MAX_BODY:
            return self._json(413, {"error": "body size"})
        try:
            req = json.loads(self.rfile.read(length))
            argv = req["argv"]
            if not (isinstance(argv, list) and all(isinstance(a, str) for a in argv)):
                raise ValueError("argv must be a list of strings")
        except Exception as e:
            return self._json(400, {"error": f"bad request: {e}"})

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.end_headers()

        def emit(obj: dict) -> None:
            self.wfile.write((json.dumps(obj) + "\n").encode())
            self.wfile.flush()

        started = time.time()
        try:
            workdir = tenant_dir(self.server.root, str(req.get("orgId", "")), str(req.get("workspaceId", "")))
            if req.get("workspaceDir") and Path(str(req["workspaceDir"])).resolve() != workdir:
                # The IDE computes the same path; a mismatch means a different tenant or root.
                raise Refusal("workspaceDir does not match orgId/workspaceId under this worker's root")
            plan = parse_sim(argv, workdir)
        except Refusal as e:
            emit({"stream": "stderr", "text": f"[worker] refused: {e}\n"})
            emit({"type": "done", "exitCode": 2})
            return

        timeout_s = min(MAX_TIMEOUT_S, max(1, int(req.get("timeoutMs", 60_000)) // 1000))
        env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONNOUSERSITE": "1", "HOME": str(workdir)}
        if os.environ.get("PYTHONPATH"):
            env["PYTHONPATH"] = os.environ["PYTHONPATH"]
        prov = provenance()
        emit({"stream": "stdout", "text": (
            f"[executor] osiris-cli-worker {WORKER_VERSION} -> dnalang-core {prov['dnalang'].get('version')} "
            f"(source_commit={prov['source_commit'] or 'unrecorded'})\n"
            f"[command] {' '.join(['dnalang', 'run', plan['file'].name, *plan['cmd'][5:]])}\n"
            f"[evidence] SIMULATED (hardware=false, ideal Aer statevector sampling)\n")})
        try:
            p = subprocess.run(plan["cmd"], cwd=workdir, env=env, capture_output=True, text=True, timeout=timeout_s)
        except subprocess.TimeoutExpired:
            emit({"stream": "stderr", "text": f"[worker] timed out after {timeout_s}s\n"})
            emit({"type": "done", "exitCode": 124})
            return
        except OSError as e:  # the simulator could not be started: report it, never leave the run open
            emit({"stream": "stderr", "text": f"[worker] could not start dnalang: {e}\n"})
            emit({"type": "done", "exitCode": 127})
            return
        if p.stdout:
            emit({"stream": "stdout", "text": p.stdout})
        if p.stderr:
            emit({"stream": "stderr", "text": p.stderr})
        emit({"stream": "stdout", "text": f"[worker] exit={p.returncode} duration_ms={int((time.time() - started) * 1000)}\n"})
        emit({"type": "done", "exitCode": p.returncode})


def make_server(root: Path, token: str, host: str = "127.0.0.1", port: int = 8787) -> ThreadingHTTPServer:
    if not token or len(token) < 16:
        raise SystemExit("OSIRIS_CLI_WORKER_TOKEN must be set (at least 16 characters)")
    if not sys.executable:
        raise SystemExit("cannot determine the Python interpreter (sys.executable is empty); start the worker by absolute path")
    if "error" in provenance()["dnalang"]:
        raise SystemExit(f"{provenance()['dnalang']['error']}: install dnalang-core into this interpreter")
    srv = ThreadingHTTPServer((host, port), Handler)
    srv.root = root.resolve()
    srv.token = token
    return srv


def main() -> None:
    root = Path(os.environ.get("OSIRIS_WORKSPACE_ROOT", "")).expanduser()
    if not str(root) or not root.is_dir():
        raise SystemExit("OSIRIS_WORKSPACE_ROOT must name an existing directory")
    srv = make_server(root, os.environ.get("OSIRIS_CLI_WORKER_TOKEN", ""),
                      os.environ.get("OSIRIS_WORKER_BIND", "127.0.0.1"), int(os.environ.get("OSIRIS_WORKER_PORT", "8787")))
    print(f"osiris-cli-worker {WORKER_VERSION} listening on {srv.server_address}", file=sys.stderr)
    srv.serve_forever()


if __name__ == "__main__":
    main()
