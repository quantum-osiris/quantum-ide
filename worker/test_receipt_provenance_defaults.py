"""Receipts must not invent provenance: no fixed default timestamp, no fabricated compiler pass.

Mirrors the osiris-cli review fixes (821e3f0c "Stop inventing compiler evidence in capsule
receipts", a62892a2 clock default) so the TypeScript, worker and CLI receipts agree.
"""

import json
import re
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from osiris_capsule_handler import CapsuleExecutionRuntime
from osiris_receipt_verifier import jcs_sha256_hex, sha256_hex

WORKER = Path(__file__).resolve().parent / "osiris_capsule_handler.py"
QASM = 'OPENQASM 3.0;\ninclude "stdgates.inc";\nqubit[2] q;\nbit[2] c;\nh q[0];\ncx q[0], q[1];\nc = measure q;\n'


def _unsigned_capsule(nonce: str, passes: list | None) -> dict:
    request = {
        "schema_version": "osiris.execution-request.v1",
        "request_id": f"req-{nonce}",
        "template_id": "bell-2q",
        "source": QASM,
        "source_sha256": sha256_hex(QASM),
        "qasm": QASM,
        "qasm_sha256": sha256_hex(QASM),
        "shots": 256,
        "seed": 7,
        "noise": {"depolarizing": 0, "dephasing": 0, "readout": 0},
        "target": "osiris-cli-local",
        "hardware": False,
        "requested_capabilities": ["sim:statevector"],
        "resource_limits": {"max_qubits": 32, "max_shots": 100000, "timeout_ms": 60000, "max_memory_mb": 2048},
    }
    if passes is not None:
        request["compiler_passes"] = passes
    pre = {
        "schema_version": "osiris.execution-capsule.v1",
        "canonicalization": "RFC-8785-JCS",
        "issuer": "quantumagentlab.browser-workbench",
        "issued_at": "2026-01-01T00:00:00.000Z",
        "expires_at": "2099-01-01T00:00:00.000Z",
        "nonce": nonce,
        "scope": "local:sim-only",
        "handoff_reason": "USER_REQUESTED_CLI_HANDOFF",
        "request": request,
    }
    c_sha = jcs_sha256_hex(pre)
    return {
        **pre,
        "capsule_id": c_sha,
        "capsule_sha256": c_sha,
        "signature": {"status": "UNSIGNED", "algorithm": None, "key_id": None, "public_key_pem": None, "signature_hex": None},
    }


class ReceiptProvenanceDefaultsTests(unittest.TestCase):
    def test_default_created_at_is_the_clock_not_a_fixed_date(self) -> None:
        before = datetime.now(timezone.utc) - timedelta(seconds=5)
        out = CapsuleExecutionRuntime().execute_capsule(_unsigned_capsule("nonce-prov-clock-0001", None))
        self.assertTrue(out["ok"], out)
        created = out["receipt_bundle"]["receipt"]["created_at"]
        self.assertRegex(created, r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")
        stamped = datetime.fromisoformat(created.replace("Z", "+00:00"))
        self.assertGreaterEqual(stamped, before)
        self.assertLessEqual(stamped, datetime.now(timezone.utc) + timedelta(seconds=5))

    def test_missing_compiler_passes_are_not_invented(self) -> None:
        out = CapsuleExecutionRuntime().execute_capsule(
            _unsigned_capsule("nonce-prov-passes-0001", None), now_iso="2026-11-30T12:00:00.000Z"
        )
        self.assertTrue(out["ok"], out)
        self.assertEqual(out["receipt_bundle"]["receipt"]["compiler_passes"], [])

    def test_supplied_compiler_passes_are_copied_verbatim(self) -> None:
        passes = [
            {
                "name": "lower-to-openqasm3",
                "order": 0,
                "input_sha256": sha256_hex(QASM),
                "output_sha256": sha256_hex(QASM),
                "equivalence_status": "IDENTITY",
            }
        ]
        out = CapsuleExecutionRuntime().execute_capsule(
            _unsigned_capsule("nonce-prov-passes-0002", passes), now_iso="2026-11-30T12:00:00.000Z"
        )
        self.assertTrue(out["ok"], out)
        self.assertEqual(out["receipt_bundle"]["receipt"]["compiler_passes"], passes)

    def test_run_cli_created_at_flag(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            cap_path = Path(tmp) / "capsule.json"
            out_path = Path(tmp) / "bundle.json"
            cap_path.write_text(json.dumps(_unsigned_capsule("nonce-prov-cli-0001", None)), encoding="utf-8")
            bad = subprocess.run(
                [sys.executable, str(WORKER), "run", "--capsule", str(cap_path), "--created-at", "yesterday"],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(bad.returncode, 2)
            self.assertFalse(out_path.exists())
            ok = subprocess.run(
                [
                    sys.executable,
                    str(WORKER),
                    "run",
                    "--capsule",
                    str(cap_path),
                    "--out",
                    str(out_path),
                    "--created-at",
                    "2026-11-30T00:00:00.000Z",
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            self.assertEqual(ok.returncode, 0, ok.stderr)
            receipt = json.loads(out_path.read_text(encoding="utf-8"))["receipt"]
            self.assertEqual(receipt["created_at"], "2026-11-30T00:00:00.000Z")
            self.assertTrue(re.fullmatch(r"[0-9a-f]{64}", receipt["receipt_sha256"]))


if __name__ == "__main__":
    unittest.main()
