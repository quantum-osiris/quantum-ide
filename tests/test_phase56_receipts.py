#!/usr/bin/env python3
"""Phase 5-6 adversarial & regression coverage for evidence receipts (Python side).

Covers: empty/malformed receipts, hash tampering, unsupported schema versions,
execution-class impersonation, PHYSICAL_QPU release gate (G2/G4/G5), the
BlueQubit bridge (classical execution + fail-closed hardware refusal), async
replay protection, and the lattice sweep. Stdlib only; no network, no QPU.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "worker"))

from worker.osiris_receipt_verifier import (  # noqa: E402
    MIN_HARDWARE_SHOTS,
    MIN_HARDWARE_TRIALS,
    jcs_canonicalize,
    jcs_sha256_hex,
    validate_hardware_release_requirements,
    verify_evidence_receipt_bundle,
)

WORKER = ROOT / "worker"

BELL_QASM = (
    'OPENQASM 3.0;\ninclude "qelib1.inc";\nqubit[2] q;\nbit[2] c;\n'
    "h q[0];\ncx q[0], q[1];\nc[0] = measure q[0];\nc[1] = measure q[1];\n"
)

BQ_REQUEST = {
    "schema_version": "osiris.bluequbit-request.v1",
    "request_id": "py-test-0001",
    "source": BELL_QASM,
    "device": "cpu",
    "qubits": 2,
    "shots": 128,
    "seed": 42,
    "routing": {
        "logical_depth": 3,
        "physical_depth": 3,
        "physical_2q_gates": 1,
        "swap_count": 0,
        "dd_sequence": "NONE",
    },
}


def make_bundle() -> dict:
    """Genuine local execution via the production capsule handler."""
    from worker.bluequbit_runner import _build_capsule, execute_bluequbit_job

    capsule = _build_capsule(BQ_REQUEST)
    with tempfile.TemporaryDirectory() as td:
        cap = Path(td) / "capsule.json"
        cap.write_text(jcs_canonicalize(capsule) + "\n", encoding="utf-8")
        proc = subprocess.run(
            [sys.executable, str(WORKER / "osiris_capsule_handler.py"), "run", "--capsule", str(cap)],
            capture_output=True, text=True, timeout=300,
        )
    assert proc.returncode == 0, proc.stderr
    outcome = json.loads(proc.stdout)
    assert outcome["ok"]
    return outcome["receipt_bundle"]


class TestReceiptAdversarial(unittest.TestCase):
    def test_empty_receipt_rejected(self):
        report = verify_evidence_receipt_bundle("")
        self.assertFalse(report["ok"])
        self.assertEqual(report["dimensions"]["payload_integrity"], "MALFORMED_PAYLOAD")

    def test_malformed_json_rejected(self):
        report = verify_evidence_receipt_bundle("{not json")
        self.assertFalse(report["ok"])
        self.assertEqual(report["dimensions"]["payload_integrity"], "MALFORMED_PAYLOAD")

    def test_legacy_wrapper_schema_rejected(self):
        wrapped = json.dumps({"schema": "osiris.rfc8785.v1", "sha256": "0" * 64, "payload": {}})
        report = verify_evidence_receipt_bundle(wrapped)
        self.assertFalse(report["ok"])
        self.assertIn("Unrecognized receipt schema_version", " ".join(report["errors"]))

    def test_tampered_counts_break_digest(self):
        bundle = make_bundle()
        tampered = json.loads(jcs_canonicalize(bundle))
        key = next(iter(tampered["receipt"]["output_digest"]["counts"]))
        tampered["receipt"]["output_digest"]["counts"][key] += 1
        report = verify_evidence_receipt_bundle(tampered)
        self.assertFalse(report["ok"])
        self.assertEqual(report["dimensions"]["payload_integrity"], "DIGEST_MISMATCH")

    def test_genuine_bundle_verifies(self):
        bundle = make_bundle()
        report = verify_evidence_receipt_bundle(jcs_canonicalize(bundle))
        self.assertTrue(report["ok"], report["errors"])
        self.assertEqual(report["dimensions"]["hardware_provenance"], "SIMULATION_ONLY")
        self.assertEqual(report["computed_receipt_sha256"], bundle["receipt"]["receipt_sha256"])


class TestHardwareReleaseGate(unittest.TestCase):
    def setUp(self):
        self.bundle = make_bundle()

    def test_hardware_claim_without_power_rejected(self):
        receipt = dict(self.bundle["receipt"])
        receipt["executor"] = {**receipt["executor"], "hardware": True}
        receipt["evidence_class"] = "HARDWARE_VERIFIED"
        violations = validate_hardware_release_requirements(receipt, self.bundle.get("verification_extension"))
        joined = " ".join(violations)
        self.assertIn(f"shots >= {MIN_HARDWARE_SHOTS}", joined)
        self.assertIn(f"trials >= {MIN_HARDWARE_TRIALS}", joined)
        self.assertIn("provider_job_id", joined)
        self.assertIn("backend_id", joined)
        self.assertIn("routing_depth", joined)

    def test_execution_class_impersonation_rejected(self):
        receipt = dict(self.bundle["receipt"])
        receipt["evidence_class"] = "HARDWARE_VERIFIED"
        violations = validate_hardware_release_requirements(receipt, None)
        self.assertTrue(any("Execution-class mismatch" in v for v in violations))

    def test_fully_qualified_hardware_receipt_passes(self):
        receipt = dict(self.bundle["receipt"])
        receipt["executor"] = {**receipt["executor"], "hardware": True}
        receipt["evidence_class"] = "HARDWARE_VERIFIED"
        receipt["execution_parameters"] = {
            **receipt["execution_parameters"],
            "shots": 4096,
            "trials": 5,
            "bootstrap_ci95": [0.91, 0.97],
            "permutation_p_value": 0.001,
            "provider_job_id": "bq-job-1",
            "backend_id": "H2-1",
        }
        ext = {
            "schema_version": "dna-lang.provenance-extension.v2",
            "routing_depth": {
                "logical_depth": 3, "physical_depth": 5, "physical_2q_gates": 2,
                "swap_count": 1, "dd_sequence": "NONE",
            },
        }
        self.assertEqual(validate_hardware_release_requirements(receipt, ext), [])

    def test_broker_alias_backend_rejected(self):
        receipt = dict(self.bundle["receipt"])
        receipt["executor"] = {**receipt["executor"], "hardware": True}
        receipt["evidence_class"] = "HARDWARE_VERIFIED"
        receipt["execution_parameters"] = {
            **receipt["execution_parameters"], "shots": 4096, "trials": 5,
            "bootstrap_ci95": [0.9, 0.95], "permutation_p_value": 0.01,
            "provider_job_id": "bq-1", "backend_id": "quantum",
        }
        ext = {"routing_depth": {"logical_depth": 1, "physical_depth": 1, "physical_2q_gates": 0, "swap_count": 0, "dd_sequence": "NONE"}}
        violations = validate_hardware_release_requirements(receipt, ext)
        self.assertTrue(any("backend_id" in v for v in violations))

    def test_simulator_exempt(self):
        self.assertEqual(
            validate_hardware_release_requirements(self.bundle["receipt"], self.bundle.get("verification_extension")),
            [],
        )


class TestBlueQubitBridge(unittest.TestCase):
    def run_runner(self, req: dict, timeout: int = 300) -> subprocess.CompletedProcess:
        return subprocess.run(
            [sys.executable, "-B", str(WORKER / "bluequbit_runner.py"), "--request", self._write(req)],
            capture_output=True, text=True, timeout=timeout, cwd=ROOT,
        )

    def _write(self, obj) -> str:
        f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        json.dump(obj, f)
        f.close()
        return f.name

    def test_classical_run_emits_verifiable_v2_receipt(self):
        proc = self.run_runner(BQ_REQUEST)
        self.assertEqual(proc.returncode, 0, proc.stderr)
        out = json.loads(proc.stdout)
        self.assertTrue(out["ok"])
        self.assertEqual(out["execution_class"], "CLASSICAL_SIMULATOR")
        self.assertRegex(out["receipt_sha256"], r"^[0-9a-f]{64}$")

    def test_hardware_dispatch_refused_without_authorization(self):
        req = {**BQ_REQUEST, "device": "quantum", "hardware": True, "hardware_requested": True,
               "backend_id": "laboratory-20", "authorization": "tok", "shots": 4096, "trials": 5}
        proc = self.run_runner(req, timeout=60)
        self.assertEqual(proc.returncode, 3)
        out = json.loads(proc.stdout)
        self.assertEqual(out["error_code"], "HARDWARE_NOT_AUTHORIZED")
        self.assertIsNone(out.get("receipt_bundle"))

    def test_broker_alias_backend_refused(self):
        req = {**BQ_REQUEST, "device": "quantum", "hardware": True, "hardware_requested": True,
               "backend_id": "quantum", "authorization": "tok", "shots": 4096, "trials": 5}
        proc = self.run_runner(req, timeout=60)
        self.assertEqual(proc.returncode, 3)
        self.assertEqual(json.loads(proc.stdout)["error_code"], "ANOM-UNKNOWN-BACKEND")

    def test_retired_backend_refused_in_runner_and_queue(self):
        from worker.bluequbit_async import submit
        from worker.bluequbit_runner import execute_bluequbit_job

        with tempfile.TemporaryDirectory() as directory:
            for backend in ["H2-1", "h2_1e", "Helios-1SC", "quantinuum_nexus", "nexus", "H1-2"]:
                req = {**BQ_REQUEST, "device": "quantum", "hardware_requested": True,
                       "backend_id": backend, "authorization": "fixture", "shots": 4096, "trials": 5}
                for payload in (req, {**BQ_REQUEST, "device": backend}, {**BQ_REQUEST, "backend_id": backend}):
                    with self.subTest(backend=backend, device=payload["device"]):
                        self.assertEqual(execute_bluequbit_job(payload)["error_code"], "ANOM-UNKNOWN-BACKEND")
                        self.assertEqual(submit(json.dumps(payload), Path(directory))["error_code"], "ANOM-UNKNOWN-BACKEND")
            self.assertFalse(list(Path(directory).iterdir()))

    def test_unknown_fields_rejected(self):
        proc = self.run_runner({**BQ_REQUEST, "evil": 1}, timeout=60)
        self.assertEqual(proc.returncode, 1)
        self.assertEqual(json.loads(proc.stdout)["error_code"], "UNKNOWN_FIELDS")

    def test_async_replay_protection(self):
        from worker.bluequbit_async import submit, poll
        with tempfile.TemporaryDirectory() as jobs:
            jobs_p = Path(jobs)
            first = submit(json.dumps(BQ_REQUEST), jobs_p)
            self.assertFalse(first["replayed"])
            result = poll(first["run_id"], jobs_p)
            self.assertTrue(result["ok"])
            again = submit(json.dumps(BQ_REQUEST), jobs_p)
            self.assertTrue(again["replayed"])
            self.assertEqual(again["run_id"], first["run_id"])

    def test_lattice_sweep_classical(self):
        with tempfile.TemporaryDirectory() as out:
            proc = subprocess.run(
                [sys.executable, "-B", str(WORKER / "lattice_sweep_bluequbit.py"),
                 "--qubits", "4", "--shots", "64", "--seed", "7", "--out-dir", out],
                capture_output=True, text=True, timeout=300, cwd=ROOT,
            )
            self.assertEqual(proc.returncode, 0, proc.stderr[-500:])
            summary = json.loads((Path(out) / "sweep-summary.json").read_text())
            self.assertEqual(summary["execution_class"], "CLASSICAL_SIMULATOR")
            self.assertEqual(len(summary["points"]), 1)
            receipt_files = list(Path(out).glob("*.receipt.json"))
            self.assertEqual(len(receipt_files), 1)
            report = verify_evidence_receipt_bundle(receipt_files[0].read_text())
            self.assertTrue(report["ok"], report["errors"])


if __name__ == "__main__":
    unittest.main()
