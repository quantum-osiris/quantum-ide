// Dynamic-circuit regression tests (audit 2026-12-20, audit/QUANTUM_COMPILER_VERIFICATION.md, part 3).
import { test } from "node:test"
import assert from "node:assert/strict"
import { compileSource, simulateSource } from "../lib/quantum/engine.ts"
import { ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE, runLaflamme513ValidationSuite } from "../lib/quantum/laflamme-513.ts"

const NOISELESS = { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 }

// q[0] is prepared in |1>, measured into a[0], copied into b[0]; the branch on b[0] must flip q[1].
const COPY_THEN_BRANCH = `OPENQASM 3.0;
qubit[2] q;
bit[1] a;
bit[1] b;
bit[1] m;
x q[0];
a[0] = measure q[0];
b[0] = a[0];
if (b[0] == 1) { x q[1]; }
m[0] = measure q[1];
`

// QAL-COMP-003: a branch on a copied classical bit never fired, and the export dropped the copy.
test("QAL-COMP-003 a feed-forward branch on a copied classical bit fires in the simulator", () => {
  const sim = simulateSource(COPY_THEN_BRANCH, { shots: 64, seed: 3, noise: NOISELESS })
  assert.equal(sim.ok, true)
  assert.deepEqual(sim.counts, { "11": 64 })
})

test("QAL-COMP-003 emitted OpenQASM 3 keeps the bit copy and round-trips to a fixed point", () => {
  const c = compileSource(COPY_THEN_BRANCH)
  assert.equal(c.ok, true)
  const measureLine = c.openqasm3.split("\n").find((l) => l.endsWith("= measure q[0];"))
  const slot = /^c\[(\d+)\]/.exec(measureLine)[1]
  assert.match(c.openqasm3, new RegExp(`^c\\[\\d+\\] = c\\[${slot}\\];$`, "m"))
  const again = compileSource(c.openqasm3)
  assert.equal(again.ok, true)
  assert.equal(again.openqasm3, c.openqasm3)
  assert.deepEqual(simulateSource(c.openqasm3, { shots: 64, seed: 3, noise: NOISELESS }).counts, { "11": 64 })
})

test("QAL-COMP-003 the multi-round bit-flip template exports its syndrome history copies", () => {
  const c = compileSource(ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE)
  assert.equal(c.ok, true)
  const copies = c.openqasm3.split("\n").filter((l) => /^c\[\d+\] = c\[\d+\];$/.test(l))
  assert.equal(copies.length, 6) // 3 rounds x 2 syndrome bits
})

test("Laflamme [[5,1,3]] engine self-check still corrects every single-qubit Pauli fault", () => {
  const suite = runLaflamme513ValidationSuite(64, 7)
  assert.equal(suite.cases.length, 16)
  assert.equal(suite.ok, true)
})

// QAL-COMP-004: a measurement or bit copy inside `if (...)` was compiled with its condition silently dropped.
test("QAL-COMP-004 a measurement inside a classical condition is refused, not run unconditionally", () => {
  const c = compileSource(`OPENQASM 3.0;
qubit[2] q;
bit[1] a;
bit[1] m;
a[0] = measure q[0];
x q[1];
if (a[0] == 1) { m[0] = measure q[1]; }
`)
  assert.equal(c.ok, false)
  assert.match(c.diagnostics.map((d) => d.message).join("\n"), /Measurement inside a classical condition is not supported/)
})

test("QAL-COMP-004 a classical bit copy inside a classical condition is refused", () => {
  const c = compileSource(`OPENQASM 3.0;
qubit[1] q;
bit[1] a;
bit[1] b;
a[0] = measure q[0];
if (a[0] == 1) { b[0] = a[0]; }
`)
  assert.equal(c.ok, false)
  assert.match(c.diagnostics.map((d) => d.message).join("\n"), /bit copy inside a classical condition is not supported/)
})
