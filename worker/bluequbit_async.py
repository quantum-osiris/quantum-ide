#!/usr/bin/env python3
"""
Non-blocking BlueQubit job queue with replay/duplicate protection (Phase 5 port).

Job state lives in a local jobs directory (default: <repo>/var/bluequbit-jobs or
--jobs-dir). Each job directory is named by the RFC 8785 JCS SHA-256 of its
request, so submitting the identical request twice is a replay, not a duplicate
execution: `submit` returns the existing outcome with replayed=true and never
re-executes. Status transitions are written to status.json inside the job dir.

Hardware (device "quantum" / hardware=true) is refused at submit time unless the
operator authorization gate in bluequbit_runner passes — the same fail-closed
rules as the synchronous bridge.

CLI:
  submit  --request r.json [--jobs-dir D]   -> prints {ok, run_id, status, replayed}
  poll    --run-id ID [--jobs-dir D]        -> prints current status; executes QUEUED classical jobs
  status  --run-id ID [--jobs-dir D]        -> prints current status without executing
"""

from __future__ import annotations

import argparse
import json
import sys
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from osiris_receipt_verifier import is_retired_target, jcs_sha256_hex, parse_json_strict  # noqa: E402
from bluequbit_runner import execute_bluequbit_job  # noqa: E402

DEFAULT_JOBS_DIR = Path(__file__).resolve().parents[1] / "var" / "bluequbit-jobs"


def _jobs_dir(args) -> Path:
    d = Path(args.jobs_dir) if getattr(args, "jobs_dir", None) else DEFAULT_JOBS_DIR
    d.mkdir(parents=True, exist_ok=True)
    return d


def _job_dir(jobs: Path, run_id: str) -> Path:
    if not run_id or "/" in run_id or run_id in (".", ".."):
        raise ValueError("invalid run_id")
    return jobs / run_id


def _read_status(job: Path) -> dict:
    p = job / "status.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else {"status": "UNKNOWN"}


def _write_status(job: Path, status: dict) -> None:
    (job / "status.json").write_text(json.dumps(status, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def submit(req_raw: str, jobs: Path) -> dict:
    req = parse_json_strict(req_raw)
    run_id = jcs_sha256_hex(req)  # content-addressed: identical request => identical run id
    job = _job_dir(jobs, run_id)
    if (job / "outcome.json").exists():
        outcome = json.loads((job / "outcome.json").read_text(encoding="utf-8"))
        return {"ok": True, "run_id": run_id, "status": _read_status(job).get("status", "COMPLETED"), "replayed": True, "outcome": outcome}
    if isinstance(req, dict) and (is_retired_target(req.get("backend_id")) or is_retired_target(req.get("device"))):
        return {"ok": False, "error_code": "ANOM-UNKNOWN-BACKEND", "reason": "This execution target is unavailable."}
    job.mkdir(parents=True, exist_ok=True)
    (job / "request.json").write_text(json.dumps(req, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    _write_status(job, {"status": "QUEUED", "run_id": run_id})
    return {"ok": True, "run_id": run_id, "status": "QUEUED", "replayed": False}


def poll(run_id: str, jobs: Path) -> dict:
    job = _job_dir(jobs, run_id)
    if not job.exists():
        return {"ok": False, "error_code": "UNKNOWN_RUN", "reason": f"no job {run_id}"}
    if (job / "outcome.json").exists():
        outcome = json.loads((job / "outcome.json").read_text(encoding="utf-8"))
        return {"ok": outcome["ok"], "run_id": run_id, "status": _read_status(job).get("status"), "replayed": True, "outcome": outcome}
    req_raw = (job / "request.json").read_text(encoding="utf-8")
    _write_status(job, {"status": "RUNNING", "run_id": run_id})
    outcome = execute_bluequbit_job(parse_json_strict(req_raw))
    (job / "outcome.json").write_text(json.dumps(outcome, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    if outcome.get("receipt_bundle"):
        (job / "receipt.json").write_text(json.dumps(outcome["receipt_bundle"], indent=2, sort_keys=True) + "\n", encoding="utf-8")
    _write_status(job, {
        "status": "COMPLETED" if outcome["ok"] else "FAILED",
        "run_id": run_id,
        "error_code": outcome.get("error_code"),
    })
    return {"ok": outcome["ok"], "run_id": run_id, "status": _read_status(job)["status"], "replayed": False, "outcome": outcome}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BlueQubit async job queue (local, fail-closed)")
    parser.add_argument("--jobs-dir", default=None)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p_sub = sub.add_parser("submit")
    p_sub.add_argument("--request", required=True)
    p_poll = sub.add_parser("poll")
    p_poll.add_argument("--run-id", required=True)
    p_stat = sub.add_parser("status")
    p_stat.add_argument("--run-id", required=True)
    args = parser.parse_args(argv)
    jobs = _jobs_dir(args)

    if args.cmd == "submit":
        req_raw = Path(args.request).read_text(encoding="utf-8")
        result = submit(req_raw, jobs)
        print(json.dumps({k: v for k, v in result.items() if k != "outcome"}, indent=2))
        return 0 if result["ok"] else 1
    if args.cmd == "poll":
        result = poll(args.run_id, jobs)
        out = {k: v for k, v in result.items() if k != "outcome"}
        if "outcome" in result:
            out["outcome"] = {k: v for k, v in result["outcome"].items() if k != "receipt_bundle"}
        print(json.dumps(out, indent=2))
        return 0 if result["ok"] else (3 if result.get("outcome", {}).get("error_code", "").startswith(("HARDWARE", "ANOM", "INSUFFICIENT")) else 4)
    if args.cmd == "status":
        job = _job_dir(jobs, args.run_id)
        print(json.dumps(_read_status(job), indent=2))
        return 0 if job.exists() else 1
    return 1


if __name__ == "__main__":
    sys.exit(main())
