#!/usr/bin/env python3
"""
BlueQubit synchronous execution bridge (Phase 5 port, fail-closed).

Reads an `osiris.bluequbit-request.v1` JSON request (stdin or --request), routes
the device via the same rules as lib/bluequbit/router.ts, and:

  - CLASSICAL_SIMULATOR devices: builds a signed-shape `osiris.execution-capsule.v1`
    and delegates execution to the production component `worker/osiris_capsule_handler.py`
    (bit-identical Mulberry32 trajectory execution). The resulting
    `osiris.evidence-bundle.v2` receipt is re-canonicalized with RFC 8785 JCS
    (`jcs_canonicalize` from osiris_receipt_verifier — never json.dumps(sort_keys=True))
    and extended with G5 routing/depth/DD telemetry when supplied.
  - device "quantum" / hardware=true: REFUSED unless operator authorization env,
    BlueQubit credentials, an explicit physical backend id, and G4 power minimums
    are all present. There is no simulated-hardware fallback: the refusal is the
    correct behavior (exit code 3, no receipt emitted).

Exit codes: 0 ok (receipt written), 1 malformed request, 3 policy refusal,
4 execution failure.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from osiris_receipt_verifier import (  # noqa: E402
    MIN_HARDWARE_SHOTS,
    MIN_HARDWARE_TRIALS,
    jcs_canonicalize,
    jcs_sha256_hex,
    parse_json_strict,
    sha256_hex,
    validate_hardware_release_requirements,
)

REQUEST_SCHEMA = "osiris.bluequbit-request.v1"
ALLOWED_REQUEST_FIELDS = {
    "schema_version", "request_id", "source", "qasm", "device", "qubits", "shots",
    "seed", "trials", "noise", "hardware", "hardware_requested", "backend_id",
    "authorization", "routing", "workspace_id", "source_snapshot",
}
ALLOWED_ROUTING_FIELDS = {
    "logical_depth", "physical_depth", "physical_2q_gates", "swap_count", "dd_sequence", "topology",
}
CLASSICAL_DEVICES = {"cpu", "gpu", "mps.cpu", "mps.gpu", "pauli-path", "pauli-path.gpu"}
PHYSICAL_BACKEND_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$")
# Broker/device aliases that must never be accepted as a physical backend id (G2).
BROKER_ALIAS_DENYLIST = {"quantum", "cpu", "gpu", "mps", "sim", "simulator", "mock", "test"}


def _is_physical_backend_id(value: object) -> bool:
    return (
        isinstance(value, str)
        and bool(PHYSICAL_BACKEND_ID_RE.match(value))
        and value.lower() not in BROKER_ALIAS_DENYLIST
    )


def _refusal(error_code: str, reason: str) -> int:
    print(json.dumps({"ok": False, "error_code": error_code, "reason": reason}, indent=2))
    return 3


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def _check_hardware_gate(req: dict) -> tuple[bool, str, str]:
    """Returns (allowed, error_code, reason). Fail closed on every missing input."""
    if req.get("device") != "quantum" and not req.get("hardware") and not req.get("hardware_requested"):
        return True, "", ""
    if not req.get("hardware_requested") and req.get("device") == "quantum":
        return False, "HARDWARE_NOT_REQUESTED", 'device "quantum" requires hardware_requested: true'
    backend_id = req.get("backend_id")
    if not _is_physical_backend_id(backend_id):
        return False, "ANOM-UNKNOWN-BACKEND", (
            'device "quantum" is an opaque broker alias; an explicit physical QPU id '
            "(ibm_*, H2-1, Helios-1, ...) is required"
        )
    if not req.get("authorization"):
        return False, "HARDWARE_NOT_AUTHORIZED", "hardware dispatch requires an operator authorization token"
    if os.environ.get("OSIRIS_HARDWARE_AUTHORIZED") != "1" or not os.environ.get("BLUEQUBIT_API_KEY"):
        return False, "HARDWARE_NOT_AUTHORIZED", (
            "hardware dispatch is disabled: OSIRIS_HARDWARE_AUTHORIZED=1 and BLUEQUBIT_API_KEY "
            "are not both present in this environment"
        )
    token = os.environ.get("OSIRIS_HARDWARE_AUTHORIZATION_TOKEN")
    if token and req.get("authorization") != token:
        return False, "HARDWARE_NOT_AUTHORIZED", "authorization token does not match the operator-issued token"
    shots = req.get("shots")
    if not isinstance(shots, int) or isinstance(shots, bool) or shots < MIN_HARDWARE_SHOTS:
        return False, "INSUFFICIENT_POWER", f"PHYSICAL_QPU requires shots >= {MIN_HARDWARE_SHOTS} (got {shots!r})"
    trials = req.get("trials")
    if not isinstance(trials, int) or isinstance(trials, bool) or trials < MIN_HARDWARE_TRIALS:
        return False, "INSUFFICIENT_POWER", f"PHYSICAL_QPU requires trials >= {MIN_HARDWARE_TRIALS} (got {trials!r})"
    if not isinstance(req.get("routing"), dict):
        return False, "ANOM-MISSING-DEPTH-ROUTING", "PHYSICAL_QPU dispatch requires routing depth/SWAP/DD telemetry (G5)"
    return True, "", ""


def _build_capsule(req: dict) -> dict:
    """Build an osiris.execution-capsule.v1 around the request, JCS-hashed."""
    source = req["source"]
    qasm = req.get("qasm") or source
    noise = req.get("noise") or {"depolarizing": 0, "dephasing": 0, "readout": 0}
    request = {
        "request_id": req.get("request_id") or str(uuid.uuid4()),
        "source": source,
        "source_sha256": sha256_hex(source),
        "qasm": qasm,
        "qasm_sha256": sha256_hex(qasm),
        "shots": int(req["shots"]),
        "seed": int(req.get("seed", 20261117)),
        "noise": noise,
        "hardware": False,  # classical bridge: simulator only, never hardware: true
        "template_id": None,
    }
    now = datetime.now(timezone.utc)
    capsule = {
        "schema_version": "osiris.execution-capsule.v1",
        "canonicalization": "RFC-8785-JCS",
        "issuer": "quantum-ide-bluequbit-bridge",
        "issued_at": now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z",
        "expires_at": (now + timedelta(minutes=10)).strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z",
        "nonce": uuid.uuid4().hex,
        "scope": "simulation:execute",
        "handoff_reason": "bluequbit classical bridge (CLASSICAL_SIMULATOR)",
        "request": request,
    }
    capsule["capsule_sha256"] = jcs_sha256_hex(capsule)
    capsule["capsule_id"] = capsule["capsule_sha256"]
    return capsule


def _attach_routing_extension(bundle: dict, req: dict) -> dict:
    ext = {
        "schema_version": "dna-lang.provenance-extension.v2",
    }
    if isinstance(req.get("routing"), dict):
        ext["routing_depth"] = {k: req["routing"][k] for k in sorted(req["routing"]) if k in ALLOWED_ROUTING_FIELDS}
    if isinstance(req.get("source_snapshot"), dict):
        ext["source_snapshot"] = req["source_snapshot"]
    bundle["verification_extension"] = ext
    bundle["verification_extension_sha256"] = jcs_sha256_hex(ext)
    return bundle


def execute_bluequbit_job(req: dict) -> dict:
    """Returns the outcome dict; never raises for policy refusals."""
    allowed, code, reason = _check_hardware_gate(req)
    if not allowed:
        return {"ok": False, "error_code": code, "reason": reason, "receipt_bundle": None}

    device = req.get("device", "cpu")
    if device not in CLASSICAL_DEVICES:
        return {"ok": False, "error_code": "UNKNOWN_DEVICE", "reason": f"unknown BlueQubit device: {device!r}", "receipt_bundle": None}

    capsule = _build_capsule(req)
    with tempfile.TemporaryDirectory(prefix="bq-capsule-") as td:
        cap_path = Path(td) / "capsule.json"
        cap_path.write_text(jcs_canonicalize(capsule) + "\n", encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(Path(__file__).resolve().parent / "osiris_capsule_handler.py"),
             "run", "--capsule", str(cap_path)],
            capture_output=True, text=True, timeout=600,
        )
        if proc.returncode != 0:
            return {
                "ok": False, "error_code": "EXECUTION_FAILED",
                "reason": f"capsule handler exited {proc.returncode}: {proc.stderr.strip()[:400]}",
                "receipt_bundle": None,
            }
        try:
            outcome = json.loads(proc.stdout)
        except Exception as exc:
            return {"ok": False, "error_code": "EXECUTION_FAILED", "reason": f"unparseable handler output: {exc}", "receipt_bundle": None}

    bundle = outcome.get("receipt_bundle")
    if not bundle:
        return {"ok": False, "error_code": "EXECUTION_FAILED", "reason": "capsule handler produced no receipt bundle", "receipt_bundle": None}

    # Attach G5 routing telemetry / source snapshot when supplied; the receipt
    # itself stays a genuine product of the execution event above.
    if isinstance(req.get("routing"), dict) or isinstance(req.get("source_snapshot"), dict):
        bundle = _attach_routing_extension(bundle, req)

    # Self-check: the emitted bundle must pass the fail-closed v2 verifier.
    from osiris_receipt_verifier import verify_evidence_receipt_bundle
    report = verify_evidence_receipt_bundle(bundle)
    if not report["ok"]:
        return {"ok": False, "error_code": "RECEIPT_VERIFY_FAILED", "reason": "; ".join(report["errors"][:3]), "receipt_bundle": None}

    return {
        "ok": True,
        "replayed": bool(outcome.get("replayed")),
        "device": device,
        "execution_class": "CLASSICAL_SIMULATOR",
        "hardware": False,
        "receipt_bundle": bundle,
        "receipt_sha256": bundle["receipt"]["receipt_sha256"],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="BlueQubit fail-closed execution bridge")
    parser.add_argument("--request", help="Path to osiris.bluequbit-request.v1 JSON (default: stdin)")
    parser.add_argument("--out", help="Optional path to write the receipt bundle JSON")
    args = parser.parse_args(argv)

    raw = Path(args.request).read_text(encoding="utf-8") if args.request else sys.stdin.read()
    try:
        req = parse_json_strict(raw)
    except Exception as exc:
        print(json.dumps({"ok": False, "error_code": "MALFORMED_REQUEST", "reason": str(exc)}))
        return 1
    if not isinstance(req, dict) or req.get("schema_version") != REQUEST_SCHEMA:
        print(json.dumps({"ok": False, "error_code": "UNSUPPORTED_SCHEMA", "reason": f"expected {REQUEST_SCHEMA}"}))
        return 1
    unknown = sorted(set(req) - ALLOWED_REQUEST_FIELDS)
    if unknown:
        print(json.dumps({"ok": False, "error_code": "UNKNOWN_FIELDS", "reason": f"unknown request fields: {unknown}"}))
        return 1
    if not isinstance(req.get("source"), str) or not req["source"]:
        print(json.dumps({"ok": False, "error_code": "MALFORMED_REQUEST", "reason": "request.source is required"}))
        return 1
    if not isinstance(req.get("qubits"), int) or not isinstance(req.get("shots"), int):
        print(json.dumps({"ok": False, "error_code": "MALFORMED_REQUEST", "reason": "request.qubits and request.shots are required integers"}))
        return 1

    outcome = execute_bluequbit_job(req)
    if args.out and outcome.get("receipt_bundle"):
        Path(args.out).write_text(jcs_canonicalize(outcome["receipt_bundle"]) + "\n", encoding="utf-8")
    print(json.dumps({k: v for k, v in outcome.items() if k != "receipt_bundle"}, indent=2))
    return 0 if outcome["ok"] else (3 if outcome.get("error_code") in {
        "HARDWARE_NOT_AUTHORIZED", "HARDWARE_NOT_REQUESTED", "ANOM-UNKNOWN-BACKEND", "INSUFFICIENT_POWER",
        "ANOM-MISSING-DEPTH-ROUTING",
    } else 4)


if __name__ == "__main__":
    sys.exit(main())
