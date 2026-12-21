"""Physics, compiler and control tests for the offline build."""

import math
import unittest
from itertools import product

import numpy as np
import qiskit.qasm3
from qiskit.quantum_info import Operator, Statevector

import build
import oracle


def decoder(ops):
    return build.unitary(
        build.compile_dna(build.source("local_decoder", ops)).to_qiskit()
    )


def assert_global_phase(actual, expected):
    phase = np.vdot(expected, actual)
    np.testing.assert_allclose(
        actual, expected * phase / abs(phase), atol=1e-12, rtol=0
    )


class PhysicsTests(unittest.TestCase):
    def test_interaction_on_all_input_paths(self):
        for k in range(6):
            chi = k * math.pi / 5
            actual = Operator(decoder(build.contact(chi))).data
            target = np.diag(
                [
                    np.exp(1j * chi) if a == b else 1
                    for b, a in product(range(4), repeat=2)
                ]
            )
            assert_global_phase(actual, target)

    def test_wire_and_open(self):
        self.assertEqual(oracle.probabilities("wire"), {"1011": 1.0})
        self.assertEqual(oracle.probabilities("open"), {"0000": 1.0})
        self.assertEqual(oracle.probabilities("scan_0"), {"1111": 1.0})

    def test_scan_full_amplitudes_and_fringe(self):
        for k in range(6):
            chi = k * math.pi / 5
            psi = oracle.wave(chi)
            diagonal = np.full(4, (np.exp(1j * chi) - 1) / 4)
            diagonal[3] += 1
            np.testing.assert_allclose(psi, np.diag(diagonal), atol=1e-12, rtol=0)
            raw = decoder(build.gates(f"scan_{k}"))
            assert_global_phase(Statevector.from_instruction(raw).data, psi.ravel())
            self.assertAlmostEqual(
                1 - abs(psi[3, 3]) ** 2, 0.75 * math.sin(chi / 2) ** 2
            )

    def test_witness_operator(self):
        # For any shared premeasurement density matrix, Pz + Px - I <= |Phi4><Phi4|.
        zz = np.diag([int(k >> 2 == k % 4) for k in range(16)])
        w = np.kron(oracle.WALSH, oracle.WALSH)
        xx = w @ zz @ w.T
        phi = np.eye(4).ravel() / 2
        target = np.outer(phi, phi)
        np.testing.assert_allclose(zz @ xx, target, atol=1e-12)
        self.assertGreaterEqual(
            np.linalg.eigvalsh(target - (zz + xx - np.eye(16))).min(), -1e-12
        )

    def test_dephasing_mixture(self):
        self.assertEqual(build.gates("x_coherent"), build.gates("mix_0"))
        pooled = np.zeros(16)
        for mask in range(4):
            for bits, p in oracle.probabilities(f"mix_{mask}").items():
                j = int(bits, 2)
                self.assertEqual((j >> 2) ^ (j & 3), mask)
                pooled[j] += p / 4
        np.testing.assert_allclose(pooled, 1 / 16, atol=1e-12)

    def test_joint_readouts_including_sign(self):
        identity = np.eye(4)
        for i, j in product(range(3), repeat=2):
            a = [oracle.pauli(p) for p in oracle.SQUARE[i]]
            b = [oracle.pauli(r[j]) for r in oracle.SQUARE]
            u = Operator(decoder(build.basis(i, j))).data
            for k, label in enumerate(["ZI", "IZ", "ZZ"]):
                z = oracle.pauli(label)
                actual_a = u.conj().T @ np.kron(identity, z) @ u
                actual_b = u.conj().T @ np.kron(z, identity) @ u
                sign = -1 if k == j == 2 else 1
                np.testing.assert_allclose(
                    actual_a, np.kron(identity, a[k]), atol=1e-12
                )
                np.testing.assert_allclose(
                    actual_b, sign * np.kron(b[k], identity), atol=1e-12
                )

    def test_all_game_contexts(self):
        for i, j in product(range(3), repeat=2):
            p = oracle.probabilities(f"game_{i}{j}")
            self.assertEqual(len(p), 8)
            for word, probability in p.items():
                b1, b0, a1, a0 = map(int, word)
                row = (a0, a1, a0 ^ a1)
                col = (b0, b1, b0 ^ b1 ^ int(j == 2))
                self.assertEqual(row[j], col[i])
                self.assertAlmostEqual(probability, 1 / 8)


class CompilerTests(unittest.TestCase):
    def test_all_emitted_cases(self):
        self.assertEqual(len(set(oracle.CASES)), 22)
        for key in oracle.CASES:
            with self.subTest(key=key):
                text, qasm, record = build.verify(key)
                self.assertEqual(build.digest(qasm.encode()), record["qasm_sha256"])
                self.assertEqual(build.digest(text.encode()), record["source_sha256"])
                self.assertLess(record["tv"], build.TOL)
                self.assertLess(record["optimized_tv"], build.TOL)

    def test_rejects_duplicate_wire(self):
        with self.assertRaises(ValueError):
            build.compile_dna(build.source("broken", [("cx", 0, 0)]))

    def test_rejects_reversed_measurements(self):
        qasm = build.compile_dna(build.source("wire", build.gates("wire"))).to_qasm3()
        changed = (
            qasm.replace("c[0]", "tmp").replace("c[3]", "c[0]").replace("tmp", "c[3]")
        )
        with self.assertRaisesRegex(ValueError, "readout map"):
            build.unitary(qiskit.qasm3.loads(changed))

    def test_rejects_incorrect_predictions(self):
        with self.assertRaisesRegex(ValueError, "oracle disagreement"):
            build.evaluate(decoder(build.gates("wire")), {"1101": 1.0})


if __name__ == "__main__":
    unittest.main()
