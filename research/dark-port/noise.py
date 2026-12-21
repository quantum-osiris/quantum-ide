"""Offline sensitivity of the emitted Dark Port programs, independent of Aer.

The calculation is deterministic. All rates are illustrative, and no circuit
is mapped to a physical backend. See NOISE.md for channel definitions.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from functools import cache
from hashlib import sha256
from itertools import combinations, product
from pathlib import Path

import numpy as np

TOL = 1e-10
POINTS = [
    (0, 0),
    (0.005, 0),
    (0, 0.01),
    (0.005, 0.01),
    (0.01, 0.02),
    (0.02, 0.03),
    (0.05, 0.05),
]
SETTINGS = list(product(range(3), repeat=2))
IDS = [
    "wire",
    "open",
    *(f"scan_{k}" for k in range(6)),
    "x_coherent",
    *(f"mix_{k}" for k in range(4)),
    *(f"game_{i}{j}" for i, j in SETTINGS),
]
I = np.eye(2, dtype=complex)
X = np.array([[0, 1], [1, 0]], complex)
Y = np.array([[0, -1j], [1j, 0]])
Z = np.diag([1, -1])
ONE = {
    "h": (X + Z) / np.sqrt(2),
    "x": X,
    "z": Z,
}
HEADER = ["OPENQASM 3.0;", 'include "stdgates.inc";', "qubit[4] q;", "bit[4] c;"]
TAIL = [f"c[{i}] = measure q[{i}];" for i in range(4)]


def require(ok, message):
    if not ok:
        raise ValueError(message)


def on(qubit, matrix):
    # Basis word q3 q2 q1 q0, with bit q0 least significant.
    return np.kron(np.eye(1 << (3 - qubit)), np.kron(matrix, np.eye(1 << qubit)))


@cache
def gate(line):
    """Interpret the small emitted subset independently of the compiler."""
    if m := re.fullmatch(r"(cx|cz|swap) q\[([0-3])\], q\[([0-3])\];", line):
        c, t = int(m[2]), int(m[3])
        require(c != t, "duplicate target")
        if m[1] == "swap":
            return sum(on(c, p) @ on(t, p) for p in (I, X, Y, Z)) / 2, (c, t)
        project = on(c, np.diag([0, 1]))
        unitary = np.eye(16) + project @ on(t, (X if m[1] == "cx" else Z) - I)
        return unitary, (c, t)
    if m := re.fullmatch(r"(h|x|z) q\[([0-3])\];", line):
        return on(int(m[2]), ONE[m[1]]), None
    if m := re.fullmatch(r"rz\(([-+0-9.eE]+)\) q\[([0-3])\];", line):
        angle = float(m[1])
        require(math.isfinite(angle), "invalid rotation")
        return on(int(m[2]), np.diag(np.exp(np.array([-0.5j, 0.5j]) * angle))), None
    raise ValueError(f"Unsupported gate in frozen panel: {line}")


def erase_pair(rho, pair):
    """Discard the targets, retain their complement, reinsert I/4."""
    axes = [3 - q for q in pair]
    axes += [k for k in range(4) if k not in axes]
    axes += [k + 4 for k in axes]
    grouped = rho.reshape([2] * 8).transpose(axes).reshape(4, 4, 4, 4)
    rest = np.trace(grouped, axis1=0, axis2=2)
    erased = np.kron(np.eye(4) / 4, rest)
    return erased.reshape([2] * 8).transpose(np.argsort(axes)).reshape(16, 16)


def distribution(gates, p2, readout):
    rho = np.zeros((16, 16), complex)
    rho[0, 0] = 1
    for unitary, pair in gates:
        rho = unitary @ rho @ unitary.conj().T
        if pair and p2:
            rho = (1 - p2) * rho + p2 * erase_pair(rho, pair)
    require(
        np.allclose(rho, rho.conj().T, rtol=0, atol=TOL)
        and abs(np.trace(rho) - 1) < TOL
        and np.linalg.eigvalsh(rho).min() >= -TOL,
        "unphysical density matrix",
    )
    channel = np.array([[1 - readout, readout], [readout, 1 - readout]])
    two = np.kron(channel, channel)
    return np.kron(two, two) @ np.diag(rho).real


def check_channel():
    """Check the partial trace against all 16 conjugations of a Pauli twirl."""
    amplitude = np.arange(16) + 1j * np.arange(16) ** 2
    rho = np.outer(amplitude, amplitude.conj()) / np.vdot(amplitude, amplitude)
    for a, b in combinations(range(4), 2):
        twirled = np.zeros_like(rho)
        for x, y in product((I, X, Y, Z), repeat=2):
            p = on(a, x) @ on(b, y)
            twirled += p @ rho @ p.conj().T / 16
        require(
            np.max(np.abs(erase_pair(rho, (a, b)) - twirled)) < TOL,
            f"Pauli twirl mismatch on {a},{b}",
        )


def wins(word, i, j):
    # Intersection parity of one or two selected bits on each side.
    a = (word & (j + 1)).bit_count()
    b = ((word >> 2) & (i + 1)).bit_count() + (i == j == 2)
    return (a + b) % 2 == 0


def point(dist, p2, readout):
    game = [
        sum(p for w, p in enumerate(dist[f"game_{i}{j}"]) if wins(w, i, j))
        for i, j in SETTINGS
    ]
    if p2 == 0:
        # Each readout error flips the predicate iff its bit enters the parity.
        expected = [
            (1 + (1 - 2 * readout) ** (2 + (i == 2) + (j == 2))) / 2
            for i, j in SETTINGS
        ]
        require(
            np.max(np.abs(np.subtract(game, expected))) < TOL, "game parity mismatch"
        )
    z = dist["scan_5"][::5].sum()
    x = dist["x_coherent"][::5].sum()
    return {
        "p2": p2,
        "readout": readout,
        "zEqual": z,
        "xEqual": x,
        "fidelityWitness": z + x - 1,
        "win": np.mean(game),
        "game": game,
    }


def qiskit_distribution(circuit, p2, readout):
    """Independent optional check using Qiskit with Aer channels."""
    from qiskit.quantum_info import DensityMatrix
    from qiskit_aer.noise import depolarizing_error, pauli_error

    state = DensityMatrix.from_label("0000")
    local = depolarizing_error(p2, 2).to_quantumchannel()
    flip = pauli_error([("I", 1 - readout), ("X", readout)]).to_quantumchannel()
    for step in circuit:
        q = [circuit.find_bit(bit).index for bit in step.qubits]
        state = state.evolve(step.operation, qargs=q)
        if len(q) == 2:
            state = state.evolve(local, qargs=q)
    for i in range(4):
        state = state.evolve(flip, qargs=[i])
    return state.probabilities()


def analyze(build, cross_check=False):
    check_channel()
    manifest = (build / "manifest.json").read_bytes()
    payload = json.loads(manifest)
    require(payload["schema"] == "horus.dark-port.ideal.v1", "wrong protocol")
    cases = payload["cases"]
    require(set(cases) == set(IDS), "unexpected inventory")
    programs = {}
    reference = {}
    max_tv = 0
    for name in IDS:
        raw = (build / f"{name}.qasm").read_bytes()
        meta = cases[name]
        require(sha256(raw).hexdigest() == meta["qasm_sha256"], f"{name} digest")
        lines = raw.decode("ascii").splitlines()
        require(lines[:4] == HEADER and lines[-4:] == TAIL, f"{name} measurement map")
        programs[name] = [gate(line) for line in lines[4:-4]]
        if cross_check:
            from qiskit import qasm3

            reference[name] = qasm3.loads(
                raw.decode("ascii")
            ).remove_final_measurements(inplace=False)
        require(
            sum(pair is not None for _, pair in programs[name]) == meta["two_qubit"],
            f"{name} gate inventory mismatch",
        )
        probs = meta["probabilities"]
        require(
            all(re.fullmatch("[01]{4}", k) for k in probs), f"{name} invalid outcome"
        )
        ref = np.array([probs.get(f"{w:04b}", 0) for w in range(16)])
        actual = distribution(programs[name], 0, 0)
        tv = float(np.abs(actual - ref).sum() / 2)
        require(tv < TOL, f"{name} mismatch with ideal oracle")
        max_tv = max(max_tv, tv)
    points = []
    worst = 0
    for p2, r in POINTS:
        dist = {name: distribution(gates, p2, r) for name, gates in programs.items()}
        for name, circuit in reference.items():
            tv = float(
                np.abs(dist[name] - qiskit_distribution(circuit, p2, r)).sum() / 2
            )
            require(tv < TOL, f"{name} Qiskit mismatch at {p2}, {r}")
            worst = max(worst, tv)
        points.append(point(dist, p2, r))
    if cross_check:
        print(
            f"{len(reference) * len(POINTS)} Qiskit comparisons, max TV = {worst:.4g}",
            file=sys.stderr,
        )
    require(abs(points[0]["fidelityWitness"] - 1) < TOL, "ideal equality failed")
    return {
        "schema": "dark-port.noise.v1",
        "kind": "illustrative-density-matrix",
        "hardware": False,
        "manifestSha256": sha256(manifest).hexdigest(),
        "maxIdealTV": max_tv,
        "points": points,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("build", type=Path, help="Dark Port compiler output directory")
    parser.add_argument(
        "--cross-check",
        action="store_true",
        help="Compare every case and noise point to Qiskit",
    )
    args = parser.parse_args()
    print(json.dumps(analyze(args.build, args.cross_check), allow_nan=False, indent=2))
