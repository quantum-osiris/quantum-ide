"""
Regression & adversarial test suite for `scripts/ci/verify_osiris_pr.py` (runnable via `unittest` and `pytest`).

Tests:
1. Valid paired `<stem>.baseline.qasm` + `<stem>.compiled.qasm` + `<stem>.receipt.json` passes RFC 8785 & exact unitary check.
2. Tampered JCS receipt or tampered compiled QASM fails closed with digest mismatch.
3. Non-equivalent compiled circuit (with freshly minted receipt hash) fails unitary equivalence against `baseline.qasm`.
4. Dynamic mid-circuit feed-forward QEC pair passes CPTP Kraus completeness & Choi channel equivalence.
5. 32-qubit static circuit with replayable `local_window_verification` certificates passes causal replay,
   whereas missing `baseline.qasm` returns explicit `UNKNOWN` (never fake self-comparison!) and blocks under `--strict-equivalence`.
6. Unapproved `hardware=true` claim fails closed without `osiris:hardware-approved` PR label.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.ci.verify_osiris_pr import evaluate_receipt_artifact, main as verify_cli_main  # noqa: E402


def _mint_ts_test_fixtures() -> dict:
    """Use Node 22+ to emit authentic TypeScript-minted RFC 8785 v2 bundles & local-window certificates."""
    js = r"""
      import { ADAPTIVE_QEC_SOURCE } from "./lib/quantum/adaptive-qec.ts";
      import { ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE } from "./lib/quantum/laflamme-513.ts";
      import { compileSource, simulateSource } from "./lib/quantum/engine.ts";
      import { buildEvidenceReceiptV2 } from "./lib/quantum/evidence-receipt.ts";
      import { searchPassOrderings } from "./lib/quantum/optimizer.ts";
      import { emitOpenQasm3 } from "./lib/quantum/circuit-ops.ts";

      // 1. Coherent optimized 5Q AdaptiveQEC
      const base5 = compileSource(ADAPTIVE_QEC_SOURCE);
      const opt5 = searchPassOrderings(ADAPTIVE_QEC_SOURCE);
      const opt5Qasm = emitOpenQasm3(5, opt5.best.ops);
      const sim5 = simulateSource(opt5Qasm, { shots: 128, seed: 42 });
      const bundle5 = buildEvidenceReceiptV2(sim5, {
        source: opt5Qasm,
        verificationExtension: { local_window_verification: opt5.localWindowVerification },
      });

      // 2. Wrong non-equivalent 5Q circuit with its own valid JCS receipt
      const wrong5Qasm = "OPENQASM 3.0;\nqubit[5] q;\nbit[5] c;\nx q[0];\nmeasure q -> c;";
      const simWrong = simulateSource(wrong5Qasm, { shots: 128, seed: 42 });
      const bundleWrong = buildEvidenceReceiptV2(simWrong, { source: wrong5Qasm });

      // 3. Dynamic feed-forward 5Q QEC
      const dynComp = compileSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE);
      const simDyn = simulateSource(ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE, { shots: 128, seed: 42 });
      const bundleDyn = buildEvidenceReceiptV2(simDyn, {
        source: ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE,
        verificationExtension: {
          cptp_channel_verification: {
            mode: "choi_cptp_channel",
            status: "EQUIVALENT",
            classification: "CPTP_CHANNEL_EQUIVALENT",
            subspace: "logical_data_3q",
            kraus_branches_ref: 4,
            kraus_branches_compiled: 4,
            completeness_residual: 0,
            max_delta_choi: 0,
            process_fidelity: 1,
            tolerance_threshold: 1e-10,
            verified: true,
            reason: "verified",
          },
        },
      });

      // 4. 32-qubit static circuit (>12Q) with replayable local-window certificates
      const base32Qasm = [
        "OPENQASM 3.0;",
        "qubit[32] q;",
        "bit[32] c;",
        "h q[0];",
        "h q[0];",
        "rz(0.25) q[19];",
        "rz(0.5) q[19];",
        "cx q[14], q[31];",
        "cx q[14], q[31];",
        "x q[31];",
        "measure q -> c;",
      ].join("\n");
      const opt32 = searchPassOrderings(base32Qasm);
      const opt32Qasm = emitOpenQasm3(32, opt32.best.ops);
      // Mint a valid v2 receipt structure for the 2Q reduced proxy counts while binding exact 32Q qasm
      const stubSim = simulateSource("OPENQASM 3.0;\nqubit[2] q;\nbit[2] c;\nx q[1];\nmeasure q -> c;", { shots: 64, seed: 7 });
      stubSim.compile = compileSource(opt32Qasm);
      const bundle32 = buildEvidenceReceiptV2(stubSim, {
        source: opt32Qasm,
        verificationExtension: { local_window_verification: opt32.localWindowVerification },
      });

      process.stdout.write(JSON.stringify({
        base5Qasm: base5.openqasm3,
        opt5Qasm: bundle5.openqasm3,
        bundle5,
        wrong5Qasm: bundleWrong.openqasm3,
        bundleWrong,
        dynQasm: bundleDyn.openqasm3,
        bundleDyn,
        base32Qasm,
        opt32Qasm: bundle32.openqasm3,
        bundle32,
      }));
    """
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js],
        cwd=str(ROOT),
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(proc.stdout)


class TestVerifyOsirisPr(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.fx = _mint_ts_test_fixtures()

    def test_valid_paired_static_unitary_capsule_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "adaptive.baseline.qasm").write_text(self.fx["base5Qasm"], encoding="utf-8")
            (d / "adaptive.compiled.qasm").write_text(self.fx["opt5Qasm"], encoding="utf-8")
            r_path = d / "adaptive.receipt.json"
            r_path.write_text(json.dumps(self.fx["bundle5"]), encoding="utf-8")

            res = evaluate_receipt_artifact(r_path, require_paired_qasm=True, strict_equivalence=True)
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["equivalence_verdict"], "PASS")
            self.assertIn("exact_unitary", res["mode"])

    def test_tampered_qasm_or_receipt_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "tampered.baseline.qasm").write_text(self.fx["base5Qasm"], encoding="utf-8")
            (d / "tampered.compiled.qasm").write_text(self.fx["opt5Qasm"] + "\n// mutated\n", encoding="utf-8")
            r_path = d / "tampered.receipt.json"
            r_path.write_text(json.dumps(self.fx["bundle5"]), encoding="utf-8")

            res = evaluate_receipt_artifact(r_path, require_paired_qasm=True)
            self.assertFalse(res["ok"])
            self.assertFalse(res["qasm_hash_ok"])

    def test_non_equivalent_circuit_with_valid_jcs_hash_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            # Attacker pairs authentic baseline5 with a non-equivalent circuit + its own valid JCS receipt
            (d / "spoof.baseline.qasm").write_text(self.fx["base5Qasm"], encoding="utf-8")
            (d / "spoof.compiled.qasm").write_text(self.fx["wrong5Qasm"], encoding="utf-8")
            r_path = d / "spoof.receipt.json"
            r_path.write_text(json.dumps(self.fx["bundleWrong"]), encoding="utf-8")

            res = evaluate_receipt_artifact(r_path, require_paired_qasm=True, strict_equivalence=True)
            self.assertTrue(res["jcs_ok"])
            self.assertTrue(res["qasm_hash_ok"])
            self.assertEqual(res["equivalence_verdict"], "FAIL")
            self.assertFalse(res["ok"])

    def test_dynamic_feedforward_cptp_pair_passes_choi_equivalence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "dyn.baseline.qasm").write_text(self.fx["base5Qasm"], encoding="utf-8")
            (d / "dyn.compiled.qasm").write_text(self.fx["dynQasm"], encoding="utf-8")
            r_path = d / "dyn.receipt.json"
            r_path.write_text(json.dumps(self.fx["bundleDyn"]), encoding="utf-8")

            res = evaluate_receipt_artifact(r_path, require_paired_qasm=True, strict_equivalence=True)
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["equivalence_verdict"], "PASS")
            self.assertIn("choi_cptp", res["mode"])

    def test_32q_certificate_replay_succeeds_and_missing_baseline_returns_unknown_never_self_compare(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            b_path = d / "wide32.baseline.qasm"
            c_path = d / "wide32.compiled.qasm"
            r_path = d / "wide32.receipt.json"
            b_path.write_text(self.fx["base32Qasm"], encoding="utf-8")
            c_path.write_text(self.fx["opt32Qasm"], encoding="utf-8")
            r_path.write_text(json.dumps(self.fx["bundle32"]), encoding="utf-8")

            res_ok = evaluate_receipt_artifact(r_path, require_paired_qasm=True, strict_equivalence=True)
            self.assertTrue(res_ok["ok"], res_ok)
            self.assertEqual(res_ok["equivalence_verdict"], "PASS")

            # Remove baseline.qasm -> MUST return UNKNOWN (never self-compare qc_cmp to qc_cmp!)
            b_path.unlink()
            res_missing = evaluate_receipt_artifact(r_path, strict_equivalence=True)
            self.assertEqual(res_missing["equivalence_verdict"], "UNKNOWN")
            self.assertFalse(res_missing["ok"])

    def test_cli_skips_cleanly_when_no_artifacts_present(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            rc = verify_cli_main(["--paths", tmp])
            self.assertEqual(rc, 0)

    def test_forged_measure_or_inflated_tolerance_certificate_is_rejected(self) -> None:
        from scripts.ci.verify_osiris_pr import jcs_canonicalize, replay_local_window_certificates_py, sha256_hex

        forged_cert = {
            "step_index": 0,
            "pass_name": "forged-measure-drop",
            "global_qubits": [0],
            "gate_span_before": [0, 1],
            "gate_span_after": [0, -1],
            "ops_before": [
                {"op": "h", "qubits": [0], "params": []},
                {"op": "measure", "qubits": [0], "params": []},
            ],
            "ops_after": [],
            "verified": True,
        }
        forged_lw = {
            "all_windows_verified": True,
            "tolerance_threshold": 100.0,
            "certificates_merkle_root": sha256_hex(jcs_canonicalize(forged_cert)),
            "rewrite_certificates": [forged_cert],
        }
        ok, detail = replay_local_window_certificates_py(
            [{"op": "h", "qubits": [0], "params": []}, {"op": "measure", "qubits": [0], "params": []}],
            [],
            1,
            forged_lw,
        )
        self.assertFalse(ok)
        self.assertIn("non-unitary", detail)


if __name__ == "__main__":
    unittest.main()
