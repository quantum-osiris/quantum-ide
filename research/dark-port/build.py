"""Offline native dna::}{::lang generation, compiler checks and ideal tests."""

import argparse
import hashlib
import json
import math
import platform
import re
import subprocess
from importlib.metadata import version
from pathlib import Path

import dnalang
import numpy as np
import qiskit.qasm3
from qiskit import transpile
from qiskit.quantum_info import Operator
from qiskit_aer import AerSimulator

import oracle

REVISION = "65a5e5a007220a8487790ec35a6f55fa21a47919"
HERE = Path(__file__).resolve().parent
WIDTH = 4
TOL = 1e-10
SEED = 73021
BASIS = ["rz", "sx", "x", "cx"]


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(raw):
    return hashlib.sha256(raw).hexdigest()


def contact(chi):
    # B <- B xor A. Complement B so equality triggers the phase on 11.
    xor = [("cx", 0, 2), ("cx", 1, 3)]
    invert = [("x", 2), ("x", 3)]
    # CP(chi) up to a global phase. Keep the same logical skeleton at zero.
    phase = [
        ("rz", 2, chi / 2),
        ("rz", 3, chi / 2),
        ("cx", 2, 3),
        ("rz", 3, -chi / 2),
        ("cx", 2, 3),
    ]
    return xor + invert + phase + invert[::-1] + xor[::-1]


def basis(row, col):
    # Conjugating low/high output Z by each decoder gives the context's
    # first/second observable. The swaps put outcomes in the specified slots.
    alice = (
        [],
        [("h", 0), ("h", 1), ("swap", 0, 1)],
        [("h", 0), ("cx", 0, 1), ("h", 0)],
    )
    bob = (
        [("h", 3)],
        [("h", 2), ("swap", 2, 3)],
        [("cx", 3, 2), ("h", 3)],
    )
    return alice[row] + bob[col]


def gates(key):
    require(key in oracle.CASES, "unknown circuit")
    if key == "wire":
        return [("x", i) for i in (0, 1, 3)]
    splitter = [("h", i) for i in range(WIDTH)]
    phase = [] if key == "open" else [("z", i) for i in range(WIDTH)]
    k = 0 if key == "open" else int(key[-1]) if key.startswith("scan_") else 5
    ops = splitter + phase + contact(k * math.pi / 5) + splitter
    if key == "open" or key.startswith("scan_"):
        return ops
    ops += [("cz", 0, 1)]
    if key.startswith("game_"):
        return ops + basis(int(key[-2]), int(key[-1]))
    if key.startswith("mix_"):
        ops += [("z", i) for i in (0, 1) if int(key[-1]) & (1 << i)]
    return ops + splitter


def source(key, ops):
    require(re.fullmatch("[a-z][a-z0-9_]*", key), "invalid case")
    lines = [
        "lang dna 0.5;",
        f"organism {key} {{",
        "  gene experiment() on q0, q1, q2, q3 {",
    ]
    alias = {"h": "helix", "cx": "bond", "rz": "twist"}
    for name, *args in ops:
        op = alias.get(name, name)
        if name == "rz":
            angle = float(args.pop())
            require(math.isfinite(angle), "nonfinite angle")
            op += f"({angle!r})"
        targets = ", ".join(f"q{i}" for i in args)
        lines.append(f"    {op} {targets};")
    lines += [
        "  }",
        "  gene readout() on q { cleave q -> c; }",
        "  genome {",
        "    experiment() @ [0, 1, 2, 3];",
    ]
    lines += [f"    readout() @ [{i}];" for i in range(WIDTH)]
    return "\n".join(lines + ["  }", "}", ""])


def compile_dna(text):
    org = dnalang.parse(text)
    diagnostics = dnalang.check(org)
    require(
        diagnostics.ok() and org.genome and str(org.lang_version) == "0.5",
        str((org.lang_version, diagnostics.errors)),
    )
    return dnalang.lower(org, gene_barriers=False).validate()


def signatures(qc):
    return [
        (
            ins.operation.name,
            *(qc.find_bit(q).index for q in ins.qubits),
            *(qc.find_bit(c).index for c in ins.clbits),
            *map(float, ins.operation.params),
        )
        for ins in qc.data
    ]


def unitary(qc):
    require(qc.num_qubits == qc.num_clbits == WIDTH, "width")
    measurements = [op for op in signatures(qc) if op[0] == "measure"]
    require(
        sorted(measurements) == [("measure", i, i) for i in range(WIDTH)], "readout map"
    )
    circuit = qc.remove_final_measurements(inplace=False)
    require(circuit.num_clbits == 0, "mid-circuit measurement")
    return circuit


def evaluate(circuit, probabilities):
    backend = AerSimulator(
        method="statevector", precision="double", max_parallel_threads=1
    )
    ideal = circuit.copy()
    ideal.save_statevector()
    result = backend.run(ideal, shots=1, seed_simulator=SEED).result()
    require(result.success, "statevector simulation failed")
    actual = np.abs(np.asarray(result.get_statevector())) ** 2
    expected = np.zeros(1 << WIDTH)
    for bits, prob in probabilities.items():
        require(
            re.fullmatch("[01]{4}", bits) and 0 <= prob <= 1 + TOL, "invalid oracle"
        )
        expected[int(bits, 2)] = prob
    tv = float(np.abs(expected - actual).sum() / 2)
    require(abs(expected.sum() - 1) < TOL and tv < TOL, f"oracle disagreement {tv}")
    return tv


def verify(key):
    ops = gates(key)
    text = source(key, ops)
    ir = compile_dna(text)
    qasm = ir.to_qasm3()
    require(qasm == compile_dna(text).to_qasm3(), "nondeterministic emission")
    qc = qiskit.qasm3.loads(qasm)
    expect = ops + [("measure", i, i) for i in range(WIDTH)]
    require(
        signatures(qc) == signatures(ir.to_qiskit()) == expect,
        "gate, angle or wire mismatch",
    )
    compiled = transpile(
        qc, basis_gates=BASIS, optimization_level=1, seed_transpiler=SEED
    )
    raw, opt = unitary(qc), unitary(compiled)
    require(
        Operator(raw).equiv(Operator(opt), atol=TOL, rtol=0),
        "optimized unitary changed",
    )
    probs = oracle.probabilities(key)
    meta = {
        "wires": WIDTH,
        "depth": qc.depth(),
        "two_qubit": ir.two_qubit_count(),
        "gates": len(ops),
        "opt_depth": compiled.depth(),
        "opt_cx": compiled.count_ops().get("cx", 0),
        "probabilities": probs,
        "tv": evaluate(raw, probs),
        "optimized_tv": evaluate(opt, probs),
        "source_sha256": digest(text.encode()),
        "ir_sha256": digest(ir.canonical().encode()),
        "qasm_sha256": digest(qasm.encode()),
    }
    return text, qasm, meta


def build(out):
    root = Path(dnalang.__file__).resolve().parents[1]

    def git(*args):
        return subprocess.check_output(["git", "-C", root, *args], text=True).strip()

    require(
        git("rev-parse", "HEAD") == REVISION
        and git("status", "--porcelain", "--", "dnalang") == "",
        "compiler revision or clean tree",
    )
    probe = source("wire_test", [("x", 0)])
    require(
        not dnalang.check(dnalang.parse(probe.replace("x q0;", "bond q0, q0;"))).ok(),
        "duplicate target accepted",
    )
    manifest = {
        "schema": "horus.dark-port.ideal.v1",
        "compiler": REVISION,
        "compiler_tree": git("rev-parse", "HEAD:dnalang"),
        "python": platform.python_version(),
        "libraries": {
            k: version(k)
            for k in ["numpy", "qiskit", "qiskit-aer", "qiskit-qasm3-import", "rfc8785"]
        },
        "inputs": {
            k: digest((HERE / k).read_bytes()) for k in ["build.py", "oracle.py"]
        },
        "basis": BASIS,
        "optimization_level": 1,
        "seed": SEED,
        "tolerance": TOL,
        "bit_order": "q3 q2 q1 q0 = B1 B0 A1 A0",
        "rejected_duplicate_control_target": True,
        "cases": {},
    }
    require(len(set(oracle.CASES)) == len(oracle.CASES) == 22, "case count")
    outputs = {}
    for key in oracle.CASES:
        text, qasm, meta = verify(key)
        outputs[f"{key}.dna"] = text.encode()
        outputs[f"{key}.qasm"] = qasm.encode()
        manifest["cases"][key] = meta
        print(key, f"TV={meta['tv']:.2g}/{meta['optimized_tv']:.2g}", flush=True)
    outputs["manifest.json"] = (
        json.dumps(manifest, allow_nan=False, indent=2) + "\n"
    ).encode()
    out.mkdir(parents=True, exist_ok=False)
    for name, payload in outputs.items():
        (out / name).write_bytes(payload)
    print("Manifest SHA-256", digest(outputs["manifest.json"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    build(parser.parse_args().out)
