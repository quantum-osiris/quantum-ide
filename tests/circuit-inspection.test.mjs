import { ADAPTIVE_QEC_SOURCE } from "../lib/quantum/adaptive-qec.ts"
import assert from "node:assert/strict"
import test from "node:test"
import { compileSource, QUANTUM_TEMPLATES } from "../lib/quantum/engine.ts"
import { applyPasses } from "../lib/quantum/optimizer.ts"
import { opsFromGates } from "../lib/quantum/circuit-ops.ts"
import { estimateRoutingSwaps } from "../lib/quantum/routing.ts"
import { computeCertificatesMerkleRoot } from "../lib/quantum/equivalence.ts"
import { traceOrigins, passDisplay, busWidth, patch, inspectRoutes } from "../lib/workbench/circuit-inspection.ts"

const program = (n, lines) => [
  "OPENQASM 3.0;", 'include "stdgates.inc";', "qubit[" + n + "] q;", "bit[" + n + "] c;", ...lines,
].join("\n")
const gate = (op, ...qubits) => ({ op, qubits, params: [], line: 1, column: 0 })

test("pass preview retains both source lines of a fusion, removes canceled gates and preserves the input", () => {
  const src = program(5, [
    "h q[0];", "h q[0];", "ry(0.2) q[2];", "x q[3];", "ry(0.4) q[2];", "cx q[0],q[4];", "c[1] = measure q[3];",
  ])
  const compiled = compileSource(src)
  const copy = structuredClone(compiled)
  const result = passDisplay(src, compiled)
  assert.equal(result.error, undefined)
  assert.deepEqual(result.gates.find(g => g.op === "ry").origins, [2, 4])
  assert.deepEqual(result.gates.find(g => g.op === "ry").sourceLines, [7, 9])
  assert.ok(result.gates.every(g => g.origins.every(index => index >= 2)))
  assert.deepEqual(result.gates.map(g => g.column), compileSource(result.best.qasm).gates.map(g => g.column))
  assert.equal(result.report.certificates_merkle_root, computeCertificatesMerkleRoot(result.report.rewrite_certificates))
  assert.deepEqual(compiled, copy)
  assert.match(passDisplay("\n" + src, compiled).error, /Recompile/)
  assert.match(passDisplay(src, { ...compiled, schedule: {} }).error, /Timing/)
  compiled.gates.at(-1).extraFlatClbits = [5]
  assert.match(passDisplay(src, compiled).error, /copies/)
  assert.equal(busWidth(compiled.gates, 5), 6)
})

test("commute scheduling tracks repeated operations and nonadjacent inverse pairs by original index", () => {
  const gates = [gate("z", 2), gate("h", 0), gate("z", 2), gate("cx", 0, 1), gate("x", 0)]
  const passes = ["commute-schedule"]
  const moved = traceOrigins(gates, passes)
  assert.deepEqual(moved.ops, applyPasses(opsFromGates(gates), passes))
  assert.deepEqual(moved.origins.flat().filter(i => gates[i].op === "z"), [0, 2])
  for (const [i, op] of moved.ops.entries()) assert.deepEqual(op, opsFromGates([gates[moved.origins[i][0]]])[0])
  const result = traceOrigins(gates, [...passes, "cancel-inverses"])
  assert.deepEqual(result.origins.flat().sort(), [1, 3, 4])
})

test("heavy-hex routing follows moved occupants, expands CCX and keeps QCCD logical pairs intact", () => {
  const gates = [gate("cx", 0, 4), gate("cx", 1, 2), gate("ccx", 1, 3, 4)]
  const { heavy, qccd } = inspectRoutes(gates, 5)
  assert.deepEqual(heavy.steps[0].swaps, [[0, 1], [1, 2], [2, 3]])
  assert.deepEqual(heavy.steps[0].direct, [3, 4])
  assert.deepEqual(heavy.steps[1].direct, [0, 1])
  assert.deepEqual(qccd.links.map(l => l.index), [0, 1, 2, 2, 2, 2, 2, 2])
  assert.deepEqual(qccd.links[0].pair, [0, 4])
  assert.equal(qccd.native, 8)
  assert.equal(heavy.native, 8 + 3 * heavy.swaps)
})

test("every built-in routes against the shared fixture or reports an explicit layout limit", () => {
  for (const { source } of QUANTUM_TEMPLATES) {
    const c = compileSource(source)
    const route = inspectRoutes(c.gates, c.numQubits)
    const expected = estimateRoutingSwaps(c.gates, c.numQubits, patch)
    if (!expected.ok) { assert.equal(route.reason, expected.reason); continue }
    assert.equal(route.heavy.swaps, expected.swaps)
    assert.equal(route.heavy.steps.length, expected.interactions)
    for (const { direct, swaps } of route.heavy.steps) {
      for (const [a, b] of [direct, ...swaps]) assert.ok(patch.adjacency[a].includes(b))
    }
  }
  const wide = inspectRoutes([gate("cx", 0, 23)], 24)
  assert.match(wide.reason, /exceeds/)
  assert.deepEqual(wide.qccd.links[0].pair, [0, 23])
  assert.equal(busWidth([gate("h", 0)], 2), 0)
})

test("degree-centered routing handles SWAPs of either endpoint on the adaptive QEC fixture", () => {
  const {gates, numQubits} = compileSource(ADAPTIVE_QEC_SOURCE)
  const route = inspectRoutes(gates, numQubits, "degree_centered")
  assert.equal(route.heavy.swaps, 9)
  assert.equal(route.heavy.native, 53)
  assert.equal(route.qccd.native, 26)
  assert.ok(route.heavy.initial.some(site => patch.adjacency[site].length === 3))
  assert.ok(route.heavy.steps.some(({swaps}) => swaps.some(edge => edge.some(site => site >= 27))))
})
