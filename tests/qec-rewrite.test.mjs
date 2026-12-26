import { test } from "node:test"
import assert from "node:assert/strict"
import { ADAPTIVE_QEC_FAULT_OPTIONS, ADAPTIVE_QEC_SOURCE, buildAdaptiveQecSourceForFault } from "../lib/quantum/adaptive-qec.ts"
import { applyUnitaryGate, compileSource, simulateSource } from "../lib/quantum/engine.ts"
import { checkCptpChannelEquivalence } from "../lib/quantum/equivalence.ts"
import { opsFromGates } from "../lib/quantum/circuit-ops.ts"
import { nativeSequence } from "../lib/quantum/native-isa.ts"
import { dataOutput, logicalFidelity } from "../lib/quantum/qec-native-fidelity.ts"
import { compareRecovery, rewriteRecovery } from "../lib/quantum/qec-rewrite.ts"
import { repetitionSweep } from "../lib/quantum/qec-sweep.ts"
import { runSimJob } from "../lib/quantum/sim-protocol.ts"

const source = ADAPTIVE_QEC_SOURCE
const qasm = lines => ['OPENQASM 3.0;', 'include "stdgates.inc";', 'qubit[3] q;', 'bit[3] c;', ...lines].join("\n")
const readout = [0, 1, 2].map(q => "c[" + q + "] = measure q[" + q + "];")

test("all AdaptiveQEC faults recompile, preserve syndrome and data outcomes and reset both ancillas", () => {
  for (const {id} of ADAPTIVE_QEC_FAULT_OPTIONS) {
    const input = buildAdaptiveQecSourceForFault(id)
    const rewrite = rewriteRecovery(input)
    assert.equal(rewrite.corrections, 3)
    assert.equal(rewrite.verdict.classification, "CQ_INSTRUMENT_EQUIVALENT")
    assert.ok(rewrite.verdict.max_delta_choi < 1e-10)
    assert.equal(rewrite.dynamic.metrics.threeQubitGates, 0)
    assert.equal(rewrite.dynamic.metrics.resets, 2)
    assert.equal(rewrite.dynamic.hasClassicalFeedForward, true)
    const run = s => simulateSource(s, { seed: 203, shots: 128, mode: "statevector" })
    const before = run(input), after = run(rewrite.qasm)
    assert.ok(before.ok && after.ok)
    // The uncorrected phase-flip arm is stochastic. Trajectory measurement
    // consumes additional random draws, while exact CQ equivalence is checked above.
    if (id === "z_q1") {
      for (const output of [before, after]) {
        assert.deepEqual(Object.keys(output.counts).sort(), ["00000", "00001"])
        assert.ok(Math.abs(output.counts["00001"] / output.shots - .75) < .13)
      }
    } else assert.deepEqual(after.counts, before.counts)
    assert.equal(after.resetEvents.length, 2)
    assert.ok(after.resetEvents.every(event => event.firedShots === 128))
  }
})

test("a coherent syndrome superposition preserves outcomes, while an inverted condition fails CQ verification", () => {
  const circuit = qasm(["h q[0];", "h q[1];", "ccx q[0], q[1], q[2];", ...readout])
  const result = rewriteRecovery(circuit)
  assert.equal(result.verdict.verified, true)
  const tampered = compileSource(result.qasm.replace("c[0] == 1", "c[0] == 0"))
  assert.ok(tampered.ok)
  const instrument = c => opsFromGates(c.gates).filter(g => g.op !== "measure" || g.qubits[0] !== 2)
  const verdict = checkCptpChannelEquivalence(instrument(result.compiled), instrument(tampered), 3,
    { dataQubits: [2], preserveClassicalOutcomes: true, classicalSlots: [0, 1] })
  assert.equal(verdict.verified, false)
  const mixed = compareRecovery(circuit)
  assert.ok(mixed.rows.every(r => r.delta.fidelity === null))
})

test("unsupported control reuse, dynamic blocks, absent controls and aliased readout fail closed", () => {
  const ccx = "ccx q[0], q[1], q[2];"
  assert.throws(() => rewriteRecovery(qasm([ccx, "h q[1];", ...readout])), /syndrome/)
  assert.throws(() => rewriteRecovery(qasm([ccx, "reset q[1];", ...readout])), /coherent source/)
  assert.throws(() => rewriteRecovery(qasm(["h q[0];", ...readout])), /No coherent/)
  assert.throws(() => rewriteRecovery(qasm([ccx, ...readout]).replace("c[1] =", "c[0] =")), /readout/)
  assert.throws(() => rewriteRecovery(qasm([ccx, ...readout.slice(0, 2)])), /readout/)
  const wide = qasm([ccx, ...readout]).replace("bit[3] c", "bit[6] c")
  assert.throws(() => rewriteRecovery(wide.replace("c[1] =", "c[5] =")), /readout/)
})

test("native schedules preserve every basis column up to one global phase including CCX and routed SWAP", () => {
  // Combine all supported unitary gates and intentionally non-neighbouring pairs.
  const c = compileSource(qasm(["h q[1];", "x q[0];", "y q[2];", "z q[1];", "s q[1];", "sdg q[2];",
    "t q[1];", "tdg q[0];", "sx q[1];", "rx(0.7) q[0];", "ry(-0.52) q[2];", "rz(0.33) q[2];",
    "p(0.94) q[1];", "cx q[0], q[2];", "cz q[0], q[1];", "ccx q[0], q[1], q[2];", "rzz(0.3) q[1], q[2];", "swap q[2], q[0];"]))
  assert.ok(c.ok)
  const index = (v, layout) => layout.reduce((r, q, i) => r | ((v >> i & 1) << q), 0)
  const state = (basis, gates) => {
    const re = new Float64Array(8), im = new Float64Array(8)
    re[basis] = 1
    for (const gate of gates) applyUnitaryGate(re, im, 3, gate)
    return { re, im }
  }
  for (const target of ["heron", "qccd"]) {
    const native = nativeSequence(c.gates, 3, target)
    assert.equal(native.swaps === 0, target === "qccd")
    assert.equal(native.twoQ, target === "heron" ? 13 + 3 * native.swaps : 12)
    assert.equal(Object.values(native.counts).reduce((a,b) => a + b, 0), native.gates.length)
    let re, im
    for (let i = 0; i < 8; i++) {
      const a = state(i, c.gates)
      const b = state(index(i, native.initial), native.gates)
      for (let j = 0; j < 8; j++) {
        const k = index(j, native.final)
        const power = a.re[j] ** 2 + a.im[j] ** 2
        if (re === undefined && power > 1e-8) {
          re = (b.re[k] * a.re[j] + b.im[k] * a.im[j]) / power
          im = (b.im[k] * a.re[j] - b.re[k] * a.im[j]) / power
          assert.ok(Math.abs(Math.hypot(re, im) - 1) < 1e-9)
        }
        if (re === undefined) assert.ok(Math.hypot(b.re[k], b.im[k]) < 1e-8)
        else assert.ok(Math.hypot(b.re[k] - re * a.re[j] + im * a.im[j], b.im[k] - im * a.re[j] - re * a.im[j]) < 1e-9)
      }
    }
  }
})

test("replay of both target profiles returns exact native depth, 2Q and finite modeled state fidelity deltas", () => {
  const { rows, evidence } = runSimJob({ kind: "rewrite-recovery", source })
  assert.equal(evidence, "[SIM]")
  assert.deepEqual(rows.map(r => [r.before.twoQ, r.after.twoQ, r.delta.depth]), [[107, 38, -288], [26, 8, -95]])
  for (const r of rows) {
    assert.equal(r.delta.twoQ, r.after.twoQ - r.before.twoQ)
    assert.ok(r.after.fidelity > r.before.fidelity && r.before.fidelity > 0 && r.after.fidelity <= 1)
    assert.equal(r.delta.fidelity, r.after.fidelity - r.before.fidelity)
  }
})

test("density replay matches single-gate Pauli error and classical readout channels", () => {
  const unit = compileSource(qasm(["x q[0];", ...readout]))
  const schedule = { initial: [0, 1, 2], final: [0, 1, 2], gates: unit.gates }
  const compare = (s, q, noise) => logicalFidelity(dataOutput(s, [q]), dataOutput(s, [q], noise))
  // Of X,Y,Z only Z preserves |1>.
  assert.ok(Math.abs(compare(schedule, 0, {p1:.15,p2:0,pm:0}) - .90) < 1e-12)
  const dynamic = rewriteRecovery(qasm(["x q[0];", "x q[1];", "ccx q[0], q[1], q[2];", ...readout]))
  assert.ok(Math.abs(compare({...schedule, gates: dynamic.dynamic.gates}, 2, {p1:0,p2:0,pm:.1}) - .81) < 1e-12)
})

test("sweep worker is seeded, reproduces d=3 majority law and reports Wilson intervals including zero failures", () => {
  const job = { kind:"repetition-sweep", seed:42, distance:3 }
  const run = runSimJob(job)
  assert.deepEqual(run, repetitionSweep(42, 3))
  assert.equal(run.points.length, 13)
  assert.equal(run.points[0].p, .001)
  assert.equal(run.points.at(-1).p, .1)
  assert.notDeepEqual(run.points, repetitionSweep(100, 3).points)
  for (const { p, rate, ci } of run.points) {
    const exact = 3 * p ** 2 - 2 * p ** 3
    assert.ok(Math.abs(rate - exact) < 5 * Math.sqrt(exact * (1 - exact) / run.trials) + 1 / run.trials)
    assert.ok(ci[0] <= rate && rate <= ci[1] && ci[0] >= 0 && ci[1] <= 1)
  }
  const zero = repetitionSweep(42, 7).points[0]
  assert.equal(zero.failures, 0)
  assert.ok(zero.ci[1] > 0)
  assert.throws(() => repetitionSweep(1234, 4), /Invalid/)
})

test("native scheduling orders classical slot reuse after all earlier conditional reads", () => {
  const c = compileSource(qasm(["c[0] = measure q[0];", "if (c[0] == 1) h q[1];", "c[0] = measure q[2];"]))
  assert.ok(c.ok)
  for (const target of ["heron", "qccd"]) {
    const { gates } = nativeSequence(c.gates, 3, target)
    assert.ok(gates[1].column > gates[0].column)
    assert.ok(gates.at(-1).column > gates.at(-2).column)
  }
})
