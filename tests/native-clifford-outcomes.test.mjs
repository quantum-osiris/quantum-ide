import assert from "node:assert/strict"
import test from "node:test"
import { applyUnitaryGate, compileLocalSource, createSeededRng } from "../lib/quantum/engine.ts"
import { checkCliffordOutcomes } from "../lib/quantum/tableau.ts"

// Project every nonzero basis amplitude onto measured classical slots, high
// slot first. Unmeasured qubits contribute no extra output digits.
function statevectorSupport(ir) {
  const n = ir.numQubits
  const re = new Float64Array(1 << n), im = new Float64Array(1 << n)
  re[0] = 1
  for (const g of ir.gates) {
    if (g.op !== "measure") applyUnitaryGate(re, im, n, g)
  }
  const wires = ir.gates.filter(g => g.op === "measure")
    .sort((a, b) => b.flatClbit - a.flatClbit)
    .map(g => g.qubits[0])
  const support = new Set()
  // Each supported outcome in this <=6-qubit Clifford corpus has probability
  // at least 1/64. Discard only numerical cancellation noise.
  for (let i = 0; i < re.length; i++) {
    if (Math.hypot(re[i], im[i]) > 1e-8) support.add(wires.map(q => (i >> q) & 1).join(""))
  }
  return support
}

test("Clifford verification accepts exactly the statevector support for shuffled and partial measurements", () => {
  const rng = createSeededRng(701)
  const int = n => Math.floor(rng() * n)
  const pick = items => items[int(items.length)]
  function permutation(n) {
    const values = Array.from({ length: n }, (_, i) => i)
    for (let j = n - 1; j > 0; j--) {
      const k = int(j + 1)
      ;[values[k], values[j]] = [values[j], values[k]]
    }
    return values
  }
  for (let trial = 0; trial < 128; trial++) {
    const n = 2 + int(5), m = 1 + int(n)
    const wires = permutation(n), slots = permutation(n)
    let source = `OPENQASM 3.0;\nqubit[${n}] q;\nbit[${n}] c;\n`
    for (let i = 0; i < 32; i++) {
      const [a, b] = permutation(n)
      source += rng() < 0.6
        ? `${pick(["h", "x", "y", "z", "s", "sdg", "sx"])} q[${a}];\n`
        : `${pick(["cx", "cz", "swap"])} q[${a}],q[${b}];\n`
    }
    for (let i = 0; i < m; i++) source += `c[${slots[i]}] = measure q[${wires[i]}];\n`
    const ir = compileLocalSource(source)
    assert.ok(ir.ok, source)
    const valid = statevectorSupport(ir)
    const evidence = checkCliffordOutcomes(ir, [...valid])
    assert.equal(evidence.checkedOutcomes, valid.size, source)
    assert.equal(2 ** evidence.randomBits, valid.size, source)
    for (let i = 0; i < 1 << m; i++) {
      const bits = i.toString(2).padStart(m, "0")
      if (!valid.has(bits)) {
        assert.throws(() => checkCliffordOutcomes(ir, [bits]), /stabilizer constraint/, bits + "\n" + source)
      }
    }
  }
})
