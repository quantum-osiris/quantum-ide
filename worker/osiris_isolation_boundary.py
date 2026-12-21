#!/usr/bin/env python3
"""Hardened CLI Worker Execution & Process Isolation Boundary (`osiris.worker-boundary.v1`).

Enforces fail-closed execution invariants for every subprocess spawned by `worker/`:
  1. Explicit provenance: records `execution_destination`, `confined_workspace_root`, and
     `pinned_git_revision` on every execution.
  2. SafePathGuard workspace confinement: uses `Path.resolve()` + `Path.is_relative_to(...)`,
     rejects intermediate symlinks, and blocks `.env*`, `*.pem`, `*.key`, `*apikey*.json`,
     `*.age`, `id_ed25519*`, `id_rsa*`, `.ssh`, `.gnupg`, `.aws`, `.git`, `.netrc`, and history files.
  3. Allowlisted executables with `shell=False`: rejects shell binaries (`sh`, `bash`, `zsh`, ...),
     relative executable names, NUL bytes, newlines, control characters, path traversal, and
     shell-dispatch metacharacters.
  4. Verified POSIX `resource` rlimits (`RLIMIT_CPU`, `RLIMIT_AS`, `RLIMIT_FSIZE`, `RLIMIT_NPROC`,
     `RLIMIT_NOFILE`, `RLIMIT_CORE=0`) tested via a real child-process isolation probe, explicitly
     disclosing `is_sandbox: False` (process rlimits + static validation, NOT a kernel mount/PID/net
     namespace) and failing closed whenever the probe or workspace check fails.

Pure Python stdlib only.
"""

from __future__ import annotations

import dataclasses
import fnmatch
import ipaddress
import json
import os
import re
import subprocess
import sys
import time
from collections.abc import Mapping, Sequence, Set as AbstractSet
from pathlib import Path
from typing import Any

try:
    import resource as _posix_resource
except ImportError:  # pragma: no cover - non-POSIX host fails closed in probe_isolation_boundary
    _posix_resource = None  # type: ignore[assignment]

BOUNDARY_SCHEMA_VERSION = "osiris.worker-boundary.v1"

GIT_REVISION_RE = re.compile(r"^[0-9a-f]{7,64}$")
DESTINATION_ID_RE = re.compile(r"^[A-Za-z0-9._:-]{3,120}$")
LOOPBACK_HOSTNAMES = frozenset({"localhost"})

# Forbidden shell interpreters that must never appear in an executable allowlist.
FORBIDDEN_SHELL_BINARIES = frozenset(
    {
        "sh",
        "bash",
        "dash",
        "zsh",
        "ksh",
        "csh",
        "tcsh",
        "fish",
        "busybox",
        "cmd",
        "cmd.exe",
        "powershell",
        "powershell.exe",
        "pwsh",
        "pwsh.exe",
    }
)

# Forbidden directory or filename exact segments (lowercased).
DENIED_PATH_SEGMENTS = frozenset(
    {
        ".ssh",
        ".gnupg",
        ".aws",
        ".kube",
        ".git",
        ".netrc",
        ".npmrc",
        ".pypirc",
        ".pgpass",
        ".bash_history",
        ".zsh_history",
        "authorized_keys",
        "known_hosts",
    }
)

# Forbidden filename glob patterns (matched against lowercased segment/basename).
DENIED_FILENAME_PATTERNS = (
    ".env",
    ".env.*",
    "*.env",
    "envdotlocal*",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.jks",
    "*.keystore",
    "*apikey*.json",
    "*api_key*.json",
    "*service_account*.json",
    "*service-account*.json",
    "*credentials*.json",
    "*client_secret*.json",
    "*.age",
    "id_rsa*",
    "id_ed25519*",
    "id_ecdsa*",
    "id_dsa*",
)

# Shell-dispatch metacharacters rejected in argv tokens.
SHELL_METACHAR_SUBSTRINGS = (";", "|", "&", "`", "$(", "${", ">", "<")

ALLOWED_CHILD_ENV_KEYS = frozenset(
    {
        "PATH",
        "PYTHONNOUSERSITE",
        "HOME",
        "LANG",
        "PYTHONPATH",
    }
)


class BoundaryRefusal(Exception):
    """Raised when any isolation, path confinement, secret guard, or allowlist gate fails."""

    def __init__(self, message: str, *, error_code: str = "BOUNDARY_REFUSED", exit_code: int = 2) -> None:
        super().__init__(message)
        self.error_code = error_code
        self.exit_code = exit_code


@dataclasses.dataclass(frozen=True)
class IsolationLimits:
    """Child-process POSIX resource rlimits enforced via `preexec_fn`."""

    cpu_seconds: int = 60
    address_space_bytes: int = 4 * 1024 * 1024 * 1024  # 4 GiB virtual address ceiling
    file_size_bytes: int = 64 * 1024 * 1024             # 64 MiB max single file write
    max_processes: int = 1024                           # UID process/thread ceiling (OpenBLAS-safe)
    open_files: int = 256                               # File descriptor ceiling

    def validate(self) -> None:
        if self.cpu_seconds < 1 or self.cpu_seconds > 3600:
            raise BoundaryRefusal("cpu_seconds must be in 1..3600", error_code="INVALID_RLIMIT_CONFIG")
        if self.address_space_bytes < 32 * 1024 * 1024:
            raise BoundaryRefusal("address_space_bytes must be >= 32 MiB", error_code="INVALID_RLIMIT_CONFIG")
        if self.file_size_bytes < 1024:
            raise BoundaryRefusal("file_size_bytes must be >= 1024 bytes", error_code="INVALID_RLIMIT_CONFIG")
        if self.max_processes < 8:
            raise BoundaryRefusal("max_processes must be >= 8", error_code="INVALID_RLIMIT_CONFIG")
        if self.open_files < 16:
            raise BoundaryRefusal("open_files must be >= 16", error_code="INVALID_RLIMIT_CONFIG")


@dataclasses.dataclass(frozen=True)
class ConfinedExecutionResult:
    returncode: int
    stdout: str
    stderr: str
    duration_ms: int
    boundary: dict[str, Any]


def _has_control_chars(value: str) -> bool:
    for ch in value:
        code = ord(ch)
        if code < 0x20 or code == 0x7F:
            return True
    return False


def assert_loopback_bind_host(host: str) -> str:
    """Fail-closed loopback bind check (Invariant I4: never 0.0.0.0, ::, or non-loopback IP)."""
    if not isinstance(host, str):
        raise BoundaryRefusal("bind host must be a string", error_code="NON_LOOPBACK_BIND_REFUSED")
    cleaned = host.strip()
    if not cleaned or _has_control_chars(cleaned):
        raise BoundaryRefusal("bind host cannot be empty or contain control characters", error_code="NON_LOOPBACK_BIND_REFUSED")
    if cleaned in LOOPBACK_HOSTNAMES:
        return cleaned
    unbracketed = cleaned[1:-1] if cleaned.startswith("[") and cleaned.endswith("]") else cleaned
    try:
        addr = ipaddress.ip_address(unbracketed)
    except ValueError as exc:
        raise BoundaryRefusal(
            f"refusing non-loopback bind host {host!r}",
            error_code="NON_LOOPBACK_BIND_REFUSED",
        ) from exc
    if not addr.is_loopback or addr.is_unspecified:
        raise BoundaryRefusal(
            f"refusing non-loopback or wildcard bind host {host!r}",
            error_code="NON_LOOPBACK_BIND_REFUSED",
        )
    return cleaned


def is_secret_or_sensitive_segment(segment: str) -> bool:
    lower = segment.strip().lower()
    if not lower:
        return False
    if lower in DENIED_PATH_SEGMENTS:
        return True
    return any(fnmatch.fnmatchcase(lower, pat) for pat in DENIED_FILENAME_PATTERNS)


def assert_not_secret_or_sensitive_path(raw_path: str | Path) -> None:
    """Blocks `.env*`, `*.pem`, `*.key`, `*apikey*.json`, `*.age`, `id_ed25519*`, `.ssh`, etc."""
    text = str(raw_path)
    if not text or _has_control_chars(text):
        raise BoundaryRefusal(
            f"unsafe input path {raw_path!r}: empty or contains control/NUL/newline bytes",
            error_code="PATH_CONFINEMENT_VIOLATION",
        )
    normalized = text.replace("\\", "/")
    segments = [seg for seg in normalized.split("/") if seg]
    for seg in segments:
        if is_secret_or_sensitive_segment(seg):
            raise BoundaryRefusal(
                f"unsafe input path {raw_path!r}: blocked sensitive or credential pattern ({seg!r})",
                error_code="SECRET_PATH_BLOCKED",
            )


def confine_workspace_path(
    workspace_root: Path,
    candidate: str | Path,
    *,
    must_be_relative: bool = True,
    reject_symlinks: bool = True,
) -> Path:
    """Resolves `candidate` under `workspace_root` using `Path.resolve()` + `is_relative_to`.

    Rejects NUL/newlines, secret patterns, traversal segments (`.`, `..`), intermediate symlinks,
    and any path resolving outside `workspace_root`.
    """
    if not isinstance(workspace_root, Path):
        workspace_root = Path(workspace_root)
    root_text = str(workspace_root)
    if not root_text or _has_control_chars(root_text):
        raise BoundaryRefusal("invalid workspace root path", error_code="PATH_CONFINEMENT_VIOLATION")
    if reject_symlinks and workspace_root.is_symlink():
        raise BoundaryRefusal("workspace root cannot be a symlink", error_code="PATH_CONFINEMENT_VIOLATION")

    resolved_root = workspace_root.resolve()
    cand_text = str(candidate)
    if not cand_text or _has_control_chars(cand_text):
        raise BoundaryRefusal(
            f"unsafe input path {candidate!r}: empty or contains control bytes",
            error_code="PATH_CONFINEMENT_VIOLATION",
        )

    assert_not_secret_or_sensitive_path(cand_text)

    if must_be_relative:
        if "\\" in cand_text or cand_text.startswith("/") or cand_text.endswith("/"):
            raise BoundaryRefusal(
                f"unsafe input path {candidate!r}: relative POSIX path required",
                error_code="PATH_CONFINEMENT_VIOLATION",
            )
        if re.match(r"^[A-Za-z]:", cand_text):
            raise BoundaryRefusal(
                f"unsafe input path {candidate!r}: drive-prefixed path refused",
                error_code="PATH_CONFINEMENT_VIOLATION",
            )
        parts = cand_text.split("/")
        if any(p in ("", ".", "..") for p in parts):
            raise BoundaryRefusal(
                f"unsafe input path {candidate!r}: traversal segment refused",
                error_code="PATH_CONFINEMENT_VIOLATION",
            )
        raw_target = workspace_root / cand_text
    else:
        raw_target = Path(cand_text) if Path(cand_text).is_absolute() else (workspace_root / cand_text)

    if reject_symlinks:
        # Inspect every existing component from resolved_root down to raw_target before resolving.
        try:
            rel_parts = raw_target.absolute().relative_to(workspace_root.absolute()).parts
        except ValueError as exc:
            raise BoundaryRefusal(
                f"path {candidate!r} escapes confined workspace root",
                error_code="PATH_CONFINEMENT_VIOLATION",
            ) from exc
        cursor = workspace_root.absolute()
        for part in rel_parts:
            cursor = cursor / part
            if cursor.is_symlink():
                raise BoundaryRefusal(
                    f"symlink component {part!r} refused inside confined workspace",
                    error_code="PATH_CONFINEMENT_VIOLATION",
                )

    resolved_target = raw_target.resolve()
    if not resolved_target.is_relative_to(resolved_root):
        raise BoundaryRefusal(
            f"path {candidate!r} escapes confined workspace root {str(resolved_root)!r}",
            error_code="PATH_CONFINEMENT_VIOLATION",
        )
    assert_not_secret_or_sensitive_path(resolved_target.relative_to(resolved_root) if resolved_target != resolved_root else Path("."))
    return resolved_target


def resolve_execution_destination(explicit: str | None = None) -> str:
    raw = (explicit or os.environ.get("OSIRIS_WORKER_DESTINATION") or "local-cli-worker-loopback").strip()
    if not DESTINATION_ID_RE.fullmatch(raw) or _has_control_chars(raw):
        raise BoundaryRefusal(
            f"invalid execution destination identifier {raw!r}",
            error_code="INVALID_EXECUTION_DESTINATION",
        )
    return raw


def _read_git_head_sha_pure(repo_dir: Path) -> str | None:
    """Reads the pinned commit SHA directly from `.git/` metadata without spawning `git`."""
    cur = repo_dir.resolve()
    git_dir: Path | None = None
    for parent in (cur, *cur.parents):
        dot_git = parent / ".git"
        if dot_git.is_dir() and not dot_git.is_symlink():
            git_dir = dot_git
            break
        if dot_git.is_file() and not dot_git.is_symlink():
            first = dot_git.read_text(encoding="utf-8", errors="replace").strip()
            if first.startswith("gitdir:"):
                rel = first[len("gitdir:") :].strip()
                candidate = (parent / rel).resolve()
                if candidate.is_dir():
                    git_dir = candidate
                    break
    if git_dir is None:
        return None

    head_file = git_dir / "HEAD"
    if not head_file.is_file():
        return None
    head_val = head_file.read_text(encoding="utf-8", errors="replace").strip().lower()
    if GIT_REVISION_RE.fullmatch(head_val):
        return head_val
    if head_val.startswith("ref:"):
        ref_rel = head_file.read_text(encoding="utf-8", errors="replace").strip()[4:].strip()
        if ".." in ref_rel or ref_rel.startswith("/"):
            return None
        ref_file = (git_dir / ref_rel).resolve()
        if ref_file.is_relative_to(git_dir.resolve()) and ref_file.is_file():
            sha = ref_file.read_text(encoding="utf-8", errors="replace").strip().lower()
            if GIT_REVISION_RE.fullmatch(sha):
                return sha
        packed = git_dir / "packed-refs"
        if packed.is_file():
            for line in packed.read_text(encoding="utf-8", errors="replace").splitlines():
                cleaned = line.strip()
                if not cleaned or cleaned.startswith(("#", "^")):
                    continue
                parts = cleaned.split()
                if len(parts) == 2 and parts[1] == ref_rel and GIT_REVISION_RE.fullmatch(parts[0].lower()):
                    return parts[0].lower()
    return None


def resolve_pinned_git_revision(
    explicit_revision: str | None = None,
    repo_dir: Path | None = None,
) -> str:
    """Validates or resolves the worker's pinned git revision (lowercase 7..64 hex or `unpinned`)."""
    candidate = explicit_revision if explicit_revision is not None else os.environ.get("OSIRIS_WORKER_SOURCE_COMMIT")
    if candidate is not None and candidate.strip() != "":
        cleaned = candidate.strip().lower()
        if _has_control_chars(cleaned) or not GIT_REVISION_RE.fullmatch(cleaned):
            raise BoundaryRefusal(
                f"invalid git revision {candidate!r} (expected 7..64 lowercase hex commit SHA)",
                error_code="INVALID_GIT_REVISION",
            )
        return cleaned

    detected = _read_git_head_sha_pure(repo_dir or Path(__file__).resolve().parent)
    return detected if detected is not None else "unpinned"


def validate_allowlisted_command(
    argv: Sequence[str],
    allowed_executables: AbstractSet[Path],
) -> list[str]:
    """Validates `argv` for `shell=False` execution against an explicit absolute executable allowlist."""
    if not isinstance(argv, (list, tuple)) or len(argv) == 0:
        raise BoundaryRefusal("argv must be a non-empty sequence of strings", error_code="UNSAFE_ARGV")
    if not allowed_executables:
        raise BoundaryRefusal("allowed_executables cannot be empty", error_code="DISALLOWED_EXECUTABLE")

    normalized_allowlist: set[Path] = set()
    for allowed in allowed_executables:
        ap = Path(allowed)
        if not ap.is_absolute():
            raise BoundaryRefusal(
                f"allowlisted executable {str(allowed)!r} must be an absolute path",
                error_code="DISALLOWED_EXECUTABLE",
            )
        resolved_allowed = ap.resolve()
        if resolved_allowed.name.lower() in FORBIDDEN_SHELL_BINARIES or ap.name.lower() in FORBIDDEN_SHELL_BINARIES:
            raise BoundaryRefusal(
                f"shell binary {ap.name!r} is permanently forbidden in executable allowlists",
                error_code="DISALLOWED_EXECUTABLE",
            )
        normalized_allowlist.add(resolved_allowed)

    validated: list[str] = []
    for idx, token in enumerate(argv):
        if not isinstance(token, str) or len(token) == 0:
            raise BoundaryRefusal(f"argv[{idx}] must be a non-empty string", error_code="UNSAFE_ARGV")
        if len(token) > 4096:
            raise BoundaryRefusal(f"argv[{idx}] exceeds 4096-byte token limit", error_code="UNSAFE_ARGV")
        if _has_control_chars(token):
            raise BoundaryRefusal(
                f"argv[{idx}] contains forbidden NUL, newline, or control character",
                error_code="UNSAFE_ARGV",
            )
        if any(meta in token for meta in SHELL_METACHAR_SUBSTRINGS):
            raise BoundaryRefusal(
                f"argv[{idx}] contains forbidden shell-dispatch metacharacter",
                error_code="UNSAFE_ARGV",
            )
        # Every token that looks like a file path or dotfile is checked against secret-path rules.
        if idx > 0 and not token.startswith("-"):
            for seg in token.replace("\\", "/").split("/"):
                if seg in ("..",):
                    raise BoundaryRefusal(
                        f"argv[{idx}] contains path traversal segment '..'",
                        error_code="PATH_CONFINEMENT_VIOLATION",
                    )
                if is_secret_or_sensitive_segment(seg):
                    raise BoundaryRefusal(
                        f"argv[{idx}] references blocked sensitive or credential file {seg!r}",
                        error_code="SECRET_PATH_BLOCKED",
                    )
        validated.append(token)

    exe_raw = Path(validated[0])
    if not exe_raw.is_absolute():
        raise BoundaryRefusal(
            f"executable {validated[0]!r} must be an absolute path",
            error_code="DISALLOWED_EXECUTABLE",
        )
    if exe_raw.name.lower() in FORBIDDEN_SHELL_BINARIES:
        raise BoundaryRefusal(
            f"shell interpreter {exe_raw.name!r} is forbidden",
            error_code="DISALLOWED_EXECUTABLE",
        )
    resolved_exe = exe_raw.resolve()
    if resolved_exe.name.lower() in FORBIDDEN_SHELL_BINARIES:
        raise BoundaryRefusal(
            f"executable resolves to forbidden shell interpreter {resolved_exe.name!r}",
            error_code="DISALLOWED_EXECUTABLE",
        )
    if resolved_exe not in normalized_allowlist:
        raise BoundaryRefusal(
            f"executable {validated[0]!r} (resolved {str(resolved_exe)!r}) is not in allowlist",
            error_code="DISALLOWED_EXECUTABLE",
        )
    if not resolved_exe.is_file() or not os.access(resolved_exe, os.X_OK):
        raise BoundaryRefusal(
            f"allowlisted executable {str(resolved_exe)!r} is missing or not executable",
            error_code="DISALLOWED_EXECUTABLE",
        )
    validated[0] = str(resolved_exe)
    return validated


def _clamp_rlimit_pair(desired: int, current_hard: int, rlim_inf: int) -> tuple[int, int]:
    if current_hard == rlim_inf or current_hard < 0:
        return (desired, desired)
    clamped = min(desired, current_hard)
    if clamped <= 0:
        raise ValueError(f"Invalid clamped rlimit {clamped} from desired={desired}, hard={current_hard}")
    return (clamped, clamped)


def _compute_rlimit_plan(limits: IsolationLimits) -> list[tuple[str, int, tuple[int, int]]]:
    if _posix_resource is None or os.name != "posix":
        raise BoundaryRefusal(
            "POSIX resource rlimits are unavailable on this platform; failing closed",
            error_code="ISOLATION_PROBE_FAILED",
        )
    limits.validate()
    rlim_inf = getattr(_posix_resource, "RLIM_INFINITY", -1)
    specs: list[tuple[str, int]] = [
        ("RLIMIT_CPU", limits.cpu_seconds),
        ("RLIMIT_AS", limits.address_space_bytes),
        ("RLIMIT_FSIZE", limits.file_size_bytes),
        ("RLIMIT_NOFILE", limits.open_files),
    ]
    if hasattr(_posix_resource, "RLIMIT_NPROC"):
        specs.append(("RLIMIT_NPROC", limits.max_processes))

    plan: list[tuple[str, int, tuple[int, int]]] = []
    for name, desired in specs:
        res_id = getattr(_posix_resource, name, None)
        if res_id is None:
            raise BoundaryRefusal(
                f"required POSIX rlimit {name} is missing on this host",
                error_code="ISOLATION_PROBE_FAILED",
            )
        _, hard = _posix_resource.getrlimit(res_id)
        pair = _clamp_rlimit_pair(desired, hard, rlim_inf)
        plan.append((name, res_id, pair))

    if hasattr(_posix_resource, "RLIMIT_CORE"):
        plan.append(("RLIMIT_CORE", int(_posix_resource.RLIMIT_CORE), (0, 0)))
    return plan


def build_rlimit_preexec(limits: IsolationLimits):
    """Builds a `preexec_fn` closure applying irreversible soft+hard POSIX rlimits in the child."""
    plan = _compute_rlimit_plan(limits)
    res_mod = _posix_resource
    assert res_mod is not None

    def _apply_child_rlimits() -> None:
        for _, res_id, pair in plan:
            res_mod.setrlimit(res_id, pair)

    return _apply_child_rlimits


_CHILD_PROBE_CODE = (
    "import json, resource\n"
    "names = ['RLIMIT_CPU', 'RLIMIT_AS', 'RLIMIT_FSIZE', 'RLIMIT_NOFILE', 'RLIMIT_NPROC', 'RLIMIT_CORE']\n"
    "out = {}\n"
    "for n in names:\n"
    "    if hasattr(resource, n):\n"
    "        s, h = resource.getrlimit(getattr(resource, n))\n"
    "        out[n] = [s, h]\n"
    "print(json.dumps(out))\n"
)


def probe_isolation_boundary(
    limits: IsolationLimits | None = None,
    *,
    python_executable: Path | None = None,
) -> dict[str, Any]:
    """Spawns a minimal isolated probe child with `shell=False` + `preexec_fn` to verify rlimits take effect.

    Explicitly discloses `is_sandbox: False` (POSIX rlimits + static validation, not a kernel namespace),
    and raises `BoundaryRefusal` (fail-closed) if rlimits cannot be applied or verified.
    """
    effective_limits = limits or IsolationLimits()
    exe = Path(python_executable or sys.executable)
    validated_argv = validate_allowlisted_command(
        [str(exe.resolve()), "-I", "-S", "-"],
        {exe.resolve()},
    )
    plan = _compute_rlimit_plan(effective_limits)
    expected_by_name = {name: pair for name, _, pair in plan}
    preexec = build_rlimit_preexec(effective_limits)

    try:
        proc = subprocess.run(
            validated_argv,
            # Keep the fixed multiline probe out of argv, where control characters are forbidden.
            input=_CHILD_PROBE_CODE,
            shell=False,
            preexec_fn=preexec,
            env={"PATH": "/usr/bin:/bin", "PYTHONNOUSERSITE": "1", "LANG": "C.UTF-8"},
            capture_output=True,
            text=True,
            timeout=10,
            check=False,
        )
    except Exception as exc:
        raise BoundaryRefusal(
            f"isolation probe subprocess failed to execute: {exc}",
            error_code="ISOLATION_PROBE_FAILED",
        ) from exc

    if proc.returncode != 0:
        raise BoundaryRefusal(
            f"isolation probe exited with status {proc.returncode}: {proc.stderr.strip()}",
            error_code="ISOLATION_PROBE_FAILED",
        )

    try:
        observed = json.loads(proc.stdout.strip())
    except Exception as exc:
        raise BoundaryRefusal(
            f"isolation probe emitted malformed JSON: {exc}",
            error_code="ISOLATION_PROBE_FAILED",
        ) from exc

    if not isinstance(observed, dict):
        raise BoundaryRefusal("isolation probe payload must be an object", error_code="ISOLATION_PROBE_FAILED")

    applied: dict[str, dict[str, int]] = {}
    for name, (exp_soft, exp_hard) in expected_by_name.items():
        pair = observed.get(name)
        if not (isinstance(pair, list) and len(pair) == 2 and all(isinstance(v, int) for v in pair)):
            raise BoundaryRefusal(
                f"isolation probe did not report {name}",
                error_code="ISOLATION_PROBE_FAILED",
            )
        obs_soft, obs_hard = pair[0], pair[1]
        if name == "RLIMIT_CORE":
            if obs_soft != 0 or obs_hard != 0:
                raise BoundaryRefusal(
                    f"RLIMIT_CORE failed verification (observed {pair})",
                    error_code="ISOLATION_PROBE_FAILED",
                )
        elif obs_soft <= 0 or obs_hard <= 0 or obs_soft > exp_soft or obs_hard > exp_hard:
            raise BoundaryRefusal(
                f"{name} failed verification: expected <= ({exp_soft}, {exp_hard}), observed ({obs_soft}, {obs_hard})",
                error_code="ISOLATION_PROBE_FAILED",
            )
        applied[name] = {"soft": obs_soft, "hard": obs_hard}

    return {
        "ok": True,
        "probe_verified": True,
        "is_sandbox": False,
        "isolation_model": "posix_rlimits_and_static_confinement",
        "disclosure": (
            "POSIX resource rlimits + allowlisted executable (shell=False) + SafePathGuard workspace "
            "confinement; NOT a kernel mount/PID/network namespace sandbox."
        ),
        "platform": sys.platform,
        "rlimits_applied": applied,
    }


def validate_child_environment(env: Mapping[str, str], confined_root: Path) -> dict[str, str]:
    """Ensures the child process receives ONLY scrub-approved variables and a confined HOME."""
    unexpected = set(env.keys()) - ALLOWED_CHILD_ENV_KEYS
    if unexpected:
        raise BoundaryRefusal(
            f"child environment contains unapproved keys: {sorted(unexpected)}",
            error_code="UNSAFE_CHILD_ENV",
        )
    out: dict[str, str] = {}
    for k, v in env.items():
        if not isinstance(k, str) or not isinstance(v, str) or _has_control_chars(k) or _has_control_chars(v):
            raise BoundaryRefusal(f"invalid child environment entry for {k!r}", error_code="UNSAFE_CHILD_ENV")
        out[k] = v
    home_val = out.get("HOME")
    if not home_val:
        raise BoundaryRefusal("child environment requires a confined HOME path", error_code="UNSAFE_CHILD_ENV")
    confine_workspace_path(confined_root, Path(home_val), must_be_relative=False, reject_symlinks=True)
    return out


def execute_confined_command(
    *,
    argv: Sequence[str],
    cwd: Path,
    confined_workspace_root: Path,
    allowed_executables: AbstractSet[Path],
    env: Mapping[str, str],
    execution_destination: str | None = None,
    pinned_git_revision: str | None = None,
    limits: IsolationLimits | None = None,
    timeout_s: int = 60,
    verified_probe: Mapping[str, Any] | None = None,
) -> ConfinedExecutionResult:
    """Executes an allowlisted command inside a confined workspace directory with verified POSIX rlimits."""
    if not isinstance(confined_workspace_root, Path):
        confined_workspace_root = Path(confined_workspace_root)
    if not confined_workspace_root.exists() or not confined_workspace_root.is_dir() or confined_workspace_root.is_symlink():
        raise BoundaryRefusal(
            "confined_workspace_root must be an existing non-symlink directory",
            error_code="PATH_CONFINEMENT_VIOLATION",
        )
    resolved_root = confined_workspace_root.resolve()
    resolved_cwd = confine_workspace_path(resolved_root, cwd, must_be_relative=False, reject_symlinks=True)
    if not resolved_cwd.exists() or not resolved_cwd.is_dir():
        raise BoundaryRefusal(
            "working directory does not exist inside confined_workspace_root",
            error_code="PATH_CONFINEMENT_VIOLATION",
        )

    destination = resolve_execution_destination(execution_destination)
    git_rev = resolve_pinned_git_revision(pinned_git_revision)
    validated_argv = validate_allowlisted_command(argv, allowed_executables)
    scrubbed_env = validate_child_environment(env, resolved_root)

    if timeout_s < 1 or timeout_s > 600:
        raise BoundaryRefusal("timeout_s must be between 1 and 600 seconds", error_code="INVALID_TIMEOUT")

    effective_limits = limits or IsolationLimits(cpu_seconds=min(3600, max(5, timeout_s + 5)))
    probe = dict(verified_probe) if verified_probe is not None else probe_isolation_boundary(
        effective_limits, python_executable=Path(validated_argv[0])
    )
    if probe.get("ok") is not True or probe.get("probe_verified") is not True:
        raise BoundaryRefusal(
            "isolation boundary probe is not verified; refusing command execution",
            error_code="ISOLATION_PROBE_FAILED",
        )
    if probe.get("is_sandbox") is not False:
        raise BoundaryRefusal(
            "isolation disclosure invariant violated: is_sandbox must be False",
            error_code="ISOLATION_DISCLOSURE_INVALID",
        )

    preexec = build_rlimit_preexec(effective_limits)
    boundary_record: dict[str, Any] = {
        "schema_version": BOUNDARY_SCHEMA_VERSION,
        "execution_destination": destination,
        "confined_workspace_root": str(resolved_root),
        "working_directory": str(resolved_cwd),
        "pinned_git_revision": git_rev,
        "executable": validated_argv[0],
        "shell": False,
        "is_sandbox": False,
        "isolation_model": str(probe.get("isolation_model", "posix_rlimits_and_static_confinement")),
        "probe_verified": True,
        "rlimits": probe.get("rlimits_applied", {}),
    }

    started = time.monotonic()
    # Python uses argv[0] to locate pyvenv.cfg. Keep the worker's venv path
    # while executing the resolved binary checked against the allowlist.
    executable = validated_argv[0]
    if argv[0] == sys.executable:
        validated_argv[0] = sys.executable
    proc = subprocess.run(
        validated_argv,
        executable=executable,
        cwd=resolved_cwd,
        env=scrubbed_env,
        shell=False,
        preexec_fn=preexec,
        capture_output=True,
        text=True,
        timeout=timeout_s,
        check=False,
    )
    duration_ms = max(1, int((time.monotonic() - started) * 1000))
    return ConfinedExecutionResult(
        returncode=proc.returncode,
        stdout=proc.stdout,
        stderr=proc.stderr,
        duration_ms=duration_ms,
        boundary=boundary_record,
    )
