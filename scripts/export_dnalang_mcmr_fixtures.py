#!/usr/bin/env python3
"""Offline RFC 8785 LCID calculator and optional qiskit-aer oracle verifier for MCMR fixtures.

Enforces IEEE-754 / RFC 7493 safe integer bounds ±(2^53 - 1) and UTF-16 code-unit
RFC 8785 JCS canonicalization so Python (`dnalang-core`) and TypeScript (`quantum-ide`)
compute identical LCID SHA-256 digests.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, Mapping

MAX_SAFE_INT = (1 << 53) - 1


def _assert_safe_int53(val: Any, path: str = "$") -> None:
    if isinstance(val, bool) or val is None or isinstance(val, (str, float)):
        return
    if isinstance(val, int):
        if val < -MAX_SAFE_INT or val > MAX_SAFE_INT:
            raise ValueError(f"integer {val} at {path} exceeds safe JCS bound ±{MAX_SAFE_INT}")
        return
    if isinstance(val, Mapping):
        for k, v in val.items():
            _assert_safe_int53(v, f"{path}.{k}")
        return
    if isinstance(val, (list, tuple)):
        for idx, item in enumerate(val):
            _assert_safe_int53(item, f"{path}[{idx}]")


def rfc8785_canonical_sha256(payload: Dict[str, Any]) -> str:
    _assert_safe_int53(payload)
    import rfc8785  # type: ignore

    probe = rfc8785.dumps({"b": 1, "a": 0})
    if probe != b'{"a":0,"b":1}':
        raise RuntimeError(f"broken rfc8785 module: unexpected probe {probe!r}")
    raw = rfc8785.dumps(payload)
    return "sha256:" + hashlib.sha256(raw).hexdigest()


def recompute_lcids_and_verify(fixture_path: Path, *, write_in_place: bool = False) -> None:
    bundle = json.loads(fixture_path.read_text(encoding="utf-8"))
    _assert_safe_int53(bundle)

    try:
        from qiskit import qasm3  # type: ignore
        from qiskit_aer import AerSimulator  # type: ignore

        has_aer = True
    except ImportError:
        has_aer = False

    for item in bundle["fixtures"]:
        logical_spec = {
            "id": item["id"],
            "num_cbits": item["num_cbits"],
            "num_qubits": item["num_qubits"],
            "qasm3": item["qasm3"].strip(),
        }
        computed_lcid = rfc8785_canonical_sha256(logical_spec)
        if not write_in_place and item.get("lcid") != computed_lcid:
            raise AssertionError(
                f"{item['id']} LCID mismatch: expected {computed_lcid}, found {item.get('lcid')}"
            )
        item["lcid"] = computed_lcid

        prob_sum = sum(float(v) for v in item["expected_probs_c0_to_cn"].values())
        if abs(prob_sum - 1.0) > 1e-9:
            raise ValueError(f"{item['id']} probabilities sum to {prob_sum}, expected 1.0")

        if has_aer:
            import re
            from qiskit.qasm3.exceptions import QASM3ImporterError  # type: ignore

            qasm_for_aer = item["qasm3"]
            try:
                qc = qasm3.loads(qasm_for_aer)
            except QASM3ImporterError:
                import openqasm3  # type: ignore

                openqasm3.parse(qasm_for_aer)  # validate true OpenQASM 3.0 AST first
                # Inline single-bit copy `dst[i] = src[j];` and map `bit[k] == 1/0` -> `true/false` for qiskit_qasm3_import
                for m in re.finditer(r"\b([A-Za-z_]\w*\[\d+\])\s*=\s*([A-Za-z_]\w*\[\d+\])\s*;", qasm_for_aer):
                    dst_bit, src_bit = m.group(1), m.group(2)
                    qasm_for_aer = qasm_for_aer.replace(m.group(0), "").replace(dst_bit, src_bit)
                qasm_for_aer = re.sub(r"(\b[A-Za-z_]\w*\[\d+\])\s*==\s*1\b", r"\1 == true", qasm_for_aer)
                qasm_for_aer = re.sub(r"(\b[A-Za-z_]\w*\[\d+\])\s*==\s*0\b", r"\1 == false", qasm_for_aer)
                qc = qasm3.loads(qasm_for_aer)
            sim = AerSimulator(seed_simulator=int(bundle["seed"]))
            counts = sim.run(qc, shots=int(bundle["default_shots"])).result().get_counts()
            total = sum(counts.values())
            n_q = int(item["num_qubits"])
            obs_c0_cn: Dict[str, float] = {}
            for raw_bits, cnt in counts.items():
                terminal_reg = raw_bits.strip().split(" ")[0]
                c0_to_cn = terminal_reg[::-1][:n_q]
                obs_c0_cn[c0_to_cn] = obs_c0_cn.get(c0_to_cn, 0.0) + (cnt / float(total))
            all_keys = set(obs_c0_cn) | set(item["expected_probs_c0_to_cn"])
            tvd = 0.5 * sum(
                abs(obs_c0_cn.get(k, 0.0) - float(item["expected_probs_c0_to_cn"].get(k, 0.0)))
                for k in all_keys
            )
            if tvd > float(item["tvd_tolerance"]):
                raise AssertionError(
                    f"Aer oracle mismatch on {item['id']}: TVD={tvd:.4f} > {item['tvd_tolerance']}"
                )

    if write_in_place:
        fixture_path.write_text(json.dumps(bundle, indent=2) + "\n", encoding="utf-8")
    mode_label = "qiskit-aer oracle + RFC 8785 LCID verified" if has_aer else "RFC 8785 LCID + probability sum verified"
    print(f"[OK] {len(bundle['fixtures'])} MCMR fixtures ({mode_label}): {fixture_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Verify or refresh dnalang-core MCMR golden fixtures.")
    parser.add_argument(
        "--fixture",
        type=Path,
        default=Path("lib/quantum/__fixtures__/dnalang_core_mcmr_v040.json"),
    )
    parser.add_argument("--write", action="store_true", help="Write refreshed RFC 8785 LCIDs in place.")
    args = parser.parse_args()
    recompute_lcids_and_verify(args.fixture.resolve(), write_in_place=args.write)


if __name__ == "__main__":
    main()
