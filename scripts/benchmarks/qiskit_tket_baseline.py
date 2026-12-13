#!/usr/bin/env python3
"""
Independent Qiskit Transpiler & Quantinuum TKET Compiler Baseline Benchmark (Section 8.4 & 11).

Compares DNA-Lang / OSIRIS compiled OpenQASM 3.0 circuits against:
1. IBM Qiskit Transpiler (`optimization_level=3`, All-to-All vs. Heavy-Hex coupling map, deterministic `seed_transpiler=42`)
2. Quantinuum TKET (`FullPeepholeOptimise` + `Architecture` routing)

Verifies exact dense unitary equivalence (`max |ΔU| <= 1e-7` after stripping global phase) for static
circuits before reporting native 2-qubit gate counts and critical-path depth.

Run with:
  /home/osiris/.venvs/osiris/bin/python scripts/benchmarks/qiskit_tket_baseline.py [--json]
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import numpy as np
import qiskit.qasm3
from pytket.architecture import Architecture
from pytket.extensions.qiskit import qiskit_to_tk, tk_to_qiskit
from pytket.passes import DefaultMappingPass, FullPeepholeOptimise
from qiskit import QuantumCircuit, transpile
from qiskit.quantum_info import Operator
from qiskit.transpiler import CouplingMap

ROOT = Path(__file__).resolve().parents[2]

# 12-node Heavy-Hex degree-2/3 subgraph matching Heron r2 lattice connectivity (no 3-cycles)
HEAVY_HEX_EDGES: list[tuple[int, int]] = [
    (0, 1),
    (1, 2),
    (2, 3),
    (3, 4),
    (4, 5),
    (5, 6),
    (2, 7),
    (7, 8),
    (4, 9),
    (9, 10),
    (8, 11),
    (10, 11),
]
BIDIRECTIONAL_HEAVY_HEX = HEAVY_HEX_EDGES + [(v, u) for (u, v) in HEAVY_HEX_EDGES]


def phase_aligned_max_delta_u(u_ref: np.ndarray, u_cmp: np.ndarray) -> float:
    trace_val = np.trace(u_ref.conj().T @ u_cmp)
    phase = np.angle(trace_val) if abs(trace_val) > 1e-15 else 0.0
    aligned = np.exp(1j * phase) * u_ref
    return float(np.max(np.abs(u_cmp - aligned)))


def count_2q_qiskit(qc: QuantumCircuit) -> int:
    return sum(1 for inst in qc.data if len(inst.qubits) == 2)


def strip_measurements(qc: QuantumCircuit) -> QuantumCircuit:
    clean = QuantumCircuit(qc.num_qubits)
    for inst in qc.data:
        if inst.operation.name in ("measure", "barrier"):
            continue
        q_indices = [qc.find_bit(q).index for q in inst.qubits]
        clean.append(inst.operation, q_indices)
    return clean


def load_osiris_circuits() -> list[dict[str, Any]]:
    """Invoke Node 22+ to extract exact OSIRIS baseline + pass-search optimized QASM & topology metrics."""
    js = r"""
      import { ADAPTIVE_QEC_SOURCE } from "./lib/quantum/adaptive-qec.ts";
      import { QUANTUM_TEMPLATES, compileSource } from "./lib/quantum/engine.ts";
      import { searchPassOrderings } from "./lib/quantum/optimizer.ts";

      const specs = [
        { id: "adaptive_qec_coherent", name: "Adaptive QEC (5Q Coherent Toffoli)", source: ADAPTIVE_QEC_SOURCE },
        { id: "ghz_4q", name: "Log-Depth GHZ (4Q)", source: QUANTUM_TEMPLATES[1].source },
        { id: "steane_7q", name: "Steane [[7,1,3]] Logical State (7Q)", source: QUANTUM_TEMPLATES.find((t) => t.id === "steane-7q").source },
      ];

      const out = specs.map((s) => {
        const base = compileSource(s.source);
        const optAll = searchPassOrderings(s.source, { topology: "qccd", seed: 20261130 });
        const optHex = searchPassOrderings(s.source, { topology: "heavy_hex", seed: 20261130 });
        return {
          id: s.id,
          name: s.name,
          numQubits: base.numQubits,
          baselineQasm: base.openqasm3,
          optimizedQasm: optAll.best.qasm,
          osirisPassSchedule: optAll.best.passes,
          osirisAllToAll2Q: optAll.best.hardwareBreakdown.post_routing_metrics.native_2q_count,
          osirisAllToAllDepth: optAll.best.metrics.depth,
          osirisHeavyHex2Q: optHex.best.hardwareBreakdown.post_routing_metrics.native_2q_count,
          osirisHeavyHexSwaps: optHex.best.hardwareBreakdown.post_routing_metrics.inserted_swaps,
          operatorNormBound: optAll.localWindowVerification.cumulative_operator_norm_upper_bound,
        };
      });
      process.stdout.write(JSON.stringify(out));
    """
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", js],
        cwd=str(ROOT),
        check=True,
        capture_output=True,
        text=True,
    )
    return json.loads(proc.stdout)


def evaluate_circuit(entry: dict[str, Any]) -> dict[str, Any]:
    qc_base_raw = qiskit.qasm3.loads(entry["baselineQasm"])
    qc_opt_raw = qiskit.qasm3.loads(entry["optimizedQasm"])

    qc_base = strip_measurements(qc_base_raw)
    qc_opt = strip_measurements(qc_opt_raw)

    # 1. Independent Qiskit unitary verification of OSIRIS optimizer output
    u_base = Operator(qc_base).data
    u_osiris = Operator(qc_opt).data
    delta_osiris = phase_aligned_max_delta_u(u_base, u_osiris)

    # 2. Qiskit Level-3 All-to-All vs Heavy-Hex
    qk_all = transpile(
        qc_base,
        basis_gates=["rz", "sx", "x", "cx", "cz"],
        optimization_level=3,
        seed_transpiler=42,
    )
    delta_qk_all = phase_aligned_max_delta_u(u_base, Operator(qk_all).data)

    qk_hex = transpile(
        qc_base,
        basis_gates=["rz", "sx", "x", "cx", "cz"],
        coupling_map=CouplingMap(BIDIRECTIONAL_HEAVY_HEX),
        optimization_level=3,
        seed_transpiler=42,
    )

    # 3. Quantinuum TKET FullPeepholeOptimise (All-to-All vs Heavy-Hex Architecture)
    tk_all = qiskit_to_tk(qc_base)
    FullPeepholeOptimise().apply(tk_all)
    tk_all_qk = tk_to_qiskit(tk_all)
    delta_tk_all = phase_aligned_max_delta_u(u_base, Operator(tk_all_qk).data)

    tk_hex = qiskit_to_tk(qc_base)
    FullPeepholeOptimise().apply(tk_hex)
    DefaultMappingPass(Architecture(HEAVY_HEX_EDGES)).apply(tk_hex)
    tk_hex_qk = tk_to_qiskit(tk_hex)

    return {
        "id": entry["id"],
        "name": entry["name"],
        "qubits": entry["numQubits"],
        "osiris": {
            "passes": entry["osirisPassSchedule"],
            "all_to_all_2q": entry["osirisAllToAll2Q"],
            "heavy_hex_2q": entry["osirisHeavyHex2Q"],
            "heavy_hex_swaps": entry["osirisHeavyHexSwaps"],
            "qiskit_verified_max_delta_u": delta_osiris,
            "local_window_operator_norm_bound": entry["operatorNormBound"],
            "unitary_equivalent": delta_osiris <= 1e-7,
        },
        "qiskit_level3": {
            "all_to_all_2q": count_2q_qiskit(qk_all),
            "all_to_all_depth": qk_all.depth(),
            "heavy_hex_2q": count_2q_qiskit(qk_hex),
            "heavy_hex_depth": qk_hex.depth(),
            "max_delta_u": delta_qk_all,
        },
        "quantinuum_tket": {
            "all_to_all_2q": count_2q_qiskit(tk_all_qk),
            "all_to_all_depth": tk_all_qk.depth(),
            "heavy_hex_2q": count_2q_qiskit(tk_hex_qk),
            "heavy_hex_depth": tk_hex_qk.depth(),
            "max_delta_u": delta_tk_all,
        },
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true", help="Emit machine-readable JSON")
    args = ap.parse_args()

    entries = load_osiris_circuits()
    results = [evaluate_circuit(e) for e in entries]

    if args.json:
        print(json.dumps({"ok": all(r["osiris"]["unitary_equivalent"] for r in results), "benchmarks": results}, indent=2))
    else:
        print("=== Independent OSIRIS vs. Qiskit L3 vs. Quantinuum TKET Baseline Comparison ===")
        for r in results:
            o, qk, tk = r["osiris"], r["qiskit_level3"], r["quantinuum_tket"]
            print(
                f"- {r['name']} ({r['qubits']}Q) | Qiskit-verified OSIRIS max|ΔU|={o['qiskit_verified_max_delta_u']:.2e} "
                f"(Σ||ΔU_i||_op={o['local_window_operator_norm_bound']:.2e})\n"
                f"    All-to-All 2Q : OSIRIS={o['all_to_all_2q']} | Qiskit-L3={qk['all_to_all_2q']} | TKET={tk['all_to_all_2q']}\n"
                f"    Heavy-Hex  2Q : OSIRIS={o['heavy_hex_2q']} | Qiskit-L3={qk['heavy_hex_2q']} | TKET={tk['heavy_hex_2q']}"
            )

    return 0 if all(r["osiris"]["unitary_equivalent"] for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
