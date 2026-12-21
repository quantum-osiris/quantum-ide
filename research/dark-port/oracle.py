"""Two distinguishable four-mode particles. No circuit library is imported here."""

from itertools import product
from math import pi

import numpy as np

# Matrix indices count up in the conventional binary order. In Pauli labels,
# unlike matrix indices, the LEFT letter acts on the low qubit of a register.
SQUARE = (("ZI", "IZ", "ZZ"), ("IX", "XI", "XX"), ("ZX", "XZ", "YY"))
PAULI = {
    "I": np.eye(2),
    "Z": np.diag([1, -1]),
    "X": np.array([[0, 1], [1, 0]]),
    "Y": np.array([[0, -1j], [1j, 0]]),
}
WALSH = np.array(
    [[(-1) ** ((a & b).bit_count()) / 2 for b in range(4)] for a in range(4)]
)
CASES = (
    "wire",
    "open",
    *(f"scan_{k}" for k in range(6)),
    "x_coherent",
    *(f"mix_{mask}" for mask in range(4)),
    *(f"game_{i}{j}" for i, j in product(range(3), repeat=2)),
)


def pauli(label):
    return np.kron(PAULI[label[1]], PAULI[label[0]])


def projector(context, bits):
    """Joint projector of the first two commuting observables in a context."""
    result = np.eye(4, dtype=complex)
    for k, label in enumerate(context[:2]):
        result = result @ ((np.eye(4) + (-1) ** ((bits >> k) & 1) * pauli(label)) / 2)
    return result


def wave(chi, staggered=True):
    """Direct path sum. Entry [b,a] maps to the bit word b1 b0 a1 a0."""
    paths = np.full((4, 4), 0.25, dtype=complex)
    for b, a in product(range(4), repeat=2):
        if staggered:
            paths[b, a] *= (-1) ** (b.bit_count() + a.bit_count())
        if a == b:
            paths[b, a] *= np.exp(1j * chi)
    return WALSH @ paths @ WALSH.T


def probabilities(key):
    if key not in CASES:
        raise ValueError(f"Unknown case {key}")
    if key == "wire":
        return {"1011": 1.0}
    if key == "open":
        psi = wave(0, staggered=False)
    elif key.startswith("scan_"):
        psi = wave(pi * int(key[-1]) / 5)
    else:
        psi = wave(pi)
        psi[:, 3] *= -1
        if key.startswith("game_"):
            row, col = map(int, key[-2:])
            p = {}
            for b, a in product(range(4), repeat=2):
                pa = projector(SQUARE[row], a)
                pb = projector([r[col] for r in SQUARE], b)
                amp = pb @ psi @ pa.T
                p[f"{b:02b}{a:02b}"] = float(np.vdot(amp, amp).real)
            return {k: v for k, v in p.items() if v > 1e-28}
        mask = int(key[-1]) if key.startswith("mix_") else 0
        for a in range(4):
            psi[:, a] *= (-1) ** ((mask & a).bit_count())
        psi = WALSH @ psi @ WALSH.T
    return {
        f"{k:04b}": float(abs(x) ** 2)
        for k, x in enumerate(psi.flat)
        if abs(x) ** 2 > 1e-28
    }
