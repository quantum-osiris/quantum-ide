import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { applyUnitaryGate, compileSource, MAX_QUBITS, simulateSource } from "../lib/quantum/engine.ts"
import { describeResearch, matchResearchSource, PROSPECTIVE, researchSelection } from "../lib/quantum/prospective.ts"
import { renderLibrary } from "../scripts/import-prospective.mjs"

const sha = input => createHash("sha256").update(input).digest("hex")
const bytes = readFileSync(new URL("../lib/quantum/prospective-data.json", import.meta.url))
const core = fileURLToPath(new URL("../../dnalang-core/research_library/", import.meta.url))

test("pinned program library binds 116 unique sources, exact QASM and reference metadata", () => {
  assert.equal(sha(bytes), "7d1ba83531f42ae4f9d5563f5f252de9d3f8a8f471a0e8af7c8c827da5a7e10f")
  assert.equal(new Set(PROSPECTIVE.map(t => t.id)).size, 116)
  assert.deepEqual(["P4", "P5", "P6"].map(p => PROSPECTIVE.filter(c => c.program === p).length), [82, 9, 25])
  for (const item of PROSPECTIVE) {
    assert.equal(sha(item.dna), item.sourceSha256)
    assert.equal(sha(item.qasm), item.qasmSha256)
    assert.ok(item.tvd >= 0 && item.tvd < 1e-9 && item.infidelity >= 0 && item.infidelity < 1e-9)
    assert.ok(describeResearch(item).ideal)
    const result = compileSource(item.dna)
    const fromQasm = compileSource(item.qasm)
    assert.ok(result.ok && fromQasm.ok, item.id)
    assert.equal(result.numQubits, item.qubits)
    assert.equal(result.fixtureId, item.id)
    assert.equal(result.sourceSha256, item.sourceSha256)
    assert.equal(result.qasmSha256, item.qasmSha256)
    assert.equal(result.openqasm3, item.qasm)
    assert.equal(fromQasm.openqasm3, item.qasm)
    assert.deepEqual(result.gates, fromQasm.gates)
    assert.deepEqual(result.schedule, fromQasm.schedule)
    assert.equal(result.schedule.model, "IDEAL_IDLE")
    const instructions = item.qasm.trim().split("\n").slice(4)
    const gates = instructions.filter(s => !/^(?:delay|barrier)/.test(s))
    assert.deepEqual(gates.map(s => s.includes("measure") ? "measure" : s.match(/^[a-z]+/)[0]),
      result.gates.map(g => g.op))
    for (const [i, gate] of result.gates.entries()) {
      const q = [...gates[i].matchAll(/q\[(\d+)\]/g)].map(m => Number(m[1]))
      assert.deepEqual(gate.qubits, q)
      if (gate.op === "measure") assert.equal(gate.flatClbit, q[0])
      if (gate.op === "rz") assert.equal(gate.params[0], Number(gates[i].match(/\(([^)]+)\)/)[1]))
    }
    assert.equal(result.gates.filter(g => g.op === "measure").length, item.qubits)
    assert.equal(result.gates.filter(g => g.op === "cx").length, item.cx)
    assert.equal(result.schedule.events.length + result.gates.length, instructions.length)
    const waits = result.schedule.events.filter(e => e.op === "delay")
    const ns = item.program === "P6" ? 0 : item.program === "P4" ? 8000 : +item.id.split("_")[2] * 1000
    for (let q = 0; q < item.qubits; ++q) {
      assert.equal(waits.filter(w => w.wires[0] === q).reduce((n,w) => n + Number(w.ns),0), ns)
    }
  }
})

test("all 91 in-range ideals match orthogonal readouts, P6 is refused before simulation", () => {
  let local = 0
  for (const item of PROSPECTIVE) {
    const sim = simulateSource(item.dna, { shots: 64, seed: 42 })
    if (item.program === "P6") {
      assert.ok(item.qubits > MAX_QUBITS)
      assert.equal(sim.status, "REJECTED")
      assert.equal(sim.receipt, null)
      assert.match(sim.scientificNote, /browser statevector limit/)
      continue
    }
    ++local
    assert.equal(sim.receipt.hardware, false)
    const re = new Float64Array(1 << item.qubits)
    const im = new Float64Array(re.length)
    re[0] = 1
    for (const op of sim.compile.gates) {
      if (op.op !== "measure") applyUnitaryGate(re, im, item.qubits, op)
    }
    const support = item.program === "P5" ? [0] : item.id.endsWith("_X") ? [0,3] : [1,2]
    const tvd = re.reduce((sum,x,i) =>
      sum + Math.abs(x*x + im[i]**2 - (support.includes(i) ? 1/support.length : 0)),0) / 2
    assert.ok(tvd < 1e-9, item.id)
    assert.equal(Object.values(sim.counts).reduce((a,b) => a+b),64)
    for (const key of Object.keys(sim.counts)) assert.ok(support.includes(parseInt(key, 2)))
  }
  assert.equal(local, 91)
})

test("edits and ambiguous links cannot select a trusted pair", () => {
  for (const item of PROSPECTIVE) {
    for (const dna of [item.dna + " ", item.dna.replace("cleave q0", "cleave q1")]) {
      assert.equal(matchResearchSource(dna), null)
      assert.equal(compileSource(dna).ok, false)
    }
    for (const format of ["dna", "qasm"]) {
      const choice = researchSelection(new URLSearchParams({research:item.id,format,source:"untrusted"}))
      assert.equal(choice.item[format], item[format])
    }
  }
  const base = "research=P4_a20_X&format=dna"
  for (const q of ["research=Bad&format=dna", "research=P4_a20_X", base + "&research=Bad", base + "&format=qasm",
    base + "&template=x", base + "&tau=x", base + "&project=x"]) assert.equal(researchSelection(new URLSearchParams(q)), null)
})

// An isolated IDE clone (or sibling dnalang-core on main without prospective/) still tests its entire pinned snapshot above.
test("cross-repository replay and mutated inputs", {skip: !existsSync(core + "prospective/manifest.json") && "requires sibling dnalang-core research_library/prospective"}, () => {
  assert.equal(renderLibrary(core), bytes.toString())
  for (const suffix of ["manifest.json","build.json","verification.json","plan.md","P4_a20_X.dna","P5_sync_8.qasm","P6_plus_Z.ir.json"]) {
    assert.throws(() => renderLibrary(core, file => {
      const raw = readFileSync(file)
      if (file.endsWith(suffix)) raw[0] ^= 1
      return raw
    }), /Digest mismatch/)
  }
})
