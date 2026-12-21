# Dark Port noise sensitivity

The nine equally weighted magic-square settings cross the classical 8/9 reference between the two highlighted examples. These are exact probabilities under an illustrative noise model. They provide no measured device calibration or hardware performance estimate.

| Pair replacement | Bit flip | Z match | X match | Z + X − 1 | Mean game win |
|---:|---:|---:|---:|---:|---:|
| 0% | 0% | 1.0000 | 1.0000 | 1.0000 | 100.00% |
| 0.5% | 0% | 0.9900 | 0.9766 | 0.9666 | 98.33% |
| 0% | 1% | 0.9608 | 0.9608 | 0.9216 | 97.38% |
| 0.5% | 1% | 0.9514 | 0.9386 | 0.8900 | 95.81% |
| **1%** | **2%** | 0.9056 | 0.8817 | 0.7873 | **91.93%** |
| **2%** | **3%** | 0.8543 | 0.8108 | 0.6652 | **87.07%** |
| 5% | 5% | 0.7491 | 0.6623 | 0.4114 | 76.99% |

After each emitted CX, CZ or SWAP, independently replace its target pair by the maximally mixed state with probability p₂. The other two qubits retain their reduced density matrix. Each SWAP counts once before physical mapping. One-qubit gates are ideal. Each final bit independently flips with probability r. The model excludes routing, leakage, drift, relaxation and correlated errors. There is no shot sampling or postselection.

A match means the two path labels agree in the word B₁B₀A₁A₀. The Z score uses scan_5. The X score uses x_coherent after the phase correction. With noise in the measurement circuits, interpret their sum minus one as a diagnostic score. Certifying fidelity requires additional assumptions about the measurement implementation.

## Offline verification

Run from the repository root after generating the 22 programs and manifest in the indicated build directory. The standard calculation uses Python 3.12 and NumPy 2.5.5. The optional cross-check uses Qiskit 2.6.3, Qiskit Aer 0.18.4 and qiskit-qasm3-import 0.6.0.

```bash
source /workspace/scratch/qenv
python -I -B research/dark-port/noise.py ../scratch/dark-build > ../scratch/dark-noise.json
set -o pipefail
python -I -B research/dark-port/noise.py --cross-check ../scratch/dark-build | cmp - ../scratch/dark-noise.json
../scratch/tools/bin/ruff check --no-cache research/dark-port/noise.py
../scratch/tools/bin/ruff format --check --no-cache research/dark-port/noise.py
```

All 22 input hashes, terminal measurement maps and two-qubit gate totals matched the build. Maximum total variation from the ideal oracle was 9.75 × 10⁻¹⁶ or less. The NumPy implementation also matched all 154 Qiskit density-matrix distributions within 8.46 × 10⁻¹⁶, against a tolerance of 10⁻¹⁰. Two additional checks verified every qubit pair by a 16-term Pauli twirl and the readout-only game probabilities by parity. An intersection involving k bits wins with probability (1 + (1 − 2r)ᵏ)/2 in the latter check.
