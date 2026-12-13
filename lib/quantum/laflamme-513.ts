/**
 * [[5,1,3]] Laflamme Perfect Quantum Error-Correcting Code & Dynamic Multi-Round QEC Templates.
 *
 * Implements:
 * 1. `LAFLAMME_513_DNA_SOURCE` (DNA-Lang v2): 6-qubit circuit (5 data `q[0..4]` + 1 recycled ancilla `q[5]`)
 *    protecting an arbitrary Bloch-sphere state `Ry(pi/3) Rz(pi/5) |0⟩` against all 15 single-qubit
 *    Pauli errors `{X, Y, Z} × {q0..q4}` using a minimal 9-2Q Clifford encoder, cyclic `XZZXI` stabilizer
 *    extraction, mid-circuit ancilla recycling, and 0-2Q classical feed-forward (`when (s == 0b...)`).
 * 2. `LAFLAMME_513_QASM_SOURCE` (OpenQASM 3.0): Equivalent OpenQASM 3.0 implementation using `def`, `gate`,
 *    register slices `q[0:5]`, `reset q[5]`, and 15-branch classical `if (...)` feed-forward.
 * 3. `ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE` & `ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE`: Dynamic feed-forward
 *    replacements for coherent Toffoli recovery (reducing all-to-all 2Q gates from 26 -> 8, -69.2%) and
 *    multi-round `for int r in [0:2]` syndrome extraction with ancilla reset.
 * 4. `runLaflamme513ValidationSuite`: Exhaustively verifies 100% logical state recovery across no-error
 *    control + all 15 weight-1 `{X, Y, Z}` faults.
 *
 * Pure erasable TypeScript, relative `.ts` imports only, so `node --test` loads it directly.
 */

import { simulateSource } from "./engine.ts"

export const LAFLAMME_513_ID = "laflamme-513-dynamic-6q"
export const LAFLAMME_513_FILENAME = "laflamme_513.dna"
export const LAFLAMME_513_TITLE = "Laflamme [[5,1,3]] Dynamic QEC"

export const ADAPTIVE_QEC_DYNAMIC_ID = "adaptive-qec-dynamic-5q"
export const ADAPTIVE_QEC_DYNAMIC_FILENAME = "adaptive_qec_dynamic.qasm"
export const ADAPTIVE_QEC_DYNAMIC_TITLE = "Dynamic Feed-Forward QEC"

/**
 * Idiomatic DNA-Lang v2 [[5,1,3]] Laflamme Perfect Code with exact 9-2Q Clifford encoder
 * stabilized by +g0=+X0Z1Z2X3I4, +g1=+I0X1Z2Z3X4, +g2=+X0I1X2Z3Z4, +g3=+Z0X1I2X3Z4,
 * Z_L=Z0Z1Z2Z3Z4, X_L=X0X1X2X3X4.
 */
export const LAFLAMME_513_DNA_SOURCE = `// DNA-Lang v2 [[5,1,3]] Laflamme Perfect Code: suppresses arbitrary single-qubit X, Y, and Z errors.
// Uses 5 data qubits (q[0..4]) + 1 recycled syndrome ancilla (q[5]) with 0-2Q classical feed-forward.
organism LaflammePerfect513 {
  qubits 6
  syndromes 4
  readouts 5

  // Arbitrary Bloch-sphere superposition testing both bit-flip (X) and phase-flip (Z) preservation
  gene prepare(theta, phi) [q0] {
    fold(theta) q0
    twist(phi) q0
  }

  // Exact 9-2Q Clifford isometric encoder for cyclic stabilizers XZZXI, IXZZX, XIXZZ, ZXIXZ
  gene encode_513() [d0, d1, d2, d3, d4] {
    phase_flip d0
    bond d0, d1
    bond d0, d4
    helix d1
    helix d2
    helix d3
    helix d4
    phase_flip d1
    phase_flip d4
    cz d1, d3
    cz d2, d3
    cz d2, d4
    bond d1, d0
    bond d2, d0
    bond d3, d0
    bond d4, d0
  }

  // Weight-4 cyclic stabilizer check: X_a Z_b Z_c X_d -> s[slot]
  gene measure_xzzx(slot) [anc, qa, qb, qc, qd] {
    helix anc
    bond anc, qa
    cz anc, qb
    cz anc, qc
    bond anc, qd
    helix anc
    cleave anc -> s[slot]
  }

  // Deliberate full-depolarizing Pauli-Y fault injection (XZ = -iY)
  gene inject_depolarizing_fault() [target] {
    flip target
    phase_flip target
  }

  // Complete 15-syndrome classical feed-forward lookup table (0 two-qubit gates)
  // Bit weight: S = s[0] + 2*s[1] + 4*s[2] + 8*s[3]
  gene feedforward_decode() [d0, d1, d2, d3, d4] {
    // Pauli-X errors
    when (s == 0b1000) { flip d0 }
    when (s == 0b0001) { flip d1 }
    when (s == 0b0011) { flip d2 }
    when (s == 0b0110) { flip d3 }
    when (s == 0b1100) { flip d4 }

    // Pauli-Z errors
    when (s == 0b0101) { phase_flip d0 }
    when (s == 0b1010) { phase_flip d1 }
    when (s == 0b0100) { phase_flip d2 }
    when (s == 0b1001) { phase_flip d3 }
    when (s == 0b0010) { phase_flip d4 }

    // Pauli-Y errors (combined X + Z recovery)
    when (s == 0b1101) { flip d0; phase_flip d0 }
    when (s == 0b1011) { flip d1; phase_flip d1 }
    when (s == 0b0111) { flip d2; phase_flip d2 }
    when (s == 0b1111) { flip d3; phase_flip d3 }
    when (s == 0b1110) { flip d4; phase_flip d4 }
  }

  genome {
    prepare(pi/3, pi/5) @ [0]
    encode_513() @ [0, 1, 2, 3, 4]

    inject_depolarizing_fault() @ [2]

    // Cyclic index rotation measures all 4 stabilizers with one reusable gene
    measure_xzzx(0) @ [5, 0, 1, 2, 3]; recycle @ [5]
    measure_xzzx(1) @ [5, 1, 2, 3, 4]; recycle @ [5]
    measure_xzzx(2) @ [5, 2, 3, 4, 0]; recycle @ [5]
    measure_xzzx(3) @ [5, 3, 4, 0, 1]; recycle @ [5]

    feedforward_decode() @ [0, 1, 2, 3, 4]
    inverse(encode_513)() @ [0, 1, 2, 3, 4]
    inverse(prepare)(pi/3, pi/5) @ [0]
    readout() @ [0, 1, 2, 3, 4]
  }
}
`

export const LAFLAMME_513_QASM_SOURCE = `OPENQASM 3.0;
include "stdgates.inc";

// q[0..4]: 5 physical data qubits
// q[5]: recycled syndrome ancilla
qubit[6] q;
bit[4] s;
bit[5] out;

gate check_x a, d {
  cx a, d;
}

gate check_z a, d {
  cz a, d;
}

def encode_513(qubit[5] d) {
  z d[0];
  cx d[0], d[1];
  cx d[0], d[4];
  h d[1];
  h d[2];
  h d[3];
  h d[4];
  z d[1];
  z d[4];
  cz d[1], d[3];
  cz d[2], d[3];
  cz d[2], d[4];
  cx d[1], d[0];
  cx d[2], d[0];
  cx d[3], d[0];
  cx d[4], d[0];
}

def decode_513(qubit[5] d) {
  cx d[4], d[0];
  cx d[3], d[0];
  cx d[2], d[0];
  cx d[1], d[0];
  cz d[2], d[4];
  cz d[2], d[3];
  cz d[1], d[3];
  z d[4];
  z d[1];
  h d[4];
  h d[3];
  h d[2];
  h d[1];
  cx d[0], d[4];
  cx d[0], d[1];
  z d[0];
}

// 1. Prepare arbitrary Bloch superposition on q[0]
ry(pi / 3) q[0];
rz(pi / 5) q[0];

// 2. Encode into [[5,1,3]] logical subspace
encode_513(q[0:5]);

// 3. Inject arbitrary depolarizing Pauli-Y fault on q[2]
y q[2];

// 4. Sequential syndrome extraction with ancilla reset
h q[5]; check_x q[5], q[0]; check_z q[5], q[1]; check_z q[5], q[2]; check_x q[5], q[3]; h q[5];
s[0] = measure q[5];
reset q[5];

h q[5]; check_x q[5], q[1]; check_z q[5], q[2]; check_z q[5], q[3]; check_x q[5], q[4]; h q[5];
s[1] = measure q[5];
reset q[5];

h q[5]; check_x q[5], q[2]; check_z q[5], q[3]; check_z q[5], q[4]; check_x q[5], q[0]; h q[5];
s[2] = measure q[5];
reset q[5];

h q[5]; check_x q[5], q[3]; check_z q[5], q[4]; check_z q[5], q[0]; check_x q[5], q[1]; h q[5];
s[3] = measure q[5];
reset q[5];

// 5. 15-Syndrome Classical Feed-Forward Recovery (0 2Q gates)
if (s[3] == 1 && s[2] == 0 && s[1] == 0 && s[0] == 0) { x q[0]; }
if (s[3] == 0 && s[2] == 0 && s[1] == 0 && s[0] == 1) { x q[1]; }
if (s[3] == 0 && s[2] == 0 && s[1] == 1 && s[0] == 1) { x q[2]; }
if (s[3] == 0 && s[2] == 1 && s[1] == 1 && s[0] == 0) { x q[3]; }
if (s[3] == 1 && s[2] == 1 && s[1] == 0 && s[0] == 0) { x q[4]; }

if (s[3] == 0 && s[2] == 1 && s[1] == 0 && s[0] == 1) { z q[0]; }
if (s[3] == 1 && s[2] == 0 && s[1] == 1 && s[0] == 0) { z q[1]; }
if (s[3] == 0 && s[2] == 1 && s[1] == 0 && s[0] == 0) { z q[2]; }
if (s[3] == 1 && s[2] == 0 && s[1] == 0 && s[0] == 1) { z q[3]; }
if (s[3] == 0 && s[2] == 0 && s[1] == 1 && s[0] == 0) { z q[4]; }

if (s[3] == 1 && s[2] == 1 && s[1] == 0 && s[0] == 1) { y q[0]; }
if (s[3] == 1 && s[2] == 0 && s[1] == 1 && s[0] == 1) { y q[1]; }
if (s[3] == 0 && s[2] == 1 && s[1] == 1 && s[0] == 1) { y q[2]; }
if (s[3] == 1 && s[2] == 1 && s[1] == 1 && s[0] == 1) { y q[3]; }
if (s[3] == 1 && s[2] == 1 && s[1] == 1 && s[0] == 0) { y q[4]; }

// 6. Decode & verify return to |00000⟩
decode_513(q[0:5]);
rz(-pi / 5) q[0];
ry(-pi / 3) q[0];
out = measure q[0:5];
`

export const ADAPTIVE_QEC_DYNAMIC_QASM_SOURCE = `OPENQASM 3.0;
include "stdgates.inc";

// Dynamic OpenQASM 3.0 Adaptive QEC: replaces 3x Toffoli (18 CX) with mid-circuit measure + if (8 2Q total).
qubit[5] q;
bit[2] s;
bit[3] out;

ry(pi / 3) q[0];
cx q[0], q[1];
cx q[0], q[2];

// Simulated bit-flip error on middle data qubit q[1]
x q[1];

// Non-destructive Z-parity extraction into q[3] (Z0Z1) and q[4] (Z1Z2)
h q[3];
cz q[0], q[3];
cz q[1], q[3];
h q[3];

h q[4];
cz q[1], q[4];
cz q[2], q[4];
h q[4];

// Mid-circuit syndrome measurement + classical feed-forward recovery
s[0] = measure q[3];
s[1] = measure q[4];

if (s[0] == 1 && s[1] == 0) { x q[0]; }
if (s[0] == 1 && s[1] == 1) { x q[1]; }
if (s[0] == 0 && s[1] == 1) { x q[2]; }

// Decode & uncompute
cx q[0], q[2];
cx q[0], q[1];
ry(-pi / 3) q[0];

out[0] = measure q[0];
out[1] = measure q[1];
out[2] = measure q[2];
`

export const ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE = `OPENQASM 3.0;
include "stdgates.inc";

// 3-round dynamic syndrome extraction & feed-forward with in-place ancilla reset.
qubit[5] q;
bit[2] s;
bit[6] syndrome_history;
bit[3] out;

ry(pi / 3) q[0];
cx q[0], q[1];
cx q[0], q[2];

x q[1];

for int r in [0:2] {
  h q[3];
  cz q[0], q[3];
  cz q[1], q[3];
  h q[3];

  h q[4];
  cz q[1], q[4];
  cz q[2], q[4];
  h q[4];

  s[0] = measure q[3];
  s[1] = measure q[4];
  syndrome_history[2 * r] = s[0];
  syndrome_history[2 * r + 1] = s[1];

  if (s[0] == 1 && s[1] == 0) { x q[0]; }
  if (s[0] == 1 && s[1] == 1) { x q[1]; }
  if (s[0] == 0 && s[1] == 1) { x q[2]; }

  if (r < 2) {
    reset q[3];
    reset q[4];
  }
}

cx q[0], q[2];
cx q[0], q[1];
ry(-pi / 3) q[0];

out[0] = measure q[0];
out[1] = measure q[1];
out[2] = measure q[2];
`

export interface Laflamme513FaultCase {
  faultLabel: string
  pauli: "I" | "X" | "Y" | "Z"
  targetQubit: number | null
  recoveredShare: number
  passed: boolean
}

export function buildLaflamme513DnaVariant(pauli: "I" | "X" | "Y" | "Z", targetQubit: number = 0): string {
  const faultBody =
    pauli === "I"
      ? ""
      : pauli === "X"
        ? `    flip @ [${targetQubit}]\n`
        : pauli === "Z"
          ? `    phase_flip @ [${targetQubit}]\n`
          : `    inject_depolarizing_fault() @ [${targetQubit}]\n`
  return LAFLAMME_513_DNA_SOURCE.replace("    inject_depolarizing_fault() @ [2]\n", faultBody)
}

export function runLaflamme513ValidationSuite(shots = 128, seed = 42): {
  ok: boolean
  cases: Laflamme513FaultCase[]
} {
  const cases: Laflamme513FaultCase[] = []

  const evalVariant = (pauli: "I" | "X" | "Y" | "Z", q: number | null) => {
    const src = buildLaflamme513DnaVariant(pauli, q ?? 0)
    const sim = simulateSource(src, {
      shots,
      seed,
      noise: { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 },
    })
    let recovered = 0
    for (const [bs, cnt] of Object.entries(sim.counts)) {
      // Data qubits q[4..0] are the trailing 5 bits of the 6-bit MSB string q[5]..q[0]
      if (bs.slice(-5) === "00000") recovered += cnt
    }
    const share = sim.ok ? recovered / sim.shots : 0
    cases.push({
      faultLabel: pauli === "I" ? "No-fault control" : `${pauli} on q[${q}]`,
      pauli,
      targetQubit: q,
      recoveredShare: share,
      passed: sim.ok && share === 1,
    })
  }

  evalVariant("I", null)
  for (const pauli of ["X", "Y", "Z"] as const) {
    for (let q = 0; q < 5; q++) {
      evalVariant(pauli, q)
    }
  }

  return {
    ok: cases.every((c) => c.passed),
    cases,
  }
}
