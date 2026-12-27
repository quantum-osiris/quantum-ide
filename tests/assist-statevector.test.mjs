import { test } from "node:test"
import assert from "node:assert/strict"
import { checkStatevectorBudget, runStatevector } from "../lib/quantum/assist-statevector.ts"
import { compileLocalSource } from "../lib/quantum/engine.ts"
import { ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE, LAFLAMME_513_DNA_SOURCE, LAFLAMME_513_QASM_SOURCE } from "../lib/quantum/laflamme-513.ts"

function compile(source) {
  const ir = compileLocalSource(source, { preserveClassicalSlots: true })
  assert.ok(ir.ok, JSON.stringify(ir.diagnostics))
  return ir
}

function program(n, ...lines) {
  return compile(["OPENQASM 3.0;", 'include "stdgates.inc";', `qubit[${n}] q;`, `bit[${n}] c;`, ...lines].join("\n"))
}

const run = (ir, slots, shots = 256, seed = 42, verify = true, signal = AbortSignal.timeout(10000)) =>
  runStatevector(ir, slots, shots, seed, verify, signal)

test("ideal statevector preserves phase interference, deterministic seeding and compact classical slots", async () => {
  const ir = program(3, "h q[2];", "t q[2];", "h q[2];", "x q[0];", "c[2] = measure q[0];", "c[0] = measure q[2];")
  const a = await run(ir, [2, 0], 4096)
  const b = await run(ir, [2, 0], 4096, 42, false)
  assert.deepEqual(a.counts, b.counts)
  assert.deepEqual(a.stats, { replayed: true, checkedOutcomes: 2, resets: [], conditions: [] })
  assert.deepEqual(b.stats, { replayed: false, checkedOutcomes: 0, resets: [], conditions: [] })
  assert.equal(a.counts["10"] + a.counts["11"], 4096)
  // H T H on |0> yields P(1) = sin²(pi/8).
  assert.ok(Math.abs(a.counts["11"] / 4096 - Math.sin(Math.PI / 8) ** 2) < 0.025)
  assert.notDeepEqual((await run(ir, [2, 0], 4096, 73)).counts, a.counts)
  await assert.rejects(run(ir, [0, 2]), /slots/)
})

test("coherent Toffoli uses both controls and leaves them unchanged", async () => {
  const ir = program(3, "x q[0];", "x q[1];", "ccx q[0], q[1], q[2];", "measure q -> c;")
  assert.deepEqual((await run(ir, [2, 1, 0])).counts, { "111": 256 })
})

test("mid-circuit collapse and conditional recovery preserve the classical syndrome after ancilla reset", async () => {
  const ir = program(3, "h q[0];", "cx q[0], q[1];", "c[2] = measure q[0];",
    "reset q[0];", "if (c[2] == 1) x q[1];", "c[1] = measure q[0];", "c[0] = measure q[1];")
  const {counts, stats} = await run(ir, [2, 1, 0])
  assert.equal(counts["000"] + counts["100"], 256)
  assert.deepEqual(stats.conditions, [{step:4, firedShots:counts["100"]}])
  assert.deepEqual(stats.resets, [{step:3, qubit:0, firedShots:256}])
  assert.equal(stats.checkedOutcomes, 2)
})

test("reset of an entangled wire keeps the partner mixed and the reset wire in |0>", async () => {
  const ir = program(2, "h q[0];", "cx q[0], q[1];", "reset q[0];", "measure q -> c;")
  const {counts} = await run(ir, [1, 0], 1024)
  assert.equal(counts["00"] + counts["10"], 1024)
  assert.ok(Math.abs(counts["00"] - 512) < 80)
})

test("conditional reset fires only on the selected branch, and last write to a slot wins", async () => {
  const ir = program(2, "h q[0];", "c[0] = measure q[0];", "if (c[0] == 1) reset q[0];",
    "if (c[0] == 1) x q[1];", "c[0] = measure q[0];", "c[1] = measure q[1];")
  const {counts, stats} = await run(ir, [1, 0])
  assert.equal(counts["00"] + counts["10"], 256)
  assert.deepEqual(stats.resets, [{step:2, qubit:0, firedShots:counts["10"]}])
  assert.deepEqual(stats.conditions.map(c => c.firedShots), [counts["10"], counts["10"]])
})

test("three-round QEC keeps copied syndrome history while reusing ancillas and slots", async () => {
  const ir = compile(ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE)
  const {counts, stats} = await run(ir, [15,14,13,12,11,10,9,8,7,6,5])
  // Only round 1 sees syndrome 11. Last syndrome and recovered readout are zero.
  assert.deepEqual(counts, { "00001100000": 256 })
  assert.deepEqual(stats.resets.map(r => r.firedShots), [256,256,256,256])
  assert.deepEqual(stats.conditions.map(c => c.firedShots), [0,256,0,0,0,0,0,0,0])
})

test("both six-wire Laflamme fixtures preserve four syndrome slots and recover the five data wires", async () => {
  for (const [source, slots] of [[LAFLAMME_513_DNA_SOURCE,[9,8,7,6,4,3,2,1,0]], [LAFLAMME_513_QASM_SOURCE,[14,13,12,11,10,9,8,7,6]]]) {
    const ir = compile(source)
    const result = await run(ir, slots, 64)
    assert.equal(result.stats.resets.length, 4)
    assert.ok(Object.keys(result.counts).every(bits => bits.length === 9 && bits.endsWith("00000")))
    assert.equal(Object.values(result.counts).reduce((a,b) => a+b, 0), 64)
  }
})

test("bounds are enforced before simulation and long trajectories yield to cancellation", async () => {
  const wide = program(13, "t q[0];", "c[0] = measure q[0];")
  assert.throws(() => checkStatevectorBudget(wide, 1, false), /12 qubits/)
  const ir = program(12, "h q[1];", "reset q[1];", ...Array(6).fill("t q[0];"), "c[0] = measure q[0];")
  assert.throws(() => checkStatevectorBudget(ir, 4096, true), /work limit/)
  assert.doesNotThrow(() => checkStatevectorBudget(ir, 4096, false))
  const controller = new AbortController()
  setTimeout(() => controller.abort(), 0)
  await assert.rejects(run(ir, [0], 4096, 42, false, controller.signal), {name:"AbortError"})
  const bad = program(1, "t q[0];", "c[0] = measure q[0];")
  bad.gates[0].op = "unknown"
  assert.throws(() => checkStatevectorBudget(bad, 128, true), /invalid statevector gate/)
})
