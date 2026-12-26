import test from "node:test"
import assert from "node:assert/strict"
import { simulateSource, compileLocalSource, compileSource, createSeededRng, MAX_TABLEAU_QUBITS } from "../lib/quantum/engine.ts"
import { runSimJob } from "../lib/quantum/sim-protocol.ts"
import { classifyExecutionTier } from "../lib/quantum/tier-classifier.ts"
import { buildEvidenceReceiptV2, buildEvidenceReceiptV3, verifyEvidenceReceiptBundle } from "../lib/quantum/evidence-receipt.ts"

const ideal = { depolarizing1Q: 0, depolarizing2Q: 0, readoutError: 0 }
const noisy = { depolarizing1Q: .02, depolarizing2Q: .05, readoutError: .12 }
const job = (source, noise = ideal) => runSimJob({kind: "simulate", mode: "auto", source, noise, shots: 256, seed: 421})
const header = n => `OPENQASM 3.0; qubit[${n}] q; bit[${n}] c;\n`
const ghz = n => header(n) + `h q[0];\nfor int i in [1:${n - 1}] { cx q[i-1], q[i]; }\nmeasure q -> c;`

test("worker jobs sample GHZ entanglement above the statevector limit with reproducible [SIM] provenance", () => {
  for (const n of [50, 200, MAX_TABLEAU_QUBITS]) {
    const source = ghz(n), result = job(source)
    assert.equal(result.ok, true)
    assert.match(result.scientificNote, /\[SIM\]/)
    assert.equal(result.receipt.engine, "STABILIZER_TABLEAU")
    assert.equal(result.receipt.hardware, false)
    assert.deepEqual(Object.keys(result.counts).sort(), ["0".repeat(n), "1".repeat(n)])
    assert.equal(result.counts["0".repeat(n)] + result.counts["1".repeat(n)], 256)
    assert.equal(result.topOutcomes[0].exactProb, null)
    assert.equal(result.qubitExpectations.length, n)
    assert.equal(result.qubitExpectations[n-1].purity, .5)
    assert.equal(result.correlators.every(c => c.value === 1), true)
    assert.equal(result.receipt.output_sha256, job(source).receipt.output_sha256)
    for (const build of [buildEvidenceReceiptV2, buildEvidenceReceiptV3]) {
      const bundle = build(result, { source })
      const verification = verifyEvidenceReceiptBundle(bundle)
      assert.equal(verification.ok, true, verification.errors.join(", "))
      assert.equal(verification.dimensions.hardware_provenance, "SIMULATION_ONLY")
    }
  }
})

test("dynamic QEC syndrome readout, Pauli recovery and ancilla recycle work past bit 32", () => {
  const source = header(200) + `h q[199]; cx q[199], q[101];
c[101] = measure q[101];
if (c[101] == 1) x q[199];
reset q[101];
measure q -> c;`
  const sim = job(source)
  assert.deepEqual(sim.counts, { ["0".repeat(200)]: 256 })
  assert.equal(sim.resetEvents[0].firedShots, 256)
  assert.equal(sim.resetEvents[0].postReset, 0)
  assert.deepEqual(sim.qubitExpectations, [])
  const withNoise = job(source, noisy)
  assert.ok(Object.keys(withNoise.counts).length > 1)
  assert.deepEqual(withNoise.counts, job(source, noisy).counts)
})

test("DNA-Lang qubit indices above 64 and implicit measurement use MSB-first ordering", () => {
  const source = "organism Wide {\n qubits 200\n gene g() [a] { flip a; }\n genome { g() @ [199]; }\n}"
  const sim = job(source)
  assert.equal(sim.receipt.engine, "STABILIZER_TABLEAU")
  assert.deepEqual(sim.counts, { ["1" + "0".repeat(199)]: 256 })
  assert.equal(sim.qubitExpectations[199].z, -1)
})

test("stabilizer phases preserve signed Bell correlations and frames through interleaved measurements", () => {
  const bell = job(header(2) + "h q[0]; cx q[0], q[1];")
  const { xx, yy, zz, exactBellFidelity } = bell.bellWitness
  assert.deepEqual([xx, yy, zz, exactBellFidelity], [1, -1, 1, 1])
  const sim = job(header(3) + `h q[0]; cx q[0], q[1]; c[0] = measure q[0];
swap q[1], q[2]; c[1] = measure q[1]; c[2] = measure q[2];`)
  assert.deepEqual(Object.keys(sim.counts).sort(), ["000", "101"])
})

test("seeded noisy Clifford, reset, and conditional trajectories agree shot for shot with statevector", () => {
  const rnd = createSeededRng(20261226), n = 6
  const ops = ["x","y","z","s","h","sdg","sx","rx(-pi/2)","ry(pi/2)","h","cz","swap","cx","rzz(pi/2)","p(-pi/2)","rz(-pi/2)"]
  for (let d = 0; d < 36; d++) {
    let source = header(n)
    for (let g = 0; g < 26; g++) {
      const op = ops[Math.floor(rnd()*ops.length)]
      const a = Math.floor(rnd()*n), b = (a+1+Math.floor(rnd()*(n-1)))%n
      source += op+" q["+a+"]"+(["cx","swap","cz","rzz(pi/2)"].includes(op) ? ", q["+b+"]" : "")+";\n"
    }
    if (d >= 12) source += "c[0] = measure q[0];\nif (c[0] == 1) x q[1];\nreset q[0];\n"
    if (d >= 24) source += "c[1] = measure q[1];\nif (c[1] == 1) h q[2];\n"
    source += "measure q -> c;"
    const opts = {seed: d+57, shots: 126, noise: noisy}
    const vector = simulateSource(source, {...opts, mode:"statevector"})
    const tableau = simulateSource(source, {...opts, mode:"tableau"})
    assert.equal(tableau.receipt.engine, "STABILIZER_TABLEAU", source)
    assert.deepEqual(vector.counts, tableau.counts, source)
    assert.deepEqual(vector.resetEvents, tableau.resetEvents, source)
    if (d < 12) assert.deepEqual(JSON.parse(JSON.stringify(vector.qubitExpectations)), tableau.qubitExpectations, source)
  }
})

test("auto and Stabilizer fall back without rounding non-Cliffords or allocating wide statevectors", () => {
  for (const op of ["t q[0]", "tdg q[1]", "ccx q[0], q[1], q[2]", "rx(pi/3) q[0]", "rz(0.0000000000001) q[0]"]) {
    for (const mode of ["auto", "tableau"]) {
      const sim = simulateSource(header(3) + op + ";", {mode, shots: 4})
      assert.equal(sim.receipt?.engine, "dna-lang-ts-statevector/1.0", op)
      const wide = simulateSource(header(200) + op + ";", {mode, shots: 4})
      assert.equal(wide.ok, false)
      assert.equal(wide.receipt, null)
    }
  }
})

test("wide local compilation has bounded expansion, retains legacy limits and respects execution locks", () => {
  const source = ghz(200)
  assert.equal(compileLocalSource(source).ok, true)
  assert.equal(compileSource(source).ok, false)
  assert.equal(compileLocalSource(ghz(MAX_TABLEAU_QUBITS + 1)).ok, false)
  const large = header(1) + "for int i in [0:255] { for int j in [0:255] { x q[0]; } }"
  assert.ok(compileLocalSource(large).diagnostics.some(d => d.message.includes("expansion limit")))
  assert.equal(classifyExecutionTier(source, {mode:"auto"}).browserRunnable, true)
  for (const options of [{mode:"statevector"}, {hardwareTrueChecked:true}, {deepQecCliChecked:true}]) {
    assert.equal(classifyExecutionTier(source, {mode:"auto", ...options}).browserRunnable, false)
  }
})
