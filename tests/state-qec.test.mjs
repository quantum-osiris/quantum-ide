import assert from "node:assert/strict"
import { test } from "node:test"
import { runSimJob } from "../lib/quantum/sim-protocol.ts"
import { ADAPTIVE_QEC_CONTROL_SOURCE, buildAdaptiveQecSourceForFault } from "../lib/quantum/adaptive-qec.ts"

const simulate = (source, noise = {}, shots = 1024) => runSimJob({ kind: "simulate", source, shots, seed: 42, noise })
const circuit = gates => `OPENQASM 3.0;
include "stdgates.inc";
qubit[2] q;
bit[2] c;
${gates}
c[0] = measure q[0];
c[1] = measure q[1];
`

test("worker Bloch vectors retain phase and distinguish opposite poles before terminal readout", () => {
  for (const [gate, x, y, z] of [
    ["x q[0];", 0, 0, -1], ["h q[0];", 1, 0, 0], ["h q[0];\ns q[0];", 0, 1, 0],
    ["h q[0];\nsdg q[0];", 0, -1, 0], ["ry(pi/3) q[0];", 0.866025, 0, 0.5],
  ]) {
    const result = simulate(circuit(gate))
    assert.equal(result.ok, true)
    const [a, b] = result.qubitExpectations
    assert.deepEqual(a, { qubit: 0, x, y, z, p1: (1 - z) / 2, purity: 1 })
    assert.deepEqual(b, { qubit: 1, x: 0, y: 0, z: 1, p1: 0, purity: 1 })
    assert.equal(result.receipt.hardware, false)
  }
  assert.deepEqual(simulate("bad input").qubitExpectations, [])
})

test("one-qubit purity comes from reduced states, independent of shot counts or readout error", () => {
  for (const [op, purity] of [["h", 0.5], ["ry(pi/3)", 0.625]]) {
    const source = circuit(op + " q[0];\ncx q[0], q[1];")
    const exact = simulate(source)
    assert.deepEqual(exact.qubitExpectations.map(q => q.purity), [purity, purity])
    assert.deepEqual(simulate(source, { readoutError: 0.3 }, 1).qubitExpectations, exact.qubitExpectations)
  }
})

test("worker fault comparisons simulate the selected treatment and identical ideal control", () => {
  for (const [fault, syndrome] of [["none", "00"], ["x_q0", "01"], ["x_q1", "11"], ["x_q2", "10"], ["z_q1", "00"]]) {
    const demo = runSimJob({ kind: "qec-comparison", fault, shots: 1024, seed: 42 })
    assert.equal(demo.ok, true)
    assert.equal(demo.faultTarget, fault)
    const [arm, control] = demo.arms
    assert.deepEqual(arm.counts, simulate(buildAdaptiveQecSourceForFault(fault)).counts)
    assert.deepEqual(control.counts, simulate(ADAPTIVE_QEC_CONTROL_SOURCE).counts)
    assert.equal(control.dataRecoveredShare, 1)
    assert.equal(arm.dominantSyndrome, syndrome)
    assert.equal(arm.shots, control.shots)
    if (fault === "z_q1") {
      assert.equal(arm.dataRecoveredShare, arm.counts["00000"] / arm.shots)
      assert.ok(arm.dataRecoveredShare > 0 && arm.dataRecoveredShare < 0.5)
    } else {
      assert.equal(arm.dataRecoveredShare, 1)
      assert.deepEqual(arm.counts, { [syndrome + "000"]: 1024 })
    }
  }
})
