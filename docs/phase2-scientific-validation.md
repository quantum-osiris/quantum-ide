# Phase 2 Scientific & Numerical Validation Report

- **Implementation Modules:** `lib/quantum/adaptive-qec.ts`, `lib/quantum/equivalence.ts`, `lib/quantum/optimizer.ts`, `lib/quantum/decision-matrix.ts`
- **Verification Tests:** `tests/phase2-workbench.test.mjs`, `tests/phase1-workbench.test.mjs`

---

## 1. DNA-Lang Adaptive QEC Validation Suite (`runAdaptiveQecValidationSuite`)

### Code & Architecture Parameters
- **Code Family:** `[[3, 1, d_X=3 / d_Z=1]]` 3-Qubit Bit-Flip Repetition Code (`q0, q1, q2` data qubits; `q3, q4` $Z$-parity ancilla qubits; 5 qubits total).
- **Parity Stabilizers Extracted:** $S_0 = Z_0 Z_1 \to q_3$ and $S_1 = Z_1 Z_2 \to q_4$ via `zcheck()` (`H-CZ-H` gadget).
- **Decoding & Feedback Mechanism:** Coherent ancilla-controlled Toffoli feedback (`correct_middle` for syndrome `11` $\to q_1$; `correct_edge` for `01` $\to q_0$ and `10` $\to q_2$), followed by un-encoding (`decode(theta)`) so a successfully recovered logical state $\cos(\theta/2)|0_L\rangle + \sin(\theta/2)|1_L\rangle$ returns data qubits `q2 q1 q0` to $|000\rangle$.

### 14-Case Positive, Negative-Control & Noisy Validation Matrix (`shots = 512`, `seed = 42`)

| Case ID | Category | Initial $\theta$ | Injected Error | Expected Syndrome ($q_4 q_3$) | Observed Syndrome | Data $|000\rangle$ Recovery Share | Expected Behavior | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `control-no-error` | No-error control | $\pi/3$ | None | `00` | `00` | **`1.000000`** | `RECOVERED` | **PASS** |
| `single-x-q0` | Single-$X$ correctable | $\pi/3$ | $X$ on $q_0$ | `01` | `01` | **`1.000000`** | `RECOVERED` | **PASS** |
| `single-x-q1` | Single-$X$ correctable | $\pi/3$ | $X$ on $q_1$ | `11` | `11` | **`1.000000`** | `RECOVERED` | **PASS** |
| `single-x-q2` | Single-$X$ correctable | $\pi/3$ | $X$ on $q_2$ | `10` | `10` | **`1.000000`** | `RECOVERED` | **PASS** |
| `state-logical-0-x-q1` | Logical state preservation | $0$ ($|0_L\rangle$) | $X$ on $q_1$ | `11` | `11` | **`1.000000`** | `RECOVERED` | **PASS** |
| `state-logical-1-x-q1` | Logical state preservation | $\pi$ ($|1_L\rangle$) | $X$ on $q_1$ | `11` | `11` | **`1.000000`** | `RECOVERED` | **PASS** |
| `state-logical-plus-x-q1` | Logical state preservation | $\pi/2$ ($|+_L\rangle$) | $X$ on $q_1$ | `11` | `11` | **`1.000000`** | `RECOVERED` | **PASS** |
| `state-logical-minus-x-q1` | Logical state preservation | $-\pi/2$ ($|-_L\rangle$) | $X$ on $q_1$ | `11` | `11` | **`1.000000`** | `RECOVERED` | **PASS** |
| `neg-weight2-x-q0q1` | Weight-2 $X$ negative control | $0$ | $X$ on $q_0, q_1$ | `10` (aliased) | `10` | **`0.000000`** | `LOGICAL_FAILURE_EXPECTED` | **PASS** |
| `neg-weight2-x-q1q2` | Weight-2 $X$ negative control | $0$ | $X$ on $q_1, q_2$ | `01` (aliased) | `01` | **`0.000000`** | `LOGICAL_FAILURE_EXPECTED` | **PASS** |
| `neg-weight2-x-q0q2` | Weight-2 $X$ negative control | $0$ | $X$ on $q_0, q_2$ | `11` (aliased) | `11` | **`0.000000`** | `LOGICAL_FAILURE_EXPECTED` | **PASS** |
| `neg-phase-z-q1` | Phase-flip $Z$ negative control | $\pi/2$ ($|+_L\rangle$) | $Z$ on $q_1$ | `00` (invisible) | `00` | **`0.000000`** | `LOGICAL_FAILURE_EXPECTED` | **PASS** |
| `noisy-qccd-x-q1` | Noisy QCCD regime | $\pi/3$ | $X$ on $q_1$ | `11` | `11` | **`0.986328`** | `NOISY_DEGRADED` | **PASS** |
| `noisy-heron-x-q1` | Noisy Heavy-Hex regime | $\pi/3$ | $X$ on $q_1$ | `11` | `11` | **`0.929688`** | `NOISY_DEGRADED` | **PASS** |

### Scientific Scope Boundary Disclosure
1. **Bit-Flip vs Phase-Flip Protection:** Because the 3-qubit repetition code measures only $Z_0 Z_1$ and $Z_1 Z_2$ stabilizers ($d_X = 3, d_Z = 1$), it corrects any single-qubit bit-flip ($X$) error on $q_0, q_1, q_2$ with 100% ideal fidelity across arbitrary logical superpositions, but has **zero protection against phase-flip ($Z$) errors** (demonstrated by `neg-phase-z-q1`, where $Z$ on $q_1$ flips $|+_L\rangle \to |-_L\rangle$ with trivial syndrome `00` and `0%` recovery) and fails on weight-2 $X$ errors (`neg-weight2-x-*`). Full Pauli fault tolerance requires at least a 5-qubit `[[5,1,3]]` or 7-qubit Steane `[[7,1,3]]` code.

---

## 2. Circuit Optimization & Equivalence Verification Semantics

### Measured Reduction on `DNA-Lang Adaptive QEC` (`seed = 20261130`)
- **Baseline Lowered OpenQASM 3.0:** depth **`23`**, total ops **`31`**, 2Q gates **`8`**, 3Q Toffoli gates **`3`**.
- **Post-Optimization (`cancel-inverses` $\to$ `commute-schedule`):** depth **`15`** (`-8`, **`-34.8%`**), total ops **`27`** (`-4`, adjacent $H \cdot H$ pairs cancelled on syndrome ancillas $q_3, q_4$), 2Q gates **`8`**.
- **Equivalence Check:** `UNITARY_EQUIVALENT` across all $2^5 = 32$ computational basis columns ($\max |\Delta U| < 10^{-7}$ after global phase removal).

### Equivalence Classification Boundaries (`lib/quantum/equivalence.ts`)
| Qubit Regime / Circuit Structure | Returned `classification` | Verification Method | Governed Copilot Patch Policy |
| --- | --- | --- | --- |
| $n \le 8$, unitary prefix + terminal measurement | `UNITARY_EQUIVALENT` | Full $2^n \times 2^n$ unitary comparison across all $2^n$ basis input states up to one shared global phase | Auto-eligible for 1-click **Apply Diff to Editor** (if `baseSourceSha256` matches current buffer) |
| $9 \le n \le 12$, unitary prefix + terminal measurement | `STATE-SPECIFIC AGREEMENT` | Statevector comparison from $|0\dots0\rangle$ input state only | Requires explicit operator confirmation checkbox before applying |
| $n > 12$, or contains mid-circuit measurement / `reset` | `UNVERIFIED-EQUIVALENCE` | Not checked by statevector/unitary comparison | Requires explicit operator confirmation checkbox before applying |
| $\max |\Delta U| \ge 10^{-7}$ or measured qubit sets differ | `NOT_EQUIVALENT` | Deviation exceeds tolerance | Blocked from applying (`PATCH_NOT_EQUIVALENT`) |

---

## 3. Decision Matrix Provenance & Model Boundaries

All parameters live in `lib/config/backend-assumptions.ts` (`asOf: "2026-11-30"`):
- **Statevector (ideal):** `MEASURED` directly from the compiled circuit and noiseless statevector simulator.
- **IBM Heron r2 (heavy-hex):** Routing SWAP count (`27` SWAPs $\to$ `107` native 2Q gates on `DNA-Lang Adaptive QEC`) is `ESTIMATED` via a deterministic greedy BFS shortest-path router on a 27-qubit heavy-hex patch (`lib/quantum/routing.ts`), not IBM's proprietary SABRE transpiler. Surface-code logical error per cycle is reported as `UNAVAILABLE` when $p_2 = 0.006 \ge p_{\text{th}} = 0.0057$.
- **QCCD Trapped-Ion (all-to-all):** `0` routing SWAPs (`26` native 2Q gates after expanding 3 Toffoli gates into $6 \times 2\text{Q}$ gates each) and surface-code logical error per cycle are `MODELED` using Fowler et al., *Phys. Rev. A* 86, 032324 (2012):
  $$P_L(d, p_2) = 0.1 \left(\frac{p_2}{p_{\text{th}}}\right)^{(d+1)/2}$$
