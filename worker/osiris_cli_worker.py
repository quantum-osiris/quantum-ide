#!/usr/bin/env python3
"""Minimal reference worker for the IDE's OSIRIS_CLI_WORKER_URL contract (lib/osiris/cli-worker-client.ts).

Scope, on purpose narrow:
  * GET  /v1/health   token-checked liveness + provenance + isolation probe report; executes nothing.
  * POST /v1/cli/run  supports exactly one command, `sim <file> --shots N [--seed S] --noise ideal`,
                      which it runs as the real dnalang-core CLI: `python -m dnalang.cli run <file> ...`.
                      Every other command, and any non-ideal noise model, is refused with exit code 2.
It never substitutes output: stdout/stderr and the exit code are the subprocess's own.

What it guarantees:
  * Refuses to start without OSIRIS_CLI_WORKER_TOKEN; constant-time token comparison.
  * Loopback-only binding (127.0.0.1 / ::1 / localhost); refuses wildcard and external bind hosts.
  * Explicit provenance on every run: execution destination, confined tenant workspace root, and
    pinned git revision (`execution_boundary.json` + NDJSON terminal frame).
  * SafePathGuard workspace path confinement (`Path.resolve()` + `is_relative_to`) rejecting
    symlinks, traversal, NUL/newline bytes, and secret/credential filenames (`.env*`, `*.pem`,
    `*.key`, `*apikey*.json`, `*.age`, `id_ed25519*`, `.ssh`, etc.).
  * Input selection: the request carries the exact source bytes (`inputs: [{path, sha256, content}]`).
    The worker re-hashes them, refuses on mismatch, and stages them in a fresh jobs/<runId>/inputs/
    directory. The simulator is only ever given a file from that snapshot; files already on the worker
    are never used as a fallback.
  * Replay safety: a run id is bound to the hash of its request. Repeating the same request returns the
    recorded result without running again; a different payload under the same id is refused; a duplicate
    that arrives while the first is still running is reported as in progress.
  * No shell: explicit allowlisted interpreter (`shell=False`), validated argv tokens, timeout, output
    cap, verified POSIX `resource` rlimits (`RLIMIT_CPU`, `RLIMIT_AS`, `RLIMIT_FSIZE`, `RLIMIT_NPROC`,
    `RLIMIT_NOFILE`, `RLIMIT_CORE=0`), and a child environment built from scratch.

What it does NOT guarantee (`is_sandbox: False`):
  * Kernel namespace / filesystem sandbox isolation. Process rlimits and static path validation bound
    resource consumption and validated arguments, NOT kernel mount/PID/network namespaces: the child
    still runs as the worker's OS user. Single-user local use only. A hosted multi-tenant worker needs
    an unprivileged per-job identity, container, or microVM exposing only the job's inputs.
    See worker/README.md.

Stdlib only. Run:  OSIRIS_CLI_WORKER_TOKEN=... OSIRIS_WORKSPACE_ROOT=... python3 worker/osiris_cli_worker.py
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

from osiris_isolation_boundary import (  # noqa: E402
    BoundaryRefusal,
    IsolationLimits,
    assert_loopback_bind_host,
    assert_not_secret_or_sensitive_path,
    confine_workspace_path,
    execute_confined_command,
    probe_isolation_boundary,
    resolve_execution_destination,
    resolve_pinned_git_revision,
)

WORKER_VERSION = "0.4.0"
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
SHA256_RE = re.compile(r"[0-9a-f]{64}")
INPUT_PATH_RE = re.compile(r"[A-Za-z0-9._-]+(?:/[A-Za-z0-9._-]+)*")
MAX_SHOTS = 100_000
MAX_TIMEOUT_S = 120
MAX_INPUT_BYTES = 64 * 1024          # UTF-8 bytes per input file
MAX_INPUTS = 4
# JSON escaping can grow text up to 6x (\uXXXX), plus metadata: the body limit must exceed the input limit.
MAX_BODY = MAX_INPUTS * MAX_INPUT_BYTES * 6 + 64 * 1024
MAX_OUTPUT_BYTES = 1024 * 1024       # per stream, from the simulator
EXIT_REFUSED = 2
EXIT_IN_PROGRESS = 75                # EX_TEMPFAIL: a duplicate of a run that has not finished
EXIT_INTERRUPTED = 70                # an earlier attempt was cut off by a worker restart
_JOB_LOCK = threading.Lock()
# Identifies this worker process. A job claimed under another boot id and never finished was interrupted.
BOOT_ID = os.urandom(16).hex()
DEFAULT_WORKER_LIMITS = IsolationLimits(
    cpu_seconds=MAX_TIMEOUT_S + 5,
    address_space_bytes=4 * 1024 * 1024 * 1024,
    file_size_bytes=64 * 1024 * 1024,
    max_processes=1024,
    open_files=256,
)


class Refusal(Exception):
    """A request the worker will not execute; reported as exit code 2 (or `code`) with this message."""

    def __init__(self, msg: str, code: int = EXIT_REFUSED, status: str | None = None, error_code: str | None = None):
        super().__init__(msg)
        self.code = code
        self.status = status   # in_progress | conflict | interrupted: an answer about the run id, not a run
        self.error_code = error_code


def is_uuid(v) -> bool:
    return isinstance(v, str) and UUID_RE.fullmatch(v) is not None


def tenant_dir(root: Path, org_id, workspace_id) -> Path:
    if not (is_uuid(org_id) and is_uuid(workspace_id)):
        raise Refusal("orgId and workspaceId must be UUIDs")
    try:
        return confine_workspace_path(root, f"{org_id}/{workspace_id}", must_be_relative=True, reject_symlinks=True)
    except BoundaryRefusal as exc:
        raise Refusal(f"workspace escapes the worker root: {exc}", error_code=exc.error_code) from None


def validate_inputs(inputs) -> list[dict]:
    """Check every delivered input (shape, secret-denial, path, size in UTF-8 bytes, hash) before touching disk."""
    if not isinstance(inputs, list) or not inputs:
        raise Refusal("no input file was delivered with this run; the worker does not use files it already has")
    if len(inputs) > MAX_INPUTS:
        raise Refusal(f"at most {MAX_INPUTS} input files per run")
    seen: set[str] = set()
    verified = []
    for item in inputs:
        if not isinstance(item, dict):
            raise Refusal("malformed input")
        path, digest, content = item.get("path"), item.get("sha256"), item.get("content")
        if not isinstance(path, str):
            raise Refusal(f"unsafe input path {path!r}")
        try:
            assert_not_secret_or_sensitive_path(path)
        except BoundaryRefusal as exc:
            raise Refusal(str(exc), error_code=exc.error_code) from None
        if not INPUT_PATH_RE.fullmatch(path) or any(p in ("..", ".") for p in path.split("/")):
            raise Refusal(f"unsafe input path {path!r}")
        if path in seen:
            raise Refusal(f"input path {path!r} was delivered twice")
        seen.add(path)
        if not (isinstance(digest, str) and SHA256_RE.fullmatch(digest)) or not isinstance(content, str):
            raise Refusal(f"input {path!r} needs a sha256 and text content")
        data = content.encode("utf-8")
        if len(data) > MAX_INPUT_BYTES:
            raise Refusal(f"input {path!r} is {len(data)} UTF-8 bytes; the limit is {MAX_INPUT_BYTES}")
        actual = hashlib.sha256(data).hexdigest()
        if not hmac.compare_digest(actual, digest):
            raise Refusal(f"input {path!r} failed its hash check (delivered bytes hash to {actual[:16]}..., expected {digest[:16]}...)")
        verified.append({"path": path, "sha256": actual, "data": data})
    return verified


def request_digest(org_id: str, workspace_id: str, argv: list[str], verified: list[dict]) -> str:
    """What a run id is bound to: who, which command, and which exact inputs."""
    body = {"orgId": org_id, "workspaceId": workspace_id, "argv": argv,
            "inputs": sorted((v["path"], v["sha256"]) for v in verified)}
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def metrics_digest(argv: list[str], verified: list[dict], exit_code: int, stdout: str, stderr: str) -> str:
    """Hash full program output before stream truncation, excluding worker and run metadata."""
    body = {
        "argv": argv,
        "inputs": sorted((v["path"], v["sha256"]) for v in verified),
        "exitCode": exit_code,
        "stdout": stdout,
        "stderr": stderr,
    }
    return hashlib.sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def claim_job(workdir: Path, run_id, digest: str, boot_id: str = BOOT_ID):
    """Create jobs/<runId>/ for a new run, or describe the existing run with that id.

    Returns ("new", jobdir) or ("replay", frames). Raises Refusal for conflicts, in-progress duplicates,
    attempts interrupted by a restart, and symlinked job paths.
    """
    if not is_uuid(run_id):
        raise Refusal("runId must be a UUID")
    jobs = workdir / "jobs"
    with _JOB_LOCK:
        workdir.mkdir(parents=True, exist_ok=True)
        if jobs.is_symlink():
            raise Refusal("the jobs directory is a symlink; refusing")
        jobs.mkdir(exist_ok=True)
        jobdir = jobs / run_id
        if jobdir.is_symlink():
            raise Refusal("this run's job directory is a symlink; refusing")
        try:
            jobdir.mkdir()
        except FileExistsError:
            recorded = jobdir / "request.sha256"
            if not recorded.is_file():
                raise Refusal(f"run {run_id} is already in progress", EXIT_IN_PROGRESS, "in_progress") from None
            if not hmac.compare_digest(recorded.read_text().strip(), digest):
                raise Refusal(f"run id {run_id} was already used for a different request; refusing to run a conflicting payload", status="conflict") from None
            result = jobdir / "result.ndjson"
            if result.is_file():
                return "replay", [json.loads(line) for line in result.read_text().splitlines() if line.strip()]
            boot = jobdir / "attempt.boot"
            if boot.is_file() and boot.read_text().strip() != boot_id:
                raise Refusal(
                    f"the attempt for run {run_id} was interrupted by a worker restart before it recorded a result; "
                    "its outcome is unknown and it will not be re-run under this id. Submit a new run.",
                    EXIT_INTERRUPTED, "interrupted") from None
            raise Refusal(f"run {run_id} is already in progress", EXIT_IN_PROGRESS, "in_progress") from None
        (jobdir / "attempt.boot").write_text(boot_id + "\n")
        (jobdir / "request.sha256").write_text(digest + "\n")
    return "new", jobdir.resolve()


def write_inputs(jobdir: Path, verified: list[dict]) -> Path:
    indir = jobdir / "inputs"
    indir.mkdir()
    resolved_indir = indir.resolve()
    for v in verified:
        try:
            dest = confine_workspace_path(resolved_indir, v["path"], must_be_relative=True, reject_symlinks=True)
        except BoundaryRefusal as exc:
            raise Refusal(f"input {v['path']!r} escapes the job directory: {exc}", error_code=exc.error_code) from None
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(v["data"])
    return resolved_indir


def child_env(home: Path) -> dict[str, str]:
    """Built from scratch: nothing from the worker's own environment except PATH/PYTHONPATH."""
    env = {"PATH": os.environ.get("PATH", "/usr/bin:/bin"), "PYTHONNOUSERSITE": "1", "HOME": str(home), "LANG": "C.UTF-8"}
    if os.environ.get("PYTHONPATH"):
        env["PYTHONPATH"] = os.environ["PYTHONPATH"]
    return env


def cap(text: str) -> tuple[str, bool]:
    data = text.encode("utf-8")
    if len(data) <= MAX_OUTPUT_BYTES:
        return text, False
    return data[:MAX_OUTPUT_BYTES].decode("utf-8", errors="ignore") + "\n[worker] output truncated\n", True


DIGITS_RE = re.compile(r"[0-9]{1,10}")


def parse_sim(argv: list[str], workdir: Path | None) -> dict:
    """Translate the IDE's `sim` argv into a dnalang run. Raises Refusal on anything unsupported.

    With workdir=None only the arguments are checked (used before a job directory exists).
    """
    if not argv or argv[0] != "sim":
        raise Refusal(f"command {argv[0] if argv else '(empty)'!r} is not supported by this worker (only 'sim')")
    for tok in argv:
        if not isinstance(tok, str) or any(ord(c) < 0x20 or ord(c) == 0x7F for c in tok):
            raise Refusal("argv contains NUL, newline, or control characters")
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
    if not DIGITS_RE.fullmatch(opts["--shots"]) or not 1 <= int(opts["--shots"]) <= MAX_SHOTS:
        raise Refusal("--shots must be an integer from 1 to 100000")
    if opts["--seed"] is not None and not DIGITS_RE.fullmatch(opts["--seed"]):
        raise Refusal("--seed must be a non-negative integer")

    # Reject secret/sensitive file targets early, while preserving traversal reporting below.
    try:
        assert_not_secret_or_sensitive_path(argv[1])
    except BoundaryRefusal as exc:
        raise Refusal(str(exc), error_code=exc.error_code) from None

    if workdir is None:
        return {"opts": opts}
    resolved_workdir = workdir.resolve()
    candidate_src = (resolved_workdir / argv[1]).resolve()
    if not candidate_src.is_relative_to(resolved_workdir):
        raise Refusal("file escapes the job's input directory")
    try:
        src = confine_workspace_path(resolved_workdir, argv[1], must_be_relative=True, reject_symlinks=True)
    except BoundaryRefusal as exc:
        raise Refusal(f"file escapes the job's input directory: {exc}", error_code=exc.error_code) from None
    if not src.is_file():
        raise Refusal(f"file {argv[1]!r} was not among the delivered inputs")
    cmd = [sys.executable, "-m", "dnalang.cli", "run", str(src), "--shots", opts["--shots"]]
    if opts["--seed"] is not None:
        cmd += ["--seed", opts["--seed"]]
    return {"cmd": cmd, "file": src, "shots": int(opts["--shots"]), "seed": opts["--seed"]}


def provenance(pinned_git_revision: str | None = None, execution_destination: str | None = None) -> dict:
    try:
        import dnalang  # noqa: PLC0415

        dl = {"version": getattr(dnalang, "__version__", None), "path": str(Path(dnalang.__file__).parent)}
    except Exception as e:  # report, never invent
        dl = {"error": f"dnalang not importable: {e}"}
    git_rev = pinned_git_revision or resolve_pinned_git_revision()
    dest = execution_destination or resolve_execution_destination()
    return {
        "worker": WORKER_VERSION,
        "python": sys.version.split()[0],
        "dnalang": dl,
        "source_commit": os.environ.get("OSIRIS_WORKER_SOURCE_COMMIT") or (git_rev if git_rev != "unpinned" else None),
        "pinned_git_revision": git_rev,
        "execution_destination": dest,
    }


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
        return self._json(
            200,
            {
                "ok": True,
                "commands": ["sim"],
                "provenance": provenance(self.server.pinned_git_revision, self.server.execution_destination),
                "isolation": {
                    **self.server.isolation_probe,
                    "is_sandbox": False,
                },
            },
        )

    def do_POST(self):
        if self.path != "/v1/cli/run":
            return self._json(404, {"error": "not found"})
        if not self._authorized():
            return self._json(401, {"error": "unauthorized"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return self._json(400, {"error": "bad Content-Length"})
        if length <= 0 or length > MAX_BODY:
            return self._json(413, {"error": f"body must be 1..{MAX_BODY} bytes"})
        try:
            req = json.loads(self.rfile.read(length))
            if not isinstance(req, dict):
                raise ValueError("body must be a JSON object")
            argv = req["argv"]
            if not (isinstance(argv, list) and all(isinstance(a, str) for a in argv)):
                raise ValueError("argv must be a list of strings")
        except Exception as e:
            return self._json(400, {"error": f"bad request: {e}"})

        self.send_response(200)
        self.send_header("Content-Type", "application/x-ndjson")
        self.end_headers()
        frames: list[dict] = []
        disconnected = False

        def emit(obj: dict, record: bool = True) -> None:
            nonlocal disconnected
            if record:
                frames.append(obj)
            if disconnected:
                return
            try:
                self.wfile.write((json.dumps(obj) + "\n").encode())
                self.wfile.flush()
            except ConnectionError:
                # A restarted consumer needs the complete result for replay.
                disconnected = True

        started = time.time()
        jobdir = None
        try:
            org_id, workspace_id, run_id = req.get("orgId"), req.get("workspaceId"), req.get("runId")
            try:
                req_git_rev = (
                    resolve_pinned_git_revision(str(req["gitRevision"]))
                    if req.get("gitRevision") is not None
                    else self.server.pinned_git_revision
                )
            except BoundaryRefusal as exc:
                raise Refusal(str(exc), error_code=exc.error_code) from None

            workdir = tenant_dir(self.server.root, org_id, workspace_id)
            if req.get("workspaceDir") and Path(str(req["workspaceDir"])).resolve() != workdir:
                # The IDE computes the same path; a mismatch means a different tenant or root.
                raise Refusal("workspaceDir does not match orgId/workspaceId under this worker's root")
            verified = validate_inputs(req.get("inputs"))
            plan = parse_sim(argv, None)   # argv checks only; the file is resolved inside the job below
            state, value = claim_job(workdir, run_id, request_digest(org_id, workspace_id, argv, verified), self.server.boot_id)
            if state == "replay":
                emit({"stream": "stderr", "text": f"[worker] run {run_id} already completed; returning its recorded result, not running again\n"}, record=False)
                for f in value:
                    emit({**f, "replayed": True} if f.get("type") == "done" else f, record=False)
                return
            jobdir = value
            indir = write_inputs(jobdir, verified)
            plan = parse_sim(argv, indir)
        except Refusal as e:
            emit({"stream": "stderr", "text": f"[worker] refused: {e}\n"}, record=jobdir is not None)
            done_frame: dict = {"type": "done", "exitCode": e.code}
            if e.status:
                done_frame["status"] = e.status
            if e.error_code:
                done_frame["errorCode"] = e.error_code
            emit(done_frame, record=jobdir is not None)
            if jobdir is not None:
                self._record(jobdir, frames)
            return

        try:
            timeout_s = min(MAX_TIMEOUT_S, max(1, int(req.get("timeoutMs", 60_000)) // 1000))
        except (TypeError, ValueError):
            timeout_s = 60

        prov = provenance(req_git_rev, self.server.execution_destination)
        # Note: stdout lines intentionally avoid '{' and '}' so dnalang JSON count parsers stay unambiguous.
        emit({"stream": "stdout", "text": (
            f"[executor] osiris-cli-worker {WORKER_VERSION} -> dnalang-core {prov['dnalang'].get('version')} "
            f"(source_commit={prov['source_commit'] or 'unrecorded'})\n"
            f"[boundary] destination={self.server.execution_destination} workspace_root={workdir} "
            f"git_revision={req_git_rev} is_sandbox=false shell=false rlimits=verified\n"
            + "".join(f"[input] {v['path']} sha256={v['sha256']} (recomputed by worker)\n" for v in verified)
            + f"[command] {' '.join(['dnalang', 'run', plan['file'].name, *plan['cmd'][5:]])}\n"
            f"[evidence] SIMULATED (hardware=false, ideal Aer statevector sampling)\n")})

        job_limits = IsolationLimits(
            cpu_seconds=min(MAX_TIMEOUT_S + 5, max(5, timeout_s + 5)),
            address_space_bytes=self.server.isolation_limits.address_space_bytes,
            file_size_bytes=self.server.isolation_limits.file_size_bytes,
            max_processes=self.server.isolation_limits.max_processes,
            open_files=self.server.isolation_limits.open_files,
        )

        try:
            res = execute_confined_command(
                argv=plan["cmd"],
                cwd=indir,
                confined_workspace_root=workdir,
                allowed_executables=self.server.allowed_executables,
                env=child_env(jobdir),
                execution_destination=self.server.execution_destination,
                pinned_git_revision=req_git_rev,
                limits=job_limits,
                timeout_s=timeout_s,
                verified_probe=self.server.isolation_probe,
            )
        except BoundaryRefusal as exc:
            emit({"stream": "stderr", "text": f"[worker] boundary refused: {exc}\n"})
            emit({"type": "done", "exitCode": exc.exit_code, "errorCode": "SANDBOX_UNAVAILABLE"})
            return self._record(jobdir, frames)
        except subprocess.TimeoutExpired:
            emit({"stream": "stderr", "text": f"[worker] timed out after {timeout_s}s\n"})
            emit({"type": "done", "exitCode": 124})
            return self._record(jobdir, frames)
        except OSError as e:  # the simulator could not be started: report it, never leave the run open
            emit({"stream": "stderr", "text": f"[worker] could not start dnalang: {e}\n"})
            emit({"type": "done", "exitCode": 127})
            return self._record(jobdir, frames)

        self._record_boundary(jobdir, res.boundary)
        out, t1 = cap(res.stdout)
        err, t2 = cap(res.stderr)
        if out:
            emit({"stream": "stdout", "text": out})
        if err:
            emit({"stream": "stderr", "text": err})
        emit({"stream": "stdout", "text": f"[worker] exit={res.returncode} duration_ms={int((time.time() - started) * 1000)}\n"})
        emit(
            {
                "type": "done",
                "exitCode": res.returncode,
                "metrics_sha256": metrics_digest(argv, verified, res.returncode, res.stdout, res.stderr),
                "boundary": res.boundary,
                **({"truncated": True} if (t1 or t2) else {}),
            }
        )
        self._record(jobdir, frames)

    @staticmethod
    def _record_boundary(jobdir: Path, boundary: dict) -> None:
        tmp = jobdir / "execution_boundary.json.tmp"
        tmp.write_text(json.dumps(boundary, sort_keys=True, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, jobdir / "execution_boundary.json")

    @staticmethod
    def _record(jobdir: Path, frames: list[dict]) -> None:
        """Persist the terminal result atomically so a retry of the same request replays it."""
        tmp = jobdir / "result.ndjson.tmp"
        tmp.write_text("".join(json.dumps(f) + "\n" for f in frames), encoding="utf-8")
        os.replace(tmp, jobdir / "result.ndjson")


def make_server(root: Path, token: str, host: str = "127.0.0.1", port: int = 8787) -> ThreadingHTTPServer:
    if not token or len(token) < 16:
        raise SystemExit("OSIRIS_CLI_WORKER_TOKEN must be set (at least 16 characters)")
    if not sys.executable:
        raise SystemExit("cannot determine the Python interpreter (sys.executable is empty); start the worker by absolute path")
    try:
        validated_host = assert_loopback_bind_host(host)
    except BoundaryRefusal as exc:
        raise SystemExit(f"refusing non-loopback worker bind: {exc}") from exc
    if not isinstance(root, Path):
        root = Path(root)
    if not root.exists() or not root.is_dir() or root.is_symlink():
        raise SystemExit("OSIRIS_WORKSPACE_ROOT must name an existing non-symlink directory")
    try:
        isolation_probe = probe_isolation_boundary(DEFAULT_WORKER_LIMITS)
        destination = resolve_execution_destination()
        git_rev = resolve_pinned_git_revision()
    except BoundaryRefusal as exc:
        raise SystemExit(f"isolation boundary verification failed: {exc}") from exc
    if "error" in provenance(git_rev, destination)["dnalang"]:
        raise SystemExit(f"{provenance(git_rev, destination)['dnalang']['error']}: install dnalang-core into this interpreter")
    srv = ThreadingHTTPServer((validated_host, port), Handler)
    srv.root = root.resolve()
    srv.boot_id = os.urandom(16).hex()
    srv.token = token
    srv.isolation_limits = DEFAULT_WORKER_LIMITS
    srv.isolation_probe = isolation_probe
    srv.execution_destination = destination
    srv.pinned_git_revision = git_rev
    srv.allowed_executables = frozenset({Path(sys.executable).resolve()})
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
