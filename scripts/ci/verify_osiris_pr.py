#!/usr/bin/env python3
"""
OSIRIS Independent Pull-Request & CI Quantum Evidence Capsule Verifier (Section 8.3 & 13).

Independently verifies `*.receipt.json` / `*.bundle.json` artifacts and paired
`<stem>.baseline.qasm` + `<stem>.compiled.qasm` circuits in pull requests and CI:

1. RFC 8785 (JCS) Canonical Digest & Receipt Schema Verification (`worker.osiris_receipt_verifier`)
2. Hardware Least-Privilege Policy Gate (`hardware=true` requires `HARDWARE_ATTESTED` or PR label `osiris:hardware-approved`)
3. Paired OpenQASM 3.0 Binding (`sha256(compiled.qasm) == receipt.qasm_sha256`)
4. Tiered Mathematical Equivalence & CPTP Channel Verification:
   - Static <= 10Q (pure stdlib) or <= 12Q (when Qiskit is installed): exact dense unitary phase-aligned max|ΔU| <= 1e-7.
   - Dynamic CPTP (`measure` + `if` / `reset`): Kraus completeness ||Σ K_m† K_m - I||_max <= 1e-9 + channel equivalence.
   - > 12Q with `baseline.qasm` + `mqt.qcec` installed: Alternating QMDD + ZX miter check (`mqt.qcec.verify`).
   - > 12Q with `baseline.qasm` + `local_window_verification`: independent causal certificate replay + operator-norm bound.
   - Missing `baseline.qasm` or unsupported >12Q without replayable certificates: returns explicit `UNKNOWN`
     (NEVER compares a circuit against itself as proof of equivalence!).

Stdlib-only compatible (Python 3.10+); automatically activates Qiskit / MQT QCEC when installed.
"""

from __future__ import annotations

import argparse
import ast
import cmath
import glob
import hashlib
import json
import math
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from worker.osiris_receipt_verifier import (  # noqa: E402
    jcs_canonicalize,
    parse_json_strict,
    sha256_hex,
    verify_evidence_receipt_bundle,
)

MAX_STDLIB_UNITARY_QUBITS = 8
MAX_QISKIT_DENSE_QUBITS = 12
UNITARY_TOL = 1e-7
CPTP_TOL = 1e-9


def _eval_angle_ast(expr: str) -> float:
    """Safely evaluate OpenQASM angle arithmetic (numbers, pi, +, -, *, /) via Python AST — zero eval()."""
    tree = ast.parse(expr.strip(), mode="eval")

    def _walk(node: ast.AST) -> float:
        if isinstance(node, ast.Expression):
            return _walk(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return float(node.value)
        if isinstance(node, ast.Name) and node.id == "pi":
            return math.pi
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            v = _walk(node.operand)
            return v if isinstance(node.op, ast.UAdd) else -v
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div)):
            left, right = _walk(node.left), _walk(node.right)
            if isinstance(node.op, ast.Add):
                return left + right
            if isinstance(node.op, ast.Sub):
                return left - right
            if isinstance(node.op, ast.Mult):
                return left * right
            return left / right
        raise ValueError(f"Unsupported angle expression: {expr!r}")

    val = _walk(tree)
    if not math.isfinite(val):
        raise ValueError(f"Non-finite angle in {expr!r}")
    return val


def strip_qasm_comments(qasm: str) -> str:
    no_block = re.sub(r"/\*[\s\S]*?\*/", "", qasm)
    return re.sub(r"//.*$", "", no_block, flags=re.MULTILINE)


def parse_lowered_qasm_ops(qasm: str) -> tuple[int, list[dict[str, Any]], bool]:
    """
    Parses canonical lowered OpenQASM 3.0 into `(num_qubits, ops, is_dynamic)`.
    Raises ValueError on unrecognized instructions (fail-closed).
    """
    clean = strip_qasm_comments(qasm)
    num_qubits = 0
    q_offsets: dict[str, int] = {}
    c_offsets: dict[str, int] = {}
    num_clbits = 0

    ops: list[dict[str, Any]] = []
    measured_qubits: set[int] = set()
    is_dynamic = False

    raw_stmts: list[str] = []
    # Split statements while keeping inline `if (...) { ... }` intact
    depth = 0
    buf: list[str] = []
    for ch in clean:
        if ch == "{":
            depth += 1
            buf.append(ch)
        elif ch == "}":
            depth = max(0, depth - 1)
            buf.append(ch)
            if depth == 0:
                s = "".join(buf).strip()
                if s:
                    raw_stmts.append(s)
                buf = []
        elif ch == ";" and depth == 0:
            s = "".join(buf).strip()
            if s:
                raw_stmts.append(s)
            buf = []
        else:
            buf.append(ch)
    rem = "".join(buf).strip()
    if rem:
        raw_stmts.append(rem)

    def _parse_single_op(stmt_body: str, condition: list[tuple[int, int]] | None) -> None:
        nonlocal is_dynamic
        # Measure forms: `c[k] = measure q[i]` or `measure q[i] -> c[k]` or `measure q -> c`
        m_assign = re.match(r"^([A-Za-z_]\w*)\[(\d+)\]\s*=\s*measure\s+([A-Za-z_]\w*)\[(\d+)\]$", stmt_body)
        if m_assign:
            creg, cidx, qreg, qidx = m_assign.group(1), int(m_assign.group(2)), m_assign.group(3), int(m_assign.group(4))
            q = q_offsets.get(qreg, 0) + qidx
            c = c_offsets.get(creg, 0) + cidx
            measured_qubits.add(q)
            ops.append({"op": "measure", "qubits": [q], "params": [], "clbit": c, "condition": condition})
            return

        m_arrow = re.match(r"^measure\s+([A-Za-z_]\w*)\[(\d+)\]\s*->\s*([A-Za-z_]\w*)\[(\d+)\]$", stmt_body)
        if m_arrow:
            qreg, qidx, creg, cidx = m_arrow.group(1), int(m_arrow.group(2)), m_arrow.group(3), int(m_arrow.group(4))
            q = q_offsets.get(qreg, 0) + qidx
            c = c_offsets.get(creg, 0) + cidx
            measured_qubits.add(q)
            ops.append({"op": "measure", "qubits": [q], "params": [], "clbit": c, "condition": condition})
            return

        m_vec_meas = re.match(r"^([A-Za-z_]\w*)\s*=\s*measure\s+([A-Za-z_]\w*)$", stmt_body) or re.match(
            r"^measure\s+([A-Za-z_]\w*)\s*->\s*([A-Za-z_]\w*)$", stmt_body
        )
        if m_vec_meas:
            for q in range(num_qubits):
                measured_qubits.add(q)
                ops.append({"op": "measure", "qubits": [q], "params": [], "clbit": q, "condition": condition})
            return

        m_rst = re.match(r"^reset\s+([A-Za-z_]\w*)\[(\d+)\]$", stmt_body)
        if m_rst:
            is_dynamic = True
            q = q_offsets.get(m_rst.group(1), 0) + int(m_rst.group(2))
            ops.append({"op": "reset", "qubits": [q], "params": [], "condition": condition})
            return

        m_gate = re.match(r"^([A-Za-z_]\w*)(?:\s*\(([^)]*)\))?\s+(.+)$", stmt_body)
        if not m_gate:
            raise ValueError(f"Unrecognized OpenQASM statement: {stmt_body!r}")
        gname = m_gate.group(1).lower()
        params = [_eval_angle_ast(p) for p in m_gate.group(2).split(",") if p.strip()] if m_gate.group(2) else []
        qubits: list[int] = []
        for arg in m_gate.group(3).split(","):
            qm = re.match(r"^([A-Za-z_]\w*)\[(\d+)\]$", arg.strip())
            if not qm:
                raise ValueError(f"Invalid qubit operand {arg!r} in {stmt_body!r}")
            q = q_offsets.get(qm.group(1), 0) + int(qm.group(2))
            if q in measured_qubits:
                is_dynamic = True
            qubits.append(q)
        ops.append({"op": gname, "qubits": qubits, "params": params, "condition": condition})

    for st in raw_stmts:
        if re.match(r"^OPENQASM\b", st, re.IGNORECASE) or re.match(r"^include\b", st, re.IGNORECASE):
            continue
        if re.match(r"^barrier\b", st, re.IGNORECASE):
            continue
        mq = re.match(r"^qubit\[(\d+)\]\s+([A-Za-z_]\w*)$", st) or re.match(r"^qreg\s+([A-Za-z_]\w*)\[(\d+)\]$", st)
        if mq:
            if st.startswith("qubit"):
                cnt, name = int(mq.group(1)), mq.group(2)
            else:
                name, cnt = mq.group(1), int(mq.group(2))
            q_offsets[name] = num_qubits
            num_qubits += cnt
            continue
        mc = re.match(r"^bit\[(\d+)\]\s+([A-Za-z_]\w*)$", st) or re.match(r"^creg\s+([A-Za-z_]\w*)\[(\d+)\]$", st)
        if mc:
            if st.startswith("bit"):
                cnt, name = int(mc.group(1)), mc.group(2)
            else:
                name, cnt = mc.group(1), int(mc.group(2))
            c_offsets[name] = num_clbits
            num_clbits += cnt
            continue

        if st.startswith("if"):
            is_dynamic = True
            mif = re.match(r"^if\s*\(([^)]+)\)\s*\{?\s*([^}]*?)\s*\}?$", st)
            if not mif:
                raise ValueError(f"Malformed classical conditional: {st!r}")
            cond_expr, inner = mif.group(1), mif.group(2).strip()
            checks: list[tuple[int, int]] = []
            for term in cond_expr.split("&&"):
                cm = re.match(r"^\s*([A-Za-z_]\w*)\[(\d+)\]\s*==\s*([01])\s*$", term)
                if not cm:
                    raise ValueError(f"Unsupported condition term {term!r}")
                cslot = c_offsets.get(cm.group(1), 0) + int(cm.group(2))
                checks.append((cslot, int(cm.group(3))))
            for sub in [x.strip() for x in inner.split(";") if x.strip()]:
                _parse_single_op(sub, checks)
            continue

        _parse_single_op(st, None)

    if num_qubits <= 0:
        raise ValueError("OpenQASM circuit declares 0 qubits.")
    return num_qubits, ops, is_dynamic


def _apply_unitary_col(vec: list[complex], n_qubits: int, g: dict[str, Any]) -> None:
    op = g["op"]
    qs = g["qubits"]
    params = g["params"]
    dim = 1 << n_qubits

    if len(qs) == 1:
        q = qs[0]
        step = 1 << q
        inv_s2 = 1.0 / math.sqrt(2.0)
        if op in ("id", "i"):
            return
        if op == "h":
            u00, u01, u10, u11 = inv_s2, inv_s2, inv_s2, -inv_s2
        elif op == "x":
            u00, u01, u10, u11 = 0j, 1 + 0j, 1 + 0j, 0j
        elif op == "y":
            u00, u01, u10, u11 = 0j, -1j, 1j, 0j
        elif op == "z":
            u00, u01, u10, u11 = 1 + 0j, 0j, 0j, -1 + 0j
        elif op == "s":
            u00, u01, u10, u11 = 1 + 0j, 0j, 0j, 1j
        elif op == "sdg":
            u00, u01, u10, u11 = 1 + 0j, 0j, 0j, -1j
        elif op == "t":
            u00, u01, u10, u11 = 1 + 0j, 0j, 0j, cmath.exp(1j * math.pi / 4.0)
        elif op == "tdg":
            u00, u01, u10, u11 = 1 + 0j, 0j, 0j, cmath.exp(-1j * math.pi / 4.0)
        elif op == "sx":
            u00, u01, u10, u11 = 0.5 + 0.5j, 0.5 - 0.5j, 0.5 - 0.5j, 0.5 + 0.5j
        elif op == "rx":
            th = params[0] / 2.0
            u00, u01, u10, u11 = math.cos(th), -1j * math.sin(th), -1j * math.sin(th), math.cos(th)
        elif op == "ry":
            th = params[0] / 2.0
            u00, u01, u10, u11 = math.cos(th), -math.sin(th), math.sin(th), math.cos(th)
        elif op == "rz":
            th = params[0] / 2.0
            u00, u01, u10, u11 = cmath.exp(-1j * th), 0j, 0j, cmath.exp(1j * th)
        elif op == "p":
            u00, u01, u10, u11 = 1 + 0j, 0j, 0j, cmath.exp(1j * params[0])
        else:
            raise ValueError(f"Unsupported 1Q gate: {op}")

        for base in range(0, dim, step * 2):
            for off in range(step):
                i0 = base + off
                i1 = i0 + step
                a0, a1 = vec[i0], vec[i1]
                vec[i0] = u00 * a0 + u01 * a1
                vec[i1] = u10 * a0 + u11 * a1
        return

    if len(qs) == 2:
        q0, q1 = qs[0], qs[1]
        m0, m1 = 1 << q0, 1 << q1
        if op == "cx":
            for idx in range(dim):
                if (idx & m0) and not (idx & m1):
                    j = idx | m1
                    vec[idx], vec[j] = vec[j], vec[idx]
        elif op == "cz":
            for idx in range(dim):
                if (idx & m0) and (idx & m1):
                    vec[idx] = -vec[idx]
        elif op == "swap":
            for idx in range(dim):
                b0, b1 = bool(idx & m0), bool(idx & m1)
                if b0 and not b1:
                    j = (idx ^ m0) | m1
                    vec[idx], vec[j] = vec[j], vec[idx]
        elif op == "rzz":
            ph_same = cmath.exp(-0.5j * params[0])
            ph_diff = cmath.exp(0.5j * params[0])
            for idx in range(dim):
                same = bool(idx & m0) == bool(idx & m1)
                vec[idx] *= ph_same if same else ph_diff
        else:
            raise ValueError(f"Unsupported 2Q gate: {op}")
        return

    if len(qs) == 3 and op == "ccx":
        m0, m1, mt = 1 << qs[0], 1 << qs[1], 1 << qs[2]
        for idx in range(dim):
            if (idx & m0) and (idx & m1) and not (idx & mt):
                j = idx | mt
                vec[idx], vec[j] = vec[j], vec[idx]
        return

    raise ValueError(f"Unsupported gate {op} on {len(qs)} qubits")


def build_stdlib_unitary(ops: list[dict[str, Any]], n_qubits: int) -> list[list[complex]]:
    dim = 1 << n_qubits
    cols: list[list[complex]] = []
    unitary_ops = [g for g in ops if g["op"] not in ("measure", "reset")]
    for col in range(dim):
        v = [0j] * dim
        v[col] = 1 + 0j
        for g in unitary_ops:
            _apply_unitary_col(v, n_qubits, g)
        cols.append(v)
    return cols


def stdlib_phase_aligned_max_delta(cols_a: list[list[complex]], cols_b: list[list[complex]]) -> float:
    dim = len(cols_a)
    trace_val = 0j
    for c in range(dim):
        ca, cb = cols_a[c], cols_b[c]
        for r in range(dim):
            trace_val += ca[r].conjugate() * cb[r]
    phase = cmath.phase(trace_val) if abs(trace_val) > 1e-15 else 0.0
    rot = cmath.exp(1j * phase)
    max_d = 0.0
    for c in range(dim):
        ca, cb = cols_a[c], cols_b[c]
        for r in range(dim):
            d = abs(cb[r] - rot * ca[r])
            if d > max_d:
                max_d = d
    return max_d


def verify_dynamic_cptp_stdlib(
    ops: list[dict[str, Any]],
    n_qubits: int,
    baseline_ops: list[dict[str, Any]] | None = None,
    data_qubits: list[int] | None = None,
) -> tuple[str, str, str]:
    """
    Extracts exact Kraus branches in pure stdlib and checks:
    1) Trace preservation ||Σ K_m† K_m - I||_max <= CPTP_TOL
    2) If `baseline_ops` is provided, exact Choi matrix equality ||J(E') - J(E)||_max <= 1e-8
    """
    if n_qubits > 6:
        return ("UNKNOWN", f"dynamic_cptp_unverified ({n_qubits}Q)", f"{n_qubits}Q exceeds 6Q exact Kraus limit")

    def _extract(op_list: list[dict[str, Any]], strip_terminal_data_meas: bool) -> list[list[list[complex]]]:
        d_wires = data_qubits if data_qubits is not None else list(range(n_qubits))
        d_in = 1 << len(d_wires)
        full_dim = 1 << n_qubits
        init_cols: list[list[complex]] = []
        for col in range(d_in):
            v = [0j] * full_dim
            full_idx = 0
            for bit_pos, w in enumerate(d_wires):
                if col & (1 << bit_pos):
                    full_idx |= 1 << w
            v[full_idx] = 1 + 0j
            init_cols.append(v)

        branches: list[tuple[list[list[complex]], dict[int, int]]] = [(init_cols, {})]
        for g in op_list:
            if strip_terminal_data_meas and g["op"] == "measure" and data_qubits and g["qubits"][0] in data_qubits:
                continue
            cond = g.get("condition")
            next_b: list[tuple[list[list[complex]], dict[int, int]]] = []
            for cols, cl in branches:
                if cond and any(cl.get(slot, 0) != val for (slot, val) in cond):
                    next_b.append((cols, cl))
                    continue
                if g["op"] == "measure":
                    q = g["qubits"][0]
                    mask = 1 << q
                    cslot = g.get("clbit", q)
                    for outcome in (0, 1):
                        sub_cols = [
                            [(amp if (bool(idx & mask) == bool(outcome)) else 0j) for idx, amp in enumerate(col)]
                            for col in cols
                        ]
                        norm_sq = sum(abs(a) ** 2 for col in sub_cols for a in col)
                        if norm_sq > 1e-28:
                            cl2 = dict(cl)
                            cl2[cslot] = outcome
                            next_b.append((sub_cols, cl2))
                elif g["op"] == "reset":
                    q = g["qubits"][0]
                    mask = 1 << q
                    cols0 = [[0j] * full_dim for _ in range(d_in)]
                    cols1 = [[0j] * full_dim for _ in range(d_in)]
                    for c_i in range(d_in):
                        for idx in range(full_dim):
                            if idx & mask:
                                cols1[c_i][idx ^ mask] = cols[c_i][idx]
                            else:
                                cols0[c_i][idx] = cols[c_i][idx]
                    if sum(abs(a) ** 2 for col in cols0 for a in col) > 1e-28:
                        next_b.append((cols0, dict(cl)))
                    if sum(abs(a) ** 2 for col in cols1 for a in col) > 1e-28:
                        next_b.append((cols1, dict(cl)))
                else:
                    new_cols = [list(col) for col in cols]
                    for c_i in range(d_in):
                        _apply_unitary_col(new_cols[c_i], n_qubits, g)
                    next_b.append((new_cols, cl))
            branches = next_b

        if not data_qubits or len(data_qubits) == n_qubits:
            return [b[0] for b in branches]

        anc_wires = [q for q in range(n_qubits) if q not in data_qubits]
        d_data = 1 << len(data_qubits)
        d_anc = 1 << len(anc_wires)
        reduced: list[list[list[complex]]] = []
        for cols, _ in branches:
            for anc_s in range(d_anc):
                anc_mask = 0
                for ai, aw in enumerate(anc_wires):
                    if anc_s & (1 << ai):
                        anc_mask |= 1 << aw
                sub_k = [[0j] * d_data for _ in range(d_data)]
                for d_row in range(d_data):
                    f_row = anc_mask
                    for di, dw in enumerate(data_qubits):
                        if d_row & (1 << di):
                            f_row |= 1 << dw
                    for c_i in range(d_data):
                        sub_k[c_i][d_row] = cols[c_i][f_row]
                if sum(abs(a) ** 2 for col in sub_k for a in col) > 1e-28:
                    reduced.append(sub_k)
        return reduced

    strip_data_meas = data_qubits is not None
    kraus_cmp = _extract(ops, strip_data_meas)
    d_sub = 1 << (len(data_qubits) if data_qubits else n_qubits)

    # Trace-preservation residual ||Σ K_m† K_m - I||_max
    tp_err = 0.0
    for r in range(d_sub):
        for c in range(d_sub):
            acc = sum(
                K[r][k].conjugate() * K[c][k]
                for K in kraus_cmp
                for k in range(d_sub)
            )
            target = 1.0 + 0j if r == c else 0j
            tp_err = max(tp_err, abs(acc - target))

    if tp_err > CPTP_TOL:
        return ("FAIL", f"choi_cptp ({len(kraus_cmp)} branches)", f"TP residual ||ΣK†K - I|| = {tp_err:.2e} > {CPTP_TOL}")

    if baseline_ops is not None:
        kraus_ref = _extract(baseline_ops, strip_data_meas)
        d2 = d_sub * d_sub
        max_dj = 0.0
        for i in range(d2):
            r1, c1 = i % d_sub, i // d_sub
            for j in range(d2):
                r2, c2 = j % d_sub, j // d_sub
                j_ref = sum(K[c1][r1] * K[c2][r2].conjugate() for K in kraus_ref)
                j_cmp = sum(K[c1][r1] * K[c2][r2].conjugate() for K in kraus_cmp)
                max_dj = max(max_dj, abs(j_cmp - j_ref))
        if max_dj > 1e-8:
            return ("FAIL", f"choi_cptp ({len(kraus_cmp)} branches)", f"max|ΔJ| = {max_dj:.2e} > 1e-8")
        return ("PASS", f"choi_cptp ({len(kraus_cmp)} branches)", f"max|ΔJ| = {max_dj:.2e}, TP = {tp_err:.2e}")

    return ("PASS", f"choi_cptp_tp ({len(kraus_cmp)} branches)", f"TP ||ΣK†K - I|| = {tp_err:.2e}")


def replay_local_window_certificates_py(
    baseline_ops: list[dict[str, Any]],
    compiled_ops: list[dict[str, Any]],
    n_qubits: int,
    lw_report: dict[str, Any],
) -> tuple[bool, str]:
    """
    Independently replays `rewrite_certificates` from `baseline_ops` to `compiled_ops`:
    1) Recomputes binary SHA-256 Merkle root over JCS-canonicalized certificates.
    2) Re-evaluates every 2^k x 2^k local unitary window and accumulates Frobenius / spectral upper bound.
    3) Applies causal rewrites step-by-step and checks per-wire DAG isomorphism against `compiled_ops`.
    """
    certs = lw_report.get("rewrite_certificates")
    claimed_merkle = lw_report.get("certificates_merkle_root")
    if not isinstance(certs, list) or not isinstance(claimed_merkle, str):
        return False, "Missing rewrite_certificates or certificates_merkle_root"

    if len(certs) == 0:
        expected_merkle = sha256_hex("osiris.local-window.identity.v1")
    else:
        level = [sha256_hex(jcs_canonicalize(c)) for c in certs]
        while len(level) > 1:
            nxt: list[str] = []
            for i in range(0, len(level), 2):
                left = level[i]
                right = level[i + 1] if i + 1 < len(level) else left
                nxt.append(sha256_hex(f"{left}:{right}"))
            level = nxt
        expected_merkle = level[0]

    if expected_merkle != claimed_merkle:
        return False, f"Merkle root mismatch ({expected_merkle[:12]}… != {claimed_merkle[:12]}…)"

    def _ops_match(a: dict[str, Any], b: dict[str, Any]) -> bool:
        if a["op"] != b["op"] or a["qubits"] != b["qubits"] or len(a.get("params", [])) != len(b.get("params", [])):
            return False
        return all(abs(x - y) <= 1e-11 for x, y in zip(a.get("params", []), b.get("params", [])))

    def _disjoint(a: dict[str, Any], b: dict[str, Any]) -> bool:
        return set(a["qubits"]).isdisjoint(b["qubits"])

    working = [dict(g) for g in baseline_ops]
    cum_frob = 0.0
    try:
        raw_tol = float(lw_report.get("tolerance_threshold", 1e-12))
    except (TypeError, ValueError):
        return False, "Invalid tolerance_threshold in local_window_verification"
    if not math.isfinite(raw_tol) or raw_tol < 0:
        return False, f"Non-finite or negative tolerance_threshold ({raw_tol})"
    tol = min(1e-12, raw_tol)

    for idx_step, cert in enumerate(certs):
        ob = cert.get("ops_before")
        oa = cert.get("ops_after")
        gqubits = cert.get("global_qubits", [])
        if not isinstance(ob, list) or not isinstance(oa, list) or len(ob) != 2:
            return False, f"Step {idx_step} missing replayable ops_before/ops_after"
        if any(
            o.get("op")
            not in {
                "h", "x", "y", "z", "s", "sdg", "t", "tdg", "sx",
                "rx", "ry", "rz", "p", "cx", "cz", "swap", "rzz", "ccx", "id", "barrier",
            }
            for o in (*ob, *oa)
        ):
            return False, f"Step {idx_step} contains non-unitary or unsupported operation in unitary window"
        if len(gqubits) > 5:
            return False, f"Step {idx_step} exceeds 5-qubit local window bound"

        if len(gqubits) > 0:
            lmap = {q: i for i, q in enumerate(gqubits)}
            loc_b = [{"op": o["op"], "qubits": [lmap[q] for q in o["qubits"]], "params": o.get("params", [])} for o in ob]
            loc_a = [{"op": o["op"], "qubits": [lmap[q] for q in o["qubits"]], "params": o.get("params", [])} for o in oa]
            ub = build_stdlib_unitary(loc_b, len(gqubits))
            ua = build_stdlib_unitary(loc_a, len(gqubits))
            dim_loc = 1 << len(gqubits)
            tr = sum(ub[c][r].conjugate() * ua[c][r] for c in range(dim_loc) for r in range(dim_loc))
            rot = cmath.exp(1j * (cmath.phase(tr) if abs(tr) > 1e-15 else 0.0))
            frob_sq = sum(abs(ua[c][r] - rot * ub[c][r]) ** 2 for c in range(dim_loc) for r in range(dim_loc))
            frob = math.sqrt(frob_sq)
            if frob > max(tol * dim_loc, 1e-10):
                return False, f"Step {idx_step} local unitary residual ||ΔU||_F={frob:.2e} exceeds tolerance"
            cum_frob += frob

        want_a, want_b = ob[0], ob[1]
        matched: tuple[int, int] | None = None

        def _can_pair(p: int, j: int) -> bool:
            if p < 0 or j <= p or j >= len(working):
                return False
            if not (_ops_match(working[p], want_a) and _ops_match(working[j], want_b)):
                return False
            b_left = all(_disjoint(working[m], working[j]) for m in range(p + 1, j))
            a_right = all(_disjoint(working[p], working[m]) for m in range(p + 1, j))
            return b_left or a_right

        span = cert.get("gate_span_before", [-1, -1])
        if isinstance(span, list) and len(span) == 2 and _can_pair(int(span[0]), int(span[1])):
            matched = (int(span[0]), int(span[1]))
        else:
            for p in range(len(working) - 1):
                if not _ops_match(working[p], want_a):
                    continue
                for j in range(p + 1, len(working)):
                    if _can_pair(p, j):
                        matched = (p, j)
                        break
                    if not _disjoint(working[p], working[j]):
                        break
                if matched:
                    break

        if not matched:
            return False, f"Step {idx_step} ({cert.get('pass_name')}) could not be causally matched in working circuit"

        p, j = matched
        repl = [{"op": o["op"], "qubits": list(o["qubits"]), "params": list(o.get("params", []))} for o in oa]
        if all(_disjoint(working[m], working[j]) for m in range(p + 1, j)):
            working.pop(j)
            working[p : p + 1] = repl
        else:
            working.pop(p)
            working[j - 1 : j] = repl

    if len(working) != len(compiled_ops):
        return False, f"Replayed op count ({len(working)}) != compiled op count ({len(compiled_ops)})"

    for q in range(n_qubits):
        seq_w = [g for g in working if q in g["qubits"]]
        seq_c = [g for g in compiled_ops if q in g["qubits"]]
        if len(seq_w) != len(seq_c) or any(not _ops_match(a, b) for a, b in zip(seq_w, seq_c)):
            return False, f"Wire q[{q}] sequence diverges after certificate replay"

    if cum_frob > UNITARY_TOL:
        return False, f"Cumulative Frobenius residual Σ||ΔU||_F={cum_frob:.2e} exceeds {UNITARY_TOL}"

    return True, f"replayed {len(certs)} windows (Σ||ΔU||_F={cum_frob:.2e} <= {UNITARY_TOL})"


def verify_circuit_pair(
    compiled_qasm: str,
    baseline_qasm: str | None,
    bundle: dict[str, Any],
) -> tuple[str, str, str]:
    """
    Returns `(verdict, mode_label, metric_detail)` where `verdict` is `'PASS'`, `'FAIL'`, or `'UNKNOWN'`.
    Never self-compares `compiled_qasm` to itself when `baseline_qasm` is absent!
    """
    n_cmp, ops_cmp, is_dyn_cmp = parse_lowered_qasm_ops(compiled_qasm)
    ops_base: list[dict[str, Any]] | None = None
    n_base = n_cmp
    is_dyn_base = False
    if baseline_qasm is not None:
        n_base, ops_base, is_dyn_base = parse_lowered_qasm_ops(baseline_qasm)

    n_qubits = max(n_cmp, n_base)
    ext = bundle.get("verification_extension") or {}
    lw = ext.get("local_window_verification") if isinstance(ext, dict) else None

    if is_dyn_cmp or is_dyn_base:
        data_q: list[int] | None = None
        cptp_meta = ext.get("cptp_channel_verification") if isinstance(ext, dict) else None
        if isinstance(cptp_meta, dict):
            sub = str(cptp_meta.get("subspace", ""))
            m_sub = re.match(r"^logical_data_(\d+)q$", sub)
            if m_sub:
                data_q = list(range(int(m_sub.group(1))))
        return verify_dynamic_cptp_stdlib(ops_cmp, n_qubits, ops_base, data_q)

    # Static circuit without baseline.qasm -> NEVER self-compare! Return explicit UNKNOWN.
    if baseline_qasm is None or ops_base is None:
        return (
            "UNKNOWN",
            f"missing_baseline ({n_qubits}Q)",
            "Baseline OpenQASM 3.0 absent; refusing self-comparison equivalence claim",
        )

    # Tier A1: Pure stdlib dense unitary check for <= 8Q
    if n_qubits <= MAX_STDLIB_UNITARY_QUBITS:
        u_ref = build_stdlib_unitary(ops_base, n_qubits)
        u_cmp = build_stdlib_unitary(ops_cmp, n_qubits)
        delta = stdlib_phase_aligned_max_delta(u_ref, u_cmp)
        return (
            "PASS" if delta <= UNITARY_TOL else "FAIL",
            f"exact_unitary_stdlib ({n_qubits}Q)",
            f"max|ΔU| = {delta:.2e}",
        )

    # Tier A2: Qiskit dense unitary check for 9Q..12Q when Qiskit is installed
    if n_qubits <= MAX_QISKIT_DENSE_QUBITS:
        try:
            import numpy as np  # type: ignore
            import qiskit.qasm3  # type: ignore
            from qiskit import QuantumCircuit  # type: ignore
            from qiskit.quantum_info import Operator  # type: ignore

            def _strip_meas_qk(qc: Any) -> Any:
                out = QuantumCircuit(qc.num_qubits)
                for inst in qc.data:
                    if inst.operation.name in ("measure", "barrier"):
                        continue
                    out.append(inst.operation, [qc.find_bit(q).index for q in inst.qubits])
                return out

            u_r = Operator(_strip_meas_qk(qiskit.qasm3.loads(baseline_qasm))).data
            u_c = Operator(_strip_meas_qk(qiskit.qasm3.loads(compiled_qasm))).data
            tr = np.trace(u_r.conj().T @ u_c)
            ph = np.angle(tr) if abs(tr) > 1e-15 else 0.0
            delta = float(np.max(np.abs(u_c - np.exp(1j * ph) * u_r)))
            return (
                "PASS" if delta <= UNITARY_TOL else "FAIL",
                f"exact_unitary_qiskit ({n_qubits}Q)",
                f"max|ΔU| = {delta:.2e}",
            )
        except ImportError:
            pass

    # Tier B: >12Q MQT QCEC Decision-Diagram Miter (when installed)
    try:
        import qiskit.qasm3  # type: ignore
        from mqt import qcec  # type: ignore

        qc_r = qiskit.qasm3.loads(baseline_qasm)
        qc_c = qiskit.qasm3.loads(compiled_qasm)
        res = qcec.verify(qc_r, qc_c, timeout=90.0)
        eq_str = str(res.equivalence)
        ok = eq_str.endswith(("equivalent", "equivalent_up_to_global_phase"))
        return ("PASS" if ok else "FAIL", f"mqt_qcec_dd ({n_qubits}Q)", eq_str)
    except ImportError:
        pass

    # Tier C: >12Q Independent Local-Window Certificate Replay from baseline_ops -> compiled_ops
    if isinstance(lw, dict) and isinstance(lw.get("rewrite_certificates"), list):
        ok, detail = replay_local_window_certificates_py(ops_base, ops_cmp, n_qubits, lw)
        return ("PASS" if ok else "FAIL", f"certificate_replay ({n_qubits}Q)", detail)

    return (
        "UNKNOWN",
        f"unverified_large_static ({n_qubits}Q)",
        f"{n_qubits}Q static circuit requires mqt.qcec or replayable local_window_verification certificates",
    )


def discover_receipt_files(explicit_paths: list[str], diff_base: str | None) -> list[Path]:
    if explicit_paths:
        found: list[Path] = []
        for p_str in explicit_paths:
            p = Path(p_str)
            if p.is_dir():
                found.extend(sorted(p.rglob("*.receipt.json")))
                found.extend(sorted(p.rglob("*.bundle.json")))
            elif p.is_file():
                found.append(p)
        return found

    if diff_base:
        proc = subprocess.run(
            ["git", "diff", "--name-only", "--diff-filter=ACMR", diff_base, "HEAD"],
            cwd=str(ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        candidates = [ROOT / line.strip() for line in proc.stdout.splitlines() if line.strip()]
        return [p for p in candidates if p.is_file() and p.name.endswith((".receipt.json", ".bundle.json"))]

    env_changed = os.environ.get("CHANGED_RECEIPTS", "").strip()
    if env_changed:
        return [Path(x) for x in env_changed.split() if Path(x).is_file()]

    return sorted(Path(p) for p in glob.glob(str(ROOT / "evidence" / "*.receipt.json")))


def evaluate_receipt_artifact(
    receipt_path: Path,
    *,
    hw_label_approved: bool = False,
    require_paired_qasm: bool = False,
    strict_equivalence: bool = False,
) -> dict[str, Any]:
    raw_text = receipt_path.read_text(encoding="utf-8")
    report = verify_evidence_receipt_bundle(raw_text)
    jcs_ok = bool(report.get("ok")) and report.get("dimensions", {}).get("payload_integrity") == "INTEGRITY_VERIFIED"

    try:
        parsed = parse_json_strict(raw_text)
    except Exception:
        # Empty / malformed artifact: fail closed, never crash the gate.
        parsed = None
    receipt_obj = parsed.get("receipt", parsed) if isinstance(parsed, dict) else {}
    exec_params = receipt_obj.get("execution_parameters", {}) if isinstance(receipt_obj, dict) else {}
    hw_flag = bool(exec_params.get("hardware", receipt_obj.get("hardware", False)))
    hw_attested = report.get("dimensions", {}).get("hardware_provenance") == "HARDWARE_ATTESTED"
    hw_ok = (not hw_flag) or hw_attested or hw_label_approved

    # Locate paired <stem>.compiled.qasm (or <stem>.qasm) and <stem>.baseline.qasm
    name = receipt_path.name
    for suffix in (".receipt.json", ".bundle.json", ".json"):
        if name.endswith(suffix):
            stem_name = name[: -len(suffix)]
            break
    else:
        stem_name = receipt_path.stem

    parent = receipt_path.parent
    compiled_candidates = [
        parent / f"{stem_name}.compiled.qasm",
        parent / f"{stem_name}.qasm",
        parent.parent / "qasm" / f"{stem_name}.compiled.qasm",
        parent.parent / "qasm" / f"{stem_name}.qasm",
    ]
    baseline_candidates = [
        parent / f"{stem_name}.baseline.qasm",
        parent.parent / "qasm" / f"{stem_name}.baseline.qasm",
    ]

    compiled_file = next((p for p in compiled_candidates if p.is_file()), None)
    baseline_file = next((p for p in baseline_candidates if p.is_file()), None)

    qasm_hash_ok = True
    equiv_verdict = "PASS"
    mode_label = "receipt_jcs_only"
    metric_detail = "No paired external .qasm file"

    if require_paired_qasm and (compiled_file is None or baseline_file is None):
        qasm_hash_ok = False
        equiv_verdict = "FAIL"
        mode_label = "missing_paired_qasm"
        metric_detail = "Both <stem>.baseline.qasm and <stem>.compiled.qasm are required"
    elif compiled_file is not None:
        compiled_text = compiled_file.read_text(encoding="utf-8")
        actual_qasm_sha = hashlib.sha256(compiled_text.encode("utf-8")).hexdigest()
        expected_qasm_sha = receipt_obj.get("qasm_sha256", "")
        if expected_qasm_sha:
            qasm_hash_ok = actual_qasm_sha == expected_qasm_sha

        baseline_text = baseline_file.read_text(encoding="utf-8") if baseline_file is not None else None
        try:
            equiv_verdict, mode_label, metric_detail = verify_circuit_pair(
                compiled_text, baseline_text, parsed if isinstance(parsed, dict) else {}
            )
        except Exception as exc:
            equiv_verdict = "FAIL"
            mode_label = "verification_exception"
            metric_detail = str(exc)

    equiv_acceptable = equiv_verdict == "PASS" or (equiv_verdict == "UNKNOWN" and not strict_equivalence and not require_paired_qasm)
    overall_ok = jcs_ok and hw_ok and qasm_hash_ok and equiv_acceptable

    return {
        "path": str(receipt_path),
        "ok": overall_ok,
        "jcs_ok": jcs_ok,
        "receipt_sha256": report.get("computed_receipt_sha256"),
        "qasm_hash_ok": qasm_hash_ok,
        "hardware_ok": hw_ok,
        "hardware": hw_flag,
        "equivalence_verdict": equiv_verdict,
        "mode": mode_label,
        "metric": metric_detail,
        "errors": report.get("errors", []),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Verify OSIRIS RFC 8785 Quantum Evidence Capsules in PRs/CI")
    ap.add_argument("--paths", nargs="*", default=[], help="Explicit receipt files or directories to scan")
    ap.add_argument("--diff-base", default=None, help="Git base ref to diff for added/modified receipts")
    ap.add_argument("--require-paired-qasm", action="store_true", help="Require paired baseline.qasm + compiled.qasm")
    ap.add_argument("--strict-equivalence", action="store_true", help="Fail closed if equivalence status is UNKNOWN")
    ap.add_argument("--json-out", default=None, help="Write structured JSON verification report to path")
    args = ap.parse_args(argv)

    pr_labels = set(json.loads(os.environ.get("PR_LABELS", "[]") or "[]"))
    hw_approved = "osiris:hardware-approved" in pr_labels

    receipt_files = discover_receipt_files(args.paths, args.diff_base)
    if not receipt_files:
        msg = "### OSIRIS Capsule Gate\n`SKIPPED_NO_ARTIFACTS` — No `*.receipt.json` / `*.bundle.json` artifacts modified.\n"
        if summary_file := os.environ.get("SUMMARY_FILE"):
            Path(summary_file).write_text(msg, encoding="utf-8")
        if args.json_out:
            Path(args.json_out).write_text(json.dumps({"ok": True, "status": "SKIPPED_NO_ARTIFACTS", "results": []}), encoding="utf-8")
        print(msg.strip())
        return 0

    results = [
        evaluate_receipt_artifact(
            p,
            hw_label_approved=hw_approved,
            require_paired_qasm=args.require_paired_qasm,
            strict_equivalence=args.strict_equivalence,
        )
        for p in receipt_files
    ]
    failures = sum(1 for r in results if not r["ok"])

    lines = [
        "### OSIRIS RFC 8785 & Quantum Equivalence Audit",
        "",
        "| Verdict | Receipt Artifact | RFC 8785 JCS | QASM SHA | Proof Mode | Metric | Hardware Gate |",
        "| :--- | :--- | :--- | :---: | :--- | :--- | :---: |",
    ]
    for r in results:
        v_lbl = "PASS" if r["ok"] else ("UNKNOWN (BLOCKED)" if r["equivalence_verdict"] == "UNKNOWN" else "FAIL")
        sha_short = (r["receipt_sha256"] or "invalid")[:12]
        jcs_lbl = f"`{sha_short}…` (OK)" if r["jcs_ok"] else "DIGEST_MISMATCH"
        q_lbl = "OK" if r["qasm_hash_ok"] else "MISMATCH"
        hw_lbl = "`hardware=false`" if not r["hardware"] else ("APPROVED" if r["hardware_ok"] else "BLOCKED")
        lines.append(
            f"| **{v_lbl}** | `{Path(r['path']).name}` | {jcs_lbl} | {q_lbl} | `{r['mode']}` | `{r['metric']}` | {hw_lbl} |"
        )
    lines.append("")
    lines.append(f"**Result:** `{len(results) - failures}/{len(results)}` capsules verified.")
    summary_md = "\n".join(lines) + "\n"

    if summary_file := os.environ.get("SUMMARY_FILE"):
        Path(summary_file).write_text(summary_md, encoding="utf-8")
    if args.json_out:
        Path(args.json_out).write_text(json.dumps({"ok": failures == 0, "results": results}, indent=2), encoding="utf-8")

    print(summary_md)
    return 1 if failures > 0 else 0


if __name__ == "__main__":
    sys.exit(main())
