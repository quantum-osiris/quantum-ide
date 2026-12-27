import assert from "node:assert/strict"
import test from "node:test"
import { circuitPlan } from "../lib/horus/native-routing.ts"
import { NOISE_OPTIONS, sweepGrid } from "../lib/quantum/assist-noise.ts"
import { checkStatevectorBudget, runStatevector } from "../lib/quantum/assist-statevector.ts"
import { compileLocalSource, simulateSource } from "../lib/quantum/engine.ts"
import { ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE } from "../lib/quantum/laflamme-513.ts"

const ideal = NOISE_OPTIONS.ideal.config
const heron = NOISE_OPTIONS.heron.config
const qccd = NOISE_OPTIONS.qccd.config
const compile = source => {
  const ir = compileLocalSource(source, { preserveClassicalSlots: true })
  assert.ok(ir.ok, JSON.stringify(ir.diagnostics))
  return ir
}
const sample = (ir, noise, shots = 1024, seed = 42) =>
  runStatevector(ir, circuitPlan(ir).slots, shots, seed, true, AbortSignal.timeout(10000), noise)

test("hosted trajectories match seeded Workbench statevectors under both modeled noise presets", async () => {
  const sources = [
    "OPENQASM 3.0; qubit[3] q; bit[3] c; h q[0]; t q[0]; cx q[0],q[1]; ccx q[0],q[1],q[2]; measure q -> c;",
    "OPENQASM 3.0; qubit[2] q; bit[2] c; h q[0]; cx q[0],q[1]; c[0]=measure q[0]; reset q[0]; if (c[0]) x q[1]; c[1]=measure q[1];",
  ]
  for (const source of sources) {
    const ir = compile(source)
    assert.deepEqual(await sample(ir, ideal), await sample(ir))
    for (const noise of [heron, qccd]) {
      const { counts, stats } = await sample(ir, noise)
      const workbench = simulateSource(source, { shots: 1024, seed: 42, noise })
      assert.deepEqual(counts, workbench.counts)
      assert.equal(stats.replayed, true)
      assert.equal(stats.checkedOutcomes, Object.keys(counts).length)
    }
  }
})

test("readout corruption propagates to copied slots and conditional gates before final readout", async () => {
  const ir = compile("OPENQASM 3.0; qubit[2] q; bit[3] c; c[0]=measure q[0]; c[1]=c[0]; if (c[1]) x q[1]; c[2]=measure q[1];")
  const { counts, stats } = await sample(ir, { ...ideal, readoutError: 0.2 }, 4096)
  // Both copies of the first reported bit agree, including for a false positive.
  assert.deepEqual(Object.keys(counts).sort(), ["000", "011", "100", "111"])
  const fired = counts["011"] + counts["111"]
  assert.equal(stats.conditions[0].firedShots, fired)
  assert.ok(Math.abs(fired / 4096 - 0.2) < 0.03)
  // The final bit disagrees with the intended |0> iff exactly one readout flipped.
  assert.ok(Math.abs((counts["100"] + counts["111"]) / 4096 - 2 * 0.2 * 0.8) < 0.03)
})

test("multiwire Pauli errors are independent with probability p2/2 on each wire and reset is ideal", async () => {
  const ir = compile("OPENQASM 3.0; qubit[3] q; bit[3] c; cx q[0], q[1]; x q[2]; reset q[2]; measure q -> c;")
  const { counts, stats } = await sample(ir, { ...ideal, depolarizing1Q: 0.5, depolarizing2Q: 0.48 }, 4096)
  assert.deepEqual(Object.keys(counts).sort(), ["000", "001", "010", "011"])
  assert.equal(stats.resets[0].firedShots, 4096)
  const flip = (0.48 / 2) * (2 / 3) // X or Y
  for (const bits of ["001", "010"]) assert.ok(Math.abs(counts[bits] / 4096 - flip * (1 - flip)) < 0.03)
  assert.ok(Math.abs(counts["011"] / 4096 - flip ** 2) < 0.01)
})

test("three-round noisy QEC retains copied syndromes and replays every recovery and reset", async () => {
  const ir = compile(ADAPTIVE_QEC_MULTIROUND_QASM_SOURCE)
  const clean = "00001100000"
  for (const [noise, expected] of [[ideal, 1024], [heron, 832], [qccd, 977]]) {
    const { counts, stats } = await sample(ir, noise)
    assert.equal(counts[clean], expected)
    assert.equal(stats.replayed, true)
    assert.deepEqual(stats.resets.map(r => r.firedShots), [1024, 1024, 1024, 1024])
    for (const label of Object.keys(counts)) assert.equal(label.slice(0, 2), label.slice(6, 8))
    for (let round = 0; round < 3; round++) {
      const index = 4 - 2 * round
      const expectedFires = ["01", "11", "10"].map(pattern => Object.entries(counts)
        .reduce((n, [bits, shots]) => n + (bits.slice(index, index + 2) === pattern ? shots : 0), 0))
      assert.deepEqual(stats.conditions.slice(round * 3, round * 3 + 3).map(g => g.firedShots), expectedFires)
    }
  }
})

test("sweep scales relative error rates over seven log-spaced p2 points with reproducible, disjoint streams", () => {
  for (const key of ["heron", "qccd"]) {
    const preset = NOISE_OPTIONS[key].config
    for (const seed of [0, 42, 0xffffffff, 0x20000000, 0xc0000000]) {
      const rows = sweepGrid(key, seed)
      assert.deepEqual(rows, sweepGrid(key, seed))
      assert.equal(rows.length, 7)
      assert.equal(new Set(rows.map(r => r.seed)).size, 7)
      for (const [i, row] of rows.entries()) {
        assert.ok(Number.isInteger(row.seed) && row.seed > 0 && row.seed <= 0xffffffff)
        assert.ok(Math.abs(Math.log10(row.p) - (-3 + i / 3)) < 1e-12)
        assert.equal(row.noise.depolarizing2Q, row.p)
        for (const k of ["depolarizing1Q", "readoutError"]) {
          assert.ok(Math.abs(row.noise[k] / row.p - preset[k] / preset.depolarizing2Q) < 1e-12)
        }
      }
    }
  }
  for (const key of ["ideal", "live", "toString"]) assert.throws(() => sweepGrid(key, 1), RangeError)
  for (const seed of [-1, NaN, 0.1, 2 ** 32]) assert.throws(() => sweepGrid("heron", seed), RangeError)
})

test("budget total includes all noisy trajectories, worst-case Pauli updates and sweep points", () => {
  const ir = compile("OPENQASM 3.0; qubit[12] q; bit[1] c; h q[0]; t q[0]; c[0]=measure q[0];")
  assert.doesNotThrow(() => checkStatevectorBudget(ir, 4096, true, ideal, 7))
  assert.doesNotThrow(() => checkStatevectorBudget(ir, 4096, true, heron))
  assert.throws(() => checkStatevectorBudget(ir, 4096, false, heron, 3), /work limit/)
  assert.throws(() => checkStatevectorBudget(ir, 4096, true, qccd, 7), /work limit/)
  for (const repetitions of [0, 0.5, -1, Infinity]) {
    assert.throws(() => checkStatevectorBudget(ir, 1, false, heron, repetitions), /repetition/)
  }
  for (const noise of [null, {}, { ...heron, readoutError: 0.5 }, { ...qccd, depolarizing1Q: NaN }, { ...qccd, depolarizing2Q: -0.1 }]) {
    assert.throws(() => checkStatevectorBudget(ir, 1, false, noise), /noise/)
  }
})

test("decoded bit before readout follows actual writes, copies and noisy feed-forward without perturbing samples", async () => {
  const ir = compile(`OPENQASM 3.0; qubit[2] q; bit[3] c;
    c[0]=measure q[0]; c[1]=c[0]; if (c[1]) x q[1];
    x q[0]; c[0]=measure q[0]; c[2]=measure q[1];`)
  const noise = { ...ideal, readoutError: 0.2 }
  const shots = 4096
  const baseline = await sample(ir, noise, shots)
  const tagged = async (slot, expected) => {
    const { preReadoutFailures, ...rest } = await runStatevector(ir, circuitPlan(ir).slots, shots,
      42, true, AbortSignal.timeout(10000), noise, { slot, expected })
    assert.deepEqual(rest, baseline)
    return preReadoutFailures
  }
  assert.equal(await tagged(0, 1), 0) // overwritten with a deterministic one
  assert.equal(await tagged(0, 0), shots)
  assert.equal(await tagged(1, 0), 0) // copy of the first deterministic zero
  assert.equal(await tagged(2, 0), baseline.stats.conditions[0].firedShots)
  await assert.rejects(tagged(3, 0), /logical slot/)
})

test("decoded readout floor is visible independently from the projected logical bit", async () => {
  const ir = compile("OPENQASM 3.0; qubit q; bit c; c = measure q;")
  for (const noise of [ideal, heron, qccd, ...sweepGrid("heron", 42).map(row => row.noise)]) {
    const shots = 4096
    const result = await runStatevector(ir, [0], shots, 42, true, AbortSignal.timeout(10000), noise, { slot: 0, expected: 0 })
    assert.equal(result.preReadoutFailures, 0)
    const pm = noise.readoutError
    const observed = result.counts["1"] ?? 0
    assert.ok(Math.abs(observed - shots * pm) <= 6 * Math.sqrt(shots * pm * (1 - pm)))
  }
})
