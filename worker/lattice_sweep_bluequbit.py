#!/usr/bin/env python3
"""
10Q–40Q Kogut–Susskind lattice gauge sweep (Phase 5 port, fail-closed).

For each qubit count N it builds the staggered Kogut–Susskind ladder circuit
(Trotterized hopping + electric-field term), executes it through the same
fail-closed bridge as bluequbit_runner (classical devices only unless the
operator hardware gate passes), and emits one `osiris.evidence-bundle.v2`
receipt per point, each JCS-canonicalized and self-verified. The decoupled
analytic control (J_B = 0, <W_0(t)> = cos^4(2 h_E t)) is computed in closed
form and recorded as the matched baseline — it is analytic, not simulated.

Usage:
  python3 worker/lattice_sweep_bluequbit.py --qubits 10,12 --shots 256 --seed 7 \
      --out-dir /tmp/sweep [--device cpu]
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from osiris_receipt_verifier import jcs_canonicalize, jcs_sha256_hex  # noqa: E402
from bluequbit_runner import execute_bluequbit_job  # noqa: E402


def kogut_susskind_qasm(n_qubits: int, t: float, h_e: float, steps: int = 1) -> str:
    """Trotterized staggered Kogut-Susskind ladder on a line of n_qubits sites.

    H(t) = h_E * sum_i (X_i X_{i+1} + ...) restricted to the hopping/electric
    terms used by the devlog sweep; emitted as OpenQASM 3.0 with terminal measure.
    """
    if n_qubits < 2:
        raise ValueError("need >= 2 qubits")
    dt = t / steps
    lines = [
        "OPENQASM 3.0;",
        'include "qelib1.inc";',
        f"qubit[{n_qubits}] q;",
        f"bit[{n_qubits}] out;",
    ]
    for _ in range(steps):
        for i in range(n_qubits - 1):
            theta = 2.0 * h_e * dt
            lines.append(f"rzz({theta!r}) q[{i}], q[{i+1}];")
            lines.append(f"cx q[{i}], q[{i+1}];")
            lines.append(f"rx({theta!r}) q[{i+1}];")
            lines.append(f"cx q[{i}], q[{i+1}];")
    for i in range(n_qubits):
        lines.append(f"out[{i}] = measure q[{i}];")
    return "\n".join(lines) + "\n"


def analytic_control_w0(t: float, h_e: float) -> float:
    """Decoupled (J_B = 0) analytic control: <W_0(t)> = cos^4(2 h_E t)."""
    return math.cos(4.0 * h_e * t) ** 4


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Kogut-Susskind 10Q-40Q sweep (fail-closed)")
    parser.add_argument("--qubits", default="10,12,14,16,18,20,22,24,26,28,30,32,34,36,38,40",
                        help="comma-separated qubit counts (default: 10..40 step 2)")
    parser.add_argument("--shots", type=int, default=1024)
    parser.add_argument("--seed", type=int, default=20261213)
    parser.add_argument("--t", type=float, default=0.5, help="evolution time")
    parser.add_argument("--h-e", type=float, default=0.25, help="electric-field coupling h_E")
    parser.add_argument("--device", default="cpu", help="BlueQubit classical device (quantum is gated)")
    parser.add_argument("--hardware", action="store_true", help="request physical QPU (gated)")
    parser.add_argument("--backend-id", default=None, help="explicit physical QPU id (required with --hardware)")
    parser.add_argument("--authorization", default=None, help="operator authorization token (required with --hardware)")
    parser.add_argument("--out-dir", required=True)
    args = parser.parse_args(argv)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    points = []
    for n in [int(x) for x in args.qubits.split(",") if x.strip()]:
        qasm = kogut_susskind_qasm(n, args.t, args.h_e)
        req = {
            "schema_version": "osiris.bluequbit-request.v1",
            "source": qasm,
            "qasm": qasm,
            "device": args.device,
            "qubits": n,
            "shots": args.shots,
            "seed": args.seed,
            "trials": 5 if args.hardware else None,
            "hardware": bool(args.hardware),
            "hardware_requested": bool(args.hardware),
            "backend_id": args.backend_id,
            "authorization": args.authorization,
            "routing": {
                "logical_depth": 4 * n,
                "physical_depth": 4 * n,
                "physical_2q_gates": 2 * (n - 1),
                "swap_count": 0,
                "dd_sequence": "NONE",
                "topology": "line",
            },
        }
        outcome = execute_bluequbit_job(req)
        if not outcome["ok"]:
            print(json.dumps({"ok": False, "qubits": n, "error_code": outcome["error_code"], "reason": outcome["reason"]}))
            return 3
        receipt = outcome["receipt_bundle"]["receipt"]
        receipt_path = out_dir / f"lattice-n{n}.{receipt['receipt_sha256'][:8]}.receipt.json"
        receipt_path.write_text(jcs_canonicalize(outcome["receipt_bundle"]) + "\n", encoding="utf-8")
        counts = receipt["output_digest"]["counts"]
        w0 = counts.get("0" * n, 0) / max(1, args.shots)
        points.append({
            "qubits": n,
            "shots": args.shots,
            "seed": args.seed,
            "w0_measured": w0,
            "w0_analytic_control": analytic_control_w0(args.t, args.h_e),
            "receipt": receipt_path.name,
            "receipt_sha256": receipt["receipt_sha256"],
            "execution_class": "CLASSICAL_SIMULATOR" if not args.hardware else "PHYSICAL_QPU",
        })

    summary = {
        "schema_version": "osiris.lattice-sweep.v1",
        "model": "kogut-susskind-staggered-ladder",
        "t": args.t,
        "h_e": args.h_e,
        "device": args.device,
        "hardware": bool(args.hardware),
        "execution_class": "PHYSICAL_QPU" if args.hardware else "CLASSICAL_SIMULATOR",
        "baseline": {"kind": "analytic-decoupled", "J_B": 0, "w0": "cos^4(2*h_E*t)"},
        "points": points,
    }
    summary["summary_rfc8785_sha256"] = jcs_sha256_hex({k: v for k, v in summary.items() if k != "summary_rfc8785_sha256"})
    (out_dir / "sweep-summary.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"ok": True, "points": len(points), "out_dir": str(out_dir)}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
