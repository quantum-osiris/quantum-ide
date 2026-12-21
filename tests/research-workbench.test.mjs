import test from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { compileSource, simulateSource, applyUnitaryGate } from "../lib/quantum/engine.ts"
import { TAU_CASES, buildTauCircuit, tauEditorFile } from "../lib/quantum/tau-family.ts"
import { REFERENCE_INDEX } from "../lib/quantum/reference-index.ts"

const hash = s => createHash("sha256").update(s).digest("hex")

test("all reference pairs preserve source, ordered time events and the terminal distribution", () => {
  const digest = createHash("sha256")
  assert.equal(new Set(TAU_CASES.map(item => item.id)).size, 1719)
  let timed = 0
  for (const item of TAU_CASES) {
    const { dna, qasm, probabilities } = buildTauCircuit(item)
    digest.update(dna).update(qasm)
    const a = compileSource(dna)
    const b = compileSource(qasm)
    assert.ok(a.ok && b.ok, item.id)
    assert.equal(a.fixtureId, item.id)
    assert.equal(a.sourceSha256, hash(dna))
    assert.equal(b.sourceSha256, hash(qasm))
    assert.equal(a.qasmSha256, b.sourceSha256)
    assert.equal(a.openqasm3, qasm)
    assert.equal(b.openqasm3, qasm)
    assert.deepEqual(a.schedule, b.schedule)
    assert.equal(a.schedule.model, "IDEAL_IDLE")
    const barriers = a.schedule.events.filter(e => e.op === "barrier")
    assert.equal(barriers.length, item.arm === "echo" ? 6 : 4)
    assert.equal(barriers.at(-1).beforeGate, a.gates.length)
    const waits = a.schedule.events.filter(e => e.op === "delay")
    if (waits.length) timed++
    for (const q of [0,1]) {
      assert.equal(waits.filter(w=>w.wires[0]===q).reduce((n,w)=>n+Number(w.ns),0), item.waitNs)
    }
    const re = new Float64Array([1,0,0,0]), im = new Float64Array(4)
    for (const gate of b.gates) {
      if (gate.op !== "measure") applyUnitaryGate(re, im, 2, gate)
      else assert.equal(gate.qubits[0],gate.flatClbit)
    }
    const tv = re.reduce((sum,x,j) => sum + Math.abs(x*x + im[j]*im[j] - probabilities[j.toString(2).padStart(2,"0")]),0)/2
    assert.ok(tv < 1e-12,item.id)
  }
  assert.equal(timed,1648)
  assert.equal(digest.digest("hex"),"53a20f3d479ad32990970d2118969c4209c80d61cbf7426fd000007585b82859")
})

test("catalog matching fails closed and the zero-noise model keeps timing distinct", () => {
  const {dna,qasm}=buildTauCircuit(TAU_CASES.find(t=>t.id==="tau_bell_046000_XX"))
  for(const s of [dna.replace("46000ns","45000ns"),dna.replace("bond a, b","bond b, a"),dna+"extra",qasm.replace("46000ns","-20ns"),qasm.replace("46000ns","10dt")]){
    assert.equal(compileSource(s).ok,false)
  }
  const a=simulateSource(qasm.replaceAll("46000ns","10ns"),{shots:64,seed:7})
  const b=simulateSource(qasm.replaceAll("46000ns","20ns"),{shots:64,seed:7})
  assert.ok(a.ok && b.ok)
  assert.deepEqual(a.counts,b.counts)
  assert.notEqual(a.compile.qasmSha256,b.compile.qasmSha256)
  assert.equal(a.receipt.hardware,false)
  assert.match(a.scientificNote,/no physical evolution/)
})

test("OpenQASM retains six c-register destination permutations and tiny rotations", () => {
  const prefix='OPENQASM 3.0; include "stdgates.inc"; qubit[3] q; bit[3] c; rz(1e-9) q[1]; '
  for (const dest of [[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]]) {
    const lines=dest.map((c,q)=>`c[${c}] = measure q[${q}];`)
    const r=compileSource(prefix+lines.join(" "))
    assert.ok(r.ok && lines.every(s=>r.openqasm3.includes(s)))
    assert.equal(compileSource(r.openqasm3).gates[0].params[0],1e-9)
  }
})

test("asymmetric three-qubit local fixture validates bit order without a provider", () => {
  const s="organism BlueQubitCheck { gene check() on a, b, c { flip a; helix b; bond b, c; cleave a -> ca; cleave b -> cb; cleave c -> cc; } genome { check() @ [0, 1, 2]; } }"
  const r=simulateSource(s,{shots:4096,seed:20261220})
  assert.equal(r.receipt.hardware,false)
  assert.deepEqual(Object.keys(r.counts).sort(),["001","111"])
  assert.equal(r.counts["001"]+r.counts["111"],4096)
  assert.ok(Math.abs(r.counts["001"]/4096 - .5)<=Math.sqrt(Math.log(2000)/8192))
})

test("reference index retains failed distributions and width limits",()=>{
  assert.equal(new Set(REFERENCE_INDEX.map(t=>t.source)).size,165)
  assert.equal(REFERENCE_INDEX.filter(t=>t.result==="pass").length,157)
  assert.equal(REFERENCE_INDEX.filter(t=>t.width>12).length,12)
})

test("malformed zero-wait barrier operands and unsupported time units are rejected", () => {
  const {qasm} = buildTauCircuit(TAU_CASES[0])
  assert.equal(compileSource(qasm.replace("barrier q[0], q[1]", "barrier q[0], q[8]")).ok, false)
  assert.equal(compileSource(qasm.replace("barrier q[0], q[1]", "barrier q[0], q[0]")).ok, false)
  assert.equal(compileSource(qasm.replace("barrier", "delay[0ns] q[0];\nbarrier")).ok, false)
})

test("IDE links select a known local source without accepting code or conflicting projects", () => {
  for (const entry of TAU_CASES) {
    const fixture = buildTauCircuit(entry)
    for (const format of ["dna","qasm"]) {
      const f = tauEditorFile(new URLSearchParams({tau:entry.id,format,source:"untrusted"}))
      assert.equal(f.source,fixture[format])
      assert.equal(f.filename,entry.id+"."+format)
    }
  }
  const id = TAU_CASES[0].id
  for(const query of ["tau=missing&format=dna","tau="+id,"tau="+id+"&format=py",
    ...["&project=p","&template=t","&format=qasm","&tau="+id].map(s=>"tau="+id+"&format=dna"+s)]) {
    assert.equal(tauEditorFile(new URLSearchParams(query)),null)
  }
})
